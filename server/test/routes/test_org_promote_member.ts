/**
 * Promote a regular member to officer (LOOP-378): POST /orgs/:orgId/members,
 * through the real Worker app against SQLite built from schema.sql
 * (harness.ts).
 *
 * Pins: admins only; the target must be an active member of THIS org (anyone
 * else still needs the email invite); an existing officer is 409 rather than
 * a silent role change; the officer row and the org_role_change notification
 * (with org_id) land together; the membership row is left untouched.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, seedUsers, type Harness } from './harness';

const ORG = 730;
const OTHER_ORG = 731;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
  elsewhere: { id: 4, email: 'elsewhere@utexas.edu' }, // member of another org only
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('promote a member to officer (LOOP-378)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'AIAA', OTHER_ORG, 'Other');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source, joined_at) VALUES
           (?, ?, 'officer', '2026-01-01T00:00:00.000Z'),
           (?, ?, 'officer', '2026-01-01T00:00:00.000Z'),
           (?, ?, 'request', '2026-03-04T05:06:07.000Z'),
           (?, ?, 'open', '2026-01-01T00:00:00.000Z')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.member.id, OTHER_ORG, U.elsewhere.id);
  });

  const promote = (who: { email: string }, body: unknown) =>
    h.json(who.email, 'POST', `/orgs/${ORG}/members`, body);
  const officerRole = (userId: number) =>
    h.db.prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?').get(ORG, userId)
      ?.role ?? null;
  const notifications = (userId: number) =>
    h.db
      .prepare('SELECT type, title, subtitle, org_id FROM notifications WHERE user_id = ?')
      .all(userId);

  it('lets an admin make a member an editor, and tells them', async () => {
    const res = await promote(U.admin, { user_id: U.member.id, role: 'editor' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ user_id: U.member.id, role: 'editor' });
    expect(officerRole(U.member.id)).toBe('editor');
    expect(notifications(U.member.id)).toEqual([
      {
        type: 'org_role_change',
        title: 'AIAA',
        subtitle: 'You are now an editor of this organization.',
        org_id: ORG,
      },
    ]);
    // How and when they joined is unchanged.
    expect(
      h.db
        .prepare('SELECT source, joined_at FROM org_memberships WHERE org_id = ? AND user_id = ?')
        .get(ORG, U.member.id),
    ).toEqual({ source: 'request', joined_at: '2026-03-04T05:06:07.000Z' });

    // They now show up on the officer list.
    const team = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/members`);
    expect(team.body.members.map((m: any) => m.id)).toContain(U.member.id);
  });

  it('can promote straight to admin', async () => {
    expect((await promote(U.admin, { user_id: U.member.id, role: 'admin' })).status).toBe(201);
    expect(officerRole(U.member.id)).toBe('admin');
    expect(notifications(U.member.id)[0].subtitle).toBe(
      'You are now an admin of this organization.',
    );
  });

  it('is admin only', async () => {
    const res = await promote(U.editor, { user_id: U.member.id, role: 'editor' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('FORBIDDEN');
    expect(officerRole(U.member.id)).toBeNull();
    expect((await promote(U.member, { user_id: U.member.id, role: 'admin' })).status).toBe(403);
  });

  it('refuses non-members, existing officers and bad input without side effects', async () => {
    const stranger = await promote(U.admin, { user_id: U.elsewhere.id, role: 'editor' });
    expect(stranger.status).toBe(404);
    expect(stranger.body.error).toBe('MEMBERSHIP_NOT_FOUND');

    const already = await promote(U.admin, { user_id: U.editor.id, role: 'admin' });
    expect(already.status).toBe(409);
    expect(already.body).toEqual({ error: 'ALREADY_OFFICER', role: 'editor' });
    expect(officerRole(U.editor.id)).toBe('editor');

    expect((await promote(U.admin, { user_id: U.member.id, role: 'owner' })).body.error).toBe(
      'INVALID_ROLE',
    );
    expect((await promote(U.admin, { role: 'editor' })).body.error).toBe('INVALID_USER_ID');
    expect(notifications(U.member.id)).toEqual([]);
    expect(notifications(U.editor.id)).toEqual([]);
  });
});
