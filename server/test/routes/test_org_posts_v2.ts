/**
 * Post Update v2 (LOOP-372), through the real Worker app against SQLite built
 * from schema.sql (harness.ts). The LOOP-338 behaviour (JSON { body, pinned },
 * followers notified) is pinned by test_org_posts.ts and must keep passing.
 *
 * Pins: audience decides who reads (public feed = 'all' only; 'going' to the
 * event's guests; 'officers' to the team) and who is notified; push off posts
 * quietly; a scheduled post is hidden and silent until the cron publishes it,
 * exactly once; the 48 h pin lapses on its own; attachment rules; audience
 * and schedule are frozen once a post is out; images are served through the
 * audience check.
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

const ORG = 950;
const EVENT = 95;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
  follower: { id: 4, email: 'follower@utexas.edu' },
  guest: { id: 5, email: 'guest@utexas.edu' }, // RSVP'd going to EVENT
  stranger: { id: 6, email: 'stranger@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    objects,
    async put(key: string, bytes: Uint8Array, opts: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes, contentType: opts.httpMetadata?.contentType ?? '' });
    },
    async get(key: string) {
      const o = objects.get(key);
      return o ? { body: o.bytes, httpMetadata: { contentType: o.contentType } } : null;
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
}

describeOrSkip('org posts v2 (LOOP-372)', () => {
  let h: Harness;
  let bucket: ReturnType<typeof fakeBucket>;

  beforeEach(() => {
    h = createHarness();
    bucket = fakeBucket();
    (h.env as unknown as { EVENT_IMAGES: unknown }).EVENT_IMAGES = bucket;
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source) VALUES
           (?, ?, 'officer'), (?, ?, 'officer'), (?, ?, 'open')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, ORG, U.member.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?), (?, ?)')
      .run(ORG, U.follower.id, ORG, U.member.id);
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id)
         VALUES (?, 'user_created', 'e', 'Build night', ?, ?)`,
      )
      .run(EVENT, hoursFromNow(24), ORG);
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.guest.id, EVENT);
  });

  const post = (body: Record<string, unknown>, who = U.admin) =>
    h.json(who.email, 'POST', `/orgs/${ORG}/posts`, body);
  const feed = async (who: { email: string } | null) =>
    (await h.json(who?.email ?? null, 'GET', `/orgs/${ORG}/posts`)).body;
  const notified = () =>
    h.db
      .prepare('SELECT user_id, subtitle, event_id FROM notifications ORDER BY user_id')
      .all() as { user_id: number; subtitle: string; event_id: number | null }[];
  const ids = (page: any) => page.posts.map((p: any) => p.id);

  it('defaults keep LOOP-338 behaviour and add the v2 fields', async () => {
    const res = await post({ body: 'Hello' });
    expect(res.status).toBe(201);
    expect(res.body.post).toMatchObject({
      type: 'announcement',
      title: null,
      audience: 'all',
      push: true,
      status: 'published',
      image_url: null,
      event: null,
      file: null,
      pinned: false,
    });
    // all -> followers + members, never the team or the author.
    expect(notified().map((n) => n.user_id)).toEqual([U.member.id, U.follower.id]);
  });

  it('shows each audience only to the people it is for, and notifies them', async () => {
    const all = (await post({ body: 'Everyone', type: 'recap', title: 'Recap' })).body.post;
    h.db.exec('DELETE FROM notifications');
    const going = (
      await post({ body: 'Bring a laptop', audience: 'going', event_id: EVENT, type: 'reminder' })
    ).body.post;
    expect(notified()).toEqual([
      { user_id: U.guest.id, subtitle: 'Bring a laptop', event_id: EVENT },
    ]);
    h.db.exec('DELETE FROM notifications');
    const officers = (await post({ body: 'Budget due', audience: 'officers' })).body.post;
    expect(notified().map((n) => n.user_id)).toEqual([U.editor.id]);

    expect(ids(await feed(null))).toEqual([all.id]);
    expect(ids(await feed(U.stranger))).toEqual([all.id]);
    expect(ids(await feed(U.member))).toEqual([all.id]);
    expect(ids(await feed(U.guest))).toEqual([going.id, all.id]);
    expect(ids(await feed(U.editor))).toEqual([officers.id, going.id, all.id]);
    expect((await feed(null)).total).toBe(1);
    expect(going.event).toMatchObject({ id: EVENT, title: 'Build night' });
  });

  it('push off posts quietly', async () => {
    expect((await post({ body: 'Shh', push: false })).body.post.push).toBe(false);
    expect(notified()).toEqual([]);
  });

  it('holds a scheduled post until the cron publishes it, once', async () => {
    const at = hoursFromNow(2);
    const res = await post({ body: 'Later', publish_at: at, pin_48h: true });
    expect(res.status).toBe(201);
    const scheduled = res.body.post;
    expect(scheduled).toMatchObject({ status: 'scheduled', published_at: null, pinned: false });
    expect(notified()).toEqual([]);
    expect(ids(await feed(null))).toEqual([]);
    const team = await feed(U.editor);
    expect(ids(team)).toEqual([]);
    expect(team.scheduled.map((p: any) => p.id)).toEqual([scheduled.id]);
    expect((await feed(U.member)).scheduled).toBeUndefined();

    // Not due yet: nothing happens.
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 0 });

    h.db
      .prepare('UPDATE org_posts SET publish_at = ? WHERE id = ?')
      .run(hoursFromNow(-0.1), scheduled.id);
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 1 });
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 0 });
    expect(notified().map((n) => n.user_id)).toEqual([U.member.id, U.follower.id]);

    const live = (await feed(null)).posts[0];
    expect(live).toMatchObject({ id: scheduled.id, status: 'published', pinned: true });
    // The 48 hours start at go-live.
    const hoursLeft = (new Date(live.pinned_until).getTime() - Date.now()) / 3600000;
    expect(hoursLeft).toBeGreaterThan(47.9);
  });

  it('publishes a scheduled post now when publish_at is cleared', async () => {
    const p = (await post({ body: 'Soon', publish_at: hoursFromNow(5) })).body.post;
    const res = await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/posts/${p.id}`, {
      publish_at: null,
    });
    expect(res.status).toBe(200);
    expect(res.body.post.status).toBe('published');
    expect(notified()).toHaveLength(2);
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 0 });
  });

  it('lets a 48 h pin lapse on its own, leaving an indefinite pin alone', async () => {
    const p = (await post({ body: 'Pinned', pin_48h: true })).body.post;
    expect(p.pinned).toBe(true);
    expect(p.pinned_until).toBeTruthy();
    await post({ body: 'Newer' });
    expect((await feed(null)).posts[0].id).toBe(p.id);

    h.db.prepare('UPDATE org_posts SET pinned_until = ? WHERE id = ?').run(hoursFromNow(-1), p.id);
    const after = await feed(null);
    expect(after.posts.map((x: any) => [x.body, x.pinned])).toEqual([
      ['Newer', false],
      ['Pinned', false],
    ]);
  });

  it('validates attachments, audience and scheduling', async () => {
    expect((await post({ body: 'x', audience: 'going' })).body.errors.event_id).toBeTruthy();
    expect((await post({ body: 'x', event_id: 999999 })).body.errors.event_id).toBeTruthy();
    expect(
      (await post({ body: 'x', publish_at: hoursFromNow(2), pinned: true })).body.errors.pinned,
    ).toBeTruthy();
    expect((await post({ body: 'x', type: 'poll' })).status).toBe(400);
    expect((await post({ body: 'x', title: 't'.repeat(81) })).status).toBe(400);
    expect((await post({ body: 'x', publish_at: hoursFromNow(24 * 61) })).status).toBe(400);
    expect((await post({ body: 'x' }, U.member)).status).toBe(403);

    h.db
      .prepare(
        `INSERT INTO org_files (id, org_id, r2_key, name, mime, size_bytes, audience)
         VALUES (1, ?, 'k1', 'Dues.pdf', 'application/pdf', 1, 'members'),
                (2, ?, 'k2', 'Flyer.pdf', 'application/pdf', 1, 'public')`,
      )
      .run(ORG, ORG);
    expect((await post({ body: 'x', file_id: 1 })).body.errors.file_id).toBeTruthy();
    expect((await post({ body: 'x', file_id: 1, audience: 'officers' })).status).toBe(201);
    const withFile = (await post({ body: 'x', file_id: 2 })).body.post;
    expect(withFile.file).toMatchObject({
      id: 2,
      name: 'Flyer.pdf',
      download_url: `/orgs/${ORG}/files/2/download`,
    });

    // Once published, who it was for is frozen; the text is not.
    const path = `/orgs/${ORG}/posts/${withFile.id}`;
    expect((await h.json(U.admin.email, 'PATCH', path, { audience: 'officers' })).status).toBe(409);
    const edited = await h.json(U.admin.email, 'PATCH', path, { title: 'Flyer', type: 'recap' });
    expect(edited.body.post).toMatchObject({ title: 'Flyer', type: 'recap' });

    // Deleting the file clears the attachment, not the post.
    expect((await h.json(U.admin.email, 'DELETE', `/orgs/${ORG}/files/2`)).status).toBe(200);
    expect((await h.json(null, 'GET', `/orgs/${ORG}/posts`)).body.posts[0].file).toBeNull();
  });

  it('takes an image by multipart and serves it through the audience check', async () => {
    const form = new FormData();
    form.set('body', 'Photo for officers');
    form.set('audience', 'officers');
    form.set('push', 'false');
    form.set('image', new File([new Uint8Array(8)], 'p.png', { type: 'image/png' }));
    const res = await worker.fetch(
      new Request(`http://longhorn-loop.test/orgs/${ORG}/posts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await signJwt(U.admin.email)}` },
        body: form,
      }),
      h.env,
    );
    expect(res.status).toBe(201);
    const p = ((await res.json()) as any).post;
    expect(p).toMatchObject({ push: false, audience: 'officers' });
    expect(p.image_url).toBe(`/orgs/${ORG}/posts/${p.id}/image`);
    const [key] = [...bucket.objects.keys()];
    expect(key.startsWith(`orgs/${ORG}/posts/`)).toBe(true);

    expect((await h.call(U.editor.email, 'GET', p.image_url)).status).toBe(200);
    expect((await h.call(U.member.email, 'GET', p.image_url)).status).toBe(404);
    expect((await h.call(null, 'GET', p.image_url)).status).toBe(404);

    expect((await h.json(U.admin.email, 'DELETE', `/orgs/${ORG}/posts/${p.id}`)).status).toBe(200);
    expect(bucket.objects.size).toBe(0);
  });
});
