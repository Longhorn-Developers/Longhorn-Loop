/**
 * Attendance and QR check-in routes (LOOP-363), through the real Worker app
 * against SQLite built from schema.sql (harness.ts).
 *
 * Pins the auth rules (the QR, roster and manual check-in are the host org's
 * team only -- admins AND editors; a scan is any signed-in user), the window
 * and token refusals, that a replayed token from an earlier rotation is
 * refused, that check-in counts distinct people, and the manual / walk-in
 * split and roster counts.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { signCheckinToken, checkinSlot } from '../../src/lib/checkinToken';
import { CHECKIN_TOKEN_ROTATION_MS } from '../../../shared/checkin';
import {
  createHarness,
  DatabaseSync,
  hoursFromNow,
  JWT_SECRET,
  seedUsers,
  type Harness,
} from './harness';

const ORG = 600;
const OTHER_ORG = 601;
const LIVE = 10; // started 30 min ago: window open
const LATER = 11; // tomorrow: window not open
const PERSONAL = 12; // no host org
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  rival: { id: 3, email: 'rival@utexas.edu' }, // editor of another org
  going: { id: 4, email: 'going@utexas.edu' },
  maybe: { id: 5, email: 'maybe@utexas.edu' },
  walkin: { id: 6, email: 'walkin@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('attendance + QR check-in (LOOP-363)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'AIAA', OTHER_ORG, 'Other');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES
           (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, OTHER_ORG, U.rival.id);
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id)
       VALUES (?, 'user_created', ?, ?, ?, ?, ?)`,
    );
    insert.run(LIVE, 'e10', 'GM', hoursFromNow(-0.5), hoursFromNow(1), ORG);
    insert.run(LATER, 'e11', 'Social', hoursFromNow(24), hoursFromNow(26), ORG);
    insert.run(PERSONAL, 'e12', 'Mine', hoursFromNow(-0.5), hoursFromNow(1), null);
    h.db
      .prepare(
        `INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going'), (?, ?, 'maybe')`,
      )
      .run(U.going.id, LIVE, U.maybe.id, LIVE);
  });

  const qr = async (who: { email: string }, eventId = LIVE) =>
    h.json(who.email, 'GET', `/events/${eventId}/checkin-qr`);
  const scan = (who: { email: string }, token: string, eventId = LIVE) =>
    h.json(who.email, 'POST', `/events/${eventId}/checkin`, { token });
  const attendanceRows = () =>
    h.db.prepare('SELECT user_id, method FROM event_attendance ORDER BY user_id').all();

  it('gives the door code to admins and editors of the host org only', async () => {
    const res = await qr(U.editor);
    expect(res.status).toBe(200);
    expect(res.body.deep_link).toBe(`longhornloop://checkin/${LIVE}?t=${res.body.token}`);
    expect(res.body.window.is_open).toBe(true);
    expect(res.body.refresh_in_ms).toBeGreaterThan(0);
    expect(res.body.refresh_in_ms).toBeLessThanOrEqual(CHECKIN_TOKEN_ROTATION_MS);

    expect((await qr(U.admin)).status).toBe(200);
    expect((await qr(U.rival)).status).toBe(403);
    expect((await qr(U.going)).status).toBe(403);
    expect((await h.json(null, 'GET', `/events/${LIVE}/checkin-qr`)).status).toBe(401);
    expect((await qr(U.admin, PERSONAL)).body.error).toBe('NOT_AN_ORG_EVENT');
  });

  it('checks a scanning member in once, however many times they scan', async () => {
    const { token } = (await qr(U.admin)).body;
    const first = await scan(U.going, token);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ checked_in: true, already_checked_in: false });
    expect(first.body.attendance.method).toBe('qr');

    const again = await scan(U.going, token);
    expect(again.body.already_checked_in).toBe(true);
    expect(attendanceRows()).toEqual([{ user_id: U.going.id, method: 'qr' }]);
  });

  it('refuses a replayed token from an earlier rotation, and other events’ codes', async () => {
    const stale = await signCheckinToken(JWT_SECRET, LIVE, checkinSlot(Date.now()) - 2);
    const replay = await scan(U.going, stale);
    expect(replay.status).toBe(403);
    expect(replay.body.error).toBe('INVALID_TOKEN');

    const otherEvent = await signCheckinToken(JWT_SECRET, LATER, checkinSlot(Date.now()));
    expect((await scan(U.going, otherEvent)).status).toBe(403);
    expect((await scan(U.going, '')).body.error).toBe('MISSING_TOKEN');
    expect(attendanceRows()).toEqual([]);
  });

  it('refuses a scan outside the window even with a valid code', async () => {
    const { token } = (await qr(U.admin, LATER)).body;
    const res = await scan(U.going, token, LATER);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('CHECKIN_NOT_OPEN');
    expect(res.body.window.opens_at).toBeTruthy();
  });

  describe('door controls: pause, resume, end (LOOP-363)', () => {
    const door = (who: { email: string }, action: string, eventId = LIVE) =>
      h.json(who.email, 'POST', `/events/${eventId}/checkin/${action}`);
    const stored = (eventId = LIVE) =>
      h.db
        .prepare(
          'SELECT checkin_opens_at, checkin_closes_at, checkin_paused_at FROM events WHERE id = ?',
        )
        .get(eventId);

    it('pausing shuts the door to scans until resumed; manual check-in still works', async () => {
      const paused = await door(U.editor, 'pause');
      expect(paused.status).toBe(200);
      expect(paused.body.window).toMatchObject({ is_open: false, paused: true });
      const pausedAt = paused.body.window.paused_at;
      expect(pausedAt).toBeTruthy();
      // Idempotent: the first pause time is kept.
      expect((await door(U.admin, 'pause')).body.window.paused_at).toBe(pausedAt);

      const { token, window } = (await qr(U.admin)).body;
      expect(window.paused).toBe(true);
      const refused = await scan(U.going, token);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('CHECKIN_PAUSED');

      expect(
        (await h.json(U.admin.email, 'POST', `/events/${LIVE}/attendance/${U.maybe.id}`)).status,
      ).toBe(201);

      const resumed = await door(U.editor, 'resume');
      expect(resumed.body.window).toMatchObject({ is_open: true, paused: false, paused_at: null });
      expect((await scan(U.going, token)).status).toBe(200);
    });

    it('ending closes the window now, and never moves an earlier close later', async () => {
      await door(U.admin, 'pause');
      const ended = await door(U.admin, 'end');
      expect(ended.status).toBe(200);
      expect(ended.body.window).toMatchObject({ is_open: false, paused: false });
      const row = stored();
      expect(row.checkin_paused_at).toBeNull();
      expect(Date.parse(row.checkin_closes_at)).toBeLessThanOrEqual(Date.now());
      expect(row.checkin_opens_at).toBeNull(); // it had opened: start-30m still holds

      const { token } = (await qr(U.admin)).body;
      expect((await scan(U.going, token)).body.error).toBe('CHECKIN_CLOSED');

      const closedAt = row.checkin_closes_at;
      expect((await door(U.admin, 'end')).status).toBe(200);
      expect(stored().checkin_closes_at).toBe(closedAt);
      expect((await door(U.admin, 'pause')).body.error).toBe('CHECKIN_CLOSED');
    });

    it('ending before the door opened leaves an empty, non-inverted window', async () => {
      expect((await door(U.admin, 'pause', LATER)).body.error).toBe('CHECKIN_NOT_OPEN');
      const ended = await door(U.admin, 'end', LATER);
      expect(ended.body.window.is_open).toBe(false);
      const row = stored(LATER);
      expect(row.checkin_opens_at).toBe(row.checkin_closes_at);
    });

    it('is the host team only', async () => {
      for (const action of ['pause', 'resume', 'end']) {
        expect((await door(U.rival, action)).status).toBe(403);
        expect((await door(U.going, action)).status).toBe(403);
      }
      expect(stored()).toEqual({
        checkin_opens_at: null,
        checkin_closes_at: null,
        checkin_paused_at: null,
      });
      h.db.prepare(`UPDATE events SET status = 'cancelled' WHERE id = ?`).run(LIVE);
      expect((await door(U.admin, 'pause')).body.error).toBe('EVENT_CANCELLED');
    });
  });

  it('lets officers check people in by hand: manual for an RSVP, walk_in otherwise', async () => {
    const manual = await h.json(U.editor.email, 'POST', `/events/${LIVE}/attendance/${U.maybe.id}`);
    expect(manual.status).toBe(201);
    expect(manual.body.attendance).toMatchObject({ method: 'manual', checked_in_by: U.editor.id });

    const walkIn = await h.json(U.admin.email, 'POST', `/events/${LIVE}/attendance/${U.walkin.id}`);
    expect(walkIn.body.attendance.method).toBe('walk_in');

    // Repeating is a no-op that keeps the first row.
    const repeat = await h.json(U.admin.email, 'POST', `/events/${LIVE}/attendance/${U.maybe.id}`);
    expect(repeat.status).toBe(200);
    expect(repeat.body.already_checked_in).toBe(true);

    // Not the rival org's editor, not the attendee themself, not a ghost user.
    expect(
      (await h.json(U.rival.email, 'POST', `/events/${LIVE}/attendance/${U.going.id}`)).status,
    ).toBe(403);
    expect(
      (await h.json(U.going.email, 'POST', `/events/${LIVE}/attendance/${U.going.id}`)).status,
    ).toBe(403);
    expect((await h.json(U.admin.email, 'POST', `/events/${LIVE}/attendance/999`)).status).toBe(
      404,
    );

    const undo = await h.json(
      U.editor.email,
      'DELETE',
      `/events/${LIVE}/attendance/${U.walkin.id}`,
    );
    expect(undo.body).toEqual({ removed: true, points_revoked: false });
    expect(attendanceRows()).toEqual([{ user_id: U.maybe.id, method: 'manual' }]);
  });

  it('builds the roster from RSVPs and check-ins with counts and show rate', async () => {
    const { token } = (await qr(U.admin)).body;
    await scan(U.going, token);
    await h.json(U.admin.email, 'POST', `/events/${LIVE}/attendance/${U.walkin.id}`);

    const roster = await h.json(U.editor.email, 'GET', `/events/${LIVE}/attendance`);
    expect(roster.status).toBe(200);
    expect(roster.body.counts).toEqual({
      going: 1,
      maybe: 1,
      checked_in: 2,
      walk_ins: 1,
      show_rate: 100,
    });
    const byId = Object.fromEntries(
      roster.body.attendees.map((a: any) => [a.user.id, [a.rsvp_status, a.checked_in, a.method]]),
    );
    expect(byId).toEqual({
      [U.going.id]: ['going', true, 'qr'],
      [U.maybe.id]: ['maybe', false, null],
      [U.walkin.id]: [null, true, 'walk_in'],
    });
    // Checked-in first.
    expect(roster.body.attendees[2].user.id).toBe(U.maybe.id);

    const filtered = await h.json(U.editor.email, 'GET', `/events/${LIVE}/attendance?q=walk`);
    expect(filtered.body.attendees.map((a: any) => a.user.id)).toEqual([U.walkin.id]);
    expect(filtered.body.counts.checked_in).toBe(2);

    expect((await h.json(U.going.email, 'GET', `/events/${LIVE}/attendance`)).status).toBe(403);
  });

  it('gives roster users their year and first major (LOOP-366)', async () => {
    h.db.prepare(`UPDATE users SET year_classification = 'Junior' WHERE id = ?`).run(U.going.id);
    // Two majors: only the first (lowest id) shows, and the row isn't doubled.
    h.db
      .prepare('INSERT INTO user_majors (user_id, major) VALUES (?, ?), (?, ?)')
      .run(U.going.id, 'Aerospace Engineering', U.going.id, 'Physics');

    const roster = await h.json(U.admin.email, 'GET', `/events/${LIVE}/attendance`);
    expect(roster.body.attendees).toHaveLength(2);
    const users = Object.fromEntries(roster.body.attendees.map((a: any) => [a.user.id, a.user]));
    expect(users[U.going.id]).toMatchObject({
      year_classification: 'Junior',
      major: 'Aerospace Engineering',
    });
    expect(users[U.maybe.id]).toMatchObject({ year_classification: null, major: null });

    const found = await h.json(U.admin.email, 'GET', `/events/${LIVE}/attendance/search?q=going`);
    expect(found.body.users[0]).toMatchObject({ major: 'Aerospace Engineering' });
  });

  it('finds walk-ins by name or email for the team', async () => {
    const res = await h.json(
      U.admin.email,
      'GET',
      `/events/${LIVE}/attendance/search?q=${U.walkin.email}`,
    );
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0]).toMatchObject({
      id: U.walkin.id,
      rsvp_status: null,
      checked_in: false,
    });
    expect(
      (await h.json(U.admin.email, 'GET', `/events/${LIVE}/attendance/search?q=w`)).body.users,
    ).toEqual([]);
    expect(
      (await h.json(U.going.email, 'GET', `/events/${LIVE}/attendance/search?q=walk`)).status,
    ).toBe(403);
  });

  it('hides the email of people with no tie to the event or org', async () => {
    const search = async (q: string) =>
      (await h.json(U.admin.email, 'GET', `/events/${LIVE}/attendance/search?q=${q}`)).body
        .users as { id: number; email: string }[];

    // Found by name, but the address is not handed over.
    const byName = (await search('walk')).find((u) => u.id === U.walkin.id);
    expect(byName).toBeDefined();
    expect(byName!.email).toBe('');
    // A partial address must not confirm that the account exists.
    expect((await search('walkin@')).map((u) => u.id)).not.toContain(U.walkin.id);

    // Someone who RSVP'd is already on the roster with their email.
    const going = (await search(U.going.email.slice(0, 6))).find((u) => u.id === U.going.id);
    expect(going?.email).toBe(U.going.email);

    // So is an active member of the host org, RSVP or not.
    const org = h.db
      .prepare('SELECT host_organization_id AS id FROM events WHERE id = ?')
      .get(LIVE) as { id: number };
    h.db
      .prepare(`INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'request')`)
      .run(org.id, U.walkin.id);
    expect((await search('walkin@'))[0]).toMatchObject({
      id: U.walkin.id,
      email: U.walkin.email,
    });
  });

  it('treats drafts as missing', async () => {
    h.db.prepare(`UPDATE events SET status = 'draft' WHERE id = ?`).run(LIVE);
    expect((await qr(U.admin)).status).toBe(404);
  });
});
