/**
 * Console Overview and My Orgs attention (LOOP-381 backend), through the real
 * Worker app against SQLite built from schema.sql (harness.ts).
 *
 * Pins the aggregation: join requests count for admins only; point requests
 * for the whole team; feedback-not-sent means ended recently, had check-ins,
 * and no form that is sent or will auto-send; insights-ready is the latest
 * recent event with check-ins; /mine/attention sums across every org the
 * caller officers and never includes orgs they don't; recent updates carry
 * joins, feedback averages and RSVP milestones, newest first.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const A = 970; // caller is admin
const B = 971; // caller is editor
const C = 972; // caller is not on the team
const U = {
  officer: { id: 1, email: 'officer@utexas.edu' },
  otherAdmin: { id: 2, email: 'other@utexas.edu' },
  m1: { id: 3, email: 'm1@utexas.edu' },
  m2: { id: 4, email: 'm2@utexas.edu' },
  m3: { id: 5, email: 'm3@utexas.edu' },
  nobody: { id: 6, email: 'nobody@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org overview and attention (LOOP-381)', () => {
  let h: Harness;
  let nextId = 100;

  const event = (
    orgId: number,
    startH: number,
    endH: number,
    extra: Record<string, unknown> = {},
  ) => {
    const id = nextId++;
    const cols = [
      'id',
      'source',
      'source_event_id',
      'title',
      'start_datetime',
      'end_datetime',
      'host_organization_id',
      ...Object.keys(extra),
    ];
    h.db
      .prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(
        id,
        'user_created',
        `e${id}`,
        `Event ${id}`,
        hoursFromNow(startH),
        hoursFromNow(endH),
        orgId,
        ...Object.values(extra),
      );
    return id;
  };
  const checkIn = (eventId: number, userId: number) =>
    h.db
      .prepare(`INSERT INTO event_attendance (event_id, user_id, method) VALUES (?, ?, 'qr')`)
      .run(eventId, userId);

  beforeEach(() => {
    h = createHarness();
    nextId = 100;
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?), (?, ?)')
      .run(A, 'Alpha', B, 'Beta', C, 'Gamma');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES
           (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'admin'), (?, ?, 'admin')`,
      )
      .run(A, U.officer.id, B, U.officer.id, B, U.otherAdmin.id, C, U.otherAdmin.id);
    // Join requests: 2 in A (admin), 1 in B (editor -> not counted), 1 in C.
    const join = h.db.prepare(
      'INSERT INTO org_join_requests (org_id, user_id, created_at) VALUES (?, ?, ?)',
    );
    join.run(A, U.m1.id, hoursFromNow(-72));
    join.run(A, U.m2.id, hoursFromNow(-1));
    join.run(B, U.m1.id, hoursFromNow(-5));
    join.run(C, U.m1.id, hoursFromNow(-5));
  });

  it('builds one org overview, admin and editor views', async () => {
    const next = event(A, 24, 26, { capacity: 40 });
    event(A, 72, 74);
    const past = event(A, -30, -28); // ended, check-ins, no form -> feedback + insights
    checkIn(past, U.m1.id);
    checkIn(past, U.m2.id);
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(U.m1.id, past);
    h.db.prepare('UPDATE events SET rsvp_count = 1 WHERE id = ?').run(past);
    const autoForm = event(A, -50, -48); // saved auto form: on its way, not a to-do
    checkIn(autoForm, U.m1.id);
    h.db
      .prepare(
        `INSERT INTO event_feedback_forms (event_id, questions, auto_send) VALUES (?, '[]', 1)`,
      )
      .run(autoForm);
    const noShows = event(A, -20, -19); // nobody came: nothing to ask
    void noShows;
    const old = event(A, -24 * 20, -24 * 20 + 2); // outside the window
    checkIn(old, U.m1.id);
    event(A, -10, -8, { status: 'cancelled' });
    const pr = h.db.prepare(
      `INSERT INTO org_point_requests (org_id, user_id, event_id, kind, points, created_at)
       VALUES (?, ?, ?, 'photo_proof', 10, ?)`,
    );
    pr.run(A, U.m1.id, past, hoursFromNow(-6));

    const res = await h.json(U.officer.email, 'GET', `/orgs/${A}/overview`);
    expect(res.status).toBe(200);
    const o = res.body;
    expect(o.role).toBe('admin');
    expect(o.next_event).toMatchObject({ id: next, capacity: 40 });
    expect(o.join_requests).toEqual({ pending: 2, oldest_at: expect.any(String) });
    expect(o.point_requests.pending).toBe(1);
    expect(o.feedback_not_sent.count).toBe(1);
    expect(o.feedback_not_sent.events.map((e: any) => e.id)).toEqual([past]);
    expect(o.latest_past_event).toMatchObject({
      id: past,
      checkin_count: 2,
      rsvp_count: 1,
      going_checked_in: 1,
      show_rate: 100,
    });
    expect(o.attention.map((r: any) => [r.kind, r.count])).toEqual([
      ['join_requests', 2],
      ['point_requests', 1],
      ['feedback_not_sent', 1],
      ['insights_ready', 1],
    ]);

    // Sending the form clears the to-do.
    h.db
      .prepare(
        `INSERT INTO event_feedback_forms (event_id, questions, auto_send, sent_at)
         VALUES (?, '[]', 0, ?)`,
      )
      .run(past, hoursFromNow(-1));
    const after = (await h.json(U.officer.email, 'GET', `/orgs/${A}/overview`)).body;
    expect(after.feedback_not_sent.count).toBe(0);

    // Editor in B: no join-request row; outsider: 403.
    const editor = (await h.json(U.officer.email, 'GET', `/orgs/${B}/overview`)).body;
    expect(editor.join_requests).toBeNull();
    expect(editor.attention).toEqual([]);
    expect((await h.json(U.officer.email, 'GET', `/orgs/${C}/overview`)).status).toBe(403);
  });

  it('aggregates across every org the caller officers, and only those', async () => {
    const pastB = event(B, -30, -28);
    checkIn(pastB, U.m3.id);
    const pr = h.db.prepare(
      `INSERT INTO org_point_requests (org_id, user_id, event_id, kind, points) VALUES (?, ?, ?, 'photo_proof', 5)`,
    );
    pr.run(B, U.m3.id, pastB);
    const pastC = event(C, -30, -28); // not the caller's org
    checkIn(pastC, U.m3.id);
    pr.run(C, U.m3.id, pastC);
    const upcomingB = event(B, 5, 6);

    const res = await h.json(U.officer.email, 'GET', '/orgs/mine/attention');
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.counts).toEqual({
      join_requests: 2, // A only: editor in B, not on C
      point_requests: 1, // B
      feedback_not_sent: 1, // B
      insights_ready: 1, // B
      total: 4,
    });
    expect(body.attention.map((r: any) => [r.kind, r.org.id])).toEqual([
      ['join_requests', A],
      ['point_requests', B],
      ['feedback_not_sent', B],
      ['insights_ready', B],
    ]);
    expect(body.organizations.map((o: any) => [o.id, o.role, o.next_event?.id ?? null])).toEqual([
      [A, 'admin', null],
      [B, 'editor', upcomingB],
    ]);

    const none = await h.json(U.nobody.email, 'GET', '/orgs/mine/attention');
    expect(none.body.counts.total).toBe(0);
    expect(none.body.organizations).toEqual([]);
    expect((await h.json(null, 'GET', '/orgs/mine/attention')).status).toBe(401);
  });

  it('lists check-in and draft reminders apart from the to-do counts', async () => {
    const soon = event(A, 2, 4); // default window opens in 1.5h -> soon
    const open = event(B, 0.25, 2); // window opened 15 min ago -> open now
    event(A, 30, 32); // opens tomorrow: outside CHECKIN_SOON_HOURS
    event(A, -5, -3); // closed 2h ago
    event(A, 3, 4, { status: 'cancelled' });
    const explicit = event(B, 20, 22, { checkin_opens_at: hoursFromNow(6) }); // explicit opening
    event(C, 1, 2); // not the caller's org
    const draftOld = event(A, 48, 50, { status: 'draft', updated_at: '2026-01-01 00:00:00' });
    const draftNew = event(A, 48, 50, { status: 'draft', updated_at: '2026-02-01 00:00:00' });
    event(C, 48, 50, { status: 'draft' });
    void draftOld;

    const body = (await h.json(U.officer.email, 'GET', '/orgs/mine/attention')).body;
    expect(body.reminders.map((r: any) => [r.kind, r.org.id, r.event.id])).toEqual([
      ['checkin_opens', B, open],
      ['checkin_opens', A, soon],
      ['checkin_opens', B, explicit],
      ['draft', A, draftNew],
    ]);
    expect(body.reminders[0]).toMatchObject({ is_open: true, paused: false });
    expect(body.reminders[1].is_open).toBe(false);
    expect(Date.parse(body.reminders[1].opens_at)).toBeGreaterThan(Date.now());
    expect(body.reminders[3].count).toBe(2);
    // Reminders aren't to-dos: only A's join requests count.
    expect(body.counts.total).toBe(1);
  });

  it('lists recent updates newest first', async () => {
    const m = h.db.prepare(
      'INSERT INTO org_memberships (org_id, user_id, source, joined_at) VALUES (?, ?, ?, ?)',
    );
    m.run(A, U.officer.id, 'officer', hoursFromNow(-1)); // bookkeeping, not news
    m.run(A, U.m1.id, 'request', hoursFromNow(-3));
    m.run(A, U.m2.id, 'open', hoursFromNow(-24 * 30)); // too old
    const ev = event(A, -30, -28, {
      headcount_milestone_notified: 25,
      headcount_notified_at: hoursFromNow(-40),
    });
    h.db
      .prepare(
        `INSERT INTO event_feedback_forms (event_id, questions, auto_send, sent_at)
         VALUES (?, '[]', 1, ?)`,
      )
      .run(ev, hoursFromNow(-2));
    const resp = h.db.prepare(
      `INSERT INTO event_feedback_responses (event_id, user_id, answers, rating) VALUES (?, ?, '{}', ?)`,
    );
    resp.run(ev, U.m1.id, 5);
    resp.run(ev, U.m2.id, 4);

    const body = (await h.json(U.officer.email, 'GET', '/orgs/mine/attention')).body;
    expect(body.recent_updates.map((u: any) => u.kind)).toEqual([
      'feedback_score',
      'join',
      'rsvp_milestone',
    ]);
    expect(body.recent_updates[0]).toMatchObject({
      org: { id: A, name: 'Alpha' },
      average_rating: 4.5,
      response_count: 2,
    });
    expect(body.recent_updates[1].user).toMatchObject({ id: U.m1.id, first_name: 'M1' });
    expect(body.recent_updates[2]).toMatchObject({ milestone: 25, event: { id: ev } });

    const overview = (await h.json(U.officer.email, 'GET', `/orgs/${A}/overview`)).body;
    expect(overview.recent_updates).toHaveLength(3);
    expect(overview.recent_updates[0].org).toBeUndefined();
  });
});
