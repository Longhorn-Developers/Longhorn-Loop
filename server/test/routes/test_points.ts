/**
 * Org points program (LOOP-369), through the real Worker app against SQLite
 * built from schema.sql (harness.ts).
 *
 * Pins: configuring the program is admin-only (editors read); the first enable
 * seeds the defaults exactly once; an auto_checkin category awards on check-in
 * and the ledger's UNIQUE (org, user, event) keeps it to one award however
 * the check-in happens; undo removes only the check-in's own award; a
 * photo-proof category or a disabled program awards nothing; an event can
 * only take its own org's category; and totals / tiers reach Your Points, the
 * member list and My Orgs -- and vanish from all three when the program is off.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { checkinSlot, signCheckinToken } from '../../src/lib/checkinToken';
import {
  createHarness,
  DatabaseSync,
  hoursFromNow,
  JWT_SECRET,
  seedUsers,
  type Harness,
} from './harness';

const ORG = 800;
const OTHER_ORG = 801;
const LIVE = 30; // check-in window open
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  rival: { id: 3, email: 'rival@utexas.edu' }, // admin of OTHER_ORG
  member: { id: 4, email: 'member@utexas.edu' },
  outsider: { id: 5, email: 'outsider@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('points program (LOOP-369)', () => {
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
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source) VALUES
           (?, ?, 'officer'), (?, ?, 'officer'), (?, ?, 'open'), (?, ?, 'officer')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.member.id, OTHER_ORG, U.rival.id);
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                             host_organization_id)
         VALUES (?, 'user_created', 'e30', 'GM', ?, ?, ?)`,
      )
      .run(LIVE, hoursFromNow(-0.5), hoursFromNow(1), ORG);
  });

  const enable = (on = true) =>
    h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: on });
  const categoryId = (name: string, org = ORG) =>
    h.db.prepare('SELECT id FROM org_point_categories WHERE org_id = ? AND name = ?').get(org, name)
      ?.id as number;
  const setCategory = (name: string | null) =>
    h.json(U.editor.email, 'PATCH', `/events/${LIVE}`, {
      point_category_id: name === null ? null : categoryId(name),
    });
  const ledger = () =>
    h.db
      .prepare('SELECT user_id, event_id, points, source FROM org_point_ledger ORDER BY id')
      .all();
  const scan = async (who: { email: string }) => {
    const token = await signCheckinToken(JWT_SECRET, LIVE, checkinSlot(Date.now()));
    return h.json(who.email, 'POST', `/events/${LIVE}/checkin`, { token });
  };

  it('lets the team read the program and only admins change it', async () => {
    const read = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/points/settings`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ settings: { enabled: false }, can_manage: false });

    expect(
      (await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: true }))
        .status,
    ).toBe(403);
    expect((await h.json(U.member.email, 'GET', `/orgs/${ORG}/points/settings`)).status).toBe(403);
    expect(
      (await h.json(U.rival.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: true }))
        .status,
    ).toBe(403);
    expect(
      (
        await h.json(U.editor.email, 'POST', `/orgs/${ORG}/points/tiers`, {
          name: 'Platinum',
          min_points: 500,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await h.json(U.editor.email, 'POST', `/orgs/${ORG}/points/categories`, {
          name: 'Hack',
          points: 5,
          rule: 'auto_checkin',
        })
      ).status,
    ).toBe(403);
  });

  it('seeds the default tiers and categories on the first enable only', async () => {
    const on = await enable();
    expect(on.status).toBe(200);
    expect(on.body.settings).toEqual({ enabled: true, seeded: true });
    expect(
      on.body.tiers.map((t: { name: string; min_points: number }) => [t.name, t.min_points]),
    ).toEqual([
      ['Bronze', 0],
      ['Silver', 100],
      ['Gold', 250],
    ]);
    expect(on.body.categories).toHaveLength(5);
    expect(on.body.categories[3]).toMatchObject({
      name: 'Service & volunteering',
      points: 30,
      rule: 'photo_proof',
    });

    await h.json(
      U.admin.email,
      'DELETE',
      `/orgs/${ORG}/points/categories/${categoryId('Socials')}`,
    );
    await enable(false);
    const again = await enable(true);
    expect(again.body.categories).toHaveLength(4);
    expect(again.body.tiers).toHaveLength(3);
  });

  it('manages tiers per org, refusing duplicate thresholds and other orgs’ ids', async () => {
    await enable();
    const created = await h.json(U.admin.email, 'POST', `/orgs/${ORG}/points/tiers`, {
      name: 'Platinum',
      min_points: 500,
    });
    expect(created.status).toBe(201);
    expect(created.body.tier).toMatchObject({ name: 'Platinum', min_points: 500 });

    const dup = await h.json(U.admin.email, 'POST', `/orgs/${ORG}/points/tiers`, {
      name: 'Silver 2',
      min_points: 100,
    });
    expect(dup.status).toBe(409);

    // The rival admin can't edit this org's tier through their own org's URL.
    const crossOrg = await h.json(
      U.rival.email,
      'PATCH',
      `/orgs/${OTHER_ORG}/points/tiers/${created.body.tier.id}`,
      { name: 'Hijacked' },
    );
    expect(crossOrg.status).toBe(404);
  });

  it('awards an auto category once per check-in and takes it back on undo', async () => {
    await enable();
    expect((await setCategory('General meetings')).status).toBe(200);

    const first = await scan(U.member);
    expect(first.body.points_awarded).toBe(10);
    // Idempotent: a second scan and an officer's manual check-in add nothing.
    expect((await scan(U.member)).body.points_awarded).toBe(0);
    const manual = await h.json(
      U.editor.email,
      'POST',
      `/events/${LIVE}/attendance/${U.member.id}`,
    );
    expect(manual.body.points_awarded).toBe(0);
    expect(ledger()).toEqual([
      { user_id: U.member.id, event_id: LIVE, points: 10, source: 'checkin' },
    ]);

    // The UNIQUE constraint itself, not just the route, refuses a second row.
    expect(() =>
      h.db
        .prepare(
          `INSERT INTO org_point_ledger (org_id, user_id, event_id, points, source)
           VALUES (?, ?, ?, 10, 'manual')`,
        )
        .run(ORG, U.member.id, LIVE),
    ).toThrow(/UNIQUE/);

    const undo = await h.json(
      U.editor.email,
      'DELETE',
      `/events/${LIVE}/attendance/${U.member.id}`,
    );
    expect(undo.body).toEqual({ removed: true, points_revoked: true });
    expect(ledger()).toEqual([]);
  });

  it('undo leaves an approved request’s points alone', async () => {
    await enable();
    await setCategory('General meetings');
    h.db
      .prepare(
        `INSERT INTO org_point_ledger (org_id, user_id, event_id, points, source)
         VALUES (?, ?, ?, 10, 'request')`,
      )
      .run(ORG, U.member.id, LIVE);
    await h.json(U.editor.email, 'POST', `/events/${LIVE}/attendance/${U.member.id}`);
    await h.json(U.editor.email, 'DELETE', `/events/${LIVE}/attendance/${U.member.id}`);
    expect(ledger()).toEqual([
      { user_id: U.member.id, event_id: LIVE, points: 10, source: 'request' },
    ]);
  });

  it('awards nothing for a photo-proof category or with the program off', async () => {
    await enable();
    await setCategory('Competitions');
    expect((await scan(U.member)).body.points_awarded).toBe(0);
    await h.json(U.editor.email, 'DELETE', `/events/${LIVE}/attendance/${U.member.id}`);

    await setCategory('Workshops');
    await enable(false);
    expect((await scan(U.member)).body.points_awarded).toBe(0);
    expect(ledger()).toEqual([]);
  });

  it("refuses another org's category on an event", async () => {
    await enable();
    await h.json(U.rival.email, 'PATCH', `/orgs/${OTHER_ORG}/points/settings`, { enabled: true });
    const res = await h.json(U.editor.email, 'PATCH', `/events/${LIVE}`, {
      point_category_id: categoryId('Workshops', OTHER_ORG),
    });
    expect(res.status).toBe(400);
    expect(res.body.fields.point_category_id).toBeDefined();

    const ok = await setCategory('Workshops');
    expect(ok.body.event.point_category_id).toBe(categoryId('Workshops'));
    expect((await setCategory(null)).body.event.point_category_id).toBeNull();
  });

  it('shows totals and tiers to the member, the roster and My Orgs, only while on', async () => {
    await enable();
    await setCategory('Workshops');
    await scan(U.member);
    h.db
      .prepare(
        `INSERT INTO org_point_ledger (org_id, user_id, event_id, points, source)
         VALUES (?, ?, NULL, 95, 'manual')`,
      )
      .run(ORG, U.member.id);

    const mine = await h.json(U.member.email, 'GET', `/orgs/${ORG}/me/points`);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({
      enabled: true,
      points: 115,
      tier: { name: 'Silver', min_points: 100 },
      next_tier: { name: 'Gold', points_to_next: 135 },
    });
    expect(mine.body.by_category).toEqual(
      expect.arrayContaining([
        { category_id: null, name: 'Other', points: 95, count: 1 },
        { category_id: categoryId('Workshops'), name: 'Workshops', points: 20, count: 1 },
      ]),
    );
    expect(mine.body.history[0].source).toBeDefined();
    expect((await h.json(U.outsider.email, 'GET', `/orgs/${ORG}/me/points`)).status).toBe(403);

    const roster = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/memberships`);
    const row = roster.body.members.find(
      (m: { user: { id: number } }) => m.user.id === U.member.id,
    );
    expect(row).toMatchObject({ points: 115, points_status: 'Silver' });
    expect(roster.body.points_enabled).toBe(true);

    const joined = await h.json(U.member.email, 'GET', `/orgs/joined`);
    expect(joined.body.organizations[0]).toMatchObject({ id: ORG, points: 115, tier: 'Silver' });
    const officer = await h.json(U.admin.email, 'GET', `/orgs/mine`);
    expect(officer.body.organizations[0]).toMatchObject({ id: ORG, points: 0, tier: 'Bronze' });

    await enable(false);
    expect((await h.json(U.member.email, 'GET', `/orgs/${ORG}/me/points`)).body).toMatchObject({
      enabled: false,
      points: null,
    });
    const hidden = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/memberships`);
    expect(
      hidden.body.members.every(
        (m: { points: unknown; points_status: unknown }) =>
          m.points === null && m.points_status === null,
      ),
    ).toBe(true);
    expect((await h.json(U.member.email, 'GET', `/orgs/joined`)).body.organizations[0].points).toBe(
      null,
    );
    // Nothing was deleted.
    expect(ledger()).toHaveLength(2);
  });

  it('counts active members per tier band in settings and the tier list (LOOP-369)', async () => {
    await enable();
    const award = (userId: number, points: number) =>
      h.db
        .prepare(
          `INSERT INTO org_point_ledger (org_id, user_id, event_id, points, source)
           VALUES (?, ?, NULL, ?, 'manual')`,
        )
        .run(ORG, userId, points);
    award(U.member.id, 200);
    award(U.member.id, 60); // 260 all-time: Gold, summed across rows
    award(U.editor.id, 99); // one short of Silver: still Bronze
    // Points left behind by someone who is no longer a member count nowhere.
    award(U.outsider.id, 150);

    const counts = (tiers: { name: string; member_count: number }[]) =>
      Object.fromEntries(tiers.map((t) => [t.name, t.member_count]));
    const settings = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/points/settings`);
    expect(counts(settings.body.tiers)).toEqual({ Bronze: 2, Silver: 0, Gold: 1 });
    const list = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/points/tiers`);
    expect(counts(list.body.tiers)).toEqual({ Bronze: 2, Silver: 0, Gold: 1 });
  });

  it("lists each console event's point category (LOOP-369/365)", async () => {
    await enable();
    await setCategory('Workshops');
    const row = async () =>
      (await h.json(U.editor.email, 'GET', `/orgs/${ORG}/events?tab=upcoming`)).body.events.find(
        (e: { id: number }) => e.id === LIVE,
      );
    expect(await row()).toMatchObject({
      point_category_id: categoryId('Workshops'),
      point_category_name: 'Workshops',
      point_category_points: 20,
    });
    await setCategory(null);
    expect(await row()).toMatchObject({
      point_category_id: null,
      point_category_name: null,
      point_category_points: null,
    });
  });
});
