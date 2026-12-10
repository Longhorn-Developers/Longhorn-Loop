/**
 * Manual point awards (LOOP-383), through the real Worker app against SQLite
 * built from schema.sql (harness.ts).
 *
 * Pins: awarding is the org team's (admins and editors, never yourself, never
 * an outsider); the target must be an active member or an officer; the
 * program must be on; points are a bounded non-zero integer and a reason is
 * required; a deduction that would take a total below 0 is rejected rather
 * than clamped; the row is source 'manual' with awarded_by and reason; the
 * reason reaches Your Points history; the member is notified.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, seedUsers, type Harness } from './harness';

const ORG = 950;
const OTHER_ORG = 951;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  rival: { id: 3, email: 'rival@utexas.edu' }, // admin of OTHER_ORG
  member: { id: 4, email: 'member@utexas.edu' },
  left: { id: 5, email: 'left@utexas.edu' }, // left the org: membership row deleted
  outsider: { id: 6, email: 'outsider@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('manual point awards (LOOP-383)', () => {
  let h: Harness;

  beforeEach(async () => {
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
           (?, ?, 'officer'), (?, ?, 'officer'), (?, ?, 'open')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.member.id);
    // Points they earned before leaving stay in the ledger (all-time), but
    // they can't be awarded more until they rejoin.
    h.db
      .prepare(
        `INSERT INTO org_point_ledger (org_id, user_id, points, source) VALUES (?, ?, 10, 'manual')`,
      )
      .run(ORG, U.left.id);
    expect(
      (await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: true }))
        .status,
    ).toBe(200);
  });

  const award = (who: { email: string }, body: Record<string, unknown>, org = ORG) =>
    h.json(who.email, 'POST', `/orgs/${org}/points/awards`, body);
  const categoryId = (name: string, org = ORG) =>
    h.db.prepare('SELECT id FROM org_point_categories WHERE org_id = ? AND name = ?').get(org, name)
      ?.id as number;
  const ledger = () =>
    h.db
      .prepare(
        `SELECT user_id, event_id, category_id, points, source, awarded_by, reason
           FROM org_point_ledger WHERE user_id <> ? ORDER BY id`,
      )
      .all(U.left.id);

  it('awards by hand: ledger row, new total and tier, history and notification', async () => {
    const res = await award(U.editor, {
      user_id: U.member.id,
      points: 120,
      category_id: categoryId('Socials'),
      reason: '  Ran the bake sale  ',
    });
    expect(res.status).toBe(201);
    expect(res.body.points).toBe(120);
    expect(res.body.tier.name).toBe('Silver');
    expect(res.body.entry).toMatchObject({
      points: 120,
      source: 'manual',
      reason: 'Ran the bake sale',
      awarded_by: U.editor.id,
      category: { id: categoryId('Socials'), name: 'Socials' },
    });
    expect(ledger()).toEqual([
      {
        user_id: U.member.id,
        event_id: null,
        category_id: categoryId('Socials'),
        points: 120,
        source: 'manual',
        awarded_by: U.editor.id,
        reason: 'Ran the bake sale',
      },
    ]);

    const mine = await h.json(U.member.email, 'GET', `/orgs/${ORG}/me/points`);
    expect(mine.body.points).toBe(120);
    expect(mine.body.history[0]).toMatchObject({
      source: 'manual',
      reason: 'Ran the bake sale',
      event: null,
    });

    const note = h.db
      .prepare('SELECT type, title, subtitle, org_id FROM notifications WHERE user_id = ?')
      .all(U.member.id);
    expect(note).toEqual([
      expect.objectContaining({ type: 'org_points_awarded', title: 'AIAA', org_id: ORG }),
    ]);
    expect(note[0].subtitle).toContain('120');
  });

  it('deducts, and rejects a deduction that would go below zero instead of clamping', async () => {
    await award(U.admin, { user_id: U.member.id, points: 30, reason: 'Helped at tabling' });
    const ok = await award(U.admin, { user_id: U.member.id, points: -10, reason: 'Late dues' });
    expect(ok.status).toBe(201);
    expect(ok.body.points).toBe(20);

    const tooFar = await award(U.admin, { user_id: U.member.id, points: -21, reason: 'No-show' });
    expect(tooFar.status).toBe(409);
    expect(tooFar.body).toEqual({ error: 'WOULD_GO_NEGATIVE', points: 20 });
    expect(ledger().map((r: { points: number }) => r.points)).toEqual([30, -10]);

    // Exactly to zero is allowed.
    expect(
      (await award(U.admin, { user_id: U.member.id, points: -20, reason: 'Reset' })).body.points,
    ).toBe(0);
  });

  it('lets officers award each other but never themselves', async () => {
    expect(
      (await award(U.admin, { user_id: U.editor.id, points: 5, reason: 'Ran check-in' })).status,
    ).toBe(201);
    const self = await award(U.admin, { user_id: U.admin.id, points: 5, reason: 'Me' });
    expect(self.status).toBe(403);
    expect(self.body.error).toBe('CANNOT_AWARD_SELF');
  });

  it('is the org team only, and targets active members or officers of this org', async () => {
    const body = { user_id: U.member.id, points: 5, reason: 'x' };
    expect((await award(U.member, { ...body, user_id: U.admin.id })).status).toBe(403);
    expect((await award(U.outsider, body)).status).toBe(403);
    expect((await award(U.rival, body)).status).toBe(403);

    for (const who of [U.left, U.outsider, U.rival]) {
      const res = await award(U.admin, { ...body, user_id: who.id });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('MEMBER_NOT_FOUND');
    }
    expect(ledger()).toEqual([]);
  });

  it('validates points, reason and category', async () => {
    const bad = async (body: Record<string, unknown>, field: string) => {
      const res = await award(U.admin, { user_id: U.member.id, points: 5, reason: 'x', ...body });
      expect(res.status).toBe(400);
      expect(res.body.fields[field]).toBeDefined();
    };
    await bad({ points: 0 }, 'points');
    await bad({ points: 1.5 }, 'points');
    await bad({ points: '5' }, 'points');
    await bad({ points: 1001 }, 'points');
    await bad({ points: -1001 }, 'points');
    await bad({ reason: undefined }, 'reason');
    await bad({ reason: '   ' }, 'reason');
    await bad({ reason: 'x'.repeat(201) }, 'reason');
    await bad({ user_id: undefined }, 'user_id');
    await bad({ category_id: categoryId('Socials', OTHER_ORG) ?? 999999 }, 'category_id');
    expect(
      (await award(U.admin, { user_id: U.member.id, points: 1000, reason: 'x'.repeat(200) }))
        .status,
    ).toBe(201);
  });

  it('is refused while the program is off', async () => {
    await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/points/settings`, { enabled: false });
    const res = await award(U.admin, { user_id: U.member.id, points: 5, reason: 'x' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('POINTS_DISABLED');
    expect(ledger()).toEqual([]);
  });
});
