/**
 * Dues tracking (LOOP-340): officers set dues and mark members paid; members
 * see unpaid dues on GET /orgs/mine/dues until marked. Loop never takes money.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, seedUsers, type Harness } from './harness';

const ORG = 730;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
  stranger: { id: 4, email: 'stranger@utexas.edu' },
};
const DUES = {
  amount_cents: 2000,
  label: 'Fall semester',
  due_date: '2026-12-18',
  payment_url: 'venmo.com/u/aiaa',
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org dues tracking (LOOP-340)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    const ms = h.db.prepare(
      `INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'officer')`,
    );
    for (const u of [U.admin, U.editor, U.member]) ms.run(ORG, u.id);
  });

  const setDues = (who: { email: string }, body: unknown = DUES) =>
    h.json(who.email, 'PUT', `/orgs/${ORG}/dues`, body);
  const mark = (who: { email: string }, userId: number, method = 'PUT') =>
    h.json(who.email, method, `/orgs/${ORG}/dues/payments/${userId}`);
  const mine = async (who: { email: string }) =>
    (await h.json(who.email, 'GET', '/orgs/mine/dues')).body.dues;

  it('lets only admins set or clear dues', async () => {
    expect((await setDues(U.editor)).status).toBe(403);
    expect((await setDues(U.member)).status).toBe(403);
    expect((await setDues(U.stranger)).status).toBe(403);
    const res = await setDues(U.admin);
    expect(res.status).toBe(200);
    expect(res.body.dues).toMatchObject({
      amount_cents: 2000,
      label: 'Fall semester',
      due_date: '2026-12-18',
      payment_url: 'https://venmo.com/u/aiaa',
    });
    expect((await h.json(U.editor.email, 'DELETE', `/orgs/${ORG}/dues`)).status).toBe(403);
  });

  it('validates the amount, date and link', async () => {
    const res = await setDues(U.admin, {
      amount_cents: 0,
      due_date: '2026-02-30',
      payment_url: 'javascript:alert(1)',
    });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.fields).sort()).toEqual([
      'amount_cents',
      'due_date',
      'payment_url',
    ]);
  });

  it('shows the team the roster; members and strangers cannot read it', async () => {
    await setDues(U.admin);
    const res = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/dues`);
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ members: 3, paid: 0, unpaid: 3 });
    expect(res.body.can_manage).toBe(false);
    expect((await h.json(U.member.email, 'GET', `/orgs/${ORG}/dues`)).status).toBe(403);
  });

  it('runs the paid flow: unpaid row, marked paid by an editor, row gone, undo brings it back', async () => {
    expect(await mine(U.member)).toEqual([]);
    await setDues(U.admin);
    const owed = await mine(U.member);
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ amount_cents: 2000, org: { id: ORG, name: 'AIAA' } });

    expect((await mark(U.member, U.member.id)).status).toBe(403); // can't self-mark
    expect((await mark(U.editor, U.member.id)).status).toBe(200);
    expect((await mark(U.editor, U.member.id)).status).toBe(200); // idempotent
    expect(await mine(U.member)).toEqual([]);
    expect((await mine(U.admin)).length).toBe(1); // others still owe

    expect((await mark(U.admin, U.member.id, 'DELETE')).status).toBe(200);
    expect(await mine(U.member)).toHaveLength(1);
  });

  it('refuses marks with no dues or for a non-member', async () => {
    expect((await mark(U.admin, U.member.id)).status).toBe(409);
    await setDues(U.admin);
    expect((await mark(U.admin, U.stranger.id)).status).toBe(404);
  });

  it('keeps marks on edit, and drops them when the period ends', async () => {
    await setDues(U.admin);
    await mark(U.admin, U.member.id);
    await setDues(U.admin, { ...DUES, amount_cents: 2500 });
    expect(await mine(U.member)).toEqual([]);

    expect((await h.json(U.admin.email, 'DELETE', `/orgs/${ORG}/dues`)).status).toBe(200);
    expect(await mine(U.member)).toEqual([]);
    await setDues(U.admin);
    expect(await mine(U.member)).toHaveLength(1);
  });
});
