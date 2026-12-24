/**
 * Leaving quiet orgs out of the org lists (migration 0054), through the real
 * routes and the real daily job with HornsLink faked.
 *
 * What is worth pinning: who counts as active; that a search still finds the
 * rest, since that is how an officer claims one; that nothing is hidden before
 * the first full read, or after one that failed halfway; and that the daily job
 * reaches past the first 100 orgs.
 *
 * Skips below Node 22 (node:sqlite), like the other suites on this harness.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasLastEventDates } from '../../src/lib/orgActivity';
import { collectLastEventDates, run, updateLastEventDates } from '../../src/scrapers/hornslinkOrgs';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const ME = { id: 1, email: 'me@utexas.edu' };
const daysAgo = (days: number) => hoursFromNow(-24 * days);

describe('collectLastEventDates', () => {
  const now = new Date('2026-12-23T12:00:00.000Z');
  const collect = (...value: unknown[]) => {
    const latest = new Map<number, string>();
    collectLastEventDates({ value }, now, latest);
    return Object.fromEntries(latest);
  };

  it('keeps the latest date per org, for hosts and co-hosts', () => {
    expect(
      collect(
        { organizationId: 1, organizationIds: ['1', '2'], endsOn: '2026-10-01T00:00:00+00:00' },
        { organizationId: 1, organizationIds: [], endsOn: '2026-09-01T00:00:00+00:00' },
      ),
    ).toEqual({ 1: '2026-10-01T00:00:00.000Z', 2: '2026-10-01T00:00:00.000Z' });
  });

  it('counts an upcoming event as today, and skips unreadable ones', () => {
    expect(
      collect(
        { organizationId: 1, endsOn: '2035-01-01T00:00:00+00:00' },
        { organizationId: 2, endsOn: 'soon' },
        null,
      ),
    ).toEqual({ 1: now.toISOString() });
  });
});

describeOrSkip('quiet orgs', () => {
  let h: Harness;
  const names = async (query = '') => {
    const { body } = await h.json(ME.email, 'GET', `/orgs/search?sort=az&limit=50${query}`);
    return body.organizations.map((o: { name: string }) => o.name);
  };
  const addOrg = (id: number, name: string, lastEventAt: string | null = null) =>
    h.db
      .prepare(
        "INSERT INTO organizations (id, name, category, last_event_at) VALUES (?, ?, 'Academic', ?)",
      )
      .run(id, name, lastEventAt);

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, { me: ME });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('hides orgs with nothing in the past year, and keeps the rest', async () => {
    addOrg(1, 'Hosted lately', daysAgo(300));
    addOrg(2, 'Hosted long ago', daysAgo(400));
    addOrg(3, 'Never hosted');
    addOrg(4, 'Run on Loop');
    h.db.prepare("INSERT INTO org_members (org_id, user_id, role) VALUES (4, 1, 'admin')").run();
    addOrg(5, 'Verified');
    h.db.prepare('UPDATE organizations SET verified = 1 WHERE id = 5').run();
    addOrg(6, 'Has one coming up');
    h.db
      .prepare(
        `INSERT INTO events (source, source_event_id, title, start_datetime, host_organization_id)
         VALUES ('hornslink', 'e', 'Meeting', ?, 6)`,
      )
      .run(hoursFromNow(24));

    const active = ['Has one coming up', 'Hosted lately', 'Run on Loop', 'Verified'];
    expect(await names()).toEqual(active);
    const { body } = await h.json(ME.email, 'GET', '/orgs/category-counts');
    expect(body.counts.Academic).toBe(active.length);

    // Still findable by name, and the page still opens.
    expect(await names('&q=never')).toEqual(['Never hosted']);
    expect((await h.json(ME.email, 'GET', '/orgs/3/profile')).status).toBe(200);
  });

  it('hides nothing until the daily job has run', async () => {
    addOrg(1, 'A');
    addOrg(2, 'B');
    expect(await names()).toEqual(['A', 'B']);
  });

  /** HornsLink with `orgs` orgs, numbered from 1, and the given events. */
  const fakeHornsLink = (orgs: number, events: unknown[], failEventsFrom = Infinity) => {
    const seen: URL[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      seen.push(url);
      const skip = Number(url.searchParams.get('skip'));
      if (url.pathname.endsWith('/roster')) return new Response('<html></html>');
      if (url.pathname.endsWith('/event/search')) {
        if (skip >= failEventsFrom) return Response.json({ '@odata.count': 999, value: [] });
        return Response.json({
          '@odata.count': failEventsFrom < Infinity ? 999 : events.length,
          value: events.slice(skip, skip + 100),
        });
      }
      const all = Array.from({ length: orgs }, (_, i) => ({ Id: String(i + 1), Name: `Org ${i}` }));
      return Response.json({ '@odata.count': orgs, value: all.slice(skip, skip + 100) });
    });
    return seen;
  };
  const eventBy = (organizationId: number, days: number) => ({
    organizationId,
    organizationIds: [],
    endsOn: daysAgo(days),
  });

  it('the daily job stores every org and dates the ones that hosted', async () => {
    const seen = fakeHornsLink(230, [
      ...Array.from({ length: 120 }, () => eventBy(5, 200)),
      eventBy(229, 10),
    ]);
    await run(h.env);

    expect(h.db.prepare('SELECT COUNT(*) AS n FROM organizations').get().n).toBe(230);
    expect((await names()).sort()).toEqual(['Org 228', 'Org 4']);

    // The next day only needs the last month.
    seen.length = 0;
    expect((await updateLastEventDates(h.env)).days).toBe(30);
    // An older event never moves a saved date back.
    fakeHornsLink(230, [eventBy(229, 25)]);
    await updateLastEventDates(h.env);
    const { last_event_at } = h.db
      .prepare('SELECT last_event_at FROM organizations WHERE id = 229')
      .get();
    expect(last_event_at > daysAgo(11)).toBe(true);
  });

  it('saves nothing when HornsLink stops partway', async () => {
    addOrg(5, 'Org');
    fakeHornsLink(
      1,
      Array.from({ length: 100 }, () => eventBy(5, 5)),
      100,
    );
    await expect(updateLastEventDates(h.env)).rejects.toThrow(/stopped early/);
    expect(await hasLastEventDates(h.env.DB)).toBe(false);
  });
});
