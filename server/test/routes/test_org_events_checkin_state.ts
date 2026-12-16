/**
 * My Orgs' Up next card (LOOP-340): GET /orgs/:orgId/profile/events carries
 * the door window and whether the CALLER is checked in, so the card can swap
 * "View event" for "Check in" / "Checked in".
 *
 * Pins: the window is checkinWindow's (open for a live event, closed for one
 * tomorrow, none for a cancelled one); viewer_checked_in is per caller, so one
 * member's check-in never reads as another's; a manual check-in counts too.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 700;
const LIVE = 20; // started 30 min ago
const LATER = 21; // tomorrow
const CANCELLED = 22; // live, but cancelled
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  member: { id: 2, email: 'member@utexas.edu' },
  other: { id: 3, email: 'other@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org events: viewer check-in state (LOOP-340)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.admin.id);
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id, status)
       VALUES (?, 'user_created', ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(LIVE, 'e20', 'GM', hoursFromNow(-0.5), hoursFromNow(1), ORG, 'active');
    insert.run(LATER, 'e21', 'Social', hoursFromNow(24), hoursFromNow(26), ORG, 'active');
    insert.run(CANCELLED, 'e22', 'Off', hoursFromNow(-0.5), hoursFromNow(1), ORG, 'cancelled');
  });

  const rows = async (who: { email: string }) => {
    const res = await h.json(who.email, 'GET', `/orgs/${ORG}/profile/events?tab=upcoming`);
    expect(res.status).toBe(200);
    return new Map<number, any>(res.body.events.map((e: any) => [e.id, e]));
  };

  it('reports the door window the scan route enforces', async () => {
    const byId = await rows(U.member);
    expect(byId.get(LIVE).checkin.is_open).toBe(true);
    expect(byId.get(LIVE).checkin.opens_at).toEqual(expect.any(String));
    expect(byId.get(LATER).checkin.is_open).toBe(false);
    expect(Date.parse(byId.get(LATER).checkin.opens_at)).toBeGreaterThan(Date.now());
  });

  it('gives a cancelled event no window', async () => {
    const byId = await rows(U.member);
    // Still listed (the grid shows it as cancelled), but with no door.
    expect(byId.has(CANCELLED)).toBe(true);
    expect(byId.get(CANCELLED).checkin).toBeNull();
  });

  it('reads a paused door as not open', async () => {
    h.db
      .prepare('UPDATE events SET checkin_paused_at = ? WHERE id = ?')
      .run(new Date().toISOString(), LIVE);
    const byId = await rows(U.member);
    expect(byId.get(LIVE).checkin.is_open).toBe(false);
    expect(byId.get(LIVE).checkin.paused).toBe(true);
  });

  it('marks only the caller as checked in, by scan or by hand', async () => {
    expect((await rows(U.member)).get(LIVE).viewer_checked_in).toBe(false);

    h.db
      .prepare(`INSERT INTO event_attendance (event_id, user_id, method) VALUES (?, ?, 'qr')`)
      .run(LIVE, U.member.id);
    expect((await rows(U.member)).get(LIVE).viewer_checked_in).toBe(true);
    expect((await rows(U.other)).get(LIVE).viewer_checked_in).toBe(false);
    expect((await rows(U.member)).get(LATER).viewer_checked_in).toBe(false);

    // The officer's manual check-in route writes the same table.
    const manual = await h.json(U.admin.email, 'POST', `/events/${LIVE}/attendance/${U.other.id}`);
    expect(manual.status).toBeLessThan(300);
    expect((await rows(U.other)).get(LIVE).viewer_checked_in).toBe(true);
  });
});
