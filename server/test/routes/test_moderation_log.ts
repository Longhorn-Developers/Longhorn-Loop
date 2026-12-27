/**
 * Moderation log (LOOP-402), through the real Worker app against SQLite.
 *
 * Pins: every place someone can post is checked, with the words as saved; a
 * private draft is not; and -- the promise this PR makes -- turning it on, or
 * the AI falling over, changes nothing about any response or notification.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountDeletionStatements } from '../../src/lib/accountDeletion';
import { purgeOldChecks, retryPending } from '../../src/lib/moderation';
import { GUARD_MODEL, MAX_ATTEMPTS, SECOND_LOOK_MODEL } from '../../src/lib/moderation/config';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 700;
const U = {
  editor: { id: 1, email: 'editor@utexas.edu' },
  follower: { id: 2, email: 'follower@utexas.edu' },
  student: { id: 3, email: 'student@utexas.edu' },
};
const describeOrSkip = DatabaseSync ? describe : describe.skip;

type Answers = { guard?: string; policy?: string; second?: string };
const verdict = (v: string) =>
  JSON.stringify({ verdict: v, rule: v === 'ok' ? 'none' : 'fake_or_troll' });

describeOrSkip('moderation log', () => {
  let h: Harness;
  let answers: Answers | 'down';
  const run = vi.fn();

  const setup = (mode: string | undefined) => {
    h = createHarness();
    answers = {};
    run.mockReset().mockImplementation(async (model: string) => {
      if (answers === 'down') throw new Error('3040: Out of capacity');
      if (model === GUARD_MODEL) return { response: answers.guard ?? 'safe' };
      const v = model === SECOND_LOOK_MODEL ? answers.second : answers.policy;
      return {
        choices: [{ message: { content: verdict(v ?? 'ok') } }],
        usage: { prompt_tokens: 400, completion_tokens: 60, neurons: 5 },
      };
    });
    Object.assign(h.env, { AI: { run }, MODERATION_MODE: mode });
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'editor')`)
      .run(ORG, U.editor.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.follower.id);
  };
  beforeEach(() => setup('log'));

  const checks = () =>
    h.db
      .prepare('SELECT * FROM moderation_checks ORDER BY id')
      .all()
      .map((r: any) => ({
        ...r,
        content: JSON.parse(r.content_json),
        calls: JSON.parse(r.calls_json),
      }));

  const event = (extra: Record<string, unknown> = {}) => ({
    title: 'Build night',
    description: 'Bring a laptop',
    location: 'ECJ 1.202',
    benefits: ['Free pizza'],
    start_datetime: hoursFromNow(24),
    end_datetime: hoursFromNow(26),
    ...extra,
  });
  const createEvent = async (extra: Record<string, unknown> = {}, who = U.student) => {
    const res = await h.json(who.email, 'POST', '/events/create', event(extra));
    expect(res.status).toBe(201);
    return res.body;
  };
  const patchEvent = async (id: number, body: unknown, who = U.student) => {
    const res = await h.json(who.email, 'PATCH', `/events/${id}`, body);
    expect(res.status).toBe(200);
  };
  const createPost = async (body: Record<string, unknown>) => {
    const res = await h.json(U.editor.email, 'POST', `/orgs/${ORG}/posts`, body);
    expect(res.status).toBe(201);
    return res.body.post.id as number;
  };

  describe('what is checked', () => {
    it('a new event, with everything a reader sees', async () => {
      const { event: e } = await createEvent();
      expect(checks()).toMatchObject([
        {
          content_type: 'event',
          content_id: e.id,
          trigger: 'create',
          author_user_id: U.student.id,
          org_id: null,
          decision: 'publish',
          reason: null,
          mode: 'log',
          attempts: 1,
          next_attempt_at: null,
          content: {
            title: 'Build night',
            body: 'Bring a laptop',
            location: 'ECJ 1.202',
            extras: ['Free pizza'],
          },
        },
      ]);
      expect(checks()[0].calls).toHaveLength(2);
      expect(checks()[0].calls[1]).toMatchObject({ tokensIn: 400, tokensOut: 60, neurons: 5 });
    });

    it('a series once, not once per date', async () => {
      const day = (n: number) => ({
        start_datetime: hoursFromNow(24 * n),
        end_datetime: hoursFromNow(24 * n + 1),
      });
      const res = await createEvent({ occurrences: [day(1), day(8), day(15)] });
      expect(res.event_ids).toHaveLength(3);
      expect(checks()).toHaveLength(1);
      expect(checks()[0].content_id).toBe(res.event_ids[0]);
    });

    it('an edit, using the whole saved event and not just the changed field', async () => {
      const { event: e } = await createEvent();
      await patchEvent(e.id, { title: 'Changed' });
      expect(checks()[1]).toMatchObject({
        trigger: 'edit',
        content: { title: 'Changed', body: 'Bring a laptop', extras: ['Free pizza'] },
      });
      await patchEvent(e.id, { benefits: ['Free tacos'] });
      expect(checks()[2].content.extras).toEqual(['Free tacos']);
    });

    it('not an edit that leaves the words alone', async () => {
      const { event: e } = await createEvent();
      await patchEvent(e.id, { capacity: 40, end_datetime: hoursFromNow(27) });
      expect(checks()).toHaveLength(1);
    });

    it('a draft only once it is published', async () => {
      const draft = { status: 'draft', host_organization_id: ORG };
      const { event: e } = await createEvent(draft, U.editor);
      await patchEvent(e.id, { title: 'Still private' }, U.editor);
      expect(checks()).toHaveLength(0);
      await patchEvent(e.id, { status: 'active' }, U.editor);
      expect(checks()).toMatchObject([
        { trigger: 'publish', org_id: ORG, content: { title: 'Still private' } },
      ]);
    });

    it('an announcement, with the event it is about', async () => {
      const { event: e } = await createEvent();
      const res = await h.json(U.student.email, 'POST', `/events/${e.id}/announcements`, {
        body: 'Moved upstairs',
      });
      expect(checks()[1]).toMatchObject({
        content_type: 'announcement',
        content_id: res.body.announcement.id,
        content: { title: 'Build night', body: 'Moved upstairs' },
      });
    });

    it('an org post, and an edit to its words but not a pin', async () => {
      const id = await createPost({ body: 'Shirts are in' });
      const path = `/orgs/${ORG}/posts/${id}`;
      expect((await h.json(U.editor.email, 'PATCH', path, { pinned: true })).status).toBe(200);
      expect(checks()).toHaveLength(1);
      expect((await h.json(U.editor.email, 'PATCH', path, { body: 'Shirts!' })).status).toBe(200);
      expect(checks()).toMatchObject([
        { content_type: 'org_post', trigger: 'create', org_id: ORG },
        { content_type: 'org_post', trigger: 'edit', content: { body: 'Shirts!' } },
      ]);
    });

    it('poll options, and a scheduled post before it goes out', async () => {
      const id = await createPost({
        body: 'Which day?',
        type: 'poll',
        poll_options: ['Monday', 'Friday'],
        publish_at: hoursFromNow(5),
      });
      expect(checks()[0].content.extras).toEqual(['Monday', 'Friday']);
      const path = `/orgs/${ORG}/posts/scheduled/${id}`;
      const res = await h.json(U.editor.email, 'PATCH', path, { body: 'Which day works?' });
      expect(res.status).toBe(200);
      expect(checks()[1]).toMatchObject({
        trigger: 'edit',
        content: { body: 'Which day works?' },
      });
    });
  });

  describe('what is decided', () => {
    it('asks a third model only when the first two disagree', async () => {
      answers = { policy: 'violates', second: 'unsure' };
      await createEvent();
      expect(checks()[0]).toMatchObject({ decision: 'limit', reason: 'fake_or_troll' });
      expect(checks()[0].calls.map((c: any) => c.model)).toHaveLength(3);
      expect(checks()[0].calls[2].model).toBe(SECOND_LOOK_MODEL);
    });

    it('records a rejection without rejecting anything', async () => {
      answers = { guard: 'unsafe\nS10', policy: 'violates' };
      const { event: e } = await createEvent();
      expect(checks()[0].decision).toBe('reject');
      expect((await h.json(U.follower.email, 'GET', `/events/${e.id}`)).status).toBe(200);
    });
  });

  describe('nobody can tell it is there', () => {
    const everything = async (mode: string | undefined, ai: Answers | 'down') => {
      setup(mode);
      answers = ai;
      const seen: unknown[] = [];
      const call = async (method: string, path: string, body: unknown) => {
        const res = await h.json(U.editor.email, method, path, body);
        seen.push(res.status, res.body);
        return res.body;
      };
      const start = '2027-02-01T18:00:00-06:00';
      const end = '2027-02-01T20:00:00-06:00';
      const e = event({ host_organization_id: ORG, start_datetime: start, end_datetime: end });
      const { event: created } = await call('POST', '/events/create', e);
      await call('PATCH', `/events/${created.id}`, { title: 'New title' });
      await call('POST', `/events/${created.id}/announcements`, { body: 'Hi' });
      const { post } = await call('POST', `/orgs/${ORG}/posts`, { body: 'Hello' });
      await call('PATCH', `/orgs/${ORG}/posts/${post.id}`, { body: 'Hello again' });
      seen.push(h.db.prepare('SELECT user_id, type, title FROM notifications ORDER BY id').all());
      return JSON.stringify(seen)
        .replace(/user-1-[0-9a-f-]{36}/g, 'ID')
        .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?/g, 'T');
    };

    it('same responses and notifications off, on, and with the AI down', async () => {
      const off = await everything(undefined, {});
      expect(run).not.toHaveBeenCalled();
      expect(checks()).toHaveLength(0);
      expect(await everything('log', { guard: 'unsafe\nS1', policy: 'violates' })).toBe(off);
      expect(checks()).toHaveLength(5);
      expect(await everything('log', 'down')).toBe(off);
    });

    it('posting works even if the log table is missing', async () => {
      h.db.exec('DROP TABLE moderation_checks');
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      await createEvent();
      expect(quiet).toHaveBeenCalled();
      // The post's own words stay out of the Worker's logs.
      expect(JSON.stringify(quiet.mock.calls)).not.toContain('Bring a laptop');
      quiet.mockRestore();
    });
  });

  describe('outages', () => {
    const makeDue = () =>
      h.db.exec(
        `UPDATE moderation_checks SET next_attempt_at = datetime('now', '-1 minute')
          WHERE next_attempt_at IS NOT NULL`,
      );

    it('finishes the check once the AI is back', async () => {
      answers = 'down';
      await createEvent();
      expect(checks()[0]).toMatchObject({ decision: 'limit', reason: 'ai_unavailable' });
      expect(checks()[0].next_attempt_at).toBeTruthy();
      expect(await retryPending(h.env)).toEqual({ retried: 0 }); // not due yet

      answers = {};
      makeDue();
      expect(await retryPending(h.env)).toEqual({ retried: 1 });
      expect(checks()[0]).toMatchObject({
        decision: 'publish',
        reason: null,
        attempts: 2,
        next_attempt_at: null,
      });
    });

    it('gives up after MAX_ATTEMPTS', async () => {
      answers = 'down';
      await createEvent();
      for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
        makeDue();
        await retryPending(h.env);
      }
      expect(checks()[0]).toMatchObject({ attempts: MAX_ATTEMPTS, next_attempt_at: null });
    });

    it('picks up a check the Worker died in the middle of', async () => {
      await createEvent();
      h.db.exec(
        `UPDATE moderation_checks SET decision = NULL, attempts = 0,
                next_attempt_at = datetime('now', '-1 minute')`,
      );
      await retryPending(h.env);
      expect(checks()[0].decision).toBe('publish');
    });
  });

  describe('keeping it no longer than needed', () => {
    it('purges after 90 days', async () => {
      await createEvent();
      await createEvent();
      h.db.exec(
        `UPDATE moderation_checks SET created_at = datetime('now', '-91 days') WHERE id = 1`,
      );
      expect(await purgeOldChecks(h.env.DB)).toBe(1);
      expect(checks().map((r: any) => r.id)).toEqual([2]);
    });

    it("goes with the author's account, retries included, and nobody else's", async () => {
      answers = 'down';
      await createEvent();
      await createPost({ body: 'Stays' });
      for (const s of accountDeletionStatements(U.student.id, U.student.email)) {
        h.db.prepare(s.sql).run(...s.binds);
      }
      expect(checks()).toMatchObject([{ author_user_id: U.editor.id }]);
    });
  });
});
