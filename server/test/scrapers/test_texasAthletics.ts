import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toStoredEventDatetime } from '../../src/lib/eventDatetime';
import { resolveBuilding } from '../../src/lib/utBuildings';
import {
  SOURCE,
  calendarUrl,
  gameStart,
  gameTitle,
  isHomeGame,
  mergeGame,
  monthsToFetch,
  parseCalendar,
  scrapeTexasAthletics,
  toNormalizedEvent,
  type AthleticsGame,
} from '../../src/scrapers/texasAthletics';
import type { Env } from '../../src/worker';

// texaslonghorns.com/services/responsive-calendar.ashx?type=month&sport=0 as
// of 2026-12-05, trimmed to a run of whole day buckets per month:
//   month-2026-10.json  Oct 10-18: home football, soccer, volleyball, softball;
//                       Red River in Dallas (N); golf at St Andrews flagged H.
//   month-2026-12.json  Nov 29-Dec 16: basketball, a four-day home swim meet,
//                       neutral and away games, Football vs Georgia in Atlanta.
//   month-2027-01.json  Jan 8-12: tennis, including the real "Ausin, Texas" row.
function loadFixture(name: string): unknown {
  return JSON.parse(
    readFileSync(
      join(__dirname, '..', '..', 'src', 'scrapers', '__fixtures__', 'texasAthletics', name),
      'utf-8',
    ),
  );
}

const october = parseCalendar(loadFixture('month-2026-10.json'));
const december = parseCalendar(loadFixture('month-2026-12.json'));
const january = parseCalendar(loadFixture('month-2027-01.json'));

const BEFORE_OCTOBER_GAMES = new Date('2026-10-09T12:00:00-05:00').getTime();
const BEFORE_DECEMBER = new Date('2026-11-29T12:00:00-06:00').getTime();
const BEFORE_JANUARY = new Date('2027-01-07T12:00:00-06:00').getTime();

const byId = (games: AthleticsGame[], id: number): AthleticsGame =>
  games.find((g) => g.event.id === id)!;

const homeIds = (games: AthleticsGame[], now: number): string[] =>
  games
    .map((g) => toNormalizedEvent(g, now))
    .filter((e) => e !== null)
    .map((e) => e.sourceEventId)
    .sort();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('parseCalendar', () => {
  it('reads every event once, skipping empty days', () => {
    expect(october).toHaveLength(20);
    expect(december).toHaveLength(17);
    expect(january).toHaveLength(9);
  });

  // A multi-day meet is listed under every day it spans; the buckets are the
  // only place the span shows.
  it('records the span of a multi-day event from its day buckets', () => {
    expect(byId(december, 22824)).toMatchObject({ firstDay: '2026-12-02', lastDay: '2026-12-05' });
    expect(byId(december, 23182)).toMatchObject({ firstDay: '2026-12-02', lastDay: '2026-12-02' });
  });

  it('throws on a payload that is not an array of days', () => {
    expect(() => parseCalendar({})).toThrow();
    expect(() => parseCalendar(null)).toThrow();
  });

  it('skips days and events with a broken shape', () => {
    expect(
      parseCalendar([
        null,
        { date: '2026-12-01T00:00:00', events: null },
        { date: '2026-12-02T00:00:00', events: [null, { id: 'x' }, { id: 1 }] },
      ]),
    ).toEqual([]);
    expect(parseCalendar([])).toEqual([]);
  });
});

describe('mergeGame', () => {
  // The two fetched month grids overlap; a meet straddling them is one event.
  it('widens the span instead of duplicating', () => {
    const games = new Map<number, AthleticsGame>();
    const swim = byId(december, 22851); // Dec 9-15
    mergeGame(games, swim);
    mergeGame(games, { ...swim, firstDay: '2026-12-14', lastDay: '2026-12-18' });
    expect(games.size).toBe(1);
    expect(games.get(22851)).toMatchObject({ firstDay: '2026-12-09', lastDay: '2026-12-18' });
  });
});

describe('isHomeGame', () => {
  it('keeps home games in Austin, every sport', () => {
    expect(homeIds(october, BEFORE_OCTOBER_GAMES)).toEqual(
      ['22499', '22702', '22703', '22744', '22745', '23269'].sort(),
    );
    expect(homeIds(december, BEFORE_DECEMBER)).toEqual(
      ['22720', '22773', '22824', '22850', '23182', '23184', '23185', '23186'].sort(),
    );
  });

  it('drops away games and neutral sites outside Austin', () => {
    expect(isHomeGame(byId(october, 22701).event)).toBe(false); // A, at Oklahoma
    expect(isHomeGame(byId(october, 22498).event)).toBe(false); // N, Red River in Dallas
    expect(isHomeGame(byId(december, 24006).event)).toBe(false); // N, Georgia in Atlanta
  });

  // Women's Golf flags every tournament H, wherever it is.
  it('does not trust the H flag alone', () => {
    const golf = byId(october, 22781).event;
    expect(golf.location_indicator).toBe('H');
    expect(isHomeGame(golf)).toBe(false);
  });

  it('accepts a known Austin venue when the city is misspelled', () => {
    const tennis = byId(january, 23983).event;
    expect(tennis.location).toBe('Ausin, Texas');
    expect(isHomeGame(tennis)).toBe(true);
  });

  it('keeps a neutral-site game held in Austin, and never an away one', () => {
    const base = byId(december, 22773).event;
    expect(isHomeGame({ ...base, location_indicator: 'N' })).toBe(true);
    expect(isHomeGame({ ...base, location_indicator: 'A' })).toBe(false);
  });
});

describe('gameTitle', () => {
  it('reads "Texas <sport> vs. <opponent>"', () => {
    expect(gameTitle(byId(october, 22499).event)).toBe('Texas Football vs. Florida');
    expect(gameTitle(byId(october, 22744).event)).toBe('Texas Soccer vs. LSU');
    expect(gameTitle(byId(december, 22720).event)).toBe("Texas Men's Basketball vs. Memphis");
  });

  // The ranking changes weekly, and a changed title re-runs the classifier.
  it('drops rankings and stray whitespace from the opponent', () => {
    expect(gameTitle(byId(december, 23182).event)).toBe("Texas Women's Basketball vs. Louisville");
    expect(gameTitle(byId(december, 24053).event)).toBe('Texas Volleyball vs. TCU');
    expect(gameTitle(byId(december, 22773).event)).toBe("Texas Men's Basketball vs. Jackson State");
  });

  it('names a meet rather than playing "vs." against it', () => {
    expect(gameTitle(byId(december, 22824).event)).toBe(
      "Texas Women's Swimming and Diving: U.S. Open",
    );
    expect(gameTitle(byId(january, 22852).event)).toBe("Texas Men's Swimming and Diving vs. SMU");
  });

  it('falls back to the sport when there is no opponent', () => {
    expect(gameTitle({ ...byId(october, 22499).event, opponent: null })).toBe('Texas Football');
  });
});

describe('gameStart and timezone handling', () => {
  // Sidearm's `date` is Austin wall-clock time with no offset.
  it('attaches the Chicago offset in force on that date', () => {
    expect(gameStart('2026-10-17T11:00:00')).toBe('2026-10-17T11:00:00-05:00');
    expect(gameStart('2026-12-02T20:15:00')).toBe('2026-12-02T20:15:00-06:00');
  });

  it('lands on the right UTC instant once ingest stores it', () => {
    const football = toNormalizedEvent(byId(october, 22499), BEFORE_OCTOBER_GAMES)!;
    expect(toStoredEventDatetime(football.startDatetime)).toBe('2026-10-17T16:00:00.000Z');
    // 8:15 PM in December is already the next day in UTC.
    const wbb = toNormalizedEvent(byId(december, 23182), BEFORE_DECEMBER)!;
    expect(toStoredEventDatetime(wbb.startDatetime)).toBe('2026-12-03T02:15:00.000Z');
  });

  // TBA, blank and free-text times are all stored as midnight.
  it('turns an unknown (midnight) time into an all-day date', () => {
    expect(gameStart('2026-12-02T00:00:00')).toBe('2026-12-02');
    expect(byId(december, 22824).event.time).toBe('TBA');
  });

  it('returns null for an unreadable date', () => {
    expect(gameStart('TBA')).toBeNull();
    expect(gameStart('')).toBeNull();
  });
});

describe('toNormalizedEvent', () => {
  it('builds a texas_athletics event for a home football game', () => {
    const event = toNormalizedEvent(byId(october, 22499), BEFORE_OCTOBER_GAMES)!;
    expect(event).toMatchObject({
      source: 'texas_athletics',
      sourceEventId: '22499',
      title: 'Texas Football vs. Florida',
      startDatetime: '2026-10-17T11:00:00-05:00',
      endDatetime: null,
      venueType: 'in_person',
      locationShort: 'DKR-Texas Memorial Stadium',
      locationFull: 'DKR-Texas Memorial Stadium, Austin, Texas',
      organization: { sourceOrgId: null, name: 'Texas Athletics', profilePicture: null },
      eventUrl: 'https://texaslonghorns.com/game-center/22499',
      rsvpUrl: 'https://texaslonghorns.evenue.net/events/FBH',
      categories: [
        { id: 'texas_athletics', name: 'Athletics' },
        { id: 'texas_athletics-football', name: 'Football' },
      ],
    });
    expect(SOURCE).toBe('texas_athletics');
  });

  // The classifier reads title + description only; this is the tag hint.
  it('describes it as a home game on game day', () => {
    const event = toNormalizedEvent(byId(october, 22499), BEFORE_OCTOBER_GAMES)!;
    expect(event.description).toMatch(/\bhome game\b/);
    expect(event.description).toMatch(/\bgame day\b/i);
    expect(event.description).toContain('TV: ABC.');
  });

  it('gives a multi-day meet its last day as a bare end date', () => {
    const swim = toNormalizedEvent(byId(december, 22824), BEFORE_DECEMBER)!;
    expect(swim.startDatetime).toBe('2026-12-02');
    expect(swim.endDatetime).toBe('2026-12-05');
  });

  it('keeps a game until a few hours after it starts, and a meet through its last day', () => {
    const wbb = byId(december, 23182); // Dec 2, 8:15 PM
    expect(toNormalizedEvent(wbb, new Date('2026-12-02T22:00:00-06:00').getTime())).not.toBeNull();
    expect(toNormalizedEvent(wbb, new Date('2026-12-03T00:00:00-06:00').getTime())).toBeNull();
    const swim = byId(december, 22824); // Dec 2-5
    expect(toNormalizedEvent(swim, new Date('2026-12-05T23:00:00-06:00').getTime())).not.toBeNull();
    expect(toNormalizedEvent(swim, new Date('2026-12-06T00:30:00-06:00').getTime())).toBeNull();
  });

  it('skips a cancelled or postponed game', () => {
    const game = byId(december, 22720);
    expect(toNormalizedEvent(game, BEFORE_DECEMBER)).not.toBeNull();
    expect(
      toNormalizedEvent(
        { ...game, event: { ...game.event, noplay_text: 'Postponed' } },
        BEFORE_DECEMBER,
      ),
    ).toBeNull();
  });

  // Re-runs must upsert the same row: the id is Sidearm's game id, not
  // anything derived from the date, title or ranking.
  it('keys on the Sidearm game id, stable across runs and reschedules', () => {
    const again = parseCalendar(loadFixture('month-2026-12.json'));
    expect(homeIds(again, BEFORE_DECEMBER)).toEqual(homeIds(december, BEFORE_DECEMBER));
    const game = byId(december, 23185);
    const moved = { ...game, event: { ...game.event, date: '2026-12-14T19:00:00' } };
    expect(toNormalizedEvent(moved, BEFORE_DECEMBER)!.sourceEventId).toBe('23185');
  });

  // ingest attaches coordinates from the location.
  it('names venues the building table resolves', () => {
    for (const venue of [
      'DKR-Texas Memorial Stadium, Austin, Texas',
      'Moody Center, Austin, Texas',
      'Gregory Gymnasium, Austin, Texas',
      'Mike A. Myers Stadium and Soccer Field, Austin, Texas',
      'UFCU Disch-Falk Field, Austin, Texas',
      'Red & Charline McCombs Field, Austin, Texas',
      'Lee and Joe Jamail Texas Swimming Center, Austin, Texas',
    ]) {
      expect(resolveBuilding(venue), venue).not.toBeNull();
    }
    expect(resolveBuilding('DKR-Texas Memorial Stadium')?.code).toBe('STD');
  });
});

describe('monthsToFetch', () => {
  it('is this month and next in Sidearm M/1/YYYY form, in Chicago time', () => {
    expect(monthsToFetch(new Date('2026-12-05T12:00:00-06:00').getTime())).toEqual([
      '12/1/2026',
      '1/1/2027',
    ]);
    // 11 PM Nov 30 in Austin is already December in UTC.
    expect(monthsToFetch(new Date('2026-11-30T23:00:00-06:00').getTime())).toEqual([
      '11/1/2026',
      '12/1/2026',
    ]);
  });

  it('asks for every sport', () => {
    expect(calendarUrl('12/1/2026')).toBe(
      'https://texaslonghorns.com/services/responsive-calendar.ashx?type=month&sport=0&date=12%2F1%2F2026',
    );
  });
});

describe('scrapeTexasAthletics', () => {
  function stubFetch(bodies: string[]): string[] {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(bodies[urls.length - 1] ?? '', { status: 200 });
      }),
    );
    vi.useFakeTimers({ now: BEFORE_DECEMBER, toFake: ['Date'] });
    return urls;
  }

  const decemberBody = JSON.stringify(loadFixture('month-2026-12.json'));

  it('fetches both months, dedups the overlap, and keeps home games (dry run)', async () => {
    const urls = stubFetch([decemberBody, decemberBody]);
    const result = await scrapeTexasAthletics({} as Env, { dryRun: true });

    expect(urls).toEqual([calendarUrl('11/1/2026'), calendarUrl('12/1/2026')]);
    // The same grid served twice: every event counted once.
    expect(result.eventsProcessed).toBe(17);
    expect(result.eventsSkipped).toBe(17 - 8);
    expect(result.errors).toEqual([]);
  });

  // Sidearm answers an empty 200 when `sport` is missing; treat that, and any
  // non-JSON or wrongly shaped body, as a failed month rather than throwing.
  it('reports an empty or malformed feed without throwing', async () => {
    stubFetch(['', '<html>Object moved</html>']);
    const result = await scrapeTexasAthletics({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(0);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatch(/^Failed to fetch month 11\/1\/2026/);
  });

  it('still ingests one month when the other fails', async () => {
    stubFetch(['{"not":"an array"}', decemberBody]);
    const result = await scrapeTexasAthletics({} as Env, { dryRun: true });
    expect(result.eventsProcessed).toBe(17);
    expect(result.errors).toHaveLength(1);
  });
});
