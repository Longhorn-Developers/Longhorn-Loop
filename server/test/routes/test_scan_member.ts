/**
 * "Scan a member" (LOOP-363/366): GET /users/me/checkin-pass mints a signed,
 * short-lived personal pass; POST /events/:id/checkin/scan-member lets the
 * host org's officers check its holder in.
 *
 * Pins: a valid pass checks in once with the manual-path method; an expired
 * or tampered pass is refused; an officer of a DIFFERENT org can't use a
 * genuine pass; the window's times are enforced (but Pause is not); and a
 * second scan is idempotent.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MEMBER_PASS_TTL_MS, parseMemberPass } from '../../../shared/checkin';
import { signMemberPass, verifyMemberPass } from '../../src/lib/checkinToken';
import {
  createHarness,
  DatabaseSync,
  hoursFromNow,
  JWT_SECRET,
  seedUsers,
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
