/**
 * Scheduled posts list, edit and cancel (LOOP-386), through the real Worker
 * app against SQLite built from schema.sql (harness.ts).
 *
 * Pins: the list is the team's only, future publish_at only, soonest first;
 * edits go through create's validation and attachment checks; nothing about
 * a published post can be changed or removed through these routes (409
 * ALREADY_PUBLISHED), including when the cron wins a race; a publish_at moved
 * into the past publishes the post exactly once; the generic PATCH / DELETE
 * on live posts (the Updates tab's pin and delete) are untouched.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../../src/worker';
import { publishDuePosts } from '../../src/lib/orgPosts';
import {
  createHarness,
  DatabaseSync,
  hoursFromNow,
  seedUsers,
  signJwt,
  type Harness,
} from './harness';

const ORG = 960;
const OTHER_ORG = 961;
const EVENT = 96;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
  outsider: { id: 4, email: 'outsider@utexas.edu' }, // admin of OTHER_ORG
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

function fakeBucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, bytes: Uint8Array) {
      objects.set(key, bytes);
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { body: o, httpMetadata: { contentType: 'image/png' } } : null;
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
}

describeOrSkip('scheduled org posts (LOOP-386)', () => {
  let h: Harness;
  let bucket: ReturnType<typeof fakeBucket>;

  beforeEach(() => {
    h = createHarness();
    bucket = fakeBucket();
    (h.env as unknown as { EVENT_IMAGES: unknown }).EVENT_IMAGES = bucket;
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'Robotics', OTHER_ORG, 'Chess');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role)
         VALUES (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'admin')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, OTHER_ORG, U.outsider.id);
    h.db
      .prepare(`INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'open')`)
      .run(ORG, U.member.id);
    h.db.prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)').run(ORG, U.member.id);
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id)
         VALUES (?, 'user_created', 'e', 'Build night', ?, ?)`,
      )
      .run(EVENT, hoursFromNow(24), ORG);
  });

  const create = async (body: Record<string, unknown>) => {
    const res = await h.json(U.admin.email, 'POST', `/orgs/${ORG}/posts`, body);
    expect(res.status).toBe(201);
    return res.body.post;
  };
  const list = (who = U.editor) => h.json(who.email, 'GET', `/orgs/${ORG}/posts/scheduled`);
  const edit = (id: number, body: unknown, who = U.editor) =>
    h.json(who.email, 'PATCH', `/orgs/${ORG}/posts/scheduled/${id}`, body);
  const cancel = (id: number, who = U.editor) =>
    h.json(who.email, 'DELETE', `/orgs/${ORG}/posts/scheduled/${id}`);
  const notifications = () =>
    (h.db.prepare('SELECT COUNT(*) AS c FROM notifications').get() as { c: number }).c;

  it('lists future scheduled posts, soonest first, to the team only', async () => {
    const later = await create({ body: 'Later', publish_at: hoursFromNow(10) });
    const sooner = await create({ body: 'Sooner', publish_at: hoursFromNow(2), type: 'reminder' });
    await create({ body: 'Live now' });
    // Unpublished but already due: the cron's, not the list's.
    const overdue = await create({ body: 'Overdue', publish_at: hoursFromNow(3) });
    h.db
      .prepare('UPDATE org_posts SET publish_at = ? WHERE id = ?')
      .run(hoursFromNow(-0.05), overdue.id);

    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.posts.map((p: any) => p.id)).toEqual([sooner.id, later.id]);
    expect(res.body.posts[0]).toMatchObject({
      status: 'scheduled',
      type: 'reminder',
      body: 'Sooner',
    });

    expect((await list(U.admin)).status).toBe(200);
    expect((await list(U.member)).status).toBe(403);
    expect((await list(U.outsider)).status).toBe(403);
    expect((await h.json(null, 'GET', `/orgs/${ORG}/posts/scheduled`)).status).toBe(401);
  });

  it('edits any composer field with create’s validation', async () => {
    const p = await create({ body: 'Draft', publish_at: hoursFromNow(5) });
    const at = hoursFromNow(30);
    const res = await edit(p.id, {
      body: 'Final',
      title: 'Headline',
      type: 'recap',
      audience: 'going',
      event_id: EVENT,
      push: false,
      pin_48h: true,
      publish_at: at,
    });
    expect(res.status).toBe(200);
    expect(res.body.post).toMatchObject({
      body: 'Final',
      title: 'Headline',
      type: 'recap',
      audience: 'going',
      event: { id: EVENT },
      push: false,
      status: 'scheduled',
      publish_at: new Date(at).toISOString(),
    });
    expect(res.body.post.pinned_until).toBeTruthy();
    // Clearing what was set: title '' and event null back to everyone.
    const cleared = await edit(p.id, { title: '', audience: 'all', event_id: null });
    expect(cleared.body.post).toMatchObject({ title: null, audience: 'all', event: null });

    // The same errors as create.
    expect((await edit(p.id, { body: '' })).body.errors.body).toBeTruthy();
    expect((await edit(p.id, { audience: 'going' })).body.errors.event_id).toBeTruthy();
    expect((await edit(p.id, { event_id: 999999 })).body.errors.event_id).toBeTruthy();
    expect((await edit(p.id, { pinned: true })).body.errors.pinned).toBeTruthy();
    expect((await edit(p.id, { publish_at: hoursFromNow(24 * 61) })).status).toBe(400);
    expect((await edit(p.id, {})).status).toBe(400);
    expect((await edit(p.id, { body: 'x' }, U.member)).status).toBe(403);
    // Another org's officer can't reach it by id.
    expect(
      (
        await h.json(U.outsider.email, 'PATCH', `/orgs/${OTHER_ORG}/posts/scheduled/${p.id}`, {
          body: 'Hijack',
        })
      ).status,
    ).toBe(404);
    expect(notifications()).toBe(0);
  });

  it('publishes once when an edit moves publish_at into the past', async () => {
    const p = await create({ body: 'Soon', publish_at: hoursFromNow(5) });
    const res = await edit(p.id, { publish_at: hoursFromNow(-1) });
    expect(res.status).toBe(200);
    expect(res.body.post.status).toBe('published');
    expect(notifications()).toBe(1);
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 0 });
    expect(notifications()).toBe(1);
    expect((await list()).body.total).toBe(0);
  });

  it('a past publish_at left on a scheduled row is published by the next cron run', async () => {
    const p = await create({ body: 'Soon', publish_at: hoursFromNow(5) });
    h.db.prepare('UPDATE org_posts SET publish_at = ? WHERE id = ?').run(hoursFromNow(-2), p.id);
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 1 });
    expect(notifications()).toBe(1);
  });

  it('refuses to edit or cancel a published post: 409 ALREADY_PUBLISHED', async () => {
    const live = await create({ body: 'Live' });
    expect(await edit(live.id, { body: 'Rewrite' })).toMatchObject({
      status: 409,
      body: { error: 'ALREADY_PUBLISHED' },
    });
    expect(await cancel(live.id)).toMatchObject({
      status: 409,
      body: { error: 'ALREADY_PUBLISHED' },
    });

    // The cron got there first.
    const p = await create({ body: 'Racing', publish_at: hoursFromNow(5) });
    h.db.prepare('UPDATE org_posts SET publish_at = ? WHERE id = ?').run(hoursFromNow(-1), p.id);
    await publishDuePosts(h.env.DB);
    expect((await edit(p.id, { body: 'Too late' })).status).toBe(409);
    expect((await cancel(p.id)).status).toBe(409);
    expect(h.db.prepare('SELECT body FROM org_posts WHERE id = ?').get(p.id)).toEqual({
      body: 'Racing',
    });

    // The Updates tab's pin and delete on live posts still work.
    const pin = await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/posts/${live.id}`, {
      pinned: true,
    });
    expect(pin.body.post.pinned).toBe(true);
    expect((await h.json(U.admin.email, 'DELETE', `/orgs/${ORG}/posts/${live.id}`)).status).toBe(
      200,
    );
  });

  it('cancels a scheduled post so it never goes out', async () => {
    const p = await create({ body: 'Never mind', publish_at: hoursFromNow(1) });
    expect((await cancel(p.id, U.member)).status).toBe(403);
    expect(await cancel(p.id)).toMatchObject({ status: 200, body: { ok: true } });
    expect((await cancel(p.id)).status).toBe(404);
    h.db.prepare('UPDATE org_posts SET publish_at = ? WHERE id = ?').run(hoursFromNow(-1), p.id);
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 0 });
    expect(notifications()).toBe(0);
  });

  it('replaces and removes the photo by multipart, cleaning up R2', async () => {
    const send = async (method: string, path: string, form: FormData) =>
      worker.fetch(
        new Request(`http://longhorn-loop.test${path}`, {
          method,
          headers: { Authorization: `Bearer ${await signJwt(U.admin.email)}` },
          body: form,
        }),
        h.env,
      );
    const photo = () => new File([new Uint8Array(8)], 'p.png', { type: 'image/png' });

    const first = new FormData();
    first.set('body', 'With photo');
    first.set('publish_at', hoursFromNow(4));
    first.set('image', photo());
    const p = ((await (await send('POST', `/orgs/${ORG}/posts`, first)).json()) as any).post;
    const [oldKey] = [...bucket.objects.keys()];

    // Photo-only edit: no other field.
    const swap = new FormData();
    swap.set('image', photo());
    const swapped = await send('PATCH', `/orgs/${ORG}/posts/scheduled/${p.id}`, swap);
    expect(swapped.status).toBe(200);
    expect(bucket.objects.size).toBe(1);
    expect(bucket.objects.has(oldKey)).toBe(false);

    const drop = await edit(p.id, { remove_image: true }, U.admin);
    expect(drop.status).toBe(200);
    expect(drop.body.post.image_url).toBeNull();
    expect(bucket.objects.size).toBe(0);

    // Cancelling removes the photo too.
    const again = new FormData();
    again.set('image', photo());
    await send('PATCH', `/orgs/${ORG}/posts/scheduled/${p.id}`, again);
    expect(bucket.objects.size).toBe(1);
    expect((await cancel(p.id)).status).toBe(200);
    expect(bucket.objects.size).toBe(0);
  });
});
