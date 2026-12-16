// "Needs attention" and "Recent updates" (LOOP-381). Frames: Console Overview
// 10463:40135, My Orgs manage mode 10463:39093. Routes in
// routes/orgOverview.worker.ts: GET /orgs/:orgId/overview (one org) and
// GET /orgs/mine/attention (every org the caller is an officer of).
//
// Both are built from the same per-org reads below, run once over a list of
// org ids, so the console's rows and My Orgs' rows can never disagree about
// what needs doing.
//
// WHAT COUNTS AS NEEDING ATTENTION, and why each rule is shaped as it is:
//   join_requests      pending org_join_requests. ADMINS ONLY: only admins
//                      can approve (LOOP-336), and a row an editor can't act
//                      on is noise.
//   point_requests     pending org_point_requests. The whole team reviews
//                      them (LOOP-373).
//   feedback_not_sent  events that ended in the last FEEDBACK_WINDOW_DAYS,
//                      had at least one check-in, and have no feedback form
//                      that is sent or will be: no saved form, or a saved
//                      manual one (auto_send = 0) still unsent. A saved auto
//                      form is on its way (the cron sends it), so it isn't a
//                      to-do. No check-ins means no one to ask (the send
//                      route refuses with NO_ATTENDEES), so not a to-do either.
//   insights_ready     the org's most recent event that ended in the last
//                      INSIGHTS_WINDOW_DAYS with check-ins: "see how it went".
//
// REMINDERS (My Orgs manage mode's "Check-in opens at 5:30 PM" and "... is
// still a draft" rows, 10463:39093). Kept OUT of the four attention kinds on
// purpose: they are not "someone is waiting on you", so they don't count
// toward the Manage · N switch or the console Overview's Needs attention.
//   checkin_soon  live events whose check-in window (lib/checkinToken.ts,
//                 explicit columns or the 30-min-before default) is open now
//                 or opens within CHECKIN_SOON_HOURS. Every org event has a
//                 window, so "with check-in" is the window itself.
//   drafts        status = 'draft' events, the org's count and the most
//                 recently edited one. Posts have no draft state (a post is
//                 published or scheduled), so an event is the only draft.
//
// TIMES. Event datetimes are ISO with a Z (lib/eventDatetime.ts), so string
// comparison against strftime(...'Z') bounds is time comparison.

import { checkinWindow } from './checkinToken';
import { SQL_NOW_ISO } from './eventDatetime';
import { NOT_DRAFT_CONDITION } from './eventVisibility';

export const FEEDBACK_WINDOW_DAYS = 14;
export const INSIGHTS_WINDOW_DAYS = 7;
export const RECENT_UPDATES_DAYS = 14;
/** How far ahead a check-in opening counts as "soon" for My Orgs. */
export const CHECKIN_SOON_HOURS = 12;
export const RECENT_UPDATES_LIMIT = 20;
/** D1's 100-bound-parameter cap; an officer of more orgs than this is not a real case. */
export const MAX_ORGS = 90;

const ago = (days: number) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${days} days')`;
const ahead = (hours: number) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${hours} hours')`;
const ENDED_AT = `COALESCE(NULLIF(e.end_datetime, ''), NULLIF(e.start_datetime, ''))`;
const LIVE_EVENT = `${NOT_DRAFT_CONDITION} AND COALESCE(e.status, 'active') <> 'cancelled'
                    AND e.is_archived = 0`;

export type AttentionKind =
  'join_requests' | 'point_requests' | 'feedback_not_sent' | 'insights_ready';

export type EventRef = { id: number; title: string; start_datetime: string | null };

export type OrgAttention = {
  join_requests: { pending: number; oldest_at: string | null } | null; // null = not admin
  point_requests: { pending: number; oldest_at: string | null };
  feedback_not_sent: { count: number; events: (EventRef & { ended_at: string })[] };
  insights_ready:
    | (EventRef & {
        ended_at: string;
        checkin_count: number;
        rsvp_count: number;
        going_checked_in: number;
      })
    | null;
  next_event:
    | (EventRef & {
        end_datetime: string | null;
        location_short: string | null;
        image_url: string | null;
        rsvp_count: number;
        maybe_count: number;
        capacity: number | null;
      })
    | null;
  checkin_soon: (EventRef & {
    opens_at: string;
    closes_at: string;
    is_open: boolean;
    paused: boolean;
  })[];
  drafts: { count: number; latest: (EventRef & { updated_at: string | null }) | null };
};

const placeholders = (n: number) => Array(n).fill('?').join(', ');

/**
 * Attention state for each org id. `adminOrgIds` are those where the caller
 * is an admin (join requests are reported for those only).
 */
export async function orgAttention(
  db: D1Database,
  orgIds: number[],
  adminOrgIds: Set<number>,
): Promise<Map<number, OrgAttention>> {
  const ids = orgIds.slice(0, MAX_ORGS);
  const out = new Map<number, OrgAttention>();
  for (const id of ids) {
    out.set(id, {
      join_requests: adminOrgIds.has(id) ? { pending: 0, oldest_at: null } : null,
      point_requests: { pending: 0, oldest_at: null },
      feedback_not_sent: { count: 0, events: [] },
      insights_ready: null,
      next_event: null,
      checkin_soon: [],
      drafts: { count: 0, latest: null },
    });
  }
  if (ids.length === 0) return out;
  const inList = placeholders(ids.length);

  const [joins, points, feedback, insights, upcoming, checkins, drafts] = await Promise.all([
    db
      .prepare(
        `SELECT org_id, COUNT(*) AS n, MIN(created_at) AS oldest FROM org_join_requests
          WHERE status = 'pending' AND org_id IN (${inList}) GROUP BY org_id`,
      )
      .bind(...ids)
      .all<{ org_id: number; n: number; oldest: string }>(),
    db
      .prepare(
        `SELECT org_id, COUNT(*) AS n, MIN(created_at) AS oldest FROM org_point_requests
          WHERE status = 'pending' AND org_id IN (${inList}) GROUP BY org_id`,
      )
      .bind(...ids)
      .all<{ org_id: number; n: number; oldest: string }>(),
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.host_organization_id AS org_id,
                ${ENDED_AT} AS ended_at
           FROM events e
           LEFT JOIN event_feedback_forms f ON f.event_id = e.id
          WHERE e.host_organization_id IN (${inList}) AND ${LIVE_EVENT}
            AND ${ENDED_AT} < ${SQL_NOW_ISO} AND ${ENDED_AT} >= ${ago(FEEDBACK_WINDOW_DAYS)}
            AND EXISTS (SELECT 1 FROM event_attendance a WHERE a.event_id = e.id)
            AND (f.event_id IS NULL OR (f.sent_at IS NULL AND f.auto_send = 0))
          ORDER BY ended_at DESC, e.id DESC
          LIMIT 200`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.host_organization_id AS org_id,
                ${ENDED_AT} AS ended_at, e.rsvp_count,
                (SELECT COUNT(*) FROM event_attendance a WHERE a.event_id = e.id) AS checkin_count,
                (SELECT COUNT(*) FROM event_attendance a
                   JOIN event_rsvps r
                     ON r.event_id = a.event_id AND r.user_id = a.user_id AND r.status = 'going'
                  WHERE a.event_id = e.id) AS going_checked_in
           FROM events e
          WHERE e.host_organization_id IN (${inList}) AND ${LIVE_EVENT}
            AND ${ENDED_AT} < ${SQL_NOW_ISO} AND ${ENDED_AT} >= ${ago(INSIGHTS_WINDOW_DAYS)}
            AND EXISTS (SELECT 1 FROM event_attendance a WHERE a.event_id = e.id)
          ORDER BY ended_at DESC, e.id DESC
          LIMIT 200`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.end_datetime, e.location_short, e.image_url,
                e.rsvp_count, e.maybe_count, e.capacity, e.host_organization_id AS org_id
           FROM events e
          WHERE e.host_organization_id IN (${inList}) AND ${LIVE_EVENT}
            AND e.start_datetime <> ''
            AND COALESCE(NULLIF(e.end_datetime, ''), e.start_datetime) >= ${SQL_NOW_ISO}
          ORDER BY e.start_datetime ASC, e.id ASC
          LIMIT 300`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
    // A liberal SQL cut (started in the last 2 days, or opening within the
    // horizon by default or by an explicit opens_at); checkinWindow() below
    // makes the exact call, so the window rule lives in one place.
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.end_datetime, e.host_organization_id AS org_id,
                e.checkin_opens_at, e.checkin_closes_at, e.checkin_paused_at
           FROM events e
          WHERE e.host_organization_id IN (${inList}) AND ${LIVE_EVENT}
            AND e.start_datetime <> '' AND e.start_datetime >= ${ago(2)}
            AND (e.start_datetime <= ${ahead(CHECKIN_SOON_HOURS + 1)}
                 OR e.checkin_opens_at <= ${ahead(CHECKIN_SOON_HOURS)})
          ORDER BY e.start_datetime ASC, e.id ASC
          LIMIT 300`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
    // LIVE_EVENT excludes drafts, so this spells out its own conditions.
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.updated_at, e.host_organization_id AS org_id
           FROM events e
          WHERE e.host_organization_id IN (${inList}) AND e.status = 'draft'
            AND e.is_archived = 0
          ORDER BY e.updated_at DESC, e.id DESC
          LIMIT 500`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
  ]);

  for (const r of joins.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (a?.join_requests) a.join_requests = { pending: Number(r.n), oldest_at: r.oldest };
  }
  for (const r of points.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (a) a.point_requests = { pending: Number(r.n), oldest_at: r.oldest };
  }
  const ref = (r: Record<string, unknown>): EventRef => ({
    id: Number(r.id),
    title: String(r.title ?? ''),
    start_datetime: (r.start_datetime as string | null) || null,
  });
  for (const r of feedback.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (!a) continue;
    a.feedback_not_sent.count += 1;
    if (a.feedback_not_sent.events.length < 5) {
      a.feedback_not_sent.events.push({ ...ref(r), ended_at: String(r.ended_at) });
    }
  }
  for (const r of insights.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (!a || a.insights_ready) continue;
    a.insights_ready = {
      ...ref(r),
      ended_at: String(r.ended_at),
      checkin_count: Number(r.checkin_count ?? 0),
      rsvp_count: Number(r.rsvp_count ?? 0),
      going_checked_in: Number(r.going_checked_in ?? 0),
    };
  }
  for (const r of upcoming.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (!a || a.next_event) continue;
    a.next_event = {
      ...ref(r),
      end_datetime: (r.end_datetime as string | null) || null,
      location_short: (r.location_short as string | null) ?? null,
      image_url: (r.image_url as string | null) ?? null,
      rsvp_count: Number(r.rsvp_count ?? 0),
      maybe_count: Number(r.maybe_count ?? 0),
      capacity: r.capacity === null || r.capacity === undefined ? null : Number(r.capacity),
    };
  }
  const nowMs = Date.now();
  const horizonMs = nowMs + CHECKIN_SOON_HOURS * 60 * 60 * 1000;
  for (const r of checkins.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (!a) continue;
    const w = checkinWindow(
      {
        start_datetime: (r.start_datetime as string | null) || null,
        end_datetime: (r.end_datetime as string | null) || null,
        checkin_opens_at: (r.checkin_opens_at as string | null) || null,
        checkin_closes_at: (r.checkin_closes_at as string | null) || null,
        checkin_paused_at: (r.checkin_paused_at as string | null) || null,
      },
      nowMs,
    );
    if (!w.opens_at || !w.closes_at) continue;
    if (Date.parse(w.closes_at) <= nowMs || Date.parse(w.opens_at) > horizonMs) continue;
    a.checkin_soon.push({
      ...ref(r),
      opens_at: w.opens_at,
      closes_at: w.closes_at,
      is_open: w.is_open,
      paused: w.paused,
    });
  }
  for (const r of drafts.results ?? []) {
    const a = out.get(Number(r.org_id));
    if (!a) continue;
    a.drafts.count += 1;
    if (!a.drafts.latest) {
      a.drafts.latest = { ...ref(r), updated_at: (r.updated_at as string | null) ?? null };
    }
  }
  return out;
}

export type AttentionRow = {
  kind: AttentionKind;
  org_id: number;
  count: number;
  /** For join / point requests: the oldest pending one, to say "waiting 3 days". */
  oldest_at: string | null;
  /** For feedback_not_sent (the most recent) and insights_ready. */
  event: EventRef | null;
};

/**
 * The Needs attention rows for one org, in the order the frame lists them:
 * people waiting on a decision first (oldest request leads), then feedback,
 * then insights. Rows with nothing to do are left out.
 */
export function attentionRows(orgId: number, a: OrgAttention): AttentionRow[] {
  const rows: AttentionRow[] = [];
  if (a.join_requests && a.join_requests.pending > 0) {
    rows.push({
      kind: 'join_requests',
      org_id: orgId,
      count: a.join_requests.pending,
      oldest_at: a.join_requests.oldest_at,
      event: null,
    });
  }
  if (a.point_requests.pending > 0) {
    rows.push({
      kind: 'point_requests',
      org_id: orgId,
      count: a.point_requests.pending,
      oldest_at: a.point_requests.oldest_at,
      event: null,
    });
  }
  if (a.feedback_not_sent.count > 0) {
    const e = a.feedback_not_sent.events[0];
    rows.push({
      kind: 'feedback_not_sent',
      org_id: orgId,
      count: a.feedback_not_sent.count,
      oldest_at: null,
      event: { id: e.id, title: e.title, start_datetime: e.start_datetime },
    });
  }
  if (a.insights_ready) {
    const e = a.insights_ready;
    rows.push({
      kind: 'insights_ready',
      org_id: orgId,
      count: 1,
      oldest_at: null,
      event: { id: e.id, title: e.title, start_datetime: e.start_datetime },
    });
  }
  return rows;
}

export type RecentUpdate =
  | {
      kind: 'join';
      org_id: number;
      at: string;
      user: { id: number; first_name: string; last_name: string };
    }
  | {
      kind: 'feedback_score';
      org_id: number;
      at: string;
      event: EventRef;
      average_rating: number;
      response_count: number;
    }
  | { kind: 'rsvp_milestone'; org_id: number; at: string; event: EventRef; milestone: number };

/**
 * Recent updates across `orgIds`, newest first, last RECENT_UPDATES_DAYS:
 *   join            someone joined as a regular member (officers' own
 *                   'officer' rows are bookkeeping, not news)
 *   feedback_score  a sent feedback form with at least one rated response:
 *                   the average so far
 *   rsvp_milestone  an event crossed an RSVP milestone (the same 10 / 25 /
 *                   50 / 100 the officers' notifications use, LOOP-345)
 */
export async function recentUpdates(db: D1Database, orgIds: number[]): Promise<RecentUpdate[]> {
  const ids = orgIds.slice(0, MAX_ORGS);
  if (ids.length === 0) return [];
  const inList = placeholders(ids.length);
  const since = ago(RECENT_UPDATES_DAYS);

  const [joins, scores, milestones] = await Promise.all([
    db
      .prepare(
        `SELECT m.org_id, m.joined_at, u.id, u.first_name, u.last_name
           FROM org_memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id IN (${inList}) AND m.status = 'active' AND m.source <> 'officer'
            AND m.joined_at >= ${since}
          ORDER BY m.joined_at DESC LIMIT ${RECENT_UPDATES_LIMIT}`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.host_organization_id AS org_id, f.sent_at,
                AVG(r.rating) AS avg_rating, COUNT(r.rating) AS n
           FROM event_feedback_forms f
           JOIN events e ON e.id = f.event_id
           JOIN event_feedback_responses r ON r.event_id = f.event_id
          WHERE e.host_organization_id IN (${inList}) AND f.sent_at IS NOT NULL
            AND f.sent_at >= ${since} AND r.rating IS NOT NULL
          GROUP BY e.id
          ORDER BY f.sent_at DESC LIMIT ${RECENT_UPDATES_LIMIT}`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT e.id, e.title, e.start_datetime, e.host_organization_id AS org_id,
                e.headcount_milestone_notified AS milestone, e.headcount_notified_at AS at
           FROM events e
          WHERE e.host_organization_id IN (${inList}) AND ${LIVE_EVENT}
            AND e.headcount_milestone_notified > 0 AND e.headcount_notified_at >= ${since}
          ORDER BY e.headcount_notified_at DESC LIMIT ${RECENT_UPDATES_LIMIT}`,
      )
      .bind(...ids)
      .all<Record<string, unknown>>(),
  ]);

  const ref = (r: Record<string, unknown>): EventRef => ({
    id: Number(r.id),
    title: String(r.title ?? ''),
    start_datetime: (r.start_datetime as string | null) || null,
  });
  const updates: RecentUpdate[] = [
    ...(joins.results ?? []).map((r) => ({
      kind: 'join' as const,
      org_id: Number(r.org_id),
      at: String(r.joined_at),
      user: {
        id: Number(r.id),
        first_name: String(r.first_name ?? ''),
        last_name: String(r.last_name ?? ''),
      },
    })),
    ...(scores.results ?? []).map((r) => ({
      kind: 'feedback_score' as const,
      org_id: Number(r.org_id),
      at: String(r.sent_at),
      event: ref(r),
      average_rating: Number(Number(r.avg_rating).toFixed(1)),
      response_count: Number(r.n),
    })),
    ...(milestones.results ?? []).map((r) => ({
      kind: 'rsvp_milestone' as const,
      org_id: Number(r.org_id),
      at: String(r.at),
      event: ref(r),
      milestone: Number(r.milestone),
    })),
  ];
  return updates
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, RECENT_UPDATES_LIMIT);
}
