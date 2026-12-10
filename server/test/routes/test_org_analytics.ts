/**
 * Insights v2 on GET /orgs/:orgId/analytics (LOOP-370), through the real
 * Worker app against SQLite built from schema.sql (harness.ts).
 *
 * Pins: the pre-LOOP-370 fields (weekly, events[].conversion_rate) are still
 * there; the view endpoint records an allowlisted source (unknown -> 'other',
 * absent -> NULL, first view wins); totals vs the previous period; the funnel
 * with showed-up from event_attendance; class-year and top-college audience;
 * the sources breakdown; and the range / team-only guards.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 800;
const PAST = 81;
const UPCOMING = 82;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  a: { id: 2, email: 'a@utexas.edu' },
  b: { id: 3, email: 'b@utexas.edu' },
  c: { id: 4, email: 'c@utexas.edu' },
  d: { id: 5, email: 'd@utexas.edu' },
  outsider: { id: 6, email: 'outsider@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org insights v2 (LOOP-370)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.admin.id);
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id)
       VALUES (?, 'user_created', ?, ?, ?, ?, ?)`,
    );
    insert.run(PAST, 'p', 'GM', hoursFromNow(-30), hoursFromNow(-28), ORG);
    insert.run(UPCOMING, 'u', 'Social', hoursFromNow(48), hoursFromNow(50), ORG);
    const year = h.db.prepare('UPDATE users SET year_classification = ? WHERE id = ?');
    year.run('Junior', U.a.id);
    year.run('Junior', U.b.id);
    year.run('Freshmen', U.c.id);
    const major = h.db.prepare('INSERT INTO user_majors (user_id, major) VALUES (?, ?)');
    major.run(U.a.id, 'Computer Science');
    major.run(U.a.id, 'Finance'); // double major: counts in both colleges
    major.run(U.b.id, 'Computer Science');
    major.run(U.c.id, 'Mechanical Engineering');
  });

  const view = (who: { email: string }, id: number, body?: unknown) =>
    h.json(who.email, 'POST', `/events/${id}/view`, body);

  it('records an allowlisted view source, first view wins', async () => {
    expect((await view(U.a, PAST, { source: 'explore' })).status).toBe(200);
    await view(U.a, PAST, { source: 'search' }); // repeat: ignored
    await view(U.b, PAST, { source: 'not-a-source' });
    await view(U.c, PAST); // older client, no body
    const rows = h.db
      .prepare('SELECT user_id, source FROM event_views WHERE event_id = ? ORDER BY user_id')
      .all(PAST);
    expect(rows).toEqual([
      { user_id: U.a.id, source: 'explore' },
      { user_id: U.b.id, source: 'other' },
      { user_id: U.c.id, source: null },
    ]);
  });

  it('adds v2 fields while keeping the original response', async () => {
    await view(U.a, PAST, { source: 'explore' });
    await view(U.b, PAST, { source: 'explore' });
    await view(U.c, PAST, { source: 'shared_link' });
    await view(U.d, PAST);
    await h.json(U.a.email, 'POST', `/events/${PAST}/rsvp`);
    await h.json(U.b.email, 'POST', `/events/${PAST}/rsvp`);
    // a checked in; c walked in without an RSVP.
    h.db
      .prepare(
        `INSERT INTO event_attendance (event_id, user_id, method) VALUES (?, ?, 'qr'), (?, ?, 'walk_in')`,
      )
      .run(PAST, U.a.id, PAST, U.c.id);
    // A view from three weeks ago: previous period for range=week.
    h.db
      .prepare(
        `INSERT INTO event_views (user_id, event_id, created_at, source)
         VALUES (?, ?, datetime('now', '-10 days'), 'search')`,
      )
      .run(U.admin.id, UPCOMING);

    const res = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/analytics`);
    expect(res.status).toBe(200);
    const body = res.body;

    // Unchanged fields.
    expect(Array.isArray(body.weekly)).toBe(true);
    const gm = body.events.find((e: any) => e.id === PAST);
    expect(gm).toMatchObject({ view_count: 4, rsvp_count: 2, conversion_rate: 50 });
    expect(gm.checkin_count).toBe(2);
    expect(gm.funnel).toEqual({
      viewed: 4,
      rsvped: 2,
      rsvp_rate: 50,
      showed_up: 2,
      show_rate: 100,
      saved: 0,
    });

    // v2.
    expect(body.range).toBe('week');
    expect(body.period.bucket).toBe('day');
    expect(body.series).toHaveLength(7);
    expect(body.totals).toEqual({ views: 4, rsvps: 2, saves: 0, checkins: 2 });
    expect(body.previous_totals.views).toBe(1);
    expect(body.change.views).toBe(300);
    expect(body.change.rsvps).toBeNull();
    expect(body.series.reduce((n: number, b: any) => n + b.views, 0)).toBe(4);
    expect(body.funnel).toMatchObject({ events: 1, viewed: 4, rsvped: 2, showed_up: 2 });

    expect(body.audience.total).toBe(3); // a, b (RSVP) + c (walk-in)
    const years = Object.fromEntries(body.audience.class_years.map((y: any) => [y.year, y.count]));
    expect(years).toMatchObject({ Junior: 2, Freshman: 1, Unknown: 0 });
    expect(body.audience.colleges.map((c: any) => [c.id, c.count])).toEqual([
      ['cns', 2],
      ['cse', 1],
      ['msb', 1],
    ]);

    const sources = Object.fromEntries(body.sources.map((s: any) => [s.source, s.count]));
    expect(sources).toEqual({
      home_spotlight: 0,
      explore: 2,
      shared_link: 1,
      search: 0, // the old view is outside this week
      org_page: 0,
      other: 1, // no hint
    });
    expect(Array.isArray(body.insights)).toBe(true);
  });

  it('scopes to one event and validates range', async () => {
    await view(U.a, UPCOMING, { source: 'org_page' });
    const scoped = await h.json(
      U.admin.email,
      'GET',
      `/orgs/${ORG}/analytics?event_id=${UPCOMING}&range=semester`,
    );
    expect(scoped.status).toBe(200);
    expect(scoped.body.range).toBe('semester');
    expect(scoped.body.period.bucket).toBe('week');
    expect(scoped.body.period.label).toMatch(/^(Fall|Spring|Summer) \d{4}$/);
    expect(scoped.body.totals.views).toBe(1);
    expect(scoped.body.funnel.events).toBe(1);

    expect((await h.json(U.admin.email, 'GET', `/orgs/${ORG}/analytics?range=year`)).status).toBe(
      400,
    );
    expect((await h.json(U.outsider.email, 'GET', `/orgs/${ORG}/analytics`)).status).toBe(403);
  });
});
