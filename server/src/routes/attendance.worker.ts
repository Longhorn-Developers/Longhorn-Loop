// Attendance and QR check-in (LOOP-363). Frames: Live Check-in 10463:41625,
// self check-in QR overlay 10463:41788.
//
//   GET    /events/:id/checkin-qr               org team: the rotating door code
//   POST   /events/:id/checkin { token }        any signed-in user: scan the door
//   POST   /events/:id/checkin/pause|resume|end org team: control the door
//   GET    /events/:id/attendance?q=            org team: live roster + counts
//   GET    /events/:id/attendance/search?q=     org team: find a walk-in
//   POST   /events/:id/attendance/:userId       org team: manual / walk-in check-in
//   POST   /events/:id/checkin/scan-member      org team: scan a member's pass
//   GET    /users/me/checkin-pass               any signed-in user: mint my pass
//   DELETE /events/:id/attendance/:userId       org team: undo a check-in
//
// Mounted at /events in worker.ts beside eventRoutes. Its own file because
// events.worker.ts is already the largest route file and nothing here touches
// event editing; Hono matches across both sub-apps by path, and every route
// here is deeper than eventRoutes' single-segment `/:id`.
//
// WHO IS "THE ORG TEAM". The host org's org_members rows -- admins AND
// editors. The LOOP-359 brief fixes the editor permission summary as "Events,
// check-in, updates, files", so this is deliberately the same gate as editing
// the event, not the admin-only people gate. An event with no host org (a
// personal post) has no team and no check-in.
//
// Defaults (see shared/checkin.ts): members scan the door QR; officers check
// people in by hand or scan a member's personal pass; walk-ins must be
// existing Loop users.

import { Hono } from 'hono';
import { parseStoredAvatarConfig } from '../../../shared/avatar';
import { buildCheckinDeepLink, CHECKIN_TOKEN_ROTATION_MS } from '../../../shared/checkin';
import {
  checkinSlot,
  checkinWindow,
  signCheckinToken,
  signMemberPass,
  verifyCheckinToken,
  verifyMemberPass,
} from '../lib/checkinToken';
import { awardCheckinPoints, revokeCheckinPoints } from '../lib/orgPoints';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';

export const attendanceRoutes = new Hono<{ Bindings: Env }>();
/**
 * Mounted at /users (worker.ts). Lives here rather than in users.worker.ts so
 * the pass's mint and its only consumer (POST /checkin/scan-member below) sit
 * in one file. Not under /events: a single-segment `/events/checkin-pass`
 * would be shadowed by eventRoutes' `/:id`.
 */
export const checkinPassRoutes = new Hono<{ Bindings: Env }>();

export type EventRow = {
  id: number;
  title: string;
  status: string | null;
  host_organization_id: number | null;
  start_datetime: string | null;
  end_datetime: string | null;
  checkin_opens_at: string | null;
  checkin_closes_at: string | null;
  checkin_paused_at: string | null;
  capacity: number | null;
};

type Ctx = {
  req: { header: (k: string) => string | undefined; param: (k: string) => string };
  env: Env;
};

/**
 * Signed-in caller + the event, or the failure to send. Exported, with
 * requireEventTeam, for the feedback forms routes (LOOP-368), which gate on
 * exactly the same "host org team" rule.
 */
export async function loadCallerAndEvent(
  c: Ctx,
): Promise<
  | { ok: true; userId: number; event: EventRow }
  | { ok: false; status: 400 | 401 | 404; error: string }
> {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return { ok: false, status: 401, error: 'UNAUTHORIZED' };
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return { ok: false, status: 401, error: 'USER_NOT_FOUND' };

  const eventId = Number(c.req.param('id'));
  if (!Number.isSafeInteger(eventId) || eventId <= 0) {
    return { ok: false, status: 400, error: 'INVALID_EVENT_ID' };
  }

  const event = await c.env.DB.prepare(
    `SELECT id, title, status, host_organization_id, start_datetime, end_datetime,
            checkin_opens_at, checkin_closes_at, checkin_paused_at, capacity
       FROM events WHERE id = ?`,
  )
    .bind(eventId)
    .first<EventRow>();
  // A draft has no attendees and no door (LOOP-360), so it is "not found"
  // here exactly as on every other public-facing event endpoint.
  if (!event || event.status === 'draft') {
    return { ok: false, status: 404, error: 'EVENT_NOT_FOUND' };
  }
  return { ok: true, userId, event };
}

/** loadCallerAndEvent, then require the caller to be on the host org's team. */
export async function requireEventTeam(
  c: Ctx,
): Promise<
  | { ok: true; userId: number; event: EventRow; role: 'admin' | 'editor' }
  | { ok: false; status: 400 | 401 | 403 | 404; error: string }
> {
  const loaded = await loadCallerAndEvent(c);
  if (!loaded.ok) return loaded;
  const { event, userId } = loaded;
  if (event.host_organization_id === null) {
    return { ok: false, status: 403, error: 'NOT_AN_ORG_EVENT' };
  }
  const row = await c.env.DB.prepare(
    `SELECT m.role FROM org_members m JOIN organizations o ON o.id = m.org_id
      WHERE m.org_id = ? AND m.user_id = ? AND o.deleted_at IS NULL`,
  )
    .bind(event.host_organization_id, userId)
    .first<{ role: 'admin' | 'editor' }>();
  if (!row) return { ok: false, status: 403, error: 'NOT_A_MEMBER' };
  return { ok: true, userId, event, role: row.role };
}

function presentUser(u: Record<string, unknown>) {
  return {
    id: Number(u.id),
    first_name: String(u.first_name ?? ''),
    last_name: String(u.last_name ?? ''),
    // The roster is team-only, and the console's Export Roster is name + UT
    // email (LOOP-359 brief), so the email is part of what an officer sees.
    email: String(u.email ?? ''),
    avatar: (u.avatar as number | null) ?? null,
    avatar_config: parseStoredAvatarConfig(u.avatar_config),
    profile_photo_url: (u.profile_photo_url as string | null) ?? null,
    // The roster row subtitle ("Junior · Aerospace Engineering", LOOP-366),
    // the same pair GET /orgs/:orgId/members and /join-requests return. Both
    // nullable: onboarding lets people skip them, and the client falls back
    // to the email.
    year_classification: (u.year_classification as string | null) ?? null,
    major: (u.major as string | null) ?? null,
  };
}

// The FIRST major only, as a correlated subquery: user_majors is one-to-many,
// and a JOIN would repeat the attendee once per major. Same rule as the
// officer list in orgs.worker.ts.
const USER_YEAR_AND_MAJOR_SQL = `u.year_classification,
            (SELECT major FROM user_majors WHERE user_id = u.id ORDER BY id ASC LIMIT 1) AS major`;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

// GET /events/:id/checkin-qr -- the code the officer's phone shows at the door.
//
// Returns the token for the CURRENT slot and when it rotates, so the overlay
// can refetch on its own schedule instead of polling blindly. Answers outside
// the window too, with window.is_open = false: an officer setting up early
// should be able to see the overlay, and a scan before opening is refused by
// POST /checkin regardless.
attendanceRoutes.get('/:id/checkin-qr', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  if (team.event.status === 'cancelled') return c.json({ error: 'EVENT_CANCELLED' }, 409);

  const now = Date.now();
  const slot = checkinSlot(now);
  const token = await signCheckinToken(c.env.JWT_SECRET, team.event.id, slot);
  const rotatesAt = (slot + 1) * CHECKIN_TOKEN_ROTATION_MS;

  return c.json({
    event_id: team.event.id,
    token,
    deep_link: buildCheckinDeepLink(team.event.id, token),
    expires_at: new Date(rotatesAt).toISOString(),
    refresh_in_ms: rotatesAt - now,
    window: checkinWindow(team.event, now),
  });
});

// POST /events/:id/checkin { token } -- a member scanned the door code.
//
// Refused outside the window (409 CHECKIN_NOT_OPEN / CHECKIN_CLOSED, with the
// window so the app can say when) and for a token that is not this event's
// current or previous code (403 INVALID_TOKEN) -- which is what a screenshot
// from an earlier rotation, or a code for a different event, is.
//
// Idempotent: a second scan answers 200 with already_checked_in and keeps the
// first row, including an officer's earlier manual check-in.
attendanceRoutes.post('/:id/checkin', async (c) => {
  const loaded = await loadCallerAndEvent(c);
  if (!loaded.ok) return c.json({ error: loaded.error }, loaded.status);
  const { event, userId } = loaded;
  if (event.status === 'cancelled') return c.json({ error: 'EVENT_CANCELLED' }, 409);

  const body = await c.req.json().catch(() => null);
  const token =
    body && typeof body === 'object' && typeof (body as { token?: unknown }).token === 'string'
      ? (body as { token: string }).token.trim()
      : '';
  if (!token) return c.json({ error: 'MISSING_TOKEN' }, 400);

  const now = Date.now();
  const window = checkinWindow(event, now);
  if (window.paused) return c.json({ error: 'CHECKIN_PAUSED', window }, 409);
  if (!window.is_open) {
    const notYet = window.opens_at !== null && now < Date.parse(window.opens_at);
    return c.json({ error: notYet ? 'CHECKIN_NOT_OPEN' : 'CHECKIN_CLOSED', window }, 409);
  }

  if (!(await verifyCheckinToken(c.env.JWT_SECRET, event.id, token, now))) {
    return c.json({ error: 'INVALID_TOKEN' }, 403);
  }

  const inserted = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO event_attendance (event_id, user_id, method) VALUES (?, ?, 'qr')`,
  )
    .bind(event.id, userId)
    .run();

  const row = await c.env.DB.prepare(
    'SELECT method, checked_in_at FROM event_attendance WHERE event_id = ? AND user_id = ?',
  )
    .bind(event.id, userId)
    .first<{ method: string; checked_in_at: string }>();

  // Points for an auto_checkin category (LOOP-369). Run on a repeat scan too:
  // the ledger's UNIQUE (org, user, event) makes it a no-op, and it heals a
  // check-in recorded before the officer set the event's category.
  // points_awarded is what THIS call added, for the "+10 pts" confirmation.
  const pointsAwarded = await awardCheckinPoints(c.env.DB, event.id, userId, null);

  return c.json({
    checked_in: true,
    already_checked_in: inserted.meta.changes === 0,
    event: { id: event.id, title: event.title },
    attendance: row,
    points_awarded: pointsAwarded,
  });
});

// POST /events/:id/checkin/pause | resume | end -- the Live Check-in
// screen's door controls (LOOP-363). Org team (admins and editors), like the
// QR itself. Each answers { window } -- the same shape as GET /checkin-qr and
// /attendance -- so the screen re-renders from the response.
//
//   pause   stamps checkin_paused_at. Only while the window is open (409
//           CHECKIN_NOT_OPEN / CHECKIN_CLOSED otherwise: there is nothing to
//           pause). Idempotent: a second pause keeps the first time.
//   resume  clears it. Idempotent. Resuming after the window has closed just
//           reads closed -- resume never extends a window.
//   end     closes the window NOW: checkin_closes_at = now, and the pause is
//           cleared because a closed window has nothing left to pause. If the
//           window hadn't opened yet, checkin_opens_at moves to now as well so
//           the stored window is never inverted (opens after it closes).
//           Already closed -> 200 with nothing changed: ending must never move
//           an earlier close LATER. Reopen with PATCH /events/:id
//           { checkin_closes_at } (owned by the event editor).
//
// Manual check-ins (POST /attendance/:userId) ignore all three, as they
// ignore the window: officers correct the record after the fact.
async function setDoorState(
  c: Ctx & { json: (body: unknown, status?: number) => Response },
  action: 'pause' | 'resume' | 'end',
): Promise<Response> {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const { event } = team;
  if (event.status === 'cancelled') return c.json({ error: 'EVENT_CANCELLED' }, 409);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  // The window as if not paused: whether there is anything to pause or end.
  const base = checkinWindow({ ...event, checkin_paused_at: null }, nowMs);
  if (base.opens_at === null || base.closes_at === null) {
    return c.json({ error: 'NO_CHECKIN_WINDOW', window: base }, 409);
  }

  if (action === 'pause') {
    if (!base.is_open) {
      const notYet = nowMs < Date.parse(base.opens_at);
      return c.json({ error: notYet ? 'CHECKIN_NOT_OPEN' : 'CHECKIN_CLOSED', window: base }, 409);
    }
    await c.env.DB.prepare(
      'UPDATE events SET checkin_paused_at = COALESCE(checkin_paused_at, ?) WHERE id = ?',
    )
      .bind(nowIso, event.id)
      .run();
  } else if (action === 'resume') {
    await c.env.DB.prepare('UPDATE events SET checkin_paused_at = NULL WHERE id = ?')
      .bind(event.id)
      .run();
  } else if (nowMs < Date.parse(base.closes_at)) {
    const opensLater = nowMs < Date.parse(base.opens_at);
    await c.env.DB.prepare(
      `UPDATE events
          SET checkin_closes_at = ?, checkin_paused_at = NULL
              ${opensLater ? ', checkin_opens_at = ?' : ''}
        WHERE id = ?`,
    )
      .bind(...(opensLater ? [nowIso, nowIso, event.id] : [nowIso, event.id]))
      .run();
  }

  const after = await c.env.DB.prepare(
    `SELECT start_datetime, end_datetime, checkin_opens_at, checkin_closes_at, checkin_paused_at
       FROM events WHERE id = ?`,
  )
    .bind(event.id)
    .first<Parameters<typeof checkinWindow>[0]>();
  return c.json({ window: checkinWindow(after ?? event, nowMs) });
}

attendanceRoutes.post('/:id/checkin/pause', (c) => setDoorState(c, 'pause'));
attendanceRoutes.post('/:id/checkin/resume', (c) => setDoorState(c, 'resume'));
attendanceRoutes.post('/:id/checkin/end', (c) => setDoorState(c, 'end'));

// GET /events/:id/attendance?q= -- the Live Check-in roster.
//
// The roster is everyone who RSVP'd (going or maybe) UNION everyone checked
// in, so a walk-in appears the moment they are added. Checked-in rows first
// (most recent at the top, the "just arrived" feel of the frame), then the
// rest alphabetically. `q` narrows rows by name or email; counts never narrow.
//
// counts:
//   going / maybe   RSVPs by status
//   checked_in      distinct people checked in, by any method
//   walk_ins        of those, method 'walk_in'
//   show_rate       percent of GOING RSVPs that checked in, one decimal;
//                   null with no Going RSVPs rather than a divide by zero
attendanceRoutes.get('/:id/attendance', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const eventId = team.event.id;

  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const binds: unknown[] = [eventId, eventId, eventId, eventId];
  let search = '';
  if (q) {
    const needle = `%${escapeLike(q)}%`;
    search = `WHERE (lower(u.first_name || ' ' || u.last_name) LIKE ? ESCAPE '\\'
                     OR lower(u.email) LIKE ? ESCAPE '\\')`;
    binds.push(needle, needle);
  }

  const { results } = await c.env.DB.prepare(
    `WITH roster AS (
       SELECT user_id FROM event_rsvps WHERE event_id = ?
       UNION
       SELECT user_id FROM event_attendance WHERE event_id = ?
     )
     SELECT u.id, u.first_name, u.last_name, u.email, u.avatar, u.avatar_config,
            u.profile_photo_url, ${USER_YEAR_AND_MAJOR_SQL},
            r.status AS rsvp_status, a.method, a.checked_in_at, a.checked_in_by
       FROM roster x
       JOIN users u ON u.id = x.user_id
       LEFT JOIN event_rsvps r ON r.event_id = ? AND r.user_id = u.id
       LEFT JOIN event_attendance a ON a.event_id = ? AND a.user_id = u.id
       ${search}
      ORDER BY (a.checked_in_at IS NULL) ASC, a.checked_in_at DESC,
               u.first_name COLLATE NOCASE ASC, u.last_name COLLATE NOCASE ASC, u.id ASC
      LIMIT 1000`,
  )
    .bind(...binds)
    .all();

  const counts = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM event_rsvps WHERE event_id = ? AND status = 'going') AS going,
       (SELECT COUNT(*) FROM event_rsvps WHERE event_id = ? AND status = 'maybe') AS maybe,
       (SELECT COUNT(*) FROM event_attendance WHERE event_id = ?) AS checked_in,
       (SELECT COUNT(*) FROM event_attendance WHERE event_id = ? AND method = 'walk_in') AS walk_ins,
       (SELECT COUNT(*) FROM event_attendance a
          JOIN event_rsvps r ON r.event_id = a.event_id AND r.user_id = a.user_id
         WHERE a.event_id = ? AND r.status = 'going') AS going_checked_in`,
  )
    .bind(eventId, eventId, eventId, eventId, eventId)
    .first<Record<string, number>>();

  const going = Number(counts?.going ?? 0);
  const goingCheckedIn = Number(counts?.going_checked_in ?? 0);

  return c.json({
    event: {
      id: eventId,
      title: team.event.title,
      start_datetime: team.event.start_datetime || null,
      end_datetime: team.event.end_datetime,
      capacity: team.event.capacity,
      status: team.event.status,
    },
    window: checkinWindow(team.event, Date.now()),
    counts: {
      going,
      maybe: Number(counts?.maybe ?? 0),
      checked_in: Number(counts?.checked_in ?? 0),
      walk_ins: Number(counts?.walk_ins ?? 0),
      show_rate: going > 0 ? Math.round((goingCheckedIn / going) * 1000) / 10 : null,
    },
    attendees: (results as Record<string, unknown>[]).map((row) => ({
      user: presentUser(row),
      rsvp_status: (row.rsvp_status as 'going' | 'maybe' | null) ?? null,
      checked_in: row.checked_in_at !== null,
      method: (row.method as string | null) ?? null,
      checked_in_at: (row.checked_in_at as string | null) ?? null,
      checked_in_by: (row.checked_in_by as number | null) ?? null,
    })),
  });
});

// GET /events/:id/attendance/search?q= -- find a walk-in to check in.
//
// Walk-ins must be existing Loop users, found by name or UT email. At least
// two characters, at most 20 results: this is a picker, not a directory.
//
// It searches EVERY Loop user, so what it reveals depends on whether the
// person already has something to do with this org: an RSVP or check-in for
// this event, or an active membership or officer role. Those are people whose
// email the team can already see on the roster and the People tab. For anyone
// else the email comes back empty, and only the complete address matches them
// by email -- otherwise two typed letters hand any officer of any org a list
// of students' addresses, and a partial match confirms one a letter at a time.
// Name, class year and major are still enough to pick the right person.
attendanceRoutes.get('/:id/attendance/search', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);

  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  if (q.length < 2) return c.json({ users: [] });
  const needle = `%${escapeLike(q)}%`;
  const orgId = team.event.host_organization_id;

  const { results } = await c.env.DB.prepare(
    `WITH known AS (
       SELECT user_id FROM event_rsvps WHERE event_id = ?
       UNION
       SELECT user_id FROM event_attendance WHERE event_id = ?
       UNION
       SELECT user_id FROM org_memberships WHERE org_id = ? AND status = 'active'
       UNION
       SELECT user_id FROM org_members WHERE org_id = ?
     )
     SELECT u.id, u.first_name, u.last_name,
            CASE WHEN k.user_id IS NULL THEN '' ELSE u.email END AS email,
            u.avatar, u.avatar_config,
            u.profile_photo_url, ${USER_YEAR_AND_MAJOR_SQL},
            r.status AS rsvp_status,
            a.checked_in_at
       FROM users u
       LEFT JOIN known k ON k.user_id = u.id
       LEFT JOIN event_rsvps r ON r.event_id = ? AND r.user_id = u.id
       LEFT JOIN event_attendance a ON a.event_id = ? AND a.user_id = u.id
      WHERE lower(u.first_name || ' ' || u.last_name) LIKE ? ESCAPE '\\'
         OR lower(u.email) = ?
         OR (k.user_id IS NOT NULL AND lower(u.email) LIKE ? ESCAPE '\\')
      ORDER BY u.first_name COLLATE NOCASE ASC, u.last_name COLLATE NOCASE ASC, u.id ASC
      LIMIT 20`,
  )
    .bind(
      team.event.id,
      team.event.id,
      orgId,
      orgId,
      team.event.id,
      team.event.id,
      needle,
      q,
      needle,
    )
    .all();

  return c.json({
    users: (results as Record<string, unknown>[]).map((row) => ({
      ...presentUser(row),
      rsvp_status: (row.rsvp_status as string | null) ?? null,
      checked_in: row.checked_in_at !== null,
    })),
  });
});

/**
 * An officer checks `targetId` in: the one write behind both the manual
 * check-in and "Scan a member", so the two can never disagree on method or
 * points.
 *
 * method is derived, never sent: 'manual' when the person has an RSVP (going
 * or maybe), 'walk_in' when they have none. A scanned member gets the same
 * method as a hand check-in rather than a new 'scan' value: what the roster
 * and show-rate care about is whether they RSVP'd, and checked_in_by already
 * records that an officer (not the door) let them in. Adding a method would
 * also mean rebuilding event_attendance to widen its CHECK constraint.
 *
 * Idempotent: INSERT OR IGNORE keeps an existing row (a door scan stays
 * 'qr'). Points run either way -- the ledger's UNIQUE (org, user, event)
 * makes a repeat a no-op -- and are attributed to the officer (LOOP-369).
 */
async function officerCheckIn(
  db: D1Database,
  eventId: number,
  targetId: number,
  officerId: number,
): Promise<{ row: Record<string, unknown> | null; inserted: boolean; pointsAwarded: number }> {
  const rsvp = await db
    .prepare('SELECT status FROM event_rsvps WHERE event_id = ? AND user_id = ?')
    .bind(eventId, targetId)
    .first();
  const method = rsvp ? 'manual' : 'walk_in';

  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO event_attendance (event_id, user_id, method, checked_in_by)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(eventId, targetId, method, officerId)
    .run();

  const row = await db
    .prepare(
      `SELECT user_id, method, checked_in_at, checked_in_by
         FROM event_attendance WHERE event_id = ? AND user_id = ?`,
    )
    .bind(eventId, targetId)
    .first<Record<string, unknown>>();

  const pointsAwarded = await awardCheckinPoints(db, eventId, targetId, officerId);
  return { row, inserted: result.meta.changes > 0, pointsAwarded };
}

// POST /events/:id/attendance/:userId -- an officer checks someone in.
//
// Method and points per officerCheckIn above. No window check -- officers
// correct the record after the fact, which is the point of a manual path.
// Idempotent: an existing check-in (including a QR scan) is kept and returned.
attendanceRoutes.post('/:id/attendance/:userId', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  if (team.event.status === 'cancelled') return c.json({ error: 'EVENT_CANCELLED' }, 409);

  const targetId = Number(c.req.param('userId'));
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return c.json({ error: 'INVALID_USER_ID' }, 400);
  }
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(targetId).first();
  if (!target) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const { row, inserted, pointsAwarded } = await officerCheckIn(
    c.env.DB,
    team.event.id,
    targetId,
    team.userId,
  );
  return c.json(
    {
      attendance: row,
      already_checked_in: !inserted,
      points_awarded: pointsAwarded,
    },
    inserted ? 201 : 200,
  );
});

// DELETE /events/:id/attendance/:userId -- undo a check-in (any method).
//
// Also takes back the check-in's points (LOOP-369) -- source 'checkin' rows
// only, so an approved point request for the event survives.
attendanceRoutes.delete('/:id/attendance/:userId', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);

  const targetId = Number(c.req.param('userId'));
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return c.json({ error: 'INVALID_USER_ID' }, 400);
  }

  const deleted = await c.env.DB.prepare(
    'DELETE FROM event_attendance WHERE event_id = ? AND user_id = ?',
  )
    .bind(team.event.id, targetId)
    .run();
  const pointsRemoved = await revokeCheckinPoints(c.env.DB, team.event.id, targetId);
  return c.json({ removed: deleted.meta.changes > 0, points_revoked: pointsRemoved > 0 });
});

// GET /users/me/checkin-pass -- the caller's personal check-in QR.
//
// Any signed-in user, any time: the pass names a person, not an event, and
// whether it admits them is decided when an officer scans it. The client
// re-fetches on refresh_in_ms (well before expiry) so the code on screen is
// always live; MEMBER_PASS_TTL_MS keeps a screenshot useful for minutes, not
// for the rest of the semester.
checkinPassRoutes.get('/me/checkin-pass', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const now = Date.now();
  const { pass, expiresAtMs } = await signMemberPass(c.env.JWT_SECRET, userId, now);
  return c.json({
    pass,
    expires_at: new Date(expiresAtMs).toISOString(),
    // Refresh at the halfway mark: a member holding the phone out while the
    // officer fumbles with the camera never shows a code that expires mid-scan.
    refresh_in_ms: Math.max(Math.floor((expiresAtMs - now) / 2), 5_000),
  });
});

// POST /events/:id/checkin/scan-member { pass } -- "Scan a member".
//
// An officer on Live Check-in scans the pass a member shows. Order matters:
//   1. team gate (requireEventTeam): 401 / 403 NOT_A_MEMBER for anyone who is
//      not an admin or editor of the HOST org -- an officer of another org
//      holding a genuine pass gets nothing.
//   2. the pass (403 INVALID_PASS / PASS_EXPIRED) -- before the window, so a
//      forged pass never learns whether the door is open.
//   3. the window's TIMES (409 CHECKIN_NOT_OPEN / CHECKIN_CLOSED). Unlike the
//      manual path this does look at the window: a scan is the at-the-door
//      action, and accepting one at 2 AM the next day would only mean a pass
//      leaked. Pause is deliberately ignored: it shuts the self-serve door
//      code, and an officer scanning people in by hand is exactly what runs
//      the door while it is paused.
//   4. the write, through officerCheckIn -- same method, idempotency and
//      points as POST /attendance/:userId.
//
// Answers the person (name, major, class year) so the officer can match the
// face in front of them, and already_checked_in for a second scan.
attendanceRoutes.post('/:id/checkin/scan-member', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const { event } = team;
  if (event.status === 'cancelled') return c.json({ error: 'EVENT_CANCELLED' }, 409);

  const body = await c.req.json().catch(() => null);
  const pass =
    body && typeof body === 'object' && typeof (body as { pass?: unknown }).pass === 'string'
      ? (body as { pass: string }).pass.trim()
      : '';
  if (!pass) return c.json({ error: 'MISSING_PASS' }, 400);

  const now = Date.now();
  const verified = await verifyMemberPass(c.env.JWT_SECRET, pass, now);
  if (!verified.ok) return c.json({ error: verified.error }, 403);

  const window = checkinWindow({ ...event, checkin_paused_at: null }, now);
  if (!window.is_open) {
    const notYet = window.opens_at !== null && now < Date.parse(window.opens_at);
    return c.json({ error: notYet ? 'CHECKIN_NOT_OPEN' : 'CHECKIN_CLOSED', window }, 409);
  }

  const user = await c.env.DB.prepare(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.avatar, u.avatar_config,
            u.profile_photo_url, ${USER_YEAR_AND_MAJOR_SQL}
       FROM users u WHERE u.id = ?`,
  )
    .bind(verified.userId)
    .first<Record<string, unknown>>();
  // A genuine pass for an account deleted since it was minted.
  if (!user) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const { row, inserted, pointsAwarded } = await officerCheckIn(
    c.env.DB,
    event.id,
    verified.userId,
    team.userId,
  );

  return c.json(
    {
      user: presentUser(user),
      attendance: row,
      already_checked_in: !inserted,
      points_awarded: pointsAwarded,
    },
    inserted ? 201 : 200,
  );
});
