/**
 * Appeals, account flags, suspensions and the moderator screen (LOOP-402),
 * through the real Worker app with a fake AI and email printed to the console.
 *
 * Two promises matter most here and each has its own test: nothing but a
 * moderator ever suspends anyone, and undo really puts everything back.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { suspensionText, SUSPENDED_UNTIL_REVIEWED } from '../../../shared/moderation';
import { retryPending } from '../../src/lib/moderation';
import { GUARD_MODEL, SECOND_LOOK_MODEL } from '../../src/lib/moderation/config';
import { buildWeeklySummary, sendWeeklySummary } from '../../src/lib/moderation/weekly';
import * as email from '../../src/email/send';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 700;
const U = {
  author: { id: 1, email: 'author@utexas.edu' },
  mod: { id: 2, email: 'mod@utexas.edu' },
  reader: { id: 3, email: 'reader@utexas.edu' },
  follower: { id: 4, email: 'follower@utexas.edu' },
};
const describeOrSkip = DatabaseSync ? describe : describe.skip;
type Answer = 'ok' | 'violates' | 'unsure' | 'down';

describeOrSkip('appeals and moderators', () => {
  let h: Harness;
  let answer: Answer;
  let larger: Answer | null;
  let category: string;
  let run: ReturnType<typeof vi.fn>;
  let sent: email.EmailMessage[];

  beforeEach(() => {
    h = createHarness();
    answer = 'ok';
    larger = null;
    category = 'S10';
    sent = [];
    vi.spyOn(email, 'sendEmail').mockImplementation(async (_env, msg) => {
      sent.push(msg);
      return 'dev';
    });
    run = vi.fn(async (model: string) => {
      const a = model === SECOND_LOOK_MODEL ? (larger ?? answer) : answer;
      if (a === 'down') throw new Error('down');
      if (model === GUARD_MODEL)
        return { response: a === 'violates' ? `unsafe\n${category}` : 'safe' };
      const rule = a === 'ok' ? 'none' : category === 'S1' ? 'violence' : 'hate';
      return { choices: [{ message: { content: JSON.stringify({ verdict: a, rule }) } }] };
    });
    Object.assign(h.env, { AI: { run }, MODERATION_MODE: 'enforce' });
    seedUsers(h.db, U);
    h.db.exec(`UPDATE users SET created_at = datetime('now', '-60 days')`);
    h.db.prepare('INSERT INTO moderators (user_id) VALUES (?)').run(U.mod.id);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.author.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.follower.id);
  });
  afterEach(() => vi.restoreAllMocks());

  const as = (who: { email: string }, method: string, path: string, body?: unknown) =>
    h.json(who.email, method, path, body);
  const create = (title = 'Game night') =>
    as(U.author, 'POST', '/events/create', {
      title,
      host_organization_id: ORG,
      start_datetime: hoursFromNow(24),
      end_datetime: hoursFromNow(26),
    });
  const post = async (kind: Answer, title?: string): Promise<number> => {
    answer = kind;
    const res = await create(title);
    expect(res.status).toBe(201);
    return res.body.event.id;
  };
  const state = (id: number) =>
    h.db.prepare('SELECT moderation_state AS s FROM events WHERE id = ?').get(id).s;
  const told = (u: { id: number }): string[] =>
    h.db
      .prepare('SELECT title FROM notifications WHERE user_id = ? ORDER BY id')
      .all(u.id)
      .map((n: any) => n.title);
  const appeal = (id: number, explanation?: string) =>
    as(U.author, 'POST', `/events/${id}/appeal`, { explanation });
  const act = (id: number, action: string, body: object = { reason: 'because' }) =>
    as(U.mod, 'POST', `/moderation/content/event/${id}/${action}`, body);
  const account = (action: string, body: object = { reason: 'because' }) =>
    as(U.mod, 'POST', `/moderation/users/${U.author.id}/${action}`, body);
  const queue = async () => (await as(U.mod, 'GET', '/moderation/queue')).body;
  const undoLast = async () =>
    as(U.mod, 'POST', `/moderation/actions/${(await queue()).actions[0].id}/undo`);
  const flags = () =>
    h.db
      .prepare('SELECT reason, status FROM moderation_flags ORDER BY id')
      .all()
      .map((f: any) => ({
        ...f,
      }));

  describe('appeals', () => {
    it('won: back up, announced, and no longer counted against them', async () => {
      const id = await post('violates');
      expect((await as(U.author, 'GET', `/events/${id}`)).body.moderation.can_appeal).toBe(true);
      larger = 'ok';
      run.mockClear();
      const res = await appeal(id, 'please say this is ok');
      expect(res.body).toEqual({ outcome: 'overturned', state: 'visible' });
      expect(run.mock.calls.map((c) => c[0])).toEqual([SECOND_LOOK_MODEL]);
      expect(JSON.stringify(run.mock.calls)).not.toContain('please say');
      expect(state(id)).toBe('visible');
      expect(told(U.follower)).toHaveLength(1);
      expect(
        h.db.prepare('SELECT overturned_at FROM moderation_checks').get().overturned_at,
      ).toBeTruthy();
    });

    it('lost: stands, once per decision, and waits in the queue', async () => {
      const id = await post('violates');
      expect((await appeal(id, 'it is a joke')).body).toEqual({
        outcome: 'upheld',
        state: 'hidden',
      });
      expect((await appeal(id)).status).toBe(409);
      expect(told(U.author)).toContain('We reviewed your appeal, and the decision stands');
      const [item] = (await queue()).items;
      expect(item).toMatchObject({
        id,
        section: 'appeal',
        appeal: { explanation: 'it is a joke', outcome: 'upheld' },
      });
      const mine = (await as(U.author, 'GET', `/events/${id}`)).body.moderation;
      expect(mine).toEqual({ state: 'hidden', reason: 'hate', can_appeal: false });

      // A new decision about new words can be appealed again.
      await as(U.author, 'PATCH', `/events/${id}`, { title: 'Still bad' });
      larger = 'ok';
      expect((await appeal(id)).body.outcome).toBe('overturned');
    });

    it('"not sure" is not a win, and never makes things worse', async () => {
      const id = await post('unsure');
      expect(state(id)).toBe('limited');
      expect((await appeal(id)).body).toEqual({ outcome: 'upheld', state: 'limited' });
      const other = await post('unsure');
      larger = 'violates';
      expect((await appeal(other)).body.state).toBe('limited');
    });

    it('answered later if the AI is down', async () => {
      const id = await post('violates');
      larger = 'down';
      expect((await appeal(id)).body).toEqual({ outcome: 'pending', state: 'hidden' });
      expect((await appeal(id)).status).toBe(409);
      larger = 'ok';
      h.db.exec(
        `UPDATE moderation_checks SET next_attempt_at = datetime('now', '-1 minute')
          WHERE next_attempt_at IS NOT NULL`,
      );
      await retryPending(h.env);
      expect(state(id)).toBe('visible');
    });

    it('only for something held back, by someone who can edit it', async () => {
      const ok = await post('ok');
      expect((await appeal(ok)).body.error).toBe('NOT_HELD');
      const id = await post('violates');
      expect((await as(U.reader, 'POST', `/events/${id}/appeal`, {})).status).toBe(404);
    });

    it('org updates and bios too', async () => {
      answer = 'violates';
      const { body } = await as(U.author, 'POST', `/orgs/${ORG}/posts`, { body: 'Hi' });
      larger = 'ok';
      const res = await as(U.author, 'POST', `/orgs/${ORG}/posts/${body.post.id}/appeal`, {});
      expect(res.body.outcome).toBe('overturned');

      h.db.prepare(`UPDATE users SET bio = 'x', moderation_state = 'hidden' WHERE id = 1`).run();
      expect((await as(U.author, 'GET', '/users/me')).body.user.bio_moderation.state).toBe(
        'hidden',
      );
      expect((await as(U.author, 'POST', '/users/me/appeal', {})).body.outcome).toBe('overturned');
    });
  });

  describe('account flags', () => {
    it('three rejected posts ask a person, and change nothing for the author', async () => {
      await post('violates', 'one');
      await post('violates', 'two');
      expect(flags()).toEqual([]);
      await post('violates', 'three');
      expect(flags()).toEqual([{ reason: 'strikes', status: 'open' }]);
      expect(sent.map((m) => [m.to, m.subject])).toEqual([
        [U.mod.email, 'An account needs a decision'],
      ]);
      expect(sent[0].text).toContain('two');
      await post('violates', 'four');
      expect(sent).toHaveLength(1); // still the same open flag
      const id = await post('ok', 'fine');
      expect(state(id)).toBe('visible'); // still posting
    });

    it('resubmits, overturned and old posts do not count', async () => {
      const a = await post('violates', 'one');
      await as(U.author, 'PATCH', `/events/${a}`, { title: 'one again' });
      await as(U.author, 'PATCH', `/events/${a}`, { title: 'and again' });
      const b = await post('violates', 'two');
      larger = 'ok';
      await appeal(b);
      larger = null;
      await post('violates', 'three');
      expect(flags()).toEqual([]);
      h.db.exec(`UPDATE moderation_checks SET created_at = datetime('now', '-31 days')`);
      await post('violates', 'four');
      expect(flags()).toEqual([]);
    });

    it('a threat is flagged and emailed at once', async () => {
      category = 'S1';
      await post('violates');
      expect(flags()).toEqual([{ reason: 'threat', status: 'open' }]);
      expect(sent[0].subject).toContain('Urgent');
      expect(sent[0].text).toContain('911');
    });

    it('nothing suspends an account by itself', async () => {
      category = 'S1';
      for (let i = 0; i < 6; i++) await post('violates', `bad ${i}`);
      const row = h.db.prepare('SELECT suspended_until AS s FROM users WHERE id = 1').get();
      expect(row.s).toBeNull();
    });

    it('dismissing clears the slate, so the same posts do not flag again', async () => {
      for (const t of ['one', 'two', 'three']) await post('violates', t);
      h.db.exec(`UPDATE moderation_checks SET created_at = datetime('now', '-1 hour')`);
      expect((await account('dismiss-flag')).status).toBe(200);
      await post('violates', 'four');
      expect(flags()).toEqual([{ reason: 'strikes', status: 'dismissed' }]);
    });

    it('goes to the reports inbox while there are no moderators', async () => {
      h.db.exec('DELETE FROM moderators');
      h.env.MODERATION_EMAIL = 'mods@example.org';
      category = 'S1';
      await post('violates');
      expect(sent.map((m) => m.to)).toEqual(['mods@example.org']);
    });

    it('an email that fails does not fail the post', async () => {
      vi.spyOn(email, 'sendEmail').mockRejectedValue(new Error('no'));
      category = 'S1';
      await post('violates');
      expect(flags()).toHaveLength(1);
    });
  });

  describe('suspensions', () => {
    it('cannot post anything, can still RSVP, and is told why', async () => {
      const id = await post('ok');
      expect((await account('suspend', { reason: 'Spam', days: 7 })).status).toBe(200);
      const refused = await create();
      expect(refused.status).toBe(403);
      expect(refused.body.message).toContain('Reason: Spam');
      for (const [method, path] of [
        ['PATCH', `/events/${id}`],
        ['POST', `/events/${id}/announcements`],
        ['POST', `/orgs/${ORG}/posts`],
        ['PATCH', `/orgs/${ORG}/posts/1`],
        ['PATCH', `/orgs/${ORG}/posts/scheduled/1`],
        ['PATCH', '/users/me/profile'],
        ['POST', '/users/me/profile'],
        ['POST', '/users/me/socials'],
        ['PATCH', `/orgs/${ORG}`],
        ['POST', `/orgs/${ORG}/socials`],
      ]) {
        const res = await as(U.author, method, path, { body: 'x', title: 'x', bio: 'new' });
        expect([path, res.status, res.body.error]).toEqual([path, 403, 'ACCOUNT_SUSPENDED']);
      }
      expect((await as(U.author, 'POST', `/events/${id}/rsvp`)).status).toBe(200);
      expect((await as(U.author, 'GET', '/feed/home')).status).toBe(200);
      expect(told(U.author)).toContain('Your account is suspended');
      expect((await as(U.author, 'GET', '/users/me')).body.user.suspension.text).toContain('Spam');

      h.db.exec(`UPDATE users SET suspended_until = datetime('now', '-1 minute')`);
      expect((await create()).status).toBe(201);
    });

    it('can still change the parts of a profile that are not words, or clear them', async () => {
      h.db.prepare(`UPDATE users SET bio = 'old' WHERE id = 1`).run();
      await account('suspend', { reason: 'Spam', days: 7 });
      const save = (body: object) => as(U.author, 'PATCH', '/users/me/profile', body);
      const { first_name, last_name } = (await as(U.author, 'GET', '/users/me')).body.user;
      const form = { first_name, last_name, bio: 'old', tags: ['robotics'] };
      expect((await save(form)).status).toBe(200);
      expect((await save({ ...form, first_name: 'Rude' })).status).toBe(403);
      expect((await save({ ...form, bio: 'new' })).status).toBe(403);
      expect((await save({ bio: null })).status).toBe(200);
    });

    it('asking for a review reaches a person, once', async () => {
      const ask = () => as(U.author, 'POST', '/users/me/suspension-review', { note: 'Sorry' });
      expect((await ask()).status).toBe(409);
      await account('suspend', { reason: 'Spam', days: null });
      expect((await ask()).status).toBe(200);
      expect((await ask()).status).toBe(409);
      expect(sent[0].text).toContain('Sorry');
      expect((await queue()).accounts[0]).toMatchObject({
        user_id: 1,
        review_note: 'Sorry',
        suspended_until: SUSPENDED_UNTIL_REVIEWED,
      });
      await account('lift');
      expect((await create()).status).toBe(201);
      expect((await queue()).accounts).toEqual([]);
    });

    it('undo restores the flag and lifts it', async () => {
      for (const t of ['one', 'two', 'three']) await post('violates', t);
      await account('suspend', { reason: 'x', days: 1 });
      expect((await undoLast()).status).toBe(200);
      expect(flags()[0].status).toBe('open');
      answer = 'ok';
      expect((await create()).status).toBe(201);
    });

    it('text', () => {
      expect(suspensionText('2026-12-25 18:00:00', null)).toContain('December 25, 2026');
      expect(suspensionText(SUSPENDED_UNTIL_REVIEWED, null)).toContain('until a moderator reviews');
    });
  });

  describe('moderator actions', () => {
    it('are for moderators only, and need a reason', async () => {
      const id = await post('violates');
      for (const path of ['/moderation/queue', `/moderation/content/event/${id}`]) {
        expect((await as(U.reader, 'GET', path)).status).toBe(403);
      }
      const path = `/moderation/content/event/${id}/approve`;
      expect((await as(U.author, 'POST', path, { reason: 'x' })).status).toBe(403);
      expect((await h.json(null, 'POST', path, { reason: 'x' })).status).toBe(401);
      expect((await act(id, 'approve', { reason: ' ' })).status).toBe(400);
      expect(state(id)).toBe('hidden');
      expect((await as(U.author, 'GET', '/users/me')).body.user.is_moderator).toBe(false);
      expect((await as(U.mod, 'GET', '/users/me')).body.user.is_moderator).toBe(true);
      const self = `/moderation/users/${U.mod.id}/suspend`;
      expect((await as(U.mod, 'POST', self, { reason: 'x' })).status).toBe(400);
    });

    it('the queue says why each post is there, a series once', async () => {
      const rejected = await post('violates', 'Rejected');
      const limited = await post('unsure', 'Limited');
      const reported = await post('ok', 'Reported');
      answer = 'violates';
      await as(U.reader, 'POST', `/events/${reported}/report`, {
        reasons: ['troll_spam'],
        description: 'fake',
      });
      const day = (n: number) => ({
        start_datetime: hoursFromNow(24 * n),
        end_datetime: hoursFromNow(24 * n + 1),
      });
      const series = await as(U.author, 'POST', '/events/create', {
        title: 'Series',
        ...day(1),
        occurrences: [day(1), day(8), day(15)],
      });
      const { items } = await queue();
      expect(
        items.map((i: any) => [i.id, i.section]).sort((a: any, b: any) => a[0] - b[0]),
      ).toEqual([
        [rejected, 'rejected'],
        [limited, 'limited'],
        [reported, 'hidden'],
        [series.body.event_ids[0], 'rejected'],
      ]);
      const item = items.find((i: any) => i.id === reported);
      expect(item.reports).toEqual([{ reasons: ['troll_spam'], description: 'fake' }]);
      expect(item.ai[0]).toContain('llama-guard-3-8b: violates (hate)');
      expect(JSON.stringify(items)).not.toContain(U.reader.email);
    });

    it('approve: live, announced once, reports worth nothing', async () => {
      const id = await post('violates');
      await act(id, 'approve');
      expect(state(id)).toBe('visible');
      expect(told(U.follower)).toHaveLength(1);
      expect((await queue()).items).toEqual([]);
      // One more report does not reopen what a person decided.
      run.mockClear();
      await as(U.reader, 'POST', `/events/${id}/report`, { reasons: ['other'], description: 'x' });
      expect(run).not.toHaveBeenCalled();
      expect(state(id)).toBe('visible');
    });

    it('remove: hidden for good, and says why', async () => {
      const id = await post('ok');
      await act(id, 'remove', { reason: 'Reported to us directly', rule: 'scam' });
      expect(state(id)).toBe('hidden');
      expect((await as(U.author, 'GET', `/events/${id}`)).body.moderation).toEqual({
        state: 'hidden',
        reason: 'scam',
        can_appeal: false,
      });
      await as(U.author, 'PATCH', `/events/${id}`, { title: 'New words' });
      expect(state(id)).toBe('hidden');
      expect((await appeal(id)).status).toBe(409);
      expect((await queue()).items).toEqual([]);
    });

    it('dismiss-reports: restored, and counts against the reporters', async () => {
      const id = await post('ok');
      answer = 'violates';
      await as(U.reader, 'POST', `/events/${id}/report`, { reasons: ['other'], description: 'x' });
      expect(state(id)).toBe('hidden');
      await act(id, 'dismiss-reports');
      expect(state(id)).toBe('visible');
      const row = () => ({ ...h.db.prepare('SELECT points, outcome FROM event_reports').get() });
      expect(row()).toEqual({ points: 0, outcome: 'kept' });
      await undoLast();
      expect(row()).toEqual({ points: 1, outcome: 'removed' });
      expect(state(id)).toBe('hidden');
    });

    it('undo puts a removed post back, and only the latest action can be undone', async () => {
      const id = await post('ok');
      await act(id, 'remove');
      await act(id, 'approve');
      const { actions } = await queue();
      expect(actions.map((a: any) => [a.action, a.can_undo, a.moderator !== null])).toEqual([
        ['approve', true, true],
        ['remove', false, true],
      ]);
      const undo = (n: number) => as(U.mod, 'POST', `/moderation/actions/${actions[n].id}/undo`);
      expect((await undo(1)).status).toBe(409);
      expect((await undo(0)).status).toBe(200);
      expect(state(id)).toBe('hidden');
      expect((await undo(0)).status).toBe(404);
      expect((await undo(1)).status).toBe(200);
      expect(state(id)).toBe('visible');
      // With the removal undone, editing works normally again.
      await as(U.author, 'PATCH', `/events/${id}`, { title: 'New words' });
      expect(state(id)).toBe('visible');
    });
  });

  describe('reports only a person can answer', () => {
    const reportUser = (reasons = ['harassment']) =>
      as(U.reader, 'POST', '/reports', {
        target_type: 'user',
        target_id: U.author.id,
        reasons,
        description: 'rude messages',
      });
    const reportEvent = (id: number, reasons = ['other'], who = U.reader) =>
      as(who, 'POST', `/events/${id}/report`, { reasons, description: 'x' });
    const waiting = async () =>
      (await queue()).items.map((i: any) => [i.type, i.id, i.section, i.state]);
    const rows = (table: string) =>
      h.db
        .prepare(`SELECT points, outcome, needs_person FROM ${table} ORDER BY id`)
        .all()
        .map((r: any) => ({ ...r }));

    it('are in the queue although nothing is held back, and in the weekly email', async () => {
      const id = await post('ok');
      await post('ok', 'Nobody reported this');
      await reportEvent(id);
      await reportUser();
      expect(await waiting()).toEqual([
        ['event', id, 'reports', 'visible'],
        ['profile', U.author.id, 'reports', 'visible'],
      ]);
      const { items } = await queue();
      expect(items.map((i: any) => i.page)).toEqual([`/event/${id}`, `/user/${U.author.id}`]);
      const [section] = await buildWeeklySummary(h.env.DB);
      expect(section.title).toBe('Reports waiting for a person (2)');
      expect(section.lines[1]).toContain('harassment');
    });

    it('not the ones the AI did answer', async () => {
      await reportEvent(await post('ok'), ['troll_spam']);
      expect(await waiting()).toEqual([]);
    });

    it('keep: closed, not held against the reporter; undo reopens it', async () => {
      const id = await post('ok');
      await reportEvent(id);
      await act(id, 'approve');
      expect(await waiting()).toEqual([]);
      expect(rows('event_reports')).toEqual([{ points: 0, outcome: null, needs_person: 0 }]);
      await undoLast();
      expect(await waiting()).toEqual([['event', id, 'reports', 'visible']]);
      await act(id, 'dismiss-reports');
      expect(rows('event_reports')[0].outcome).toBe('kept');
      expect(await waiting()).toEqual([]);
    });

    it('suspending answers the reports about that person, and undo takes it back', async () => {
      await reportUser();
      await account('suspend', { reason: 'Harassment', days: 7 });
      expect(await waiting()).toEqual([]);
      const heard = () =>
        h.db.prepare('SELECT subtitle FROM notifications WHERE user_id = ?').all(U.reader.id);
      expect(heard()).toHaveLength(1);
      expect((heard()[0] as any).subtitle).toContain('took action on their account');
      await undoLast();
      expect(await waiting()).toEqual([['profile', U.author.id, 'reports', 'visible']]);
    });

    it('about one date of a series are listed on that date', async () => {
      const ids = await series();
      await reportEvent(ids[1]);
      expect(await waiting()).toEqual([['event', ids[1], 'reports', 'visible']]);
      await act(ids[1], 'remove', { reason: 'x' });
      expect(ids.map(state)).toEqual(['hidden', 'hidden', 'hidden']);
      expect(await waiting()).toEqual([]);
    });
  });

  const series = async (): Promise<number[]> => {
    answer = 'ok';
    const day = (n: number) => ({
      start_datetime: hoursFromNow(24 * n),
      end_datetime: hoursFromNow(24 * n + 1),
    });
    const res = await as(U.author, 'POST', '/events/create', {
      title: 'Series',
      ...day(1),
      occurrences: [day(1), day(8), day(15)],
    });
    return res.body.event_ids;
  };

  describe('a series a moderator removed', () => {
    it('cannot be appealed from another date', async () => {
      const ids = await series();
      await act(ids[0], 'remove', { reason: 'x' });
      for (const id of ids) {
        const mine = (await as(U.author, 'GET', `/events/${id}`)).body.moderation;
        expect(mine).toMatchObject({ state: 'hidden', can_appeal: false });
        expect((await appeal(id)).status).toBe(409);
      }
      expect(h.db.prepare('SELECT COUNT(*) AS n FROM moderation_appeals').get().n).toBe(0);
      // Nor does rewording another date get around it.
      await as(U.author, 'PATCH', `/events/${ids[1]}`, { title: 'New words' });
      expect(state(ids[1])).toBe('hidden');
    });

    it('leaves a date with its own words alone, also when that one is edited again', async () => {
      const ids = await series();
      await as(U.author, 'PATCH', `/events/${ids[2]}`, { title: 'Finals special' });
      await act(ids[0], 'remove', { reason: 'x' });
      expect(state(ids[2])).toBe('visible');
      await as(U.author, 'PATCH', `/events/${ids[2]}`, { title: 'Finals party' });
      expect(state(ids[2])).toBe('visible');
    });
  });

  it('a moderator deciding first answers an appeal still waiting for the AI', async () => {
    const outcome = () => h.db.prepare('SELECT outcome FROM moderation_appeals').get().outcome;
    const id = await post('violates');
    larger = 'down';
    expect((await appeal(id)).body.outcome).toBe('pending');
    await act(id, 'remove', { reason: 'x' });
    expect(outcome()).toBe('upheld');
    expect(told(U.author)).toContain('We reviewed your appeal, and the decision stands');

    h.db.exec('DELETE FROM moderation_appeals');
    larger = null;
    const other = await post('violates');
    larger = 'down';
    await appeal(other);
    await act(other, 'approve');
    expect(outcome()).toBe('overturned');
  });

  describe('weekly summary', () => {
    it('is skipped when there is nothing to look at', async () => {
      await post('ok');
      expect(await sendWeeklySummary(h.env)).toEqual({ sent: 0 });
      expect(sent).toEqual([]);
    });

    it('lists what is likely to be wrong', async () => {
      const id = await post('violates', 'Appealed <b>');
      await appeal(id, 'it was a joke');
      answer = 'ok';
      larger = 'violates';
      run.mockImplementation(async (model: string) => {
        if (model === GUARD_MODEL) return { response: 'safe' };
        return { choices: [{ message: { content: '{"verdict":"violates","rule":"hate"}' } }] };
      });
      await create('Close call');
      const sections = await buildWeeklySummary(h.env.DB);
      expect(sections.map((s) => s.title)).toEqual([
        'Appeals the AI turned down (1)',
        'Rejected on a close call (1)',
        'This week',
      ]);
      expect(sections[1].lines).toEqual(['Close call: hate']);
      expect(await sendWeeklySummary(h.env)).toEqual({ sent: 1 });
      expect(sent.at(-1)!.html).toContain('Appealed &lt;b&gt;');
    });
  });

  it('deleting an account takes its moderation records with it', async () => {
    const { accountDeletionStatements } = await import('../../src/lib/accountDeletion');
    const id = await post('violates');
    await appeal(id, 'private words');
    await account('suspend', { reason: 'x', days: 1 });
    for (const s of accountDeletionStatements(U.author.id, U.author.email)) {
      await h.env.DB.prepare(s.sql)
        .bind(...s.binds)
        .run();
    }
    for (const t of ['checks', 'appeals', 'flags', 'actions']) {
      const n = h.db.prepare(`SELECT COUNT(*) AS n FROM moderation_${t}`).get().n;
      expect([t, n]).toEqual([t, 0]);
    }
  });
});
