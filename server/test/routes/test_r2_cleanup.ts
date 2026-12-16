/**
 * R2 cleanup on account and org deletion (LOOP-382).
 *
 * The property under test is "no orphaned keys": after a delete, every object
 * left in the bucket is still named by a surviving row (or is an event flyer
 * whose event survives). Checked by comparing the fake bucket's contents with
 * the keys the schema still references, rather than by listing expected
 * deletions -- a listed expectation only covers the tables the author
 * remembered, which is the bug this ticket fixes.
 *
 * Account deletion is driven through the real confirm route (harness.ts).
 * There is no org-delete endpoint (see orgR2Keys), so the org half runs the
 * helper around a raw `DELETE FROM organizations` with foreign keys ON -- the
 * same CASCADE a future handler would rely on.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Harness, DatabaseSync, createHarness, hoursFromNow, seedUsers } from './harness';
import { deleteAccountCodeKey, hashCode } from '../../src/lib/accountDeletion';
import {
  R2_DELETE_BATCH_SIZE,
  avatarPrefix,
  deleteR2Keys,
  orgR2Keys,
  runAfterResponse,
} from '../../src/lib/r2Cleanup';

const ORG = 800;
const OTHER_ORG = 801;
const EVENT = 50;
const U = {
  leaver: { id: 1, email: 'leaver@utexas.edu' },
  admin: { id: 2, email: 'admin@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

/** In-memory R2 with the batch delete() and paginated list() of the real one. */
function fakeBucket(pageSize = 1000) {
  const objects = new Set<string>();
  const deleteCalls: string[][] = [];
  return {
    objects,
    deleteCalls,
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      if (list.length > 1000) throw new Error('R2 accepts at most 1000 keys');
      deleteCalls.push(list);
      for (const k of list) objects.delete(k);
    },
    async list(opts: { prefix?: string; cursor?: string }) {
      const all = [...objects].filter((k) => k.startsWith(opts.prefix ?? '')).sort();
      const start = opts.cursor ? Number(opts.cursor) : 0;
      const page = all.slice(start, start + pageSize);
      const truncated = start + pageSize < all.length;
      return {
        objects: page.map((key) => ({ key })),
        truncated,
        cursor: truncated ? String(start + pageSize) : undefined,
      };
    },
  };
}

describeOrSkip('R2 cleanup on account and org deletion (LOOP-382)', () => {
  let h: Harness;
  let bucket: ReturnType<typeof fakeBucket>;

  const put = (key: string) => {
    bucket.objects.add(key);
    return key;
  };

  /** Keys the database still references, across every R2-backed column. */
  const referencedKeys = (): Set<string> => {
    const rows = h.db
      .prepare(
        `SELECT r2_key AS k FROM org_files
         UNION SELECT photo_key FROM org_point_requests WHERE photo_key IS NOT NULL
         UNION SELECT image_key FROM org_posts WHERE image_key IS NOT NULL
         UNION SELECT r2_key FROM org_point_request_photos
         UNION SELECT r2_key FROM org_post_photos`,
      )
      .all() as { k: string }[];
    const keys = new Set(rows.map((r) => r.k));
    // Event flyers and avatars are stored as public URLs; reduce them to keys.
    const urls = h.db
      .prepare(
        `SELECT image_url AS u FROM events WHERE image_url IS NOT NULL
         UNION SELECT profile_photo_url FROM users WHERE profile_photo_url IS NOT NULL`,
      )
      .all() as { u: string }[];
    for (const { u } of urls) keys.add(u.replace(/^https:\/\/cdn\.test\//, ''));
    return keys;
  };

  const orphans = () => [...bucket.objects].filter((k) => !referencedKeys().has(k));

  beforeEach(() => {
    h = createHarness();
    bucket = fakeBucket();
    (h.env as unknown as { EVENT_IMAGES: unknown }).EVENT_IMAGES = bucket;
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'AIAA', OTHER_ORG, 'Other');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.admin.id);

    // An event the leaver created for the org, with an uploaded flyer.
    const flyer = put(`events/user-created/${U.leaver.id}/flyer.jpg`);
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime,
                             host_organization_id, created_by_user_id, image_url)
         VALUES (?, 'user_created', 'e50', 'GM', ?, ?, ?, ?)`,
      )
      .run(EVENT, hoursFromNow(-5), ORG, U.leaver.id, `https://cdn.test/${flyer}`);

    // Avatars: the current one plus an older upload the column forgot.
    const avatar = put(`${avatarPrefix(U.leaver.id)}new.jpg`);
    put(`${avatarPrefix(U.leaver.id)}old.jpg`);
    h.db
      .prepare('UPDATE users SET profile_photo_url = ? WHERE id = ?')
      .run(`https://cdn.test/${avatar}`, U.leaver.id);
    // Another user's avatar, whose id shares a prefix digit -- must survive.
    const bystanderAvatar = put(`${avatarPrefix(11)}keep.jpg`);
    h.db
      .prepare(
        'INSERT INTO users (id, email, first_name, last_name, profile_photo_url) VALUES (?, ?, ?, ?, ?)',
      )
      .run(11, 'eleven@utexas.edu', 'E', 'Leven', `https://cdn.test/${bystanderAvatar}`);

    // Proof photos: the leaver's (in two orgs) and another member's.
    const proof = h.db.prepare(
      `INSERT INTO org_point_requests (org_id, user_id, event_id, kind, points, photo_key)
       VALUES (?, ?, ?, 'photo_proof', 5, ?)`,
    );
    proof.run(ORG, U.leaver.id, EVENT, put(`orgs/${ORG}/point-requests/leaver.jpg`));
    proof.run(OTHER_ORG, U.leaver.id, EVENT, put(`orgs/${OTHER_ORG}/point-requests/leaver.jpg`));
    proof.run(ORG, U.member.id, EVENT, put(`orgs/${ORG}/point-requests/member.jpg`));
    // Migration 0046: a second photo on the leaver's ORG request, only in the
    // child table -- the legacy column alone would miss it.
    const leaverRequest = h.db
      .prepare('SELECT id FROM org_point_requests WHERE org_id = ? AND user_id = ?')
      .get(ORG, U.leaver.id).id;
    h.db
      .prepare(
        `INSERT INTO org_point_request_photos (request_id, position, r2_key) VALUES (?, 0, ?), (?, 1, ?)`,
      )
      .run(
        leaverRequest,
        `orgs/${ORG}/point-requests/leaver.jpg`,
        leaverRequest,
        put(`orgs/${ORG}/point-requests/leaver-2.jpg`),
      );

    // A file and a post image the leaver uploaded: the org's, not theirs.
    h.db
      .prepare(
        `INSERT INTO org_files (org_id, r2_key, name, mime, size_bytes, uploaded_by)
         VALUES (?, ?, 'Slides', 'application/pdf', 10, ?), (?, ?, 'Other', 'application/pdf', 10, NULL)`,
      )
      .run(
        ORG,
        put(`orgs/${ORG}/files/slides`),
        U.leaver.id,
        OTHER_ORG,
        put(`orgs/${OTHER_ORG}/files/x`),
      );
    h.db
      .prepare(
        `INSERT INTO org_posts (org_id, author_user_id, body, image_key) VALUES (?, ?, 'Hi', ?)`,
      )
      .run(ORG, U.leaver.id, put(`orgs/${ORG}/posts/hi.jpg`));
    const postId = h.db.prepare('SELECT id FROM org_posts WHERE org_id = ?').get(ORG).id;
    h.db
      .prepare(
        `INSERT INTO org_post_photos (post_id, position, r2_key) VALUES (?, 0, ?), (?, 1, ?)`,
      )
      .run(postId, `orgs/${ORG}/posts/hi.jpg`, postId, put(`orgs/${ORG}/posts/hi-2.jpg`));

    expect(orphans()).toEqual([`${avatarPrefix(U.leaver.id)}old.jpg`]);
  });

  async function confirmDeletion() {
    const key = deleteAccountCodeKey(U.leaver.email);
    h.db
      .prepare(
        `INSERT INTO verification_codes (email, code_hash, expires_at, last_sent_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(key, await hashCode('123456'), Date.now() + 60_000, Date.now());
    return h.json(U.leaver.email, 'POST', '/users/me/delete/confirm', { code: '123456' });
  }

  it('account deletion leaves no orphaned keys and keeps what belongs to the org', async () => {
    const res = await confirmDeletion();
    expect(res.status).toBe(200);

    expect(orphans()).toEqual([]);
    // Gone: both of the leaver's proof photos and every avatar upload.
    expect(bucket.objects.has(`orgs/${ORG}/point-requests/leaver.jpg`)).toBe(false);
    expect(bucket.objects.has(`orgs/${OTHER_ORG}/point-requests/leaver.jpg`)).toBe(false);
    expect(bucket.objects.has(`orgs/${ORG}/point-requests/leaver-2.jpg`)).toBe(false);
    expect([...bucket.objects].some((k) => k.startsWith(avatarPrefix(U.leaver.id)))).toBe(false);
    // Kept: the org's file and post image, the surviving event's flyer, and
    // everyone else's objects.
    expect(bucket.objects).toEqual(
      new Set([
        `events/user-created/${U.leaver.id}/flyer.jpg`,
        `${avatarPrefix(11)}keep.jpg`,
        `orgs/${ORG}/point-requests/member.jpg`,
        `orgs/${ORG}/files/slides`,
        `orgs/${OTHER_ORG}/files/x`,
        `orgs/${ORG}/posts/hi.jpg`,
        `orgs/${ORG}/posts/hi-2.jpg`,
      ]),
    );
  });

  it('account deletion still succeeds when R2 fails, and logs the keys', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bucket.delete = async () => {
      throw new Error('R2 down');
    };
    const res = await confirmDeletion();
    expect(res.status).toBe(200);
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(U.leaver.id).c).toBe(0);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('[r2-cleanup] account 1'),
      expect.arrayContaining([`orgs/${ORG}/point-requests/leaver.jpg`]),
      expect.any(Error),
    );
    error.mockRestore();
  });

  it('account deletion skips cleanup when the bucket is not bound', async () => {
    (h.env as unknown as { EVENT_IMAGES: unknown }).EVENT_IMAGES = undefined;
    const res = await confirmDeletion();
    expect(res.status).toBe(200);
  });

  it('org deletion leaves no orphaned keys', async () => {
    // Gather first, while the rows exist; then the CASCADE delete.
    const keys = await orgR2Keys(h.env.DB, ORG);
    h.db.exec('PRAGMA foreign_keys = ON');
    // events.host_organization_id has no ON DELETE action, so a real handler
    // would have to detach the org's events first; they survive, with flyers.
    h.db.prepare('UPDATE events SET host_organization_id = NULL WHERE id = ?').run(EVENT);
    h.db.prepare('DELETE FROM organizations WHERE id = ?').run(ORG);
    await deleteR2Keys(bucket, keys, `org ${ORG}`);

    // The leaver's stale avatar is the one pre-existing orphan (see beforeEach)
    // and is not the org's to clean.
    expect(orphans()).toEqual([`${avatarPrefix(U.leaver.id)}old.jpg`]);
    expect([...bucket.objects].some((k) => k.startsWith(`orgs/${ORG}/`))).toBe(false);
    expect(bucket.objects.has(`orgs/${OTHER_ORG}/files/x`)).toBe(true);
    expect(bucket.objects.has(`events/user-created/${U.leaver.id}/flyer.jpg`)).toBe(true);
  });
});

describe('deleteR2Keys / runAfterResponse (LOOP-382)', () => {
  it('batches at the R2 limit and drops duplicates and nulls', async () => {
    const bucket = fakeBucket();
    const keys = Array.from({ length: 2500 }, (_, i) => `k${i}`);
    for (const k of keys) bucket.objects.add(k);
    await deleteR2Keys(bucket as never, [...keys, 'k1', null, undefined], 'test');
    expect(bucket.deleteCalls.map((b) => b.length)).toEqual([R2_DELETE_BATCH_SIZE, 1000, 500]);
    expect(bucket.objects.size).toBe(0);
  });

  it('keeps going after a failed batch', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let calls = 0;
    const bucket = {
      async delete() {
        calls += 1;
        if (calls === 1) throw new Error('boom');
      },
      async list() {
        return { objects: [], truncated: false };
      },
    };
    const keys = Array.from({ length: 1500 }, (_, i) => `k${i}`);
    await expect(deleteR2Keys(bucket as never, keys, 'test')).resolves.toBeUndefined();
    expect(calls).toBe(2);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('hands the task to waitUntil when there is an execution context', async () => {
    const waitUntil = vi.fn();
    const task = Promise.resolve();
    await runAfterResponse({ executionCtx: { waitUntil } }, task);
    expect(waitUntil).toHaveBeenCalledWith(task);
  });
});
