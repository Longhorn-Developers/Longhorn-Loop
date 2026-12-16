/**
 * Home building (LOOP-340): Edit Profile saves a UT building code, GET
 * /users/me resolves it to a name and position, and the org events rows carry
 * the venue's building -- the two ends My Orgs' "N min walk from GDC" joins.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 720;
const U = { me: { id: 1, email: 'me@utexas.edu' } };

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('home building (LOOP-340)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
  });

  const setHome = (home_building: unknown) =>
    h.json(U.me.email, 'PATCH', '/users/me/profile', { home_building });
  const me = async () => (await h.json(U.me.email, 'GET', '/users/me')).body.user;

  it('lists the buildings for the picker, signed in only', async () => {
    const res = await h.json(U.me.email, 'GET', '/users/buildings');
    expect(res.status).toBe(200);
    expect(res.body.buildings.length).toBeGreaterThan(100);
    expect(res.body.buildings.find((b: any) => b.code === 'GDC')).toEqual({
      code: 'GDC',
      name: expect.any(String),
    });
    expect((await h.json(null, 'GET', '/users/buildings')).status).toBe(401);
  });

  it('saves a code in the list casing and resolves it on /users/me', async () => {
    expect((await setHome('gdc')).status).toBe(200);
    const user = await me();
    expect(user.home_building).toBe('GDC');
    expect(user.home_building_detail).toEqual({
      code: 'GDC',
      name: expect.any(String),
      latitude: expect.any(Number),
      longitude: expect.any(Number),
    });
  });

  it('refuses a code that is not a building, and leaves the old one', async () => {
    await setHome('GDC');
    const res = await setHome('NOPE');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_HOME_BUILDING');
    expect((await setHome(42)).status).toBe(400);
    expect((await me()).home_building).toBe('GDC');
  });

  it('clears with null or an empty string, and an unrelated save keeps it', async () => {
    await setHome('GDC');
    await h.json(U.me.email, 'PATCH', '/users/me/profile', { bio: 'hi' });
    expect((await me()).home_building).toBe('GDC');
    await setHome(null);
    expect((await me()).home_building_detail).toBeNull();
    await setHome('GDC');
    await setHome('');
    expect((await me()).home_building).toBeNull();
  });

  it('gives org events rows the venue building, or null when none resolves', async () => {
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id,
                           location_full)
       VALUES (?, 'user_created', ?, 'GM', ?, ?, ?)`,
    );
    insert.run(40, 'e40', hoursFromNow(5), ORG, 'WEL 2.224');
    insert.run(41, 'e41', hoursFromNow(6), ORG, 'Zoom');
    const res = await h.json(U.me.email, 'GET', `/orgs/${ORG}/profile/events?tab=upcoming`);
    const byId = new Map<number, any>(res.body.events.map((e: any) => [e.id, e]));
    expect(byId.get(40).venue_building.code).toBe('WEL');
    expect(byId.get(41).venue_building).toBeNull();
  });
});
