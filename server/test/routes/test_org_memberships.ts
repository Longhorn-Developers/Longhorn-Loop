/**
 * Regular org members and join methods (LOOP-336), through the real Worker
 * app against SQLite built from schema.sql (harness.ts), plus the 0030
 * backfill run against a database built from the migrations.
 *
 * Pins the auth rules (anyone signed in may join / leave; the team reads the
 * request queue, settings and roster; only admins decide requests, change
 * settings or add / remove members), each join method's behaviour, the
 * notifications (admins on a new request, the requester on approval), the
 * viewer's state on the org page and Your Orgs lists, and the activity
 * buckets computed from event_attendance.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 700;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  student: { id: 3, email: 'student@utexas.edu' },
  other: { id: 4, email: 'other@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org memberships + join methods (LOOP-336)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    // What the 0030 backfill / officer write paths give every officer.
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'officer'), (?, ?, 'officer')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
  });

  const settings = (body: unknown, who = U.admin) =>
    h.json(who.email, 'PATCH', `/orgs/${ORG}/join-settings`, body);
  const join = (who: { email: string }, body?: unknown) =>
    h.json(who.email, 'POST', `/orgs/${ORG}/join`, body ?? {});
  const notifications = (userId: number) =>
    h.db.prepare('SELECT type, subtitle FROM notifications WHERE user_id = ?').all(userId);
  const isMember = (userId: number) =>
    !!h.db
      .prepare('SELECT 1 FROM org_memberships WHERE org_id = ? AND user_id = ?')
      .get(ORG, userId);

  it('request flow: pending, admins notified, approved by an admin only, requester told', async () => {
    const first = await join(U.student, { answer: 'I build rockets' });
    expect(first.status).toBe(201);
    expect(first.body.state).toBe('pending');
    const requestId = first.body.membership.request_id;

    // A double tap lands on the same request.
    const again = await join(U.student);
    expect(again.status).toBe(200);
    expect(again.body.membership.request_id).toBe(requestId);

    expect(notifications(U.admin.id)).toEqual([
      { type: 'org_join_request', subtitle: 'Student Test asked to join' },
    ]);
    expect(notifications(U.editor.id)).toEqual([]);

    const queue = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/join-requests`);
    expect(queue.status).toBe(200);
    expect(queue.body.counts.pending).toBe(1);
    expect(queue.body.requests[0]).toMatchObject({ id: requestId, answer: 'I build rockets' });
    expect(queue.body.requests[0].user.email).toBe(U.student.email);
    expect(queue.body.can_manage).toBe(false);
    expect((await h.json(U.student.email, 'GET', `/orgs/${ORG}/join-requests`)).status).toBe(403);

    const byEditor = await h.json(
      U.editor.email,
      'PATCH',
      `/orgs/${ORG}/join-requests/${requestId}`,
      {
        status: 'approved',
      },
    );
    expect(byEditor.status).toBe(403);

    const approved = await h.json(
      U.admin.email,
      'PATCH',
      `/orgs/${ORG}/join-requests/${requestId}`,
      {
        status: 'approved',
      },
    );
    expect(approved.status).toBe(200);
    expect(isMember(U.student.id)).toBe(true);
    expect(notifications(U.student.id)).toEqual([
      { type: 'org_join_approved', subtitle: 'Your request to join was approved' },
    ]);

    const twice = await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/join-requests/${requestId}`, {
      status: 'declined',
    });
    expect(twice.body.error).toBe('ALREADY_REVIEWED');

    const mine = await h.json(U.student.email, 'GET', `/orgs/${ORG}/profile`);
    expect(mine.body.membership).toMatchObject({ state: 'member', source: 'request' });
    expect(mine.body.org.member_count).toBe(3);
    expect(mine.body.is_member).toBe(false); // still means "officer"
  });

  it('declines silently and lets the requester ask again', async () => {
    const { body } = await join(U.student);
    await h.json(
      U.admin.email,
      'PATCH',
      `/orgs/${ORG}/join-requests/${body.membership.request_id}`,
      {
        status: 'declined',
      },
    );
    expect(notifications(U.student.id)).toEqual([]);
    expect(isMember(U.student.id)).toBe(false);
    expect((await join(U.student)).body.state).toBe('pending');
  });

  it('enforces a required join question', async () => {
    await settings({ join_question: 'Why AIAA?', join_question_required: true });
    const res = await join(U.student, {});
    expect(res.status).toBe(400);
    expect(res.body.fields.answer).toBe('Required');
  });

  it('open orgs admit immediately; closed orgs admit nobody', async () => {
    await settings({ join_method: 'open' });
    const res = await join(U.student);
    expect(res.status).toBe(201);
    expect(res.body.membership).toMatchObject({ state: 'member', source: 'open' });

    await settings({ accepting_members: false });
    expect((await join(U.other)).body.error).toBe('NOT_ACCEPTING_MEMBERS');
  });

  it('external links: officer_adds grants nothing, user_confirms queues for approval', async () => {
    const noUrl = await settings({ join_method: 'external' });
    expect(noUrl.status).toBe(400);
    expect(noUrl.body.fields.join_url).toBeTruthy();

    const ok = await settings({
      join_method: 'external',
      join_url: 'forms.gle/abc',
      join_url_type: 'form',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.settings).toMatchObject({
      join_url: 'https://forms.gle/abc',
      join_external_confirm: 'officer_adds',
    });

    const refused = await join(U.student, { confirm_external: true });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      error: 'JOIN_VIA_EXTERNAL_LINK',
      join_url: 'https://forms.gle/abc',
    });
    expect(isMember(U.student.id)).toBe(false);

    // The officer_adds half: an admin adds them by hand.
    expect(
      (await h.json(U.editor.email, 'POST', `/orgs/${ORG}/memberships`, { user_id: U.student.id }))
        .status,
    ).toBe(403);
    const added = await h.json(U.admin.email, 'POST', `/orgs/${ORG}/memberships`, {
      user_id: U.student.id,
    });
    expect(added.status).toBe(201);
    expect(added.body.membership.source).toBe('added');

    await settings({ join_external_confirm: 'user_confirms' });
    expect((await join(U.other)).status).toBe(409);

    // "I applied" queues a request (LOOP-336, migration 0039): not a member yet.
    const confirmed = await join(U.other, { confirm_external: true });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.membership).toMatchObject({
      state: 'pending',
      request_source: 'external',
    });
    expect(isMember(U.other.id)).toBe(false);
    // A double tap lands on the same request.
    const again = await join(U.other, { confirm_external: true });
    expect(again.status).toBe(200);
    expect(again.body.membership.request_id).toBe(confirmed.body.membership.request_id);
    expect(notifications(U.admin.id)).toEqual([
      { type: 'org_join_request', subtitle: 'Other Test says they applied' },
    ]);

    const queue = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/join-requests`);
    expect(queue.body.requests).toHaveLength(1);
    expect(queue.body.requests[0]).toMatchObject({
      answer: null,
      source: 'external',
      user: { id: U.other.id },
    });
    const joined = await h.json(U.other.email, 'GET', '/orgs/joined');
    expect(joined.body.pending_requests).toMatchObject([{ org_id: ORG, source: 'external' }]);

    // An officer approves; the membership keeps saying it came from outside.
    const approved = await h.json(
      U.admin.email,
      'PATCH',
      `/orgs/${ORG}/join-requests/${confirmed.body.membership.request_id}`,
      { status: 'approved' },
    );
    expect(approved.status).toBe(200);
    expect(approved.body.request.source).toBe('external');
    const after = await join(U.other, { confirm_external: true });
    expect(after.body.membership).toMatchObject({ state: 'member', source: 'external' });
  });

  it('join settings: team reads, admins write, values validated', async () => {
    const read = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/join-settings`);
    expect(read.body.settings).toMatchObject({
      join_method: 'request',
      accepting_members: true,
      notify_join_requests: true,
    });
    expect((await settings({ join_method: 'open' }, U.editor)).status).toBe(403);
    const bad = await settings({ join_method: 'lottery', join_button_label: 'x'.repeat(25) });
    expect(Object.keys(bad.body.fields).sort()).toEqual(['join_button_label', 'join_method']);
    // The design's counters (LOOP-336): question 140, button label 24.
    expect((await settings({ join_question: 'q'.repeat(141) })).body.fields).toEqual({
      join_question: 'Must be 140 characters or fewer',
    });
    expect((await settings({ join_question: 'q'.repeat(140) })).status).toBe(200);
    expect((await settings({ join_button_label: 'b'.repeat(24) })).status).toBe(200);

    // Turning notifications off silences new-request notifications.
    await settings({ notify_join_requests: false });
    await join(U.student);
    expect(notifications(U.admin.id)).toEqual([]);
  });

  it('leaving: members and pending requesters may; officers must leave the team first', async () => {
    await join(U.student);
    const withdrawn = await h.json(U.student.email, 'DELETE', `/orgs/${ORG}/membership`);
    expect(withdrawn.body.state).toBe('none');
    expect(h.db.prepare('SELECT COUNT(*) AS c FROM org_join_requests').get().c).toBe(0);

    expect((await h.json(U.editor.email, 'DELETE', `/orgs/${ORG}/membership`)).body.error).toBe(
      'OFFICER_LEAVE_TEAM_FIRST',
    );
    expect(
      (await h.json(U.admin.email, 'DELETE', `/orgs/${ORG}/memberships/${U.editor.id}`)).body.error,
    ).toBe('IS_OFFICER');
  });

  it('reports membership state on /following, /joined and /mine', async () => {
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.student.id);
    const following = async () =>
      (await h.json(U.student.email, 'GET', '/orgs/following')).body.organizations[0]
        .membership_state;
    expect(await following()).toBe('none');
    await join(U.student);
    expect(await following()).toBe('pending');
    expect(
      (await h.json(U.student.email, 'GET', '/orgs/joined')).body.pending_requests,
    ).toHaveLength(1);

    const mine = await h.json(U.admin.email, 'GET', '/orgs/mine');
    expect(mine.body.organizations[0]).toMatchObject({
      pending_join_requests: 1,
      can_review_join_requests: true,
      membership_state: 'member',
    });

    await settings({ join_method: 'open' });
    h.db.prepare('DELETE FROM org_join_requests').run();
    await join(U.student);
    expect(await following()).toBe('member');
    const joined = (await h.json(U.student.email, 'GET', '/orgs/joined')).body;
    expect(joined.organizations).toEqual([
      expect.objectContaining({ id: ORG, role: null, source: 'open', member_count: 3 }),
    ]);
    // Officers appear in /joined with their role.
    const adminJoined = (await h.json(U.admin.email, 'GET', '/orgs/joined')).body.organizations;
    expect(adminJoined[0].role).toBe('admin');
  });

  it('lists a member who does not follow the org in /orgs/joined, row complete (LOOP-380)', async () => {
    // Added by an admin, never followed: absent from /mine and /following.
    h.db
      .prepare(`INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'added')`)
      .run(ORG, U.other.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.student.id);
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id)
         VALUES (1, 'user_created', 'e1', 'GM', ?, ?)`,
      )
      .run(hoursFromNow(24), ORG);

    expect((await h.json(U.other.email, 'GET', '/orgs/mine')).body.organizations).toEqual([]);
    expect((await h.json(U.other.email, 'GET', '/orgs/following')).body.organizations).toEqual([]);
    const joined = (await h.json(U.other.email, 'GET', '/orgs/joined')).body.organizations;
    expect(joined).toEqual([
      expect.objectContaining({
        id: ORG,
        name: 'AIAA',
        role: null,
        source: 'added',
        membership_state: 'member',
        is_following: false,
        follower_count: 1,
        event_count: 1,
        member_count: 3,
        // The program is off for this org, so the points pair is null, not absent.
        points: null,
        tier: null,
      }),
    ]);

    h.db.prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)').run(ORG, U.other.id);
    const after = (await h.json(U.other.email, 'GET', '/orgs/joined')).body.organizations;
    expect(after[0]).toMatchObject({ is_following: true, follower_count: 2 });
  });

  it('lists members with activity from check-ins at this org in the last 60 days', async () => {
    h.db
      .prepare(`INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'open')`)
      .run(ORG, U.student.id);
    const insertEvent = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id)
       VALUES (?, 'user_created', ?, 'GM', ?, ?)`,
    );
    for (const id of [1, 2, 3]) insertEvent.run(id, `e${id}`, hoursFromNow(-24 * id), ORG);
    insertEvent.run(4, 'e4', hoursFromNow(-24), null); // another host: doesn't count
    const checkIn = h.db.prepare(
      `INSERT INTO event_attendance (event_id, user_id, method, checked_in_at) VALUES (?, ?, 'qr', ?)`,
    );
    for (const id of [1, 2, 3]) checkIn.run(id, U.student.id, hoursFromNow(-24 * id));
    checkIn.run(4, U.editor.id, hoursFromNow(-24));
    checkIn.run(1, U.editor.id, hoursFromNow(-24 * 90)); // outside the window

    const res = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/memberships`);
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ all: 3, active: 1, casual: 0, inactive: 2 });
    const student = res.body.members.find((m: any) => m.user.id === U.student.id);
    expect(student).toMatchObject({
      checkins_60d: 3,
      activity: 'active',
      role: null,
      points: null,
    });
    const admin = res.body.members.find((m: any) => m.user.id === U.admin.id);
    expect(admin).toMatchObject({ role: 'admin', activity: 'inactive' });

    const active = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/memberships?activity=active`);
    expect(active.body.members.map((m: any) => m.user.id)).toEqual([U.student.id]);
    const searched = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/memberships?q=edit`);
    expect(searched.body.members.map((m: any) => m.user.id)).toEqual([U.editor.id]);

    expect((await h.json(U.student.email, 'GET', `/orgs/${ORG}/memberships`)).status).toBe(403);
    expect(
      (await h.json(U.editor.email, 'GET', `/orgs/${ORG}/memberships?activity=lapsed`)).status,
    ).toBe(400);
  });

  it('gives officers a membership row when an invite is redeemed', async () => {
    h.db
      .prepare(`INSERT INTO org_invites (org_id, email, role) VALUES (?, ?, 'editor')`)
      .run(ORG, U.other.email);
    await h.json(U.other.email, 'GET', '/orgs/mine');
    expect(
      h.db
        .prepare('SELECT source FROM org_memberships WHERE org_id = ? AND user_id = ?')
        .get(ORG, U.other.id),
    ).toEqual({ source: 'officer' });
  });
});

describeOrSkip('migration 0030 backfill', () => {
  it('gives every existing officer an officer membership row', () => {
    const dir = join(__dirname, '..', '..', 'migrations');
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const db = new DatabaseSync!(':memory:');
    const before = files.filter((f) => f < '0030');
    for (const f of before) db.exec(readFileSync(join(dir, f), 'utf-8'));

    db.exec(`INSERT INTO users (id, email, first_name, last_name) VALUES
      (1, 'a@utexas.edu', 'A', 'A'), (2, 'b@utexas.edu', 'B', 'B')`);
    db.exec(`INSERT INTO organizations (id, name) VALUES (9, 'Org')`);
    db.exec(`INSERT INTO org_members (org_id, user_id, role, created_at) VALUES
      (9, 1, 'admin', '2026-01-02 03:04:05'), (9, 2, 'editor', '2026-02-01 00:00:00')`);

    db.exec(
      readFileSync(
        join(
          dir,
          files.find((f) => f.startsWith('0030'))!,
        ),
        'utf-8',
      ),
    );
    expect(
      db.prepare('SELECT user_id, source, joined_at FROM org_memberships ORDER BY user_id').all(),
    ).toEqual([
      { user_id: 1, source: 'officer', joined_at: '2026-01-02T03:04:05.000Z' },
      { user_id: 2, source: 'officer', joined_at: '2026-02-01T00:00:00.000Z' },
    ]);
  });
});
