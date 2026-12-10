/**
 * POST /orgs/:orgId/transfer -- Transfer presidency (LOOP-362).
 *
 * "Done when: transfer is atomic and an editor can't trigger it." Pins both,
 * plus the target rules (must be an officer of THIS org, not the caller) and
 * that the org never ends up with zero admins.
 *
 * Atomicity is checked by making the second statement of the batch fail (a
 * trigger aborts the caller's demotion) and asserting the first one -- the
 * target's promotion -- was rolled back with it. harness.ts runs batch() in a
 * transaction, as D1 does.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, seedUsers, type Harness } from './harness';

const ORG = 800;
const OTHER = 801;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  outsider: { id: 3, email: 'outsider@utexas.edu' },
  elsewhere: { id: 4, email: 'elsewhere@utexas.edu' }, // officer of another org
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('transfer presidency (LOOP-362)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'AIAA', OTHER, 'Other');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES
           (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'admin')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, OTHER, U.elsewhere.id);
  });

  const roles = () =>
    Object.fromEntries(
      h.db
        .prepare('SELECT user_id, role FROM org_members WHERE org_id = ?')
        .all(ORG)
        .map((r: any) => [r.user_id, r.role]),
    );
  const transfer = (who: { email: string }, userId: unknown) =>
    h.json(who.email, 'POST', `/orgs/${ORG}/transfer`, { user_id: userId });

  it('swaps admin and editor and notifies the new admin', async () => {
    const res = await transfer(U.admin, U.editor.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      transferred: true,
      admin_user_id: U.editor.id,
      previous_admin_user_id: U.admin.id,
    });
    expect(roles()).toEqual({ [U.admin.id]: 'editor', [U.editor.id]: 'admin' });
    expect(
      h.db.prepare('SELECT type FROM notifications WHERE user_id = ?').all(U.editor.id),
    ).toEqual([{ type: 'org_role_change' }]);
  });

  it('refuses editors, outsiders, self, and non-officers of this org', async () => {
    expect((await transfer(U.editor, U.admin.id)).status).toBe(403);
    expect((await transfer(U.outsider, U.editor.id)).status).toBe(403);
    expect((await transfer(U.admin, U.admin.id)).body.error).toBe('CANNOT_TRANSFER_TO_SELF');
    expect((await transfer(U.admin, U.outsider.id)).body.error).toBe('MEMBER_NOT_FOUND');
    expect((await transfer(U.admin, U.elsewhere.id)).body.error).toBe('MEMBER_NOT_FOUND');
    expect((await transfer(U.admin, 'abc')).body.error).toBe('INVALID_USER_ID');
    expect(roles()).toEqual({ [U.admin.id]: 'admin', [U.editor.id]: 'editor' });
  });

  it('is atomic: a failure demoting the caller undoes the promotion', async () => {
    h.db.exec(`CREATE TRIGGER fail_demotion BEFORE UPDATE OF role ON org_members
               WHEN NEW.role = 'editor' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    const res = await h.call(U.admin.email, 'POST', `/orgs/${ORG}/transfer`, {
      user_id: U.editor.id,
    });
    expect(res.status).toBe(500);
    expect(roles()).toEqual({ [U.admin.id]: 'admin', [U.editor.id]: 'editor' });
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM notifications').get().c).toBe(0);
  });

  it('keeps the caller an admin if the target disappears mid-transfer', async () => {
    // Simulates the target being removed between the check and the batch:
    // the promotion matches no row, so the guarded demotion must not fire.
    h.db.exec(`CREATE TRIGGER vanish BEFORE UPDATE OF role ON org_members
               WHEN NEW.role = 'admin' AND OLD.user_id = ${U.editor.id}
               BEGIN SELECT RAISE(IGNORE); END;`);
    const res = await transfer(U.admin, U.editor.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('TRANSFER_FAILED');
    expect(roles()[U.admin.id]).toBe('admin');
  });
});
