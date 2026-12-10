/**
 * Event drafts, capacity and Maybe RSVPs (LOOP-360).
 *
 * The ticket's "done when" is that a draft never leaks into a public list, so
 * most of this file creates one draft and then asks every public read path in
 * turn whether it can see it: GET /events, the event page, the org profile
 * grid, the creator's public profile and their own Posted tab, Saved, and the
 * interaction endpoints (RSVP / save / view / report). Only the org team's
 * console Drafts tab and the event page for a team member may return it.
 *
 * Then the publish step: full validation, the follower notification create
 * skipped, and no way back to draft. And Maybe: rsvp_count stays going-only
 * and switching moves exactly one count.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 500;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  follower: { id: 3, email: 'follower@utexas.edu' },
  stranger: { id: 4, email: 'stranger@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('event drafts (LOOP-360)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics Club');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.follower.id);
  });

  const createDraft = async (extra: Record<string, unknown> = {}) => {
    const res = await h.json(U.editor.email, 'POST', '/events/create', {
      title: 'Spring Social',
      status: 'draft',
      host_organization_id: ORG,
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body.event as { id: number; status: string; start_datetime: string | null };
  };
  const notificationsFor = (userId: number) =>
    h.db.prepare('SELECT type FROM notifications WHERE user_id = ?').all(userId);

  it('saves a title-only org draft, reports no date, and notifies nobody', async () => {
    const draft = await createDraft();
    expect(draft.status).toBe('draft');
    expect(draft.start_datetime).toBeNull();
    expect(notificationsFor(U.follower.id)).toHaveLength(0);
  });

  it('refuses a personal draft and still requires a title', async () => {
    const personal = await h.json(U.stranger.email, 'POST', '/events/create', {
      title: 'Mine',
      status: 'draft',
    });
    expect(personal.status).toBe(400);
    expect(personal.body.fields.status).toBeTruthy();

    const untitled = await h.json(U.editor.email, 'POST', '/events/create', {
      status: 'draft',
      host_organization_id: ORG,
    });
    expect(untitled.status).toBe(400);
    expect(untitled.body.fields.title).toBe('Required');
  });

  it('still validates fields a draft does send', async () => {
    const res = await h.json(U.editor.email, 'POST', '/events/create', {
      title: 'Spring Social',
      status: 'draft',
      host_organization_id: ORG,
      start_datetime: 'next tuesday',
      capacity: 0,
    });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.fields).sort()).toEqual(['capacity', 'start_datetime']);
  });

  it('never leaks a dated draft into any public read path', async () => {
    const draft = await createDraft({
      start_datetime: hoursFromNow(48),
      end_datetime: hoursFromNow(50),
    });
    const id = draft.id;
    // The creator is the editor; their own profile must not show it either.
    const strangerSees = async (path: string) => (await h.json(U.stranger.email, 'GET', path)).body;

    expect((await strangerSees('/events')).events).toHaveLength(0);
    expect((await h.json(U.stranger.email, 'GET', `/events/${id}`)).status).toBe(404);
    expect((await h.json(null, 'GET', `/events/${id}`)).status).toBe(404);

    const orgGrid = await strangerSees(`/orgs/${ORG}/profile/events?tab=upcoming`);
    expect(orgGrid.events).toHaveLength(0);
    expect(orgGrid.counts).toEqual({ upcoming: 0, past: 0 });

    const userGrid = await strangerSees(`/users/${U.editor.id}/profile/events?tab=upcoming`);
    expect(userGrid.events).toHaveLength(0);

    const posted = (await h.json(U.editor.email, 'GET', '/users/me/events?tab=posted')).body;
    expect(posted.events).toHaveLength(0);
    expect(posted.counts.posted).toBe(0);

    for (const [method, path] of [
      ['POST', `/events/${id}/rsvp`],
      ['POST', `/saved/${id}`],
      ['POST', `/events/${id}/view`],
      ['GET', `/events/${id}/attendees`],
    ] as const) {
      expect((await h.call(U.stranger.email, method, path)).status, `${method} ${path}`).toBe(404);
    }
    const report = await h.json(U.stranger.email, 'POST', `/events/${id}/report`, {
      reasons: ['other'],
      description: 'x',
    });
    expect(report.status).toBe(404);

    // Even a bookmark row written behind the API's back stays hidden.
    h.db
      .prepare('INSERT INTO saved_events (user_id, event_id) VALUES (?, ?)')
      .run(U.stranger.id, id);
    expect((await strangerSees('/saved')).events).toHaveLength(0);

    // Nor does the org's header count it as one of its events.
    const mine = (await h.json(U.admin.email, 'GET', '/orgs/mine')).body.organizations;
    expect(mine[0].event_count).toBe(0);
  });

  it('shows drafts to the org team only, in the Drafts tab', async () => {
    const draft = await createDraft();
    const drafts = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events?tab=drafts`);
    expect(drafts.status).toBe(200);
    expect(drafts.body.events.map((e: any) => e.id)).toEqual([draft.id]);
    expect(drafts.body.events[0]).toMatchObject({
      is_draft: true,
      start_datetime: null,
      capacity: null,
      maybe_count: 0,
    });
    expect(drafts.body.counts).toEqual({ upcoming: 0, drafts: 1, past: 0 });

    // Not in Upcoming, and not in the tab-less legacy list either.
    expect(
      (await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events?tab=upcoming`)).body.events,
    ).toHaveLength(0);
    expect((await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events`)).body.events).toHaveLength(0);

    // The team may open it by id; outsiders get the console's 403.
    expect((await h.json(U.editor.email, 'GET', `/events/${draft.id}`)).status).toBe(200);
    expect((await h.json(U.stranger.email, 'GET', `/orgs/${ORG}/events?tab=drafts`)).status).toBe(
      403,
    );
    expect((await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events?tab=nope`)).status).toBe(400);
  });

  it('leaves cancelled events out of every tab and every count', async () => {
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                             host_organization_id, status)
         VALUES (71, 'user', 'c1', 'Live upcoming', ?, ?, ?, 'active'),
                (72, 'user', 'c2', 'Cancelled upcoming', ?, ?, ?, 'cancelled'),
                (73, 'user', 'c3', 'Cancelled past', ?, ?, ?, 'cancelled')`,
      )
      .run(
        hoursFromNow(24),
        hoursFromNow(26),
        ORG,
        hoursFromNow(48),
        hoursFromNow(50),
        ORG,
        hoursFromNow(-50),
        hoursFromNow(-48),
        ORG,
      );
    for (const tab of ['upcoming', 'past', 'drafts']) {
      const res = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events?tab=${tab}`);
      expect(res.body.counts).toEqual({ upcoming: 1, drafts: 0, past: 0 });
      expect(res.body.events.map((e: any) => e.id)).toEqual(tab === 'upcoming' ? [71] : []);
    }
    const legacy = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events`);
    expect(legacy.body.events.map((e: any) => e.id)).toEqual([71]);
  });

  it('publishes through PATCH with full validation, then notifies followers once', async () => {
    const draft = await createDraft({ capacity: '60' });

    const undated = await h.json(U.editor.email, 'PATCH', `/events/${draft.id}`, {
      status: 'active',
    });
    expect(undated.status).toBe(400);
    expect(undated.body.fields.start_datetime).toBe('Required to publish');
    expect(notificationsFor(U.follower.id)).toHaveLength(0);

    const published = await h.json(U.editor.email, 'PATCH', `/events/${draft.id}`, {
      status: 'published',
      start_datetime: hoursFromNow(24),
    });
    expect(published.status).toBe(200);
    expect(published.body.event).toMatchObject({ status: 'active', capacity: 60 });
    expect(published.body.event.expires_at).toBeTruthy();
    expect(notificationsFor(U.follower.id)).toEqual([{ type: 'org_new_event' }]);

    // Now public, and a second "publish" is a no-op that notifies nobody again.
    expect((await h.json(U.stranger.email, 'GET', '/events')).body.events).toHaveLength(1);
    await h.json(U.editor.email, 'PATCH', `/events/${draft.id}`, { status: 'active' });
    expect(notificationsFor(U.follower.id)).toHaveLength(1);

    const back = await h.json(U.editor.email, 'PATCH', `/events/${draft.id}`, { status: 'draft' });
    expect(back.status).toBe(409);
    expect(back.body.error).toBe('CANNOT_UNPUBLISH');
  });

  it('edits and clears capacity, and rejects nonsense', async () => {
    const draft = await createDraft({ start_datetime: hoursFromNow(5) });
    const set = await h.json(U.admin.email, 'PATCH', `/events/${draft.id}`, { capacity: 40 });
    expect(set.body.event.capacity).toBe(40);
    const cleared = await h.json(U.admin.email, 'PATCH', `/events/${draft.id}`, { capacity: null });
    expect(cleared.body.event.capacity).toBeNull();
    for (const bad of [-1, 2.5, 'lots', 1_000_000]) {
      const res = await h.json(U.admin.email, 'PATCH', `/events/${draft.id}`, { capacity: bad });
      expect(res.status, String(bad)).toBe(400);
    }
  });
});

describeOrSkip('Maybe RSVPs (LOOP-360)', () => {
  let h: Harness;
  const EVENT = 77;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime)
         VALUES (?, 'user_created', 'e77', 'Demo Day', ?)`,
      )
      .run(EVENT, hoursFromNow(24));
  });

  const counts = () =>
    h.db.prepare('SELECT rsvp_count, maybe_count FROM events WHERE id = ?').get(EVENT);
  const rsvp = (who: { email: string }, body?: unknown) =>
    h.json(who.email, 'POST', `/events/${EVENT}/rsvp`, body);

  it('defaults a body-less RSVP to going, as every older client sends', async () => {
    const res = await h.call(U.stranger.email, 'POST', `/events/${EVENT}/rsvp`);
    expect(res.status).toBe(200);
    expect(counts()).toEqual({ rsvp_count: 1, maybe_count: 0 });
  });

  it('keeps rsvp_count going-only and moves exactly one count on a switch', async () => {
    await rsvp(U.stranger, { status: 'maybe' });
    await rsvp(U.follower, { status: 'going' });
    expect(counts()).toEqual({ rsvp_count: 1, maybe_count: 1 });

    // Repeats change nothing.
    await rsvp(U.stranger, { status: 'maybe' });
    expect(counts()).toEqual({ rsvp_count: 1, maybe_count: 1 });

    await rsvp(U.stranger, { status: 'going' });
    expect(counts()).toEqual({ rsvp_count: 2, maybe_count: 0 });
    await rsvp(U.stranger, { status: 'maybe' });
    expect(counts()).toEqual({ rsvp_count: 1, maybe_count: 1 });

    const page = await h.json(U.stranger.email, 'GET', `/events/${EVENT}`);
    expect(page.body).toMatchObject({ rsvp_status: 'maybe', is_rsvped: false, maybe_count: 1 });

    const attendees = await h.json(U.stranger.email, 'GET', `/events/${EVENT}/attendees`);
    expect(attendees.body).toMatchObject({ count: 1, maybe_count: 1 });
    expect(attendees.body.attendees.map((a: any) => a.id)).toEqual([U.follower.id]);

    // Un-RSVPing a Maybe takes it out of maybe_count, not rsvp_count.
    await h.call(U.stranger.email, 'DELETE', `/events/${EVENT}/rsvp`);
    expect(counts()).toEqual({ rsvp_count: 1, maybe_count: 0 });
  });

  it('rejects an unknown status', async () => {
    const res = await rsvp(U.stranger, { status: 'interested' });
    expect(res.status).toBe(400);
    expect(counts()).toEqual({ rsvp_count: 0, maybe_count: 0 });
  });
});
