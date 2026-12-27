// Org Updates posts (LOOP-338, v2 in LOOP-372). Queries only; who may call
// them is decided in routes/orgs.worker.ts: anyone READS what their audience
// allows, admins and editors WRITE.
//
// Every write is scoped to the org as well as the post id, so an officer of
// one org can't edit another org's post by guessing its id.
//
// WHO SEES WHAT (LOOP-372). A post is visible once published_at is set, and
// then by audience: 'all' to anyone (the public Updates tab), 'going' to the
// people RSVP'd going to its event, 'officers' to the officer team. The team
// sees every published post, and its scheduled ones in a separate list.
//
// PINS. pinned_at set = pinned. pinned_until NULL = until unpinned (LOOP-338's
// pin); a time = the 48 h pin, which stops counting the moment it passes --
// no job has to clear it, the feed's condition just stops matching. A
// SCHEDULED post asking for the 48 h pin carries pinned_until with pinned_at
// still NULL; publishPost() turns that into a real pin, starting the 48 hours
// when it goes live rather than when it was written.

import {
  ORG_POST_PIN_HOURS,
  type OrgPost,
  type OrgPostAudience,
  type OrgPostType,
} from '../../../shared/orgPosts';
import type { ModerationState } from '../../../shared/moderation';
import { EVENT_NOT_HIDDEN, POST_NOT_HIDDEN } from './moderation/visibility';
import { notifyOrgPostAudience } from './orgFollowerNotifications';
import { attachPolls, deletePollRows, insertPollOptions, pollStub } from './orgPolls';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
const PIN_UNTIL_FROM_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${ORG_POST_PIN_HOURS} hours')`;

/** Pinned right now. Over org_posts alias `p`. */
export const ACTIVE_PIN = `(p.pinned_at IS NOT NULL AND (p.pinned_until IS NULL OR p.pinned_until > ${NOW}))`;

/**
 * Which linked events a post may still show as its event card. Over alias `e`,
 * as extra ON terms of the LEFT JOIN below.
 *
 * Archived (soft-deleted by the cleanup job) and cancelled (deleted by its
 * host, LOOP-277) events drop out of the JOIN, so e.title comes back NULL and
 * toPost() renders `event: null` -- the post itself still shows. Before this, a
 * post linking an event its host had deleted kept a tappable card that opened
 * onto the event page's 404, the same "deleted events still show" bug the
 * Saved list had.
 *
 * In the ON clause, not the WHERE: a WHERE would drop the whole post.
 * p.event_id is untouched, so 'going' audience checks (visibility() below) and
 * notifyPublished still use the original link.
 *
 * Published posts: the same for every viewer, the org team included. Splitting
 * by viewer would mean a second SELECT for a card whose only job is to open the
 * event page, and the team manages a cancelled event from the console's Events
 * tab, not from a post.
 *
 * Scheduled posts (published_at IS NULL) keep the card regardless. Only the
 * team ever sees them (visiblePost / listScheduledPosts), and the composer's
 * edit form rebuilds `event_id` from `post.event?.id` and sends every field on
 * save -- so a null card there would silently UNLINK the event on the next
 * edit, and the composer then quietly widens a 'going' audience to 'all'
 * because it has no event left to scope it to. Keeping the card lets the team
 * see what the post points at and decide for themselves.
 *
 * Drafts need no term: postAttachmentErrors (orgs.worker.ts) refuses to link
 * one, and an event cannot go back to draft once published.
 *
 * COALESCE because both columns are nullable in schema.sql.
 */
const LINKABLE_EVENT = `AND (p.published_at IS NULL
         OR (COALESCE(e.is_archived, 0) = 0 AND COALESCE(e.status, 'active') <> 'cancelled'
             AND ${EVENT_NOT_HIDDEN}))`;

const SELECT = `
  SELECT p.id, p.org_id, p.body, p.created_at, p.updated_at, p.type, p.title, p.image_key,
         p.audience, p.push, p.pinned_until, p.publish_at, p.published_at, p.pinned_at,
         p.poll_multi, p.poll_closes_at, p.moderation_state,
         CASE WHEN ${ACTIVE_PIN} THEN 1 ELSE 0 END AS pinned,
         p.event_id, e.title AS event_title, e.start_datetime AS event_start,
         e.image_url AS event_image_url,
         p.file_id, f.name AS file_name, f.mime AS file_mime, f.kind AS file_kind
    FROM org_posts p
    LEFT JOIN events e ON e.id = p.event_id ${LINKABLE_EVENT}
    LEFT JOIN org_files f ON f.id = p.file_id AND f.org_id = p.org_id`;

type Row = Record<string, unknown>;

export function toPost(r: Row): OrgPost {
  const id = Number(r.id);
  const orgId = Number(r.org_id);
  const pinned = Number(r.pinned) === 1;
  const published = r.published_at !== null && r.published_at !== undefined;
  return {
    id,
    org_id: orgId,
    body: String(r.body),
    pinned,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    type: (r.type as OrgPostType) ?? 'announcement',
    title: (r.title as string | null) ?? null,
    // A path on this API: the image route applies the post's audience.
    image_url: r.image_key ? `/orgs/${orgId}/posts/${id}/image` : null,
    event:
      r.event_id && r.event_title !== null && r.event_title !== undefined
        ? {
            id: Number(r.event_id),
            title: String(r.event_title),
            start_datetime: (r.event_start as string | null) || null,
            image_url: (r.event_image_url as string | null) ?? null,
          }
        : null,
    file:
      r.file_id && r.file_name
        ? {
            id: Number(r.file_id),
            name: String(r.file_name),
            mime: String(r.file_mime),
            kind: String(r.file_kind),
            download_url: `/orgs/${orgId}/files/${r.file_id}/download`,
          }
        : null,
    audience: (r.audience as OrgPostAudience) ?? 'all',
    push: Number(r.push ?? 1) === 1,
    // Only meaningful while the pin is live, or pending on a scheduled post.
    pinned_until: pinned || !published ? ((r.pinned_until as string | null) ?? null) : null,
    publish_at: (r.publish_at as string | null) ?? null,
    published_at: published ? String(r.published_at) : null,
    status: published ? 'published' : 'scheduled',
    // LOOP-385: a stub here; attachPolls adds the options and counts.
    poll:
      r.type === 'poll'
        ? pollStub(Number(r.poll_multi ?? 0) === 1, (r.poll_closes_at as string | null) ?? null)
        : null,
    // Only when moderation is holding it back, which only the team can see
    // (visibility() below), except 'limited', which readers are not told about.
    ...(r.moderation_state && r.moderation_state !== 'visible'
      ? { moderation_state: r.moderation_state as ModerationState }
      : {}),
  };
}

export type PostViewer = { team: boolean; userId: number | null };

/** toPost, minus what only the team is told: that a post is limited (LOOP-402). */
export function postFor(r: Row, viewer: PostViewer): OrgPost {
  const post = toPost(r);
  if (!viewer.team) delete post.moderation_state;
  return post;
}

/** The published posts `viewer` may read. Over alias `p`. */
function visibility(viewer: PostViewer): { sql: string; binds: unknown[] } {
  if (viewer.team) return { sql: 'p.published_at IS NOT NULL', binds: [] };
  if (viewer.userId === null) {
    return {
      sql: `p.published_at IS NOT NULL AND ${POST_NOT_HIDDEN} AND p.audience = 'all'`,
      binds: [],
    };
  }
  return {
    // A post this person reported leaves their feed at once (routes/reports).
    sql: `p.published_at IS NOT NULL AND ${POST_NOT_HIDDEN} AND NOT EXISTS (
                  SELECT 1 FROM content_reports cr
                   WHERE cr.target_type = 'post' AND cr.target_id = p.id AND cr.user_id = ?)
            AND (p.audience = 'all'
            OR (p.audience = 'going' AND EXISTS (
                  SELECT 1 FROM event_rsvps r
                   WHERE r.event_id = p.event_id AND r.user_id = ? AND r.status = 'going')))`,
    binds: [viewer.userId, viewer.userId],
  };
}

/**
 * One page of an org's feed, as `viewer` may see it (see the header).
 *
 * The first page (no `beforeId`) leads with the pinned post, then the newest
 * unpinned ones; later pages are unpinned only, so the pinned post appears
 * once however far someone scrolls. `total` counts every visible post, pinned
 * included -- it is the "Updates N" on the tab. For the team the first page
 * also carries `scheduled`: posts waiting for their publish_at, soonest first.
 */
export async function listOrgPosts(
  db: D1Database,
  orgId: number,
  opts: { limit: number; beforeId: number | null; viewer?: PostViewer },
): Promise<{
  posts: OrgPost[];
  total: number;
  nextCursor: number | null;
  scheduled?: OrgPost[];
}> {
  const viewer = opts.viewer ?? { team: false, userId: null };
  const vis = visibility(viewer);
  const pinned =
    opts.beforeId === null
      ? await db
          .prepare(
            `${SELECT} WHERE p.org_id = ? AND ${vis.sql} AND ${ACTIVE_PIN}
              ORDER BY p.pinned_at DESC LIMIT 1`,
          )
          .bind(orgId, ...vis.binds)
          .first<Row>()
      : null;

  const { results } = await db
    .prepare(
      `${SELECT}
        WHERE p.org_id = ? AND ${vis.sql} AND NOT ${ACTIVE_PIN}
          ${opts.beforeId === null ? '' : 'AND p.id < ?'}
        ORDER BY p.id DESC
        LIMIT ?`,
    )
    .bind(orgId, ...vis.binds, ...(opts.beforeId === null ? [] : [opts.beforeId]), opts.limit + 1)
    .all<Row>();
  const rows = results ?? [];
  const hasMore = rows.length > opts.limit;
  const page = rows.slice(0, opts.limit);

  const count = await db
    .prepare(`SELECT COUNT(*) AS c FROM org_posts p WHERE p.org_id = ? AND ${vis.sql}`)
    .bind(orgId, ...vis.binds)
    .first<{ c: number }>();

  const out: Awaited<ReturnType<typeof listOrgPosts>> = {
    posts: await attachPolls(
      db,
      [...(pinned ? [pinned] : []), ...page].map((r) => postFor(r, viewer)),
      viewer,
    ),
    total: Number(count?.c ?? 0),
    nextCursor: hasMore ? Number(page[page.length - 1].id) : null,
  };
  if (viewer.team && opts.beforeId === null) {
    const { results: scheduled } = await db
      .prepare(
        `${SELECT} WHERE p.org_id = ? AND p.published_at IS NULL
          ORDER BY p.publish_at ASC, p.id ASC LIMIT 50`,
      )
      .bind(orgId)
      .all<Row>();
    out.scheduled = await attachPolls(db, (scheduled ?? []).map(toPost), viewer);
  }
  return out;
}

/**
 * The console's Scheduled list (LOOP-386): posts still waiting for a FUTURE
 * publish_at, soonest first. Unlike listOrgPosts' `scheduled`, a post whose
 * time has already passed is left out -- the next 15-minute cron tick is about to
 * publish it, and offering "edit" on something that may go live mid-edit is
 * what the 409 below exists to catch, not something to invite.
 */
export async function listScheduledPosts(
  db: D1Database,
  orgId: number,
): Promise<{ posts: OrgPost[]; total: number }> {
  const where = `p.org_id = ? AND p.published_at IS NULL AND p.publish_at > ${NOW}`;
  const { results } = await db
    .prepare(`${SELECT} WHERE ${where} ORDER BY p.publish_at ASC, p.id ASC LIMIT 50`)
    .bind(orgId)
    .all<Row>();
  const count = await db
    .prepare(`SELECT COUNT(*) AS c FROM org_posts p WHERE ${where}`)
    .bind(orgId)
    .first<{ c: number }>();
  // The team's list, so the team's view of any poll on it.
  const posts = await attachPolls(db, (results ?? []).map(toPost), { team: true, userId: null });
  return { posts, total: Number(count?.c ?? 0) };
}

/** One post if `viewer` may see it; null otherwise (scheduled ones are team-only). */
export async function visiblePost(
  db: D1Database,
  orgId: number,
  postId: number,
  viewer: PostViewer,
): Promise<Row | null> {
  const vis = visibility(viewer);
  const scheduledOk = viewer.team ? ' OR p.published_at IS NULL' : '';
  return db
    .prepare(`${SELECT} WHERE p.id = ? AND p.org_id = ? AND (${vis.sql}${scheduledOk})`)
    .bind(postId, orgId, ...vis.binds)
    .first<Row>();
}

export async function getOrgPostRow(
  db: D1Database,
  orgId: number,
  postId: number,
): Promise<Row | null> {
  return db.prepare(`${SELECT} WHERE p.id = ? AND p.org_id = ?`).bind(postId, orgId).first<Row>();
}

// Clears the org's current pin. Run before setting a new one: one pin per org.
// Leaves a scheduled post's pending 48 h pin (pinned_at NULL) alone.
function unpinAll(db: D1Database, orgId: number, exceptId = -1): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE org_posts SET pinned_at = NULL, pinned_until = NULL
        WHERE org_id = ? AND pinned_at IS NOT NULL AND id <> ?`,
    )
    .bind(orgId, exceptId);
}

export type CreatePostInput = {
  body: string;
  pinned: boolean;
  pin48h: boolean;
  type: OrgPostType;
  title: string | null;
  imageKey: string | null;
  eventId: number | null;
  fileId: number | null;
  audience: OrgPostAudience;
  push: boolean;
  /** ISO; null = publish now. */
  publishAt: string | null;
  /** LOOP-385: required when type is 'poll', ignored otherwise. */
  poll?: { options: string[]; multi: boolean; closesAt: string | null } | null;
  /** LOOP-402. Omitted = 'visible'. */
  moderationState?: ModerationState;
};

/**
 * Insert a post, live now unless publishAt is set. Does NOT notify: the
 * route calls notifyPublished for an immediate post, and the cron's
 * publishPost does it for a scheduled one.
 */
export async function createOrgPost(
  db: D1Database,
  orgId: number,
  authorUserId: number,
  input: CreatePostInput,
): Promise<OrgPost | null> {
  const live = input.publishAt === null;
  const pin = input.pinned || input.pin48h;
  const poll = input.type === 'poll' ? (input.poll ?? null) : null;
  if (live && pin) await unpinAll(db, orgId).run();

  const pinnedAt = live && pin ? NOW : 'NULL';
  // A scheduled 48 h pin is a marker until publish (see the header).
  const pinnedUntil = input.pin48h ? (live ? PIN_UNTIL_FROM_NOW : '?') : 'NULL';
  const res = await db
    .prepare(
      `INSERT INTO org_posts
         (org_id, author_user_id, body, pinned_at, pinned_until, type, title, image_key,
          event_id, file_id, audience, push, publish_at, poll_multi, poll_closes_at,
          moderation_state, published_at)
       VALUES (?, ?, ?, ${pinnedAt}, ${pinnedUntil}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ${live ? NOW : 'NULL'})`,
    )
    .bind(
      orgId,
      authorUserId,
      input.body,
      ...(input.pin48h && !live ? [input.publishAt] : []),
      input.type,
      input.title,
      input.imageKey,
      input.eventId,
      input.fileId,
      input.audience,
      input.push ? 1 : 0,
      input.publishAt,
      poll?.multi ? 1 : 0,
      poll?.closesAt ?? null,
      input.moderationState ?? 'visible',
    )
    .run();
  const postId = Number(res.meta.last_row_id);
  // After the post row, which the options point at. A live poll is readable
  // for the instant between the two writes with no options; the window is a
  // single round trip and the card just draws no bars, so it isn't worth
  // making the whole create one batch (last_row_id is needed first).
  if (poll) await db.batch(insertPollOptions(db, postId, poll.options));
  const row = await getOrgPostRow(db, orgId, postId);
  return row ? toPost(row) : null;
}

export type UpdatePostInput = {
  body?: string;
  title?: string | null;
  type?: OrgPostType;
  pinned?: boolean;
  pin48h?: boolean;
  // Scheduled posts only (the route enforces it).
  audience?: OrgPostAudience;
  push?: boolean;
  eventId?: number | null;
  fileId?: number | null;
  publishAt?: string | null;
  /** Scheduled edits only (LOOP-386): a replaced photo's key, or null to drop it. */
  imageKey?: string | null;
  // Scheduled edits only (LOOP-385). pollOptions replaces the option rows
  // wholesale; [] removes them (the post stopped being a poll).
  pollOptions?: string[];
  pollMulti?: boolean;
  pollClosesAt?: string | null;
};

/** Null when the org has no such post. */
export async function updateOrgPost(
  db: D1Database,
  orgId: number,
  postId: number,
  input: UpdatePostInput,
): Promise<OrgPost | null> {
  const out = await writePostUpdate(db, orgId, postId, input, false);
  return out === 'published' ? null : out;
}

/**
 * The Scheduled list's edit (LOOP-386): updateOrgPost, but only while the
 * post is unpublished. The UPDATE itself carries `published_at IS NULL`, so a
 * cron tick that publishes the post between the route's read and this write
 * makes the edit miss (and the route answer 409) instead of rewriting a post
 * its audience has already been told about.
 */
export async function updateScheduledPost(
  db: D1Database,
  orgId: number,
  postId: number,
  input: UpdatePostInput,
): Promise<OrgPost | 'published' | null> {
  return writePostUpdate(db, orgId, postId, input, true);
}

async function writePostUpdate(
  db: D1Database,
  orgId: number,
  postId: number,
  input: UpdatePostInput,
  onlyUnpublished: boolean,
): Promise<OrgPost | 'published' | null> {
  const existing = await db
    .prepare('SELECT published_at, publish_at FROM org_posts WHERE id = ? AND org_id = ?')
    .bind(postId, orgId)
    .first<{ published_at: string | null; publish_at: string | null }>();
  if (!existing) return null;
  const published = existing.published_at !== null;
  if (onlyUnpublished && published) return 'published';

  const sets: string[] = [];
  const binds: unknown[] = [];
  let edited = false;
  const set = (col: string, v: unknown, isEdit = false) => {
    sets.push(`${col} = ?`);
    binds.push(v);
    if (isEdit) edited = true;
  };
  if (input.body !== undefined) set('body', input.body, true);
  if (input.title !== undefined) set('title', input.title, true);
  if (input.type !== undefined) set('type', input.type, true);
  if (input.audience !== undefined) set('audience', input.audience);
  if (input.push !== undefined) set('push', input.push ? 1 : 0);
  if (input.eventId !== undefined) set('event_id', input.eventId);
  if (input.fileId !== undefined) set('file_id', input.fileId);
  if (input.publishAt !== undefined) set('publish_at', input.publishAt);
  if (input.imageKey !== undefined) set('image_key', input.imageKey, true);
  if (input.pollMulti !== undefined) set('poll_multi', input.pollMulti ? 1 : 0, true);
  if (input.pollClosesAt !== undefined) set('poll_closes_at', input.pollClosesAt, true);
  // An edit to the content is what updated_at means; pinning isn't an edit.
  if (edited) sets.push(`updated_at = ${NOW}`);

  if (input.pinned === false || input.pin48h === false) {
    sets.push('pinned_at = NULL', 'pinned_until = NULL');
  } else if (input.pinned === true) {
    await unpinAll(db, orgId, postId).run();
    sets.push(`pinned_at = ${NOW}`, 'pinned_until = NULL');
  } else if (input.pin48h === true) {
    if (published) {
      await unpinAll(db, orgId, postId).run();
      sets.push(`pinned_at = ${NOW}`, `pinned_until = ${PIN_UNTIL_FROM_NOW}`);
    } else {
      // Pending marker; publishPost restarts the 48 hours at go-live.
      set('pinned_until', input.publishAt ?? existing.publish_at ?? new Date().toISOString());
    }
  }

  if (sets.length > 0) {
    const guard = onlyUnpublished ? ' AND published_at IS NULL' : '';
    const res = await db
      .prepare(`UPDATE org_posts SET ${sets.join(', ')} WHERE id = ? AND org_id = ?${guard}`)
      .bind(...binds, postId, orgId)
      .run();
    // The row existed a moment ago, so no change means the guard missed.
    if (onlyUnpublished && (res.meta?.changes ?? 0) === 0) return 'published';
  }
  // Only ever on an unpublished post (the routes refuse it otherwise), so
  // there are no votes to lose; deletePollRows clears any test leftovers.
  if (input.pollOptions !== undefined) {
    await db.batch([
      ...deletePollRows(db, postId),
      ...insertPollOptions(db, postId, input.pollOptions),
    ]);
  }
  const row = await getOrgPostRow(db, orgId, postId);
  return row ? toPost(row) : null;
}

/** Deletes the post; returns its image key (for R2 cleanup), or false if absent. */
export async function deleteOrgPost(
  db: D1Database,
  orgId: number,
  postId: number,
): Promise<{ imageKey: string | null } | false> {
  const row = await db
    .prepare('SELECT image_key FROM org_posts WHERE id = ? AND org_id = ?')
    .bind(postId, orgId)
    .first<{ image_key: string | null }>();
  if (!row) return false;
  await db.batch([
    ...deletePollRows(db, postId),
    db.prepare('DELETE FROM org_posts WHERE id = ? AND org_id = ?').bind(postId, orgId),
  ]);
  return { imageKey: row.image_key };
}

/**
 * Cancel a scheduled post (LOOP-386). Like deleteOrgPost, but the DELETE only
 * matches an unpublished row, for the same race updateScheduledPost guards:
 * a post the cron has just sent is not "cancelled" behind its readers' backs.
 * 'published' when it is already out, false when the org has no such post.
 */
export async function deleteScheduledPost(
  db: D1Database,
  orgId: number,
  postId: number,
): Promise<{ imageKey: string | null } | 'published' | false> {
  const row = await db
    .prepare('SELECT image_key, published_at FROM org_posts WHERE id = ? AND org_id = ?')
    .bind(postId, orgId)
    .first<{ image_key: string | null; published_at: string | null }>();
  if (!row) return false;
  if (row.published_at !== null) return 'published';
  const res = await db
    .prepare('DELETE FROM org_posts WHERE id = ? AND org_id = ? AND published_at IS NULL')
    .bind(postId, orgId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return 'published';
  // Unpublished, so no votes; the options go with it.
  await db.batch(deletePollRows(db, postId));
  return { imageKey: row.image_key };
}

/**
 * Put a scheduled post live: claim it (published_at set only if still NULL,
 * so the cron and a "publish now" edit racing each other announce it once),
 * turn a pending 48 h pin into a real one, and notify its audience if push is
 * on. Returns whether this call published it.
 */
export async function publishPost(db: D1Database, orgId: number, postId: number): Promise<boolean> {
  const claim = await db
    .prepare(
      `UPDATE org_posts SET published_at = ${NOW}
        WHERE id = ? AND org_id = ? AND published_at IS NULL`,
    )
    .bind(postId, orgId)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) return false;

  const row = await db
    .prepare('SELECT author_user_id, pinned_until, pinned_at FROM org_posts WHERE id = ?')
    .bind(postId)
    .first<{
      author_user_id: number | null;
      pinned_until: string | null;
      pinned_at: string | null;
    }>();
  if (row?.pinned_until && !row.pinned_at) {
    await db.batch([
      unpinAll(db, orgId, postId),
      db
        .prepare(
          `UPDATE org_posts SET pinned_at = ${NOW}, pinned_until = ${PIN_UNTIL_FROM_NOW}
            WHERE id = ?`,
        )
        .bind(postId),
    ]);
  }
  await notifyPublished(db, orgId, postId, row?.author_user_id ?? -1);
  return true;
}

/**
 * Notify a just-published post's audience, if push is on. Never throws: the
 * post is already live, and a failed fan-out must not make an officer post it
 * again (or the cron retry and double-notify the ones who did hear). -1 as
 * the author matches nobody, so a post whose author left notifies everyone.
 */
export async function notifyPublished(
  db: D1Database,
  orgId: number,
  postId: number,
  authorUserId: number,
): Promise<number> {
  try {
    const row = await getOrgPostRow(db, orgId, postId);
    if (!row || Number(row.push) !== 1) return 0;
    // Held back by moderation: release() in lib/moderation/state.ts calls this
    // again if it is let out (LOOP-402).
    if (row.moderation_state !== 'visible') return 0;
    // This is the post's one announcement, however it got here, so a later
    // release() must not send another.
    await db
      .prepare(
        `UPDATE moderation_checks SET announced_at = datetime('now')
          WHERE content_type = 'org_post' AND content_id = ? AND announced_at IS NULL`,
      )
      .bind(postId)
      .run();
    return await notifyOrgPostAudience(
      db,
      {
        org_id: orgId,
        body: String(row.body),
        title: (row.title as string | null) ?? null,
        audience: (row.audience as OrgPostAudience) ?? 'all',
        event_id: row.event_id === null ? null : Number(row.event_id),
      },
      authorUserId,
    );
  } catch (err) {
    console.error(`[orgs] post notifications failed for post ${postId}:`, err);
    return 0;
  }
}

/**
 * The every-15-minutes cron: publish each scheduled post whose time has come.
 * Bounded per tick; anything past the cap goes out on the next tick, 15
 * minutes late, which beats a tick that runs out of time half way through.
 * publish_at is stored as ISO with a Z, so comparing strings is comparing
 * times.
 */
export async function publishDuePosts(db: D1Database): Promise<{ published: number }> {
  const { results } = await db
    .prepare(
      `SELECT id, org_id FROM org_posts
        WHERE published_at IS NULL AND publish_at IS NOT NULL AND publish_at <= ${NOW}
          -- A deleted org's queue waits. If it is restored, they go out then.
          AND org_id NOT IN (SELECT id FROM organizations WHERE deleted_at IS NOT NULL)
        ORDER BY publish_at ASC LIMIT 100`,
    )
    .all<{ id: number; org_id: number }>();
  let published = 0;
  for (const r of results ?? []) {
    if (await publishPost(db, Number(r.org_id), Number(r.id))) published += 1;
  }
  return { published };
}
