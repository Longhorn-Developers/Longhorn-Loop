/**
 * HornsLink events (LOOP-310): what the filter leaves out, and that what is
 * left lands in the database linked to its org.
 *
 * The listings are shaped like the live API's (2026-09-14 and 2026-12-23).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  filterListings,
  scrapeHornsLink,
  seriesKey,
  type HornsLinkEvent,
} from '../../src/scrapers/hornslink';
import { SCRAPERS } from '../../src/scrapers/registry';
import { createHarness, DatabaseSync } from '../routes/harness';

const DAY = 24 * 60 * 60 * 1000;
const FAR = Date.now() + 30 * DAY;

let nextId = 1;
function listing(name: string, inDays: number, extra: Partial<HornsLinkEvent> = {}) {
  const start = Date.now() + inDays * DAY;
  return {
    id: String(nextId++),
    institutionId: 1,
    organizationId: 7,
    organizationName: 'Longhorn Poker',
    organizationProfilePicture: null,
    organizationNames: [],
    name,
    description: '<p>Doors at 7pm.</p><p>Bring a friend &amp; snacks</p>',
    location: 'JGB 2.201',
    startsOn: new Date(start).toISOString(),
    endsOn: new Date(start + 60 * 60 * 1000).toISOString(),
    imagePath: null,
    theme: null,
    categoryIds: [],
    categoryNames: [],
    benefitNames: [],
    visibility: 'Public',
    status: 'Approved',
    latitude: null,
    longitude: null,
    rsvpTotal: 0,
    '@search.score': 1,
    ...extra,
  } as HornsLinkEvent;
}
const names = (list: HornsLinkEvent[]) => list.map((e) => e.name);

describe('seriesKey', () => {
  it('ignores case, punctuation and "#4", but not other numbers or the org', () => {
    const key = (name: string, organizationId = 7) => seriesKey({ name, organizationId });
    expect(key('Poker Meeting #1')).toBe(key(' poker  meeting. #12 '));
    expect(key('Session Group 2')).not.toBe(key('Session Group 3'));
    expect(key('General Meeting', 7)).not.toBe(key('General Meeting', 8));
    expect(key('夕食会')).not.toBe(key('映画'));
  });
});

describe('filterListings', () => {
  it('keeps only the next date of a series, across pages', () => {
    const seen = new Set<string>();
    const first = filterListings([listing('GM #1', 1), listing('Gala', 2)], seen, FAR);
    const second = filterListings([listing('GM #2', 8), listing('Tournament', 9)], seen, FAR);
    expect(names(first)).toEqual(['GM #1', 'Gala']);
    expect(names(second)).toEqual(['Tournament']);
  });

  it('drops a semester entered as one event, and still keeps the real meeting', () => {
    const block = listing('General Meeting', -20, {
      endsOn: new Date(Date.now() + DAY).toISOString(),
    });
    const retreat = listing('Retreat', 1, {
      endsOn: new Date(Date.now() + 3 * DAY).toISOString(),
    });
    const real = listing('General Meeting', 5);
    expect(filterListings([block, retreat, real], new Set(), FAR)).toEqual([retreat, real]);
  });

  it('drops what starts past the window and keeps an event with no end', () => {
    const open = listing('Open House', 3, { endsOn: null });
    expect(filterListings([listing('Later', 40), open], new Set(), FAR)).toEqual([open]);
  });
});

it('is on the cron', () => {
  expect(SCRAPERS.find((s) => s.name === 'hornslink')?.manual).toBe(scrapeHornsLink);
});

(DatabaseSync ? describe : describe.skip)('scrapeHornsLink', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stores the filtered events under their org, and a rerun changes nothing', async () => {
    const page = [listing('GM #1', 1), listing('Gala ', 2), listing('GM #2', 8)];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => {
        const skip = Number(new URL(String(url)).searchParams.get('skip'));
        return new Response(JSON.stringify({ '@odata.count': 3, value: skip ? [] : page }));
      }),
    );
    const h = createHarness();

    const result = await scrapeHornsLink(h.env);
    expect(result).toMatchObject({ eventsProcessed: 3, eventsInserted: 2, eventsSkipped: 1 });
    expect(result.errors).toEqual([]);
    const rows = () =>
      h.db
        .prepare(
          `SELECT e.title, e.description, o.name AS org FROM events e
             JOIN organizations o ON o.id = e.host_organization_id ORDER BY e.start_datetime`,
        )
        .all()
        .map((r: any) => ({ ...r }));
    const description = 'Doors at 7pm. Bring a friend & snacks';
    const expected = [
      { title: 'GM #1', description, org: 'Longhorn Poker' },
      { title: 'Gala', description, org: 'Longhorn Poker' },
    ];
    expect(rows()).toEqual(expected);

    expect(await scrapeHornsLink(h.env)).toMatchObject({ eventsInserted: 0, eventsUpdated: 2 });
    expect(rows()).toEqual(expected);
  });
});
