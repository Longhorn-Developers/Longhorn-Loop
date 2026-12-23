// Console Overview and My Orgs "Needs your attention" (LOOP-381, backend
// half). Frames: Console Overview 10463:35448 / 10463:40135, My Orgs manage
// mode 10463:39093.
//
//   GET /orgs/:orgId/overview   the org team: one org's state
//   GET /orgs/mine/attention    any signed-in user: every org they officer
//
// Both read lib/orgAttention.ts, which documents what each row means.
// Mounted at /orgs beside orgRoutes (worker.ts). /mine/attention has two
// static segments, and orgRoutes has no GET /:orgId/attention, so the order
// of mounting doesn't matter for it.

import { Hono } from 'hono';
import {
  attentionRows,
  orgAttention,
  recentUpdates,
  type AttentionKind,
  type AttentionRow,
  type OrgAttention,
} from '../lib/orgAttention';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';
import { resolveMembership } from './orgs.worker';

export const orgOverviewRoutes = new Hono<{ Bindings: Env }>();

// GET /orgs/mine/attention
//
// { counts: {join_requests, point_requests, feedback_not_sent, insights_ready,
//            total},
//   attention: [{kind, org:{id,name,profile_picture}, count, oldest_at, event}],
//   recent_updates: [{kind:'join'|'feedback_score'|'rsvp_milestone', org, at, ...}],
//   organizations: [{id, name, profile_picture, role, next_event}],
//   reminders: [{kind:'checkin_opens', org, event, opens_at, closes_at, is_open, paused}
//             | {kind:'draft', org, count, event}] }
//
// reminders are lib/orgAttention.ts's REMINDERS: not counted in `counts` (they
// aren't anyone waiting on a decision), check-ins first, soonest opening first,
// then one draft row per org with any.
//
// counts are ROWS' counts summed (3 join requests in one org and 2 in another
// is join_requests: 5); insights_ready counts orgs with an event ready. A
// caller who officers nothing gets zeros and empty lists, not a 403: the My
// Orgs screen asks before it knows whether to show Manage mode.
orgOverviewRoutes.get('/mine/attention', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);
  const db = c.env.DB;

  const { results } = await db
    .prepare(
      `SELECT o.id, o.name, o.profile_picture, m.role
         FROM org_members m JOIN organizations o ON o.id = m.org_id
        WHERE m.user_id = ? AND o.deleted_at IS NULL
        ORDER BY o.name COLLATE NOCASE ASC, o.id ASC`,
    )
    .bind(userId)
    .all<{ id: number; name: string; profile_picture: string | null; role: string }>();
  const orgs = (results ?? []).map((o) => ({ ...o, id: Number(o.id) }));
  const ids = orgs.map((o) => o.id);
  const admin = new Set(orgs.filter((o) => o.role === 'admin').map((o) => o.id));
  const byId = new Map(orgs.map((o) => [o.id, o]));
  const orgRef = (id: number) => {
    const o = byId.get(id)!;
    return { id: o.id, name: o.name, profile_picture: o.profile_picture };
  };

  const [state, updates] = await Promise.all([
    orgAttention(db, ids, admin),
    recentUpdates(db, ids),
  ]);

  const rows: AttentionRow[] = [];
  for (const id of ids) {
    const a = state.get(id);
    if (a) rows.push(...attentionRows(id, a));
  }
  // Across orgs: requests first, the longest-waiting leading, then the rest
  // in kind order -- the person who asked a week ago before tonight's recap.
  const kindOrder: AttentionKind[] = [
    'join_requests',
    'point_requests',
    'feedback_not_sent',
    'insights_ready',
  ];
  rows.sort(
    (a, b) =>
      kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) ||
      String(a.oldest_at ?? '').localeCompare(String(b.oldest_at ?? '')) ||
      a.org_id - b.org_id,
  );

  const counts = { join_requests: 0, point_requests: 0, feedback_not_sent: 0, insights_ready: 0 };
  for (const r of rows) counts[r.kind] += r.count;

  return c.json({
    counts: { ...counts, total: rows.length },
    attention: rows.map(({ org_id, ...r }) => ({ ...r, org: orgRef(org_id) })),
    recent_updates: updates.map(({ org_id, ...u }) => ({ ...u, org: orgRef(org_id) })),
    organizations: orgs.map((o) => ({
      ...orgRef(o.id),
      role: o.role,
      next_event: state.get(o.id)?.next_event ?? null,
    })),
    reminders: mineReminders(ids, state).map(({ org_id, ...r }) => ({ ...r, org: orgRef(org_id) })),
  });
});

type Reminder =
  | {
      kind: 'checkin_opens';
      org_id: number;
      event: { id: number; title: string; start_datetime: string | null };
      opens_at: string;
      closes_at: string;
      is_open: boolean;
      paused: boolean;
    }
  | {
      kind: 'draft';
      org_id: number;
      count: number;
      event: { id: number; title: string; start_datetime: string | null };
    };

/** The reminders for /mine/attention, in display order (see the route comment). */
function mineReminders(ids: number[], state: Map<number, OrgAttention>): Reminder[] {
  const checkins: Reminder[] = [];
  const drafts: Reminder[] = [];
  for (const id of ids) {
    const a = state.get(id);
    if (!a) continue;
    for (const e of a.checkin_soon) {
      checkins.push({
        kind: 'checkin_opens',
        org_id: id,
        event: { id: e.id, title: e.title, start_datetime: e.start_datetime },
        opens_at: e.opens_at,
        closes_at: e.closes_at,
        is_open: e.is_open,
        paused: e.paused,
      });
    }
    if (a.drafts.latest) {
      const e = a.drafts.latest;
      drafts.push({
        kind: 'draft',
        org_id: id,
        count: a.drafts.count,
        event: { id: e.id, title: e.title, start_datetime: e.start_datetime },
      });
    }
  }
  const opens = (r: Reminder) => (r.kind === 'checkin_opens' ? r.opens_at : '');
  checkins.sort((a, b) => opens(a).localeCompare(opens(b)) || a.event.id - b.event.id);
  return [...checkins, ...drafts];
}

// GET /orgs/:orgId/overview -- the console's Overview tab.
//
// { org_id, role,
//   next_event | null,
//   join_requests: {pending, oldest_at} | null   (null for editors),
//   point_requests: {pending, oldest_at},
//   feedback_not_sent: {count, events:[{id,title,start_datetime,ended_at}] (<= 5)},
//   latest_past_event: {id,title,start_datetime,ended_at,checkin_count,rsvp_count,
//                       going_checked_in,show_rate} | null,
//   attention: [{kind, count, oldest_at, event}],
//   recent_updates: [...] }
orgOverviewRoutes.get('/:orgId/overview', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const db = c.env.DB;

  const admin = new Set(team.role === 'admin' ? [team.orgId] : []);
  const [state, updates] = await Promise.all([
    orgAttention(db, [team.orgId], admin),
    recentUpdates(db, [team.orgId]),
  ]);
  const a = state.get(team.orgId)!;
  const latest = a.insights_ready;

  return c.json({
    org_id: team.orgId,
    role: team.role,
    next_event: a.next_event,
    join_requests: a.join_requests,
    point_requests: a.point_requests,
    feedback_not_sent: a.feedback_not_sent,
    latest_past_event: latest
      ? {
          ...latest,
          // The attendance screen's show_rate (attendance.worker.ts): the
          // percent of GOING RSVPs who checked in, null with none. Walk-ins
          // are in checkin_count but not here, so this never passes 100.
          show_rate:
            latest.rsvp_count > 0
              ? Math.round((latest.going_checked_in / latest.rsvp_count) * 1000) / 10
              : null,
        }
      : null,
    attention: attentionRows(team.orgId, a).map(({ org_id: _org, ...r }) => r),
    recent_updates: updates.map(({ org_id: _org, ...u }) => u),
  });
});
