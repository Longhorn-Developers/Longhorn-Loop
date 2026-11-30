import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveBuilding } from '../../src/lib/utBuildings';
import {
  isCsNoise,
  monthsToFetch,
  occurrenceKey,
  parseMonthView,
  parseRssDescriptions,
  scrapeCs,
  toNormalizedEvent,
  type CsBooking,
} from '../../src/scrapers/cs';
import type { Env } from '../../src/worker';

// apps.cs.utexas.edu/calendar as of 2026-11-29: the December month table, and
// five items of the RSS with the bookers' names replaced.
function loadFixture(name: string): string {
  return readFileSync(
    join(__dirname, '..', '..', 'src', 'scrapers', '__fixtures__', 'cs', name),
    'utf-8',
  );
}

const month = parseMonthView(loadFixture('month-2026-12.html'));
const rss = parseRssDescriptions(loadFixture('rss.xml'));
const BEFORE_DECEMBER = new Date('2026-11-29T12:00:00-06:00').getTime();

const find = (title: string, date: string): CsBooking =>
  month.find((b) => b.title === title && b.start.startsWith(date))!;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseMonthView', () => {
  it('reads every occurrence on the page', () => {
    expect(month).toHaveLength(50);
  });

  it('keeps the offset, end, room and categories of an occurrence', () => {
    expect(find('LARG Meeting', '2026-12-02')).toEqual({
      nodeId: '332509',
      title: 'LARG Meeting',
      start: '2026-12-02T13:00:00-06:00',
      end: '2026-12-02T15:30:00-06:00',
      place: 'GDC 3.516',
      categories: ['Meeting'],
    });
  });

  it('falls back to the Location field when Room is empty', () => {
    expect(find('Computing & Canines', '2026-12-04').place).toBe('GDC 2.100 (Atrium)');
  });

  it('decodes entities in titles', () => {
    expect(month.some((b) => b.title === "Yihan (Joey) Zhou's PhD Proposal")).toBe(true);
  });
});

// A recurring booking is one node on many dates: the node id alone would keep
// one LARG Meeting out of five.
describe('occurrenceKey', () => {
  it('gives each date of a series its own key', () => {
    const larg = month.filter((b) => b.nodeId === '332509');
    expect(larg).toHaveLength(5);
    expect(new Set(larg.map(occurrenceKey)).size).toBe(5);
    expect(occurrenceKey(larg[0])).toBe('332509-2026-12-02');
  });
});

describe('isCsNoise', () => {
  it.each([
    ['CS 376 OH', []],
    ['CS303E Office Hours', ['Office Hours']],
    ['CS314 Co-Study Session', ['Class', 'Office Hours']],
    ['Departmental Hold', []],
    ['Hold - AV setup', []],
  ])('drops %s', (title, categories) => {
    expect(isCsNoise({ title, categories })).toBe(true);
  });

  it.each([
    ['LARG Meeting', ['Meeting']],
    ['Distinguished Lecture - Thomas Ball', ['Department Event', 'Presentation']],
    ['Honors Thesis Defense: William Bolduc', ['Presentation']],
    ['Kernel Development Meetup', ['Discussion/Review', 'Meeting']],
    // "OH" only counts as a trailing word, not inside one.
    ['OHIO State watch party', []],
  ])('keeps %s', (title, categories) => {
    expect(isCsNoise({ title, categories })).toBe(false);
  });

  it('removes the office hours from December and nothing else', () => {
    const noise = month.filter(isCsNoise).map((b) => b.title);
    expect(new Set(noise)).toEqual(
      new Set(['CS 376 OH', 'CS303E Office Hours', 'CS314 Co-Study Session']),
    );
  });
});

describe('parseRssDescriptions', () => {
  it('maps node ids to plain text', () => {
    expect(rss.get('335010')).toMatch(/^\S/);
    expect(rss.get('335010')).not.toMatch(/<|&lt;|&amp;/);
  });

  it('never reads the booker', () => {
    expect([...rss.values()].join(' ')).not.toContain('Booker Name');
  });
});

describe('toNormalizedEvent', () => {
  it('builds a cs event linked to the booking page', () => {
    const event = toNormalizedEvent(find('LARG Meeting', '2026-12-02'), null, BEFORE_DECEMBER)!;
    expect(event).toMatchObject({
      source: 'cs',
      sourceEventId: '332509-2026-12-02',
      startDatetime: '2026-12-02T13:00:00-06:00',
      endDatetime: '2026-12-02T15:30:00-06:00',
      venueType: 'in_person',
      locationShort: 'GDC 3.516',
      eventUrl: 'https://apps.cs.utexas.edu/calendar/rooms/332509',
      organization: { sourceOrgId: null, name: 'Department of Computer Science' },
      categories: [{ id: 'cs-meeting', name: 'Meeting' }],
    });
  });

  it('skips noise and anything already over', () => {
    expect(toNormalizedEvent(find('CS 376 OH', '2026-12-01'), null, BEFORE_DECEMBER)).toBeNull();
    const afterIt = new Date('2026-12-02T16:00:00-06:00').getTime();
    expect(toNormalizedEvent(find('LARG Meeting', '2026-12-02'), null, afterIt)).toBeNull();
  });

  // ingest attaches coordinates from the location; GDC must be a known code.
  it('names a room the building table resolves', () => {
    expect(resolveBuilding('GDC 3.516')).not.toBeNull();
  });
});

describe('monthsToFetch', () => {
  it('is this month and next, in Chicago time', () => {
    expect(monthsToFetch(new Date('2026-11-29T12:00:00-06:00').getTime())).toEqual([
      '2026-11',
      '2026-12',
    ]);
    // 11 PM Dec 31 in Austin is already January in UTC.
    expect(monthsToFetch(new Date('2026-12-31T23:00:00-06:00').getTime())).toEqual([
      '2026-12',
      '2027-01',
    ]);
  });
});

describe('scrapeCs', () => {
  it('fetches both months and the RSS, dedups, and drops noise (dry run)', async () => {
    const page = loadFixture('month-2026-12.html');
    const feed = loadFixture('rss.xml');
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(url.endsWith('/rss') ? feed : page, { status: 200 });
      }),
    );
    vi.useFakeTimers({ now: BEFORE_DECEMBER, toFake: ['Date'] });

    const result = await scrapeCs({} as Env, { dryRun: true });
    vi.useRealTimers();

    expect(urls).toEqual([
      'https://apps.cs.utexas.edu/calendar/events/month/2026-11',
      'https://apps.cs.utexas.edu/calendar/events/month/2026-12',
      'https://apps.cs.utexas.edu/calendar/events/rss',
    ]);
    // The same page served for both months: every occurrence counted once.
    expect(result.eventsProcessed).toBe(50);
    expect(result.eventsSkipped).toBe(month.filter(isCsNoise).length);
    expect(result.errors).toEqual([]);
  });
});
