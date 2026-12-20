/**
 * Settings > Blocked accounts: GET /users/me/blocks, and the blocker-only
 * `blocked_by_you` stub on the profile 404.
 *
 * Before these, a block was permanent in practice: DELETE /users/:id/block
 * existed, but the blocked profile 404s and nothing listed who you had
 * blocked, so there was nowhere to press Unblock. Driven through the WHOLE
 * Worker (harness.ts / worker.fetch) rather than userRoutes alone, because one
 * of the things worth pinning is route order: /me/blocks must reach its own
 * handler, not fall into a "/:userId/..." pattern with userId = "me".
 *
 * The weight, as in test_public_profiles.ts, is on what the BLOCKED party
 * must never see: the list is one-directional, and the profile 404 they get
 * is still the plain one.
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard, same as its siblings.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, seedUsers, type Harness } from './harness';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const U = {
  me: { id: 1, email: 'me@utexas.edu' },
  todd: { id: 2, email: 'todd@utexas.edu' },
  sam: { id: 3, email: 'sam@utexas.edu' },
  bystander: { id: 4, email: 'by@utexas.edu' },
};

describeOrSkip('blocked accounts list + unblock path', () => {
  let h: Harness;

  const block = (by: { email: string }, target: { id: number }) =>
    h.json(by.email, 'POST', `/users/${target.id}/block`);
  const unblock = (by: { email: string }, target: { id: number }) =>
    h.json(by.email, 'DELETE', `/users/${target.id}/block`);
  const list = (as: { email: string } | null) =>
    h.json(as?.email ?? null, 'GET', '/users/me/blocks');

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db
      .prepare('UPDATE users SET profile_photo_url = ?, year_classification = ? WHERE id = ?')
      .run('https://cdn.test/todd.png', 'Junior', U.todd.id);
  });

  describe('GET /users/me/blocks', () => {
    it('requires a signed-in caller', async () => {
      expect((await list(null)).status).toBe(401);
    });

    it('is an empty list before anyone is blocked', async () => {
      const res = await list(U.me);
      expect(res.status).toBe(200);
      expect(res.body.users).toEqual([]);
    });

    it('lists the people I blocked, with the fields a people row renders', async () => {
      await block(U.me, U.todd);
      const res = await list(U.me);
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(1);
      expect(res.body.users[0]).toMatchObject({
        id: U.todd.id,
        first_name: 'Todd',
        last_name: 'Test',
        year_classification: 'Junior',
        profile_photo_url: 'https://cdn.test/todd.png',
        avatar: null,
        avatar_config: null,
      });
      expect(typeof res.body.users[0].blocked_at).toBe('string');
      // Never the email: this is the same public subset as a profile.
      expect(res.body.users[0]).not.toHaveProperty('email');
    });

    it('orders most recently blocked first', async () => {
      await block(U.me, U.todd);
      await block(U.me, U.sam);
      // datetime('now') has one-second resolution, so pin the order explicitly
      // rather than racing the clock.
      h.db
        .prepare('UPDATE user_blocks SET created_at = ? WHERE blocked_user_id = ?')
        .run('2026-01-01 00:00:00', U.todd.id);
      h.db
        .prepare('UPDATE user_blocks SET created_at = ? WHERE blocked_user_id = ?')
        .run('2026-02-01 00:00:00', U.sam.id);
      const ids = (await list(U.me)).body.users.map((u: { id: number }) => u.id);
      expect(ids).toEqual([U.sam.id, U.todd.id]);
    });

    it('does NOT list people who blocked me', async () => {
      // The safety-critical case. Listing the reverse direction would be the
      // "they blocked you" signal the mutual 404 exists to withhold, and I
      // couldn't lift that block anyway.
      await block(U.todd, U.me);
      expect((await list(U.me)).body.users).toEqual([]);
      expect((await list(U.todd)).body.users.map((u: { id: number }) => u.id)).toEqual([U.me.id]);
    });

    it('is scoped to the caller', async () => {
      await block(U.me, U.todd);
      expect((await list(U.bystander)).body.users).toEqual([]);
    });

    it('drops the row once unblocked', async () => {
      await block(U.me, U.todd);
      expect((await unblock(U.me, U.todd)).status).toBe(200);
      expect((await list(U.me)).body.users).toEqual([]);
    });

    it('is not shadowed by a /:userId route', async () => {
      // "me" is not a number: if a /:userId pattern caught this first it would
      // answer INVALID_USER_ID (400) instead of the list.
      const res = await list(U.me);
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty('error');
    });
  });

  describe('profile 404 for the blocker', () => {
    it('carries blocked_by_you and a name/avatar stub for the person I blocked', async () => {
      await block(U.me, U.todd);
      const res = await h.json(U.me.email, 'GET', `/users/${U.todd.id}/profile`);
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('USER_NOT_FOUND');
      expect(res.body.blocked_by_you).toBe(true);
      expect(res.body.user).toEqual({
        id: U.todd.id,
        first_name: 'Todd',
        last_name: 'Test',
        avatar: null,
        avatar_config: null,
        profile_photo_url: 'https://cdn.test/todd.png',
      });
    });

    it('stays a plain 404 for the BLOCKED party', async () => {
      // Byte-for-byte what a missing user gets: no flag, no stub.
      await block(U.me, U.todd);
      const blocked = await h.json(U.todd.email, 'GET', `/users/${U.me.id}/profile`);
      const missing = await h.json(U.todd.email, 'GET', '/users/9999/profile');
      expect(blocked.status).toBe(404);
      expect(blocked.body).toEqual({ error: 'USER_NOT_FOUND' });
      expect(blocked.body).toEqual(missing.body);
    });

    it('serves the full profile again after unblocking', async () => {
      await block(U.me, U.todd);
      await unblock(U.me, U.todd);
      const res = await h.json(U.me.email, 'GET', `/users/${U.todd.id}/profile`);
      expect(res.status).toBe(200);
      expect(res.body.blocked).toBe(false);
      expect(res.body.user.id).toBe(U.todd.id);
    });

    it('cannot be used by the blocked party to lift the block', async () => {
      await block(U.me, U.todd);
      await unblock(U.todd, U.me);
      expect((await list(U.me)).body.users.map((u: { id: number }) => u.id)).toEqual([U.todd.id]);
      expect((await h.json(U.todd.email, 'GET', `/users/${U.me.id}/profile`)).status).toBe(404);
    });
  });
});
