/**
 * Poll posts (LOOP-385), through the real Worker app against SQLite built
 * from schema.sql (harness.ts).
 *
 * Pins: create validation (2-6 unique non-empty options, 80 chars, a close
 * time after go-live); a vote replaces the last one, one option unless
 * multi-select; only people who can read the post can vote; 409 POLL_CLOSED;
 * counts hidden from non-voters until they vote (or the poll closes), shown
 * to the team; results inline on the feed, the scheduled list, create and
 * the vote; options frozen once live; votes go with the account and with
 * the post.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { accountDeletionStatements } from '../../src/lib/accountDeletion';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 970;
const EVENT = 97;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  member: { id: 3, email: 'member@utexas.edu' },
  follower: { id: 4, email: 'follower@utexas.edu' },
  guest: { id: 5, email: 'guest@utexas.edu' }, // RSVP'd going to EVENT
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org poll posts (LOOP-385)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    h.db
      .prepare(`INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'open')`)
      .run(ORG, U.member.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.follower.id);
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

  const create = (body: Record<string, unknown>) =>
    h.json(U.admin.email, 'POST', `/orgs/${ORG}/posts`, body);
  const poll = async (extra: Record<string, unknown> = {}) => {
    const res = await create({
      body: 'Pizza or tacos?',
      type: 'poll',
      poll_options: ['Pizza', 'Tacos', 'Both'],
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body.post;
  };
  const vote = (id: number, who: { email: string } | null, optionIds: unknown) =>
    h.json(who?.email ?? null, 'POST', `/orgs/${ORG}/posts/${id}/vote`, {
      option_ids: optionIds,
    });
  const feedPoll = async (who: { email: string } | null, id: number) =>
    (await h.json(who?.email ?? null, 'GET', `/orgs/${ORG}/posts`)).body.posts.find(
      (p: any) => p.id === id,
    )?.poll;

  it('validates options on create', async () => {
    const bad = async (extra: Record<string, unknown>) =>
      (await create({ body: 'Q?', type: 'poll', ...extra })).body.errors;
    expect((await bad({})).poll_options).toBeTruthy();
    expect((await bad({ poll_options: ['Only one'] })).poll_options).toBeTruthy();
    expect((await bad({ poll_options: ['1', '2', '3', '4', '5', '6', '7'] })).poll_options).toBe(
      'Add 2 to 6 options',
    );
    expect((await bad({ poll_options: ['Pizza', ' pizza '] })).poll_options).toBe(
      'Each option must be different',
    );
    expect((await bad({ poll_options: ['Pizza', '  '] })).poll_options).toBeTruthy();
    expect((await bad({ poll_options: ['Pizza', 'x'.repeat(81)] })).poll_options).toBeTruthy();
    expect(
      (await bad({ poll_options: ['A', 'B'], poll_closes_at: hoursFromNow(-1) })).poll_closes_at,
    ).toBeTruthy();
    // Closing before a scheduled poll even opens.
    expect(
      (
        await bad({
          poll_options: ['A', 'B'],
          publish_at: hoursFromNow(5),
          poll_closes_at: hoursFromNow(3),
        })
      ).poll_closes_at,
    ).toBeTruthy();
    // Poll fields on a non-poll.
    expect(
      (await create({ body: 'Hi', poll_options: ['A', 'B'] })).body.errors.poll_options,
    ).toBeTruthy();

    const ok = await poll({ poll_options: ['  Pizza  ', 'x'.repeat(80)], poll_multi: true });
    expect(ok.poll).toMatchObject({
      multi: true,
      closed: false,
      closes_at: null,
      total_votes: 0, // the author is the team: counts visible
      my_vote: null,
      results_visible: true,
    });
    expect(ok.poll.options.map((o: any) => o.label)).toEqual(['Pizza', 'x'.repeat(80)]);
    // Non-poll posts carry poll: null.
    expect((await create({ body: 'Plain' })).body.post.poll).toBeNull();
  });

  it('hides counts until you vote, then replaces the vote', async () => {
    const p = await poll();
    const [pizza, tacos, both] = p.poll.options.map((o: any) => o.id);

    const before = await feedPoll(U.member, p.id);
    expect(before).toMatchObject({ total_votes: null, my_vote: null, results_visible: false });
    expect(before.options[0]).toEqual({ id: pizza, label: 'Pizza', votes: null, share: null });
    expect((await feedPoll(null, p.id)).results_visible).toBe(false);

    const first = await vote(p.id, U.member, [pizza]);
    expect(first.status).toBe(200);
    expect(first.body.post.poll).toMatchObject({
      total_votes: 1,
      my_vote: [pizza],
      results_visible: true,
    });
    expect(first.body.post.poll.options[0]).toMatchObject({ votes: 1, share: 100 });

    await vote(p.id, U.follower, [tacos]);
    // Replace, not add.
    const changed = await vote(p.id, U.member, [tacos]);
    expect(changed.body.post.poll.my_vote).toEqual([tacos]);
    expect(changed.body.post.poll.options.map((o: any) => [o.votes, o.share])).toEqual([
      [0, 0],
      [2, 100],
      [0, 0],
    ]);

    // Single choice: one option.
    expect((await vote(p.id, U.member, [pizza, both])).body.error).toBe('INVALID_VOTE');
    // Another poll's option, garbage, duplicates.
    const other = await poll();
    expect((await vote(p.id, U.member, [other.poll.options[0].id])).status).toBe(400);
    expect((await vote(p.id, U.member, ['x'])).status).toBe(400);
    expect((await vote(p.id, U.member, 'x')).status).toBe(400);

    // The team sees counts without voting; a non-voter still doesn't.
    expect((await feedPoll(U.editor, p.id)).total_votes).toBe(2);
    expect((await feedPoll(U.guest, p.id)).total_votes).toBeNull();

    // [] withdraws.
    const withdrawn = await vote(p.id, U.member, []);
    expect(withdrawn.body.post.poll).toMatchObject({ my_vote: null, results_visible: false });
    expect((await feedPoll(U.editor, p.id)).total_votes).toBe(1);

    expect((await vote(p.id, null, [pizza])).status).toBe(401);
    expect((await vote(p.id, U.member, [pizza])).status).toBe(200);
  });

  it('multi-select takes several options; shares are of voters', async () => {
    const p = await poll({ poll_multi: true });
    const [pizza, tacos] = p.poll.options.map((o: any) => o.id);
    await vote(p.id, U.member, [pizza, tacos]);
    const res = await vote(p.id, U.follower, [pizza]);
    expect(res.body.post.poll.total_votes).toBe(2);
    expect(res.body.post.poll.options.map((o: any) => o.share)).toEqual([100, 50, 0]);
    expect((await vote(p.id, U.member, [pizza, pizza])).status).toBe(400);
  });

  it('only people who can read the post may vote', async () => {
    const officers = await poll({ audience: 'officers' });
    const optOfficers = officers.poll.options[0].id;
    expect((await vote(officers.id, U.member, [optOfficers])).status).toBe(404);
    expect((await vote(officers.id, U.editor, [optOfficers])).status).toBe(200);

    const going = await poll({ audience: 'going', event_id: EVENT });
    const optGoing = going.poll.options[0].id;
    expect((await vote(going.id, U.member, [optGoing])).status).toBe(404);
    expect((await vote(going.id, U.guest, [optGoing])).status).toBe(200);

    // Scheduled: not open to anyone yet, the team included.
    const later = await poll({ publish_at: hoursFromNow(4) });
    expect((await vote(later.id, U.editor, [later.poll.options[0].id])).status).toBe(404);
    // Not a poll.
    const plain = (await create({ body: 'Plain' })).body.post;
    expect((await vote(plain.id, U.member, [1])).body.error).toBe('NOT_A_POLL');
  });

  it('closes at poll_closes_at, and then shows everyone the results', async () => {
    const p = await poll({ poll_closes_at: hoursFromNow(2) });
    const opt = p.poll.options[0].id;
    await vote(p.id, U.member, [opt]);
    h.db
      .prepare('UPDATE org_posts SET poll_closes_at = ? WHERE id = ?')
      .run(hoursFromNow(-0.01), p.id);
    expect(await vote(p.id, U.follower, [opt])).toMatchObject({
      status: 409,
      body: { error: 'POLL_CLOSED' },
    });
    const seen = await feedPoll(U.follower, p.id);
    expect(seen).toMatchObject({ closed: true, results_visible: true, total_votes: 1 });
  });

  it('edits options while scheduled, freezes them once live', async () => {
    const p = await poll({ publish_at: hoursFromNow(4) });
    const sched = `/orgs/${ORG}/posts/scheduled/${p.id}`;
    const edited = await h.json(U.editor.email, 'PATCH', sched, {
      poll_options: ['Sushi', 'Ramen'],
      poll_multi: true,
    });
    expect(edited.status).toBe(200);
    expect(edited.body.post.poll.options.map((o: any) => o.label)).toEqual(['Sushi', 'Ramen']);
    expect(edited.body.post.poll.multi).toBe(true);
    const list = (await h.json(U.editor.email, 'GET', `/orgs/${ORG}/posts/scheduled`)).body;
    expect(list.posts[0].poll.options).toHaveLength(2);

    // Close time must stay after go-live when only publish_at moves.
    await h.json(U.editor.email, 'PATCH', sched, { poll_closes_at: hoursFromNow(6) });
    expect(
      (await h.json(U.editor.email, 'PATCH', sched, { publish_at: hoursFromNow(8) })).body.errors
        .poll_closes_at,
    ).toBeTruthy();

    // Turning a scheduled announcement into a poll needs options.
    const plain = (await create({ body: 'Plain', publish_at: hoursFromNow(4) })).body.post;
    const plainPath = `/orgs/${ORG}/posts/scheduled/${plain.id}`;
    expect(
      (await h.json(U.editor.email, 'PATCH', plainPath, { type: 'poll' })).body.errors.poll_options,
    ).toBeTruthy();
    const converted = await h.json(U.editor.email, 'PATCH', plainPath, {
      type: 'poll',
      poll_options: ['Yes', 'No'],
    });
    expect(converted.body.post.poll.options).toHaveLength(2);
    // And back: the options go.
    const back = await h.json(U.editor.email, 'PATCH', plainPath, { type: 'announcement' });
    expect(back.body.post.poll).toBeNull();
    expect(
      h.db
        .prepare('SELECT COUNT(*) AS c FROM org_post_poll_options WHERE post_id = ?')
        .get(plain.id),
    ).toEqual({ c: 0 });

    // Live: options and type are frozen through the generic PATCH.
    const live = await poll();
    const path = `/orgs/${ORG}/posts/${live.id}`;
    expect((await h.json(U.admin.email, 'PATCH', path, { poll_options: ['A', 'B'] })).status).toBe(
      409,
    );
    expect((await h.json(U.admin.email, 'PATCH', path, { type: 'recap' })).status).toBe(409);
    expect((await h.json(U.admin.email, 'PATCH', path, { title: 'Lunch' })).status).toBe(200);
  });

  it('deletes votes with the account and with the post', async () => {
    const p = await poll();
    const [a, b] = p.poll.options.map((o: any) => o.id);
    await vote(p.id, U.member, [a]);
    await vote(p.id, U.follower, [b]);

    // accountDeletionStatements is the users delete route's cascade.
    const statements = accountDeletionStatements(U.member.id, U.member.email);
    h.db.exec('PRAGMA foreign_keys = OFF'); // D1 doesn't promise it is on
    for (const st of statements) h.db.prepare(st.sql).run(...(st.binds as any[]));
    expect(h.db.prepare('SELECT user_id FROM org_post_poll_votes ORDER BY user_id').all()).toEqual([
      { user_id: U.follower.id },
    ]);
    expect((await feedPoll(U.editor, p.id)).total_votes).toBe(1);

    expect((await h.json(U.admin.email, 'DELETE', `/orgs/${ORG}/posts/${p.id}`)).status).toBe(200);
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM org_post_poll_votes').get()).toEqual({ c: 0 });
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM org_post_poll_options').get()).toEqual({
      c: 0,
    });
  });
});
