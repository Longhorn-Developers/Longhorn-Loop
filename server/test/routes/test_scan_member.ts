/**
 * "Scan a member" (LOOP-363/366): GET /users/me/checkin-pass mints a signed,
 * short-lived personal pass; POST /events/:id/checkin/scan-member lets the
 * host org's officers check its holder in.
 *
 * Pins: a valid pass checks in once with the manual-path method; an expired
 * or tampered pass is refused; an officer of a DIFFERENT org can't use a
 * genuine pass; the window's times are enforced (but Pause is not); a
 * second scan is idempotent; a cancelled or draft event, a deleted account,
 * and a door token / JWT presented as a pass are all refused before any
 * write; a scan after a door self check-in awards no second points; and
 * GET /events/:id reports the door window and viewer_checked_in that the
 * event page's "Show my check-in pass" reads.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MEMBER_PASS_TTL_MS, parseMemberPass } from '../../../shared/checkin';
import {
  checkinSlot,
  signCheckinToken,
  signMemberPass,
  verifyMemberPass,
} from '../../src/lib/checkinToken';
import {
  createHarness,
  DatabaseSync,
  hoursFromNow,
  JWT_SECRET,
  seedUsers,
  signJwt,
  type Harness,
} from './harness';

const ORG = 700;
const OTHER_ORG = 701;
const LIVE = 20; // started 30 min ago: window open
const LATER = 21; // tomorrow: not open yet
const PAST = 22; // ended yesterday: closed
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  rival: { id: 3, email: 'rival@utexas.edu' }, // admin of another org
  going: { id: 4, email: 'going@utexas.edu' },
  walkin: { id: 5, email: 'walkin@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('scan a member (LOOP-363/366)', () => {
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
           (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'admin')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, OTHER_ORG, U.rival.id);
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id)
       VALUES (?, 'user_created', ?, ?, ?, ?, ?)`,
    );
    insert.run(LIVE, 'e20', 'GM', hoursFromNow(-0.5), hoursFromNow(1), ORG);
    insert.run(LATER, 'e21', 'Social', hoursFromNow(24), hoursFromNow(26), ORG);
    insert.run(PAST, 'e22', 'Old', hoursFromNow(-28), hoursFromNow(-26), ORG);
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.going.id, LIVE);
    h.db.prepare(`UPDATE users SET year_classification = 'Senior' WHERE id = ?`).run(U.going.id);
    h.db
      .prepare('INSERT INTO user_majors (user_id, major) VALUES (?, ?)')
      .run(U.going.id, 'Computer Science');
  });

  const mintPass = async (who: { email: string }) => {
    const res = await h.json(who.email, 'GET', '/users/me/checkin-pass');
    expect(res.status).toBe(200);
    return res.body.pass as string;
  };
  const scanMember = (who: { email: string }, pass: string, eventId = LIVE) =>
    h.json(who.email, 'POST', `/events/${eventId}/checkin/scan-member`, { pass });
  const attendanceRows = () =>
    h.db.prepare('SELECT event_id, user_id, method, checked_in_by FROM event_attendance').all();

  it('mints a pass bound to the caller, and requires sign-in', async () => {
    const res = await h.json(U.going.email, 'GET', '/users/me/checkin-pass');
    expect(res.status).toBe(200);
    expect(parseMemberPass(res.body.pass)?.userId).toBe(U.going.id);
    const ttl = Date.parse(res.body.expires_at) - Date.now();
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(MEMBER_PASS_TTL_MS);
    expect(res.body.refresh_in_ms).toBeLessThan(ttl);
    expect((await h.json(null, 'GET', '/users/me/checkin-pass')).status).toBe(401);
  });

  it('checks a valid pass in with the manual-path method and returns who it was', async () => {
    const pass = await mintPass(U.going);
    const res = await scanMember(U.editor, pass);
    expect(res.status).toBe(201);
    expect(res.body.already_checked_in).toBe(false);
    expect(res.body.user).toMatchObject({
      id: U.going.id,
      major: 'Computer Science',
      year_classification: 'Senior',
    });
    // RSVP'd -> 'manual', attributed to the scanning officer.
    expect(attendanceRows()).toEqual([
      { event_id: LIVE, user_id: U.going.id, method: 'manual', checked_in_by: U.editor.id },
    ]);

    // No RSVP -> 'walk_in', exactly like POST /attendance/:userId.
    const walk = await scanMember(U.admin, await mintPass(U.walkin));
    expect(walk.body.attendance).toMatchObject({ method: 'walk_in', checked_in_by: U.admin.id });
  });

  it('is idempotent: a second scan keeps the first row', async () => {
    const pass = await mintPass(U.going);
    expect((await scanMember(U.editor, pass)).status).toBe(201);
    const again = await scanMember(U.admin, pass);
    expect(again.status).toBe(200);
    expect(again.body.already_checked_in).toBe(true);
    expect(again.body.attendance.checked_in_by).toBe(U.editor.id);
    expect(attendanceRows()).toHaveLength(1);
  });

  it('refuses an expired pass', async () => {
    // Minted TTL + 1 s ago: genuine signature, past its expiry.
    const { pass } = await signMemberPass(
      JWT_SECRET,
      U.going.id,
      Date.now() - MEMBER_PASS_TTL_MS - 1_000,
    );
    const res = await scanMember(U.admin, pass);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('PASS_EXPIRED');
    expect(attendanceRows()).toEqual([]);
  });

  it('refuses a forged or tampered pass as INVALID_PASS, never PASS_EXPIRED', async () => {
    const pass = await mintPass(U.going);
    const parsed = parseMemberPass(pass)!;
    // Someone else's id with the original MAC.
    const swapped = pass.replace(`:${U.going.id}.`, `:${U.walkin.id}.`);
    // An expiry pushed out a day with the original MAC.
    const stretched = pass.replace(`.${parsed.expSeconds}.`, `.${parsed.expSeconds + 86_400}.`);
    // Signed with the wrong secret, already expired: still INVALID, not EXPIRED.
    const foreign = (await signMemberPass('not-the-secret', U.going.id, 0)).pass;
    for (const bad of [swapped, stretched, foreign, 'loop-pass:garbage', 'hello']) {
      const res = await scanMember(U.admin, bad);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('INVALID_PASS');
    }
    expect((await scanMember(U.admin, '')).body.error).toBe('MISSING_PASS');
    expect(attendanceRows()).toEqual([]);
  });

  it('refuses officers of another org, and non-officers', async () => {
    const pass = await mintPass(U.going);
    const rival = await scanMember(U.rival, pass);
    expect(rival.status).toBe(403);
    expect(rival.body.error).toBe('NOT_A_MEMBER');
    // The member can't scan their own pass in either.
    expect((await scanMember(U.going, pass)).status).toBe(403);
    expect(
      (await h.json(null, 'POST', `/events/${LIVE}/checkin/scan-member`, { pass })).status,
    ).toBe(401);
    expect(attendanceRows()).toEqual([]);
  });

  it('refuses scans outside the check-in window but ignores Pause', async () => {
    const pass = await mintPass(U.going);
    const early = await scanMember(U.admin, pass, LATER);
    expect(early.status).toBe(409);
    expect(early.body.error).toBe('CHECKIN_NOT_OPEN');
    const late = await scanMember(U.admin, pass, PAST);
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('CHECKIN_CLOSED');
    expect(attendanceRows()).toEqual([]);

    // Pause shuts the self-serve door code; the officer's scan still works.
    expect((await h.json(U.admin.email, 'POST', `/events/${LIVE}/checkin/pause`)).status).toBe(200);
    expect((await scanMember(U.admin, pass)).status).toBe(201);
  });

  it('refuses a cancelled event (409) and a draft event (404) without writing', async () => {
    const pass = await mintPass(U.going);
    h.db.prepare(`UPDATE events SET status = 'cancelled' WHERE id = ?`).run(LIVE);
    const cancelled = await scanMember(U.admin, pass);
    expect(cancelled.status).toBe(409);
    expect(cancelled.body.error).toBe('EVENT_CANCELLED');

    // A draft is "not found" to everyone, its own officers' scans included.
    h.db.prepare(`UPDATE events SET status = 'draft' WHERE id = ?`).run(LIVE);
    const draft = await scanMember(U.admin, pass);
    expect(draft.status).toBe(404);
    expect(draft.body.error).toBe('EVENT_NOT_FOUND');
    expect(attendanceRows()).toEqual([]);
  });

  it('refuses a genuine pass whose account was deleted after minting', async () => {
    const pass = await mintPass(U.walkin);
    h.db.prepare('DELETE FROM users WHERE id = ?').run(U.walkin.id);
    const res = await scanMember(U.admin, pass);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('USER_NOT_FOUND');
    expect(attendanceRows()).toEqual([]);
  });

  it('keeps the pass domain separate from door tokens and JWTs', async () => {
    // Both are signed with the same JWT_SECRET; neither may pass as a pass,
    // bare or with the loop-pass: prefix glued on.
    const door = await signCheckinToken(JWT_SECRET, LIVE, checkinSlot(Date.now()));
    const jwt = await signJwt(U.going.email);
    for (const bad of [door, `loop-pass:${door}`, jwt, `loop-pass:${jwt}`]) {
      const res = await scanMember(U.admin, bad);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('INVALID_PASS');
    }
    expect(attendanceRows()).toEqual([]);
  });

  it('after a door self check-in, a scan is a no-op: no second row, no second points', async () => {
    // Points program on with an auto_checkin category, so the door scan awards.
    expect(
      (await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: true }))
        .status,
    ).toBe(200);
    const category = h.db
      .prepare(`SELECT id FROM org_point_categories WHERE org_id = ? AND rule = 'auto_checkin'`)
      .get(ORG) as { id: number };
    h.db.prepare('UPDATE events SET point_category_id = ? WHERE id = ?').run(category.id, LIVE);

    const token = await signCheckinToken(JWT_SECRET, LIVE, checkinSlot(Date.now()));
    const door = await h.json(U.going.email, 'POST', `/events/${LIVE}/checkin`, { token });
    expect(door.body.checked_in).toBe(true);
    expect(door.body.points_awarded).toBeGreaterThan(0);

    const res = await scanMember(U.editor, await mintPass(U.going));
    expect(res.status).toBe(200);
    expect(res.body.already_checked_in).toBe(true);
    expect(res.body.points_awarded).toBe(0);
    // The door row survives as 'qr', self-attributed.
    expect(attendanceRows()).toEqual([
      { event_id: LIVE, user_id: U.going.id, method: 'qr', checked_in_by: null },
    ]);
    expect(
      h.db.prepare('SELECT COUNT(*) AS n FROM org_point_ledger WHERE user_id = ?').get(U.going.id),
    ).toEqual({ n: 1 });
  });

  it('GET /events/:id carries the door window and viewer_checked_in for the pass entry point', async () => {
    const detail = async () => (await h.json(U.going.email, 'GET', `/events/${LIVE}`)).body;
    const before = await detail();
    expect(before.checkin).toMatchObject({ is_open: true, paused: false });
    expect(before.viewer_checked_in).toBe(false);

    await scanMember(U.editor, await mintPass(U.going));
    expect((await detail()).viewer_checked_in).toBe(true);
    expect((await h.json(U.going.email, 'GET', `/events/${LATER}`)).body.checkin.is_open).toBe(
      false,
    );

    // No host org, no door.
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime)
         VALUES (23, 'user_created', 'e23', 'Personal', ?, ?)`,
      )
      .run(hoursFromNow(-0.5), hoursFromNow(1));
    const personal = (await h.json(U.going.email, 'GET', '/events/23')).body;
    expect(personal.checkin).toBeNull();
    expect(personal.viewer_checked_in).toBe(false);
  });

  it('verifies with the clock: a pass dies exactly at its expiry', async () => {
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);
    const { pass, expiresAtMs } = await signMemberPass(JWT_SECRET, 9, t0);
    expect(await verifyMemberPass(JWT_SECRET, pass, expiresAtMs - 1)).toEqual({
      ok: true,
      userId: 9,
    });
    expect(await verifyMemberPass(JWT_SECRET, pass, expiresAtMs)).toEqual({
      ok: false,
      error: 'PASS_EXPIRED',
    });
  });
});
