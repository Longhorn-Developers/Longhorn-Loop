// Ranks upcoming events with server/src/lib/scoring.ts and groups them into carousels
//   Endpoints:
//   GET /feed/home        Upcoming + one carousel per user-selected bucket
//   GET /feed/explore     single ranked list across all buckets, plus weeklyTop
//                         (the Trending this week carousel)
//   GET /feed/bucket/:id  single bucket, ranked

import { Hono, type Context } from 'hono';
import { BUCKET_ID_SET, TAXONOMY_BUCKETS } from '../../../shared/taxonomy';
import { blockedUserIds } from '../lib/blocks';
import { EVENT_IN_FEEDS } from '../lib/moderation/visibility';
import { SQL_NOW_ISO } from '../lib/eventDatetime';
import {
  rankEvents,
  type ScorableEvent,
  type ScorableTag,
  type UserInterest,
} from '../lib/scoring';
import { selectUpcoming, selectWeeklyTop } from '../lib/homeSelection';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';

export const feedRoutes = new Hono<{ Bindings: Env }>();

const REPORT_HIDE_THRESHOLD = 5;
// Cap the candidate pool we score in-memory. Well above the current event
// volume; revisit with pagination if the catalog grows past this.
const MAX_CANDIDATES = 500;
const HOME_CAROUSEL_SIZE = 12;
const UPCOMING_CAROUSEL_SIZE = 10;
const MIN_CAROUSEL_SIZE = 3; // hide near-empty personalized rows

// D1 caps bound parameters at 100 per statement. Chunk conservatively so an
// optional leading param (userId) still fits.
const ID_CHUNK_SIZE = 90;

/**
 * Run `${baseSql} WHERE event_id IN (...)` across the event id list in chunks
 * and return the concatenated rows.
 */
async function queryByEventIds(
  db: D1Database,
  baseSql: string,
  ids: number[],
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];

  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + ID_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');

    const res = await db
      .prepare(`${baseSql} WHERE event_id IN (${placeholders})`)
      .bind(...chunk)
      .all();
    out.push(...(res.results as Record<string, unknown>[]));
  }

  return out;
}

/**
 * Every event_id the viewer has in one of their own tables. One query by
 * user_id (LOOP-351): filtering by the candidate ids as well took a statement
 * per 90 of them, for each of the three tables.
 */
async function queryByUser(
  db: D1Database,
  table: 'saved_events' | 'event_rsvps' | 'event_views' | 'event_reports',
  userId: number | null,
): Promise<Record<string, unknown>[]> {
  if (userId === null) return [];
  const res = await db
    .prepare(`SELECT event_id FROM ${table} WHERE user_id = ?`)
    .bind(userId)
    .all();
  return res.results as Record<string, unknown>[];
}

/**
 * Drop `description` from events going to a screen that only draws cards
 * (LOOP-351). /feed/explore keeps it: Explore's search reads it on the phone.
 */
function withoutDescription(events: FeedEvent[]): FeedEvent[] {
  return events.map(({ description: _description, ...card }) => card as FeedEvent);
}

// feed_impressions has 6 bound columns per row, so 16 rows = 96 params stays
// under D1's 100-per-statement cap.
const IMPRESSION_ROWS_PER_INSERT = 16;

type ImpressionSection = { key: string | null; events: { id: number }[] };

/**
 * Record which events a feed response showed, and where (LOOP-350).
 *
 * Logged server-side from what the route returns rather than reported by the
 * client: no app release needed, and it covers every client version at once.
 * This is "returned", not "scrolled into view" -- cards past the fold count
 * too, so treat position as part of the signal when reading CTR.
 *
 * Runs under waitUntil and swallows errors. Impressions are analytics; a
 * failed write must never cost the user their feed, and losing a few rows is
 * fine.
 */
async function logImpressions(
  db: D1Database,
  userId: number | null,
  surface: 'home' | 'explore' | 'bucket',
  sections: ImpressionSection[],
): Promise<void> {
  const rows = sections.flatMap((section) =>
    section.events.map((e, position) => [userId, 'event', e.id, surface, section.key, position]),
  );
  if (rows.length === 0) return;

  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += IMPRESSION_ROWS_PER_INSERT) {
    const chunk = rows.slice(i, i + IMPRESSION_ROWS_PER_INSERT);
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(',');
    statements.push(
      db
        .prepare(
          `INSERT INTO feed_impressions
             (user_id, item_type, item_id, surface, section_key, position)
           VALUES ${placeholders}`,
        )
        .bind(...chunk.flat()),
    );
  }

  try {
    await db.batch(statements);
  } catch (err) {
    console.error('[feed] impression logging failed', err);
  }
}

// Hono throws on c.executionCtx when the request has none, which is how the
// vitest suite calls app.request(). Fall back to awaiting there so the feed
// tests keep passing and still exercise the insert.
async function runAfterResponse(c: Context, task: Promise<void>): Promise<void> {
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    await task;
  }
}

// The part of a feed event that is the same for every viewer: the full events
// row + org picture, enriched with the derived arrays the app expects, plus the
// scoring fields. FeedEvent adds the viewer's own flags.
type PoolEvent = Record<string, unknown> &
  ScorableEvent & {
    tags: string[]; // app-facing tag names (scoredTags carries scores for ranking)
    categories: { id: string; name: string }[];
    benefits: string[];
    org_profile_picture: string | null;
  };

type FeedEvent = PoolEvent & { is_saved: boolean; is_rsvped: boolean; has_seen: boolean };

// How long the shared pool is reused (LOOP-351). Until it expires, other
// people's new and edited events don't show, and a cancelled, removed or newly
// report-hidden one can linger.
export const FEED_POOL_TTL_MS = 5 * 60 * 1000;

// Held in the isolate's memory, so each isolate has its own. Keyed by the
// database binding so that separate test databases never share a pool. Holds
// finished rows, never a promise: a Worker can't await I/O that another request
// started.
const poolCache = new WeakMap<D1Database, { loadedAt: number; events: PoolEvent[] }>();

/**
 * Active, upcoming events that aren't hidden for everyone, soonest first, with
 * their tag/category/benefit arrays. `authorId` narrows it to one person's own
 * events.
 */
async function loadEvents(db: D1Database, authorId?: number): Promise<PoolEvent[]> {
  const authorSql = authorId === undefined ? '' : 'AND e.created_by_user_id = ?';
  const params: unknown[] = [REPORT_HIDE_THRESHOLD];
  if (authorId !== undefined) params.push(authorId);

  const rows = await db
    .prepare(
      `SELECT e.*, o.profile_picture as org_profile_picture
       FROM events e
       LEFT JOIN organizations o ON e.host_organization_id = o.id
       WHERE e.status = 'active'
         AND e.is_archived = 0
         AND ${EVENT_IN_FEEDS}
         -- COALESCE, not a bare end_datetime compare. end_datetime is nullable
         -- (EventInput.endDatetime is string | null) and in SQL, NULL > x is
         -- NULL, so every event a scraper could not find an end time for was
         -- silently dropped from all three feeds -- while still appearing under
         -- Profile > My Events, which already coalesces.
         AND COALESCE(e.end_datetime, e.start_datetime) > ${SQL_NOW_ISO}
         AND (SELECT COUNT(*) FROM event_reports er WHERE er.event_id = e.id) < ?
         ${authorSql}
       ORDER BY e.start_datetime ASC
       LIMIT ?`,
    )
    .bind(...params, MAX_CANDIDATES)
    .all();

  const events = rows.results as Record<string, unknown>[];
  if (events.length === 0) return [];

  const ids = events.map((e) => e.id as number);

  // Batch-fetch the per-event arrays. D1 caps bound params at 100 per
  // statement, so IN-list queries are chunked (see queryByEventIds).
  const [tagRows, catRows, benefitRows] = await Promise.all([
    queryByEventIds(db, 'SELECT event_id, bucket_id, tag, score FROM event_tags', ids),
    queryByEventIds(db, 'SELECT event_id, category_id, category_name FROM event_categories', ids),
    queryByEventIds(db, 'SELECT event_id, benefit_name FROM event_benefits', ids),
  ]);

  // Index the arrays by event_id. We keep two tag shapes: `tags` (plain names)
  // for the app response, and `scoredTags` (name + confidence) for the ranker.
  const tagsByEvent = new Map<number, string[]>();
  const scoredTagsByEvent = new Map<number, ScorableTag[]>();
  const bucketsByEvent = new Map<number, Set<string>>();
  for (const r of tagRows as any[]) {
    const eid = r.event_id as number;
    const tag = r.tag as string;
    if (!tagsByEvent.has(eid)) tagsByEvent.set(eid, []);
    tagsByEvent.get(eid)!.push(tag);
    if (!scoredTagsByEvent.has(eid)) scoredTagsByEvent.set(eid, []);
    scoredTagsByEvent.get(eid)!.push({ tag, score: (r.score as number | null) ?? null });
    if (!bucketsByEvent.has(eid)) bucketsByEvent.set(eid, new Set());
    bucketsByEvent.get(eid)!.add(r.bucket_id as string);
  }

  const catsByEvent = new Map<number, { id: string; name: string }[]>();
  for (const r of catRows as any[]) {
    const eid = r.event_id as number;
    if (!catsByEvent.has(eid)) catsByEvent.set(eid, []);
    catsByEvent.get(eid)!.push({ id: r.category_id as string, name: r.category_name as string });
  }

  const benefitsByEvent = new Map<number, string[]>();
  for (const r of benefitRows as any[]) {
    const eid = r.event_id as number;
    if (!benefitsByEvent.has(eid)) benefitsByEvent.set(eid, []);
    benefitsByEvent.get(eid)!.push(r.benefit_name as string);
  }

  return events.map((e) => {
    const id = e.id as number;
    return {
      ...e,
      id,
      start_datetime: e.start_datetime as string,
      is_featured: (e.is_featured as number) ?? 0,
      save_count: (e.save_count as number) ?? 0,
      rsvp_count: (e.rsvp_count as number) ?? 0,
      view_count: (e.view_count as number) ?? 0,
      tags: tagsByEvent.get(id) ?? [],
      scoredTags: scoredTagsByEvent.get(id) ?? [],
      bucketIds: Array.from(bucketsByEvent.get(id) ?? []),
      categories: catsByEvent.get(id) ?? [],
      benefits: benefitsByEvent.get(id) ?? [],
      org_profile_picture: (e.org_profile_picture as string | null) ?? null,
    };
  });
}

async function loadSharedPool(db: D1Database): Promise<PoolEvent[]> {
  const cached = poolCache.get(db);
  if (cached && Date.now() - cached.loadedAt < FEED_POOL_TTL_MS) return cached.events;

  const loadedAt = Date.now();
  const events = await loadEvents(db);
  poolCache.set(db, { loadedAt, events });
  return events;
}

/**
 * Upcoming events moderation is keeping out of feeds (LOOP-402). Read fresh, so
 * one that was just hidden leaves at once instead of when the pool expires.
 */
async function loadHeldIds(db: D1Database): Promise<Set<number>> {
  const { results } = await db
    .prepare(
      `SELECT e.id FROM events e
        WHERE e.status = 'active' AND e.is_archived = 0 AND NOT ${EVENT_IN_FEEDS}
          AND COALESCE(e.end_datetime, e.start_datetime) > ${SQL_NOW_ISO}`,
    )
    .all<{ id: number }>();
  return new Set(results.map((r) => Number(r.id)));
}

/**
 * The events this viewer can see, with their saved/rsvp/viewed state. The pool
 * is shared and cached; everything about the viewer is read fresh.
 */
async function loadCandidates(db: D1Database, userId: number | null): Promise<FeedEvent[]> {
  const [pool, own, savedRows, rsvpRows, viewedRows, reportedRows, blockedRows, heldRows] =
    await Promise.all([
      loadSharedPool(db),
      // Fresh, so that publishing, editing or cancelling your own event shows
      // at once instead of looking like it failed.
      userId === null ? Promise.resolve([] as PoolEvent[]) : loadEvents(db, userId),
      queryByUser(db, 'saved_events', userId),
      queryByUser(db, 'event_rsvps', userId),
      queryByUser(db, 'event_views', userId),
      queryByUser(db, 'event_reports', userId),
      blockedUserIds(db, userId),
      loadHeldIds(db),
    ]);

  const savedSet = new Set(savedRows.map((r) => r.event_id as number));
  const rsvpSet = new Set(rsvpRows.map((r) => r.event_id as number));
  const viewedSet = new Set(viewedRows.map((r) => r.event_id as number));
  const reportedSet = new Set(reportedRows.map((r) => r.event_id as number));

  // Drop the cached copies of the viewer's own events: the fresh read is the
  // truth, including for one that is no longer there.
  const others = userId === null ? pool : pool.filter((e) => e.created_by_user_id !== userId);
  const merged = [...others, ...own].sort((a, b) =>
    a.start_datetime < b.start_datetime ? -1 : a.start_datetime > b.start_datetime ? 1 : 0,
  );

  const now = new Date().toISOString();
  const visible = merged.filter(
    (e) =>
      // Again here: a cached event can end before the pool is next loaded.
      ((e.end_datetime as string | null) ?? e.start_datetime) > now &&
      !reportedSet.has(e.id) &&
      !heldRows.has(e.id) &&
      // Blocking (LOOP-180) hides a blocked user's events in BOTH directions.
      // Scraped events (created_by_user_id NULL) are never hidden.
      !blockedRows.has(e.created_by_user_id as number),
  );

  // Collapse series only now, so that hiding one date brings up the next. The
  // copy matters: the pool's objects are shared between viewers.
  return dedupeRecurring(
    visible.map((e) => ({
      ...e,
      is_saved: savedSet.has(e.id),
      is_rsvped: rsvpSet.has(e.id),
      has_seen: viewedSet.has(e.id),
    })),
  );
}

/**
 * Collapse recurring series to their next-upcoming occurrence.
 *
 * Scrapers emit each occurrence of a recurring event as its own row (e.g.
 * "Bowden Fellows Speaker Series" 7x). Key on title + host org: same title AND
 * org is a series we collapse; same title across DIFFERENT orgs (four clubs'
 * "General Meeting") stays distinct. Input is sorted soonest-first, so the
 * first occurrence per key is the next upcoming.
 *
 * Scraped rows only (LOOP-268). A user-created event's host_organization_name
 * is the poster's own name when they post as themselves, so a tester who
 * posted three events with the same title got one card on Home and two that
 * looked lost -- the bug bash's "post 3 events, only one shows up". Every
 * user-created row is an event somebody deliberately published; collapsing
 * them second-guesses the author. The series problem this exists for is a
 * scraper artefact, and that is where it stays.
 *
 * Exported for the test suite.
 */
export function dedupeRecurring<T extends Record<string, unknown>>(events: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const e of events) {
    if (e.source === 'user_created') {
      out.push(e);
      continue;
    }
    const title = ((e.title as string) ?? '').trim().toLowerCase();
    const org = ((e.host_organization_name as string) ?? '').trim().toLowerCase();
    // Only dedup when we can key on a real (title, org) pair; otherwise keep.
    const key = title && org ? `${title}${org}` : null;
    if (key !== null) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(e);
  }
  return out;
}

/** Build the caller's interest profile from user_tags + derived buckets. */
async function loadUserInterest(db: D1Database, userId: number | null): Promise<UserInterest> {
  if (userId === null) return { tags: new Set(), bucketIds: new Set() };

  const tagRows = await db
    .prepare('SELECT tag FROM user_tags WHERE user_id = ?')
    .bind(userId)
    .all();
  const tags = new Set((tagRows.results as any[]).map((r) => r.tag as string));

  // Derive the buckets those tags belong to, from the shared taxonomy.
  const bucketIds = new Set<string>();
  for (const bucket of TAXONOMY_BUCKETS) {
    if (bucket.tags.some((t) => tags.has(t))) bucketIds.add(bucket.id);
  }
  return { tags, bucketIds };
}

// GET /feed/home: Upcoming + one ranked carousel per user-selected bucket.
feedRoutes.get('/home', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(c.env.DB, auth.email) : null;

  const [candidates, interest] = await Promise.all([
    loadCandidates(c.env.DB, userId),
    loadUserInterest(c.env.DB, userId),
  ]);
  const nowMs = Date.now();

  // "Upcoming" is the soonest events from a user's recommendations. Exact tag matches first, with bucket-only matches filling empty slots
  // (LOOP-273). The rules live in lib/homeSelection.ts.
  const upcoming =
    selectUpcoming(candidates, interest, nowMs, UPCOMING_CAROUSEL_SIZE) ??
    // Nothing matches the viewer's interests: soonest of everything upcoming.
    [...rankEvents(candidates, interest, nowMs)]
      .filter((event) => {
        const startMs = new Date(event.start_datetime).getTime();
        return Number.isFinite(startMs) && startMs > nowMs;
      })
      .sort((a, b) => {
        const aStart = new Date(a.start_datetime).getTime();
        const bStart = new Date(b.start_datetime).getTime();

        if (aStart !== bStart) return aStart - bStart;

        // Deterministic tie-breaker when two events start at the same time.
        return a.id - b.id;
      })
      .slice(0, UPCOMING_CAROUSEL_SIZE);

  // One carousel per bucket the user selected, ranked within the bucket.
  const carousels: { bucketId: string; label: string; events: FeedEvent[] }[] = [];
  for (const bucket of TAXONOMY_BUCKETS) {
    if (!interest.bucketIds.has(bucket.id)) continue;
    const inBucket = candidates.filter((e) => e.bucketIds.includes(bucket.id));
    if (inBucket.length < MIN_CAROUSEL_SIZE) continue; // don't show near-empty rows
    carousels.push({
      bucketId: bucket.id,
      label: bucket.label,
      events: rankEvents(inBucket, interest, nowMs).slice(0, HOME_CAROUSEL_SIZE),
    });
  }

  const sections = [
    { key: 'upcoming', label: 'Upcoming', events: upcoming },
    ...carousels.map((car) => ({
      key: `bucket:${car.bucketId}`,
      label: car.label,
      bucketId: car.bucketId,
      events: car.events,
    })),
  ];

  await runAfterResponse(c, logImpressions(c.env.DB, userId, 'home', sections));
  return c.json({
    sections: sections.map((section) => ({
      ...section,
      events: withoutDescription(section.events),
    })),
  });
});

// GET /feed/explore: one ranked list across all buckets.
// TODO: Need to lower weight in interest and make sure it can filter
// per the different categories, organizations, and filters
feedRoutes.get('/explore', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(c.env.DB, auth.email) : null;
  const limit = Math.min(parseInt(c.req.query('limit') || '100'), MAX_CANDIDATES);

  const [candidates, interest] = await Promise.all([
    loadCandidates(c.env.DB, userId),
    loadUserInterest(c.env.DB, userId),
  ]);

  const nowMs = Date.now();
  const ranked = rankEvents(candidates, interest, nowMs).slice(0, limit);
  // The "Trending this week" carousel (LOOP-273): big campus-wide events
  // (featured, athletics, career fairs and so on), the same for everyone. The
  // rules are in lib/homeSelection.ts. It is picked from the full pool, not
  // from `ranked`, so `limit` can't cut it short. It is a separate field
  // because `events` is the personalized list the rest of Explore filters, and
  // a client that predates it ignores it and keeps its own fallback.
  const weeklyTop = selectWeeklyTop(candidates, nowMs);
  await runAfterResponse(
    c,
    logImpressions(c.env.DB, userId, 'explore', [
      { key: null, events: ranked },
      { key: 'weekly_top', events: weeklyTop },
    ]),
  );
  return c.json({ events: ranked, total: ranked.length, weeklyTop });
});

// GET /feed/bucket/:id -- single bucket, ranked.
feedRoutes.get('/bucket/:id', async (c) => {
  const bucketId = c.req.param('id');
  if (!BUCKET_ID_SET.has(bucketId)) return c.json({ error: 'UNKNOWN_BUCKET' }, 404);

  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(c.env.DB, auth.email) : null;
  const limit = Math.min(parseInt(c.req.query('limit') || '100'), MAX_CANDIDATES);

  const [candidates, interest] = await Promise.all([
    loadCandidates(c.env.DB, userId),
    loadUserInterest(c.env.DB, userId),
  ]);

  const inBucket = candidates.filter((e) => e.bucketIds.includes(bucketId));
  const ranked = rankEvents(inBucket, interest, Date.now()).slice(0, limit);

  const label = TAXONOMY_BUCKETS.find((b) => b.id === bucketId)?.label ?? bucketId;
  await runAfterResponse(
    c,
    logImpressions(c.env.DB, userId, 'bucket', [{ key: `bucket:${bucketId}`, events: ranked }]),
  );
  return c.json({ bucketId, label, events: withoutDescription(ranked), total: ranked.length });
});
