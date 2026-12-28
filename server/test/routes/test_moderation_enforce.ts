/**
 * Moderation decisions taking effect (LOOP-402, MODERATION_MODE = "enforce"),
 * through the real Worker app against SQLite.
 *
 * The bug this file exists to catch is a read path that forgot: a rejected
 * event that still shows up in one list, or a held-back post whose followers
 * were notified anyway. So each state is asked about on every surface in turn.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { moderationNotice } from '../../../shared/moderation';
import { retryPending } from '../../src/lib/moderation';
import { GUARD_MODEL, SECOND_LOOK_MODEL } from '../../src/lib/moderation/config';
import { FEED_POOL_TTL_MS } from '../../src/routes/feed.worker';
import { publishDuePosts } from '../../src/lib/orgPosts';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 700;
const U = {
  editor: { id: 1, email: 'editor@utexas.edu' },
  follower: { id: 2, email: 'follower@utexas.edu' },
  student: { id: 3, email: 'student@utexas.edu' },
};
const describeOrSkip = DatabaseSync ? describe : describe.skip;
type Kind = 'publish' | 'limit' | 'reject' | 'down';

describeOrSkip('moderation decisions', () => {
  let h: Harness;
  let answer: Kind;

  beforeEach(() => {
    h = createHarness();
    answer = 'publish';
    const run = vi.fn(async (model: string) => {
      if (answer === 'down') throw new Error('down');
      if (model === GUARD_MODEL) return { response: answer === 'reject' ? 'unsafe\nS10' : 'safe' };
      const v =
        answer === 'publish'
          ? 'ok'
          : answer === 'reject' && model !== SECOND_LOOK_MODEL
            ? 'violates'
            : 'unsure';
      const rule = v === 'ok' ? 'none' : v === 'violates' ? 'hate' : 'fake_or_troll';
      return { choices: [{ message: { content: JSON.stringify({ verdict: v, rule }) } }] };
    });
    Object.assign(h.env, { AI: { run }, MODERATION_MODE: 'enforce' });
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'editor')`)
      .run(ORG, U.editor.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.follower.id);
  });

  const get = (path: string, who: { email: string } | null = U.follower) =>
    h.json(who?.email ?? null, 'GET', path);
  const post = async (kind: Kind, extra: Record<string, unknown> = {}) => {
    answer = kind;
    const res = await h.json(U.editor.email, 'POST', '/events/create', {
      title: 'Build night',
      host_organization_id: ORG,
      start_datetime: hoursFromNow(24),
      end_datetime: hoursFromNow(26),
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body;
  };
  const notes = (userId: number) =>
    h.db
      .prepare('SELECT type, title FROM notifications WHERE user_id = ? ORDER BY id')
      .all(userId)
      .map((n: any) => n.type);
  const makeDue = () =>
    h.db.exec(
      `UPDATE moderation_checks SET next_attempt_at = datetime('now', '-1 minute')
        WHERE next_attempt_at IS NOT NULL`,
    );
  const retry = async (kind: Kind) => {
    answer = kind;
    makeDue();
    await retryPending(h.env);
  };

  // The feed's shared pool is cached (LOOP-351). Each look jumps past it, so
  // these tests see what the feed settles on; one below covers the cache.
  let looks = 0;
  const freshHome = async () => {
    looks += 1;
    const later = Date.now() + looks * (FEED_POOL_TTL_MS + 1000);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    const res = await get('/feed/home');
    clock.mockRestore();
    return res;
  };

  /** Where a stranger can find event `id`. */
  const surfaces = async (id: number) => {
    // Any object, however deep, that is this event.
    const has = (v: any): boolean =>
      !!v &&
      typeof v === 'object' &&
      ((v.id === id && 'start_datetime' in v) || Object.values(v).some(has));
    const page = await get(`/events/${id}`);
    return {
      home: has((await freshHome()).body),
      list: has((await get('/events?limit=50')).body),
      orgList: has((await get(`/events?orgId=${ORG}`)).body),
      orgPage: has((await get(`/orgs/${ORG}/profile/events`)).body),
      profile: has((await get(`/users/${U.editor.id}/profile/events`)).body),
      saved: has((await get('/saved')).body),
      page: page.status === 200,
    };
  };

  describe('events', () => {
    // Saved straight into the table: the point is whether Saved SHOWS it.
    const save = (id: number) =>
      h.db
        .prepare('INSERT INTO saved_events (user_id, event_id) VALUES (?, ?)')
        .run(U.follower.id, id);

    it('publish: everywhere, and followers hear about it', async () => {
      const { event, moderation } = await post('publish');
      save(event.id);
      expect(moderation).toEqual({ state: 'visible', reason: null });
      expect(Object.values(await surfaces(event.id))).toEqual(Array(7).fill(true));
      expect(notes(U.follower.id)).toEqual(['org_new_event']);
      expect(notes(U.editor.id)).toEqual([]);
    });

    it('limit: findable, but not recommended or announced', async () => {
      const { event, moderation } = await post('limit');
      save(event.id);
      expect(moderation).toEqual({ state: 'limited', reason: 'fake_or_troll' });
      expect(await surfaces(event.id)).toEqual({
        home: false,
        list: false,
        orgList: true,
        orgPage: true,
        profile: true,
        saved: true,
        page: true,
      });
      expect(notes(U.follower.id)).toEqual([]);
      expect(notes(U.editor.id)).toEqual(['moderation']);
      // A reader is not told; whoever can edit it is.
      expect((await get(`/events/${event.id}`)).body.moderation).toBeNull();
      expect((await get(`/events/${event.id}`, U.editor)).body.moderation).toMatchObject(
        moderation,
      );
    });

    it('reject: nobody but the people who can fix it', async () => {
      const { event, moderation } = await post('reject');
      save(event.id);
      expect(moderation).toEqual({ state: 'hidden', reason: 'hate' });
      expect(Object.values(await surfaces(event.id))).toEqual(Array(7).fill(false));
      expect(notes(U.follower.id)).toEqual([]);
      expect(notes(U.editor.id)).toEqual(['moderation']);

      expect((await get(`/events/${event.id}`, U.editor)).status).toBe(200);
      const mine = await get('/users/me/events?tab=posted', U.editor);
      expect(mine.body.events).toHaveLength(1);

      for (const path of ['rsvp', 'view', 'report']) {
        const body = path === 'report' ? { reasons: ['other'], description: 'x' } : {};
        const res = await h.json(U.follower.email, 'POST', `/events/${event.id}/${path}`, body);
        expect([path, res.status]).toEqual([path, 404]);
      }
      expect((await h.json(U.student.email, 'POST', `/saved/${event.id}`)).status).toBe(404);
    });

    it('a rejected event can be fixed by editing it, and is announced once', async () => {
      const { event } = await post('reject');
      const edit = async (title: string, kind: Kind) => {
        answer = kind;
        return h.json(U.editor.email, 'PATCH', `/events/${event.id}`, { title });
      };
      expect((await edit('Better', 'publish')).body.moderation.state).toBe('visible');
      expect((await surfaces(event.id)).home).toBe(true);
      expect(notes(U.follower.id)).toEqual(['org_new_event']);

      expect((await edit('Worse', 'reject')).body.moderation.state).toBe('hidden');
      expect((await surfaces(event.id)).page).toBe(false);
      await edit('Better again', 'publish');
      expect(notes(U.follower.id)).toEqual(['org_new_event']);
      expect(notes(U.editor.id)).toHaveLength(4); // hidden, live, hidden, live
    });

    it('a rejected edit leaves the cached feed at once, and attendees hear nothing', async () => {
      const { event } = await post('publish');
      await h.json(U.student.email, 'POST', `/events/${event.id}/rsvp`);
      const inFeed = async () =>
        JSON.stringify((await get('/feed/home')).body).includes('Build night');
      expect(await inFeed()).toBe(true); // and now it is cached

      const move = (kind: Kind, location_full: string) => {
        answer = kind;
        return h.json(U.editor.email, 'PATCH', `/events/${event.id}`, {
          description: kind,
          location_full,
        });
      };
      await move('reject', 'Somewhere awful');
      expect(await inFeed()).toBe(false);
      expect(notes(U.student.id)).toEqual([]);
      await move('publish', 'GDC 2.216');
      expect(await inFeed()).toBe(true);
      expect(notes(U.student.id)).toEqual(['event_changed']);
    });

    it('a draft is checked and announced when it is published', async () => {
      const { event, moderation } = await post('publish', { status: 'draft' });
      expect(moderation).toBeUndefined();
      const publish = () =>
        h.json(U.editor.email, 'PATCH', `/events/${event.id}`, { status: 'active' });
      answer = 'publish';
      expect((await publish()).body.moderation.state).toBe('visible');
      expect(notes(U.follower.id)).toEqual(['org_new_event']);
    });

    it('a series stands or falls together, except a date with its own words', async () => {
      const day = (n: number) => ({
        start_datetime: hoursFromNow(24 * n),
        end_datetime: hoursFromNow(24 * n + 1),
      });
      const { event_ids: ids } = await post('reject', { occurrences: [day(1), day(8), day(15)] });
      for (const id of ids) expect((await surfaces(id)).page).toBe(false);
      expect((await get(`/events/${ids[2]}`, U.editor)).body.moderation.reason).toBe('hate');

      answer = 'publish';
      await h.json(U.editor.email, 'PATCH', `/events/${ids[1]}`, { title: 'Fixed this one' });
      expect((await surfaces(ids[0])).page).toBe(false);
      expect((await surfaces(ids[1])).page).toBe(true);
    });
  });

  describe('when the AI is down', () => {
    it('a new event is limited, then released and announced once it is back', async () => {
      const { event, moderation } = await post('down');
      expect(moderation).toEqual({ state: 'limited', reason: 'ai_unavailable' });
      await retry('publish');
      expect((await surfaces(event.id)).home).toBe(true);
      expect(notes(U.follower.id)).toEqual(['org_new_event']);
      await retry('publish');
      expect(notes(U.follower.id)).toEqual(['org_new_event']);
    });

    it('an edit does not cost a public event its place', async () => {
      const { event } = await post('publish');
      answer = 'down';
      await h.json(U.editor.email, 'PATCH', `/events/${event.id}`, { title: 'Typo fixed' });
      expect((await surfaces(event.id)).home).toBe(true);
      await retry('reject');
      expect((await surfaces(event.id)).page).toBe(false);
    });

    it('a late answer about old words does not undo a newer one', async () => {
      const { event } = await post('down');
      answer = 'publish';
      await h.json(U.editor.email, 'PATCH', `/events/${event.id}`, { title: 'Clean' });
      await retry('reject');
      expect((await surfaces(event.id)).home).toBe(true);
    });

    it('turning moderation off lets waiting posts out', async () => {
      const { event } = await post('down');
      h.env.MODERATION_MODE = 'off';
      await retry('down');
      expect((await surfaces(event.id)).home).toBe(true);
      expect(notes(U.follower.id)).toEqual(['org_new_event']);
    });
  });

  describe('org posts', () => {
    const createPost = async (kind: Kind, extra: Record<string, unknown> = {}) => {
      answer = kind;
      const body = { body: 'Shirts are in', ...extra };
      const res = await h.json(U.editor.email, 'POST', `/orgs/${ORG}/posts`, body);
      expect(res.status).toBe(201);
      return res.body;
    };
    const feed = async (who = U.follower) => (await get(`/orgs/${ORG}/posts`, who)).body.posts;

    it('publish, limit and reject', async () => {
      await createPost('publish');
      expect(notes(U.follower.id)).toEqual(['org_new_post']);
      expect(await feed()).toHaveLength(1);

      const limited = await createPost('limit');
      expect(limited.post.moderation_state).toBe('limited');
      expect(await feed()).toHaveLength(2);
      expect((await feed())[0]).not.toHaveProperty('moderation_state');
      expect((await feed(U.editor))[0].moderation_state).toBe('limited');

      await createPost('reject');
      expect(await feed()).toHaveLength(2);
      expect(await feed(U.editor)).toHaveLength(3);
      expect(notes(U.follower.id)).toEqual(['org_new_post']);
    });

    const cron = async (id: number) => {
      h.db.prepare('UPDATE org_posts SET publish_at = ? WHERE id = ?').run(hoursFromNow(-1), id);
      await publishDuePosts(h.env.DB);
    };

    it('a scheduled post is announced when it goes out, not when it passes', async () => {
      const { post: p } = await createPost('publish', { publish_at: hoursFromNow(5) });
      expect(notes(U.follower.id)).toEqual([]);
      await cron(p.id);
      expect(notes(U.follower.id)).toEqual(['org_new_post']);
      answer = 'publish';
      await h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/posts/${p.id}`, { body: 'Edited' });
      expect(notes(U.follower.id)).toEqual(['org_new_post']);
    });

    it('a rejected scheduled post goes out unseen and unannounced', async () => {
      const { post: p } = await createPost('reject', { publish_at: hoursFromNow(5) });
      await cron(p.id);
      expect(await feed()).toHaveLength(0);
      expect(notes(U.follower.id)).toEqual([]);
    });

    it('"edit and post now" waits for the check before telling anyone', async () => {
      const { post: p } = await createPost('publish', { publish_at: hoursFromNow(5) });
      const now = (kind: Kind) => {
        answer = kind;
        return h.json(U.editor.email, 'PATCH', `/orgs/${ORG}/posts/scheduled/${p.id}`, {
          body: 'Something awful',
          publish_at: null,
        });
      };
      const res = await now('reject');
      expect(res.body.moderation.state).toBe('hidden');
      expect(notes(U.follower.id)).toEqual([]);
      expect(await feed()).toHaveLength(0);
    });
  });

  describe('announcements', () => {
    it('only reach people once they pass', async () => {
      const { event } = await post('publish');
      await h.json(U.student.email, 'POST', `/events/${event.id}/rsvp`);
      const announce = async (kind: Kind) => {
        answer = kind;
        const body = { body: `Say ${kind}` };
        await h.json(U.editor.email, 'POST', `/events/${event.id}/announcements`, body);
      };
      await announce('reject');
      const seen = async (who: { email: string } | null) =>
        (await get(`/events/${event.id}/announcements`, who)).body.announcements.length;
      expect(notes(U.student.id)).toEqual([]);
      expect(await seen(null)).toBe(0);
      expect(await seen(U.editor)).toBe(1);

      await announce('publish');
      expect(notes(U.student.id)).toEqual(['event_announcement']);
      expect(await seen(null)).toBe(1);
    });
  });

  it('what the author is told', () => {
    expect(moderationNotice({ state: 'visible', reason: null })).toBeNull();
    expect(moderationNotice(null)).toBeNull();
    expect(moderationNotice({ state: 'hidden', reason: 'scam' })!.body).toContain('payment');
    // Never shows a raw code, even one this build does not know.
    expect(moderationNotice({ state: 'hidden', reason: 'new_rule' })!.body).not.toContain('new_');
    expect(moderationNotice({ state: 'limited', reason: 'ai_unavailable' })!.title).toContain(
      'not in feeds',
    );
  });
});
