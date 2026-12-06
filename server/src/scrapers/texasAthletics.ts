// Texas Athletics home games: texaslonghorns.com (Sidearm Sports).
//
// WHY. Explore's "Trending this week" should carry the big campus-wide events,
// and nothing on campus is bigger than a home football game -- but no other
// scraper reads athletics, so those games never reached the events table.
// SOURCE is what the feed code keys "campus-wide" on; don't rename it.
//
// SOURCE: SIDEARM'S CALENDAR JSON, NOT THE ICS AND NOT THE SCHEDULE PAGES.
//
//   https://texaslonghorns.com/services/responsive-calendar.ashx
//     ?type=month&sport=0&date=M/1/YYYY
//
// It is what Sidearm's own calendar widget reads, it has served the same
// shape across Sidearm's redesigns, and it is the only feed that says whether
// a game is home, away or neutral (`location_indicator`: H / A / N).
// texassports.com is a 302 to texaslonghorns.com, so the canonical host is
// used directly rather than paying a redirect every run.
//
// Ruled out:
//   - /calendar.ashx/calendar.ics. Stable and covers every sport, but it has
//     no home/away field. Its SUMMARY reads "vs" for neutral sites too
//     ("Football vs Georgia" in Atlanta, "Soccer vs Vanderbilt" in Pensacola),
//     so home-ness would rest on parsing city names alone.
//   - /sports/<sport>/schedule pages. Client-rendered Nuxt, one request per
//     sport, and the data sits in a serialized payload that changes with
//     every front-end deploy.
//   - /api/v2/... The calendar endpoint there is undocumented and demanded
//     a different parameter set on each probe.
//
// SHAPE. One request returns a whole month GRID: six weeks of day buckets from
// the Sunday on or before the 1st, each `{ date, events }`, `events` null on
// empty days. Two things about it:
//   - A multi-day event (a swim invitational) is listed under EVERY day it
//     spans, with the same id and the same `date` each time. The buckets are
//     the only place its span shows, so parseCalendar() collects them.
//   - `sport` is required. Without it the endpoint answers 200 with an EMPTY
//     body, not an error; sport=0 means "all sports".
//
// HOME vs AWAY. Two signals, both required:
//   1. `location_indicator` is not 'A'. 'H' is a home game; 'N' (neutral) is
//      kept only for the next rule, which is what makes it attendable.
//   2. The game is in Austin: the city before the first comma of `location`
//      is Austin, or the facility is a known Austin venue.
// Rule 1 alone is not enough. Women's Golf flags every tournament 'H' --
// St Andrews, Kailua-Kona, Palos Verdes -- and a few tennis and softball
// road games are 'H' too. Rule 2 alone is not enough either in principle:
// it would accept a hypothetical 'A' game at another Austin school, which is
// not a Longhorns home game. The venue list catches data-entry slips in the
// city ("Ausin, Texas | Texas Tennis Center" is a real row).
//
// TIMES. `date` is Austin wall-clock time with no offset ("2026-12-02T20:15:00"
// for an "8:15 PM CT" tip), even when the display string also gives PT or ET.
// A TBA time is stored as midnight, and so are blank times and free text like
// "5 or 5:30 p.m. CT", so midnight means "time unknown". Those games go in as
// ALL-DAY (a bare date), the convention every other scraper uses for unknown
// times (see buildDatetime in ./helpers): a TBA football game is still a game
// day worth showing, and Sidearm fills the time in later, at which point the
// next run updates the row in place. No college game starts at midnight.
//
// TAGS. The classifier reads title and description only (lib/classifier.ts,
// lib/semanticTags.ts); event_categories is display data and never reaches
// it. So the "Team Sports" / "Watch Parties & Game Day" hint is the
// description itself: it says "home game" and "game day", which the keyword
// fallback maps to exactly those tags and the embedding model reads the same
// way. The categories still go on the row, for filters and the detail page.

import { ingestEvents } from '../events/ingest';
import { fetchWithRetry } from '../events/polite-fetch';
import type { NormalizedEvent } from '../events/types';
import type { Env } from '../worker';
import { chicagoOffset } from './helpers';

export const SOURCE = 'texas_athletics';
const SITE = 'https://texaslonghorns.com';
const CALENDAR_URL = `${SITE}/services/responsive-calendar.ashx`;
const ORG_NAME = 'Texas Athletics';

interface ScraperResult {
  eventsProcessed: number;
  eventsUpserted: number;
  eventsSkipped: number;
  errors: string[];
  durationMs: number;
}

/** The fields of a Sidearm calendar event this scraper reads. */
export interface SidearmEvent {
  id: number;
  /** Austin wall-clock time, no offset. Midnight means the time is unknown. */
  date: string;
  /** Display string: "7 p.m. CT", "TBA", "". Never parsed, see TIMES above. */
  time: string | null;
  /** "Austin, Texas" -- city first. */
  location: string | null;
  location_indicator: string | null;
  noplay_text: string | null;
  sport: { title: string; shortname: string } | null;
  opponent: { title: string } | null;
  facility: { title: string } | null;
  media: { tv: string | null; tickets: { url: string | null } | null } | null;
}

/** One event with the span of days the grid lists it under. */
export interface AthleticsGame {
  event: SidearmEvent;
  /** YYYY-MM-DD of the first and last day bucket holding this id. */
  firstDay: string;
  lastDay: string;
}

/**
 * Every event in a month grid, once each, with its day span. Pure, for
 * fixture tests.
 *
 * Throws when the payload isn't the expected array: a changed response shape
 * is a fetch failure, reported by the caller (as liberalArts does), not an
 * empty month. Individual entries missing an id or date are skipped.
 */
export function parseCalendar(payload: unknown): AthleticsGame[] {
  if (!Array.isArray(payload)) throw new Error('calendar response is not an array of days');
  const games = new Map<number, AthleticsGame>();
  for (const day of payload as { date?: unknown; events?: unknown }[]) {
    const dayDate = typeof day?.date === 'string' ? day.date.slice(0, 10) : null;
    if (!dayDate || !Array.isArray(day.events)) continue;
    for (const event of day.events as SidearmEvent[]) {
      if (typeof event?.id !== 'number' || typeof event.date !== 'string') continue;
      mergeGame(games, { event, firstDay: dayDate, lastDay: dayDate });
    }
  }
  return [...games.values()];
}

/** Widens an existing entry's span, or adds it. Used across months too. */
export function mergeGame(games: Map<number, AthleticsGame>, game: AthleticsGame): void {
  const seen = games.get(game.event.id);
  if (!seen) {
    games.set(game.event.id, { ...game });
    return;
  }
  if (game.firstDay < seen.firstDay) seen.firstDay = game.firstDay;
  if (game.lastDay > seen.lastDay) seen.lastDay = game.lastDay;
}

// Venues that are in Austin whatever the `location` string says. Matched as
// lowercase substrings of the facility title, so "Mike A. Myers Stadium and
// Soccer Field" and "Myers Stadium" both hit.
const AUSTIN_VENUES = [
  'dkr',
  'darrell k royal',
  'moody center',
  'gregory gym',
  'myers stadium',
  'disch-falk',
  'mccombs field',
  'texas tennis center',
  'weller tennis center',
  'jamail texas swimming center',
  'texas swimming center',
  'wright-whitaker',
  'university of texas golf club',
];

/** True when a student could walk (or bus) to it. See HOME vs AWAY above. */
export function isHomeGame(
  event: Pick<SidearmEvent, 'location' | 'location_indicator' | 'facility'>,
): boolean {
  if ((event.location_indicator ?? '').toUpperCase() === 'A') return false;
  const city = (event.location ?? '').split(',')[0].trim().toLowerCase();
  if (city === 'austin') return true;
  const facility = (event.facility?.title ?? '').toLowerCase();
  return AUSTIN_VENUES.some((venue) => facility.includes(venue));
}

// "No. 3 Louisville", "(4) TCU", "#12 Oklahoma" -> the team. The ranking moves
// week to week, and a title change re-runs the paid classifier on an event
// that hasn't otherwise changed (ingest.ts compares titles).
const RANKING_PREFIX = /^(?:no\.\s*\d+|\(\d+\)|#\d+)\s+/i;

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function opponentName(event: Pick<SidearmEvent, 'opponent'>): string {
  return clean(event.opponent?.title).replace(RANKING_PREFIX, '');
}

// Swimming, golf, track and rowing list a MEET where other sports list a team:
// "vs. Texas Swimming Invitational" reads wrong, "vs. SMU" (a dual meet) reads
// right. A meet name is recognisable by its last word or two.
const MEET_NAME =
  /\b(?:invitational|invite|classic|championships?|meet|open|showdown|collegiate|challenge|cup|relays|regionals?|nationals?|sectionals?)\b/i;

/** "Texas Football vs. Oklahoma State", or "Texas Rowing: Longhorn Invitational". */
export function gameTitle(event: Pick<SidearmEvent, 'sport' | 'opponent'>): string {
  const sport = clean(event.sport?.title);
  const team = sport ? `Texas ${sport}` : 'Texas Athletics';
  const opponent = opponentName(event);
  if (!opponent) return team;
  return MEET_NAME.test(opponent) ? `${team}: ${opponent}` : `${team} vs. ${opponent}`;
}

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/;

/**
 * Start in the shape the other scrapers hand to ingest: an ISO string with
 * the real Chicago offset for that date, or a bare date when the time is
 * unknown (midnight, see TIMES above). Null if `date` is unreadable.
 */
export function gameStart(date: string): string | null {
  const m = date.match(DATE_TIME);
  if (!m) return null;
  const [, day, hh, mm, ss = '00'] = m;
  if (hh === '00' && mm === '00') return day;
  return `${day}T${hh}:${mm}:${ss}${chicagoOffset(day)}`;
}

/** How long a timed game stays upcoming after its start, absent an end time. */
const GAME_LENGTH_MS = 3 * 60 * 60 * 1000;

const chicagoDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** YYYY-MM-DD in Austin at `ms`. */
function chicagoDay(ms: number): string {
  return chicagoDate.format(new Date(ms));
}

/** Null for away games, cancellations, and anything already over. */
export function toNormalizedEvent(game: AthleticsGame, now = Date.now()): NormalizedEvent | null {
  const { event } = game;
  if (!isHomeGame(event)) return null;
  // Sidearm's "Canceled" / "Postponed" banner. A postponed game gets a new
  // date and comes back without it.
  if (clean(event.noplay_text)) return null;

  const startDatetime = gameStart(event.date);
  if (!startDatetime) return null;
  const startDay = startDatetime.slice(0, 10);
  // Multi-day meets end on the last day the grid lists them, as a bare date:
  // ingest reads a bare end date as the close of that day in Austin.
  const endDatetime = game.lastDay > startDay ? game.lastDay : null;

  // Over once its last day has passed in Austin or, for a single timed game,
  // a few hours after the start (Sidearm gives no end time). Comparing days
  // keeps a TBA game visible for all of game day.
  const allDay = startDatetime.length === 10;
  if (endDatetime || allDay) {
    if ((endDatetime ?? startDay) < chicagoDay(now)) return null;
  } else if (Date.parse(startDatetime) + GAME_LENGTH_MS <= now) {
    return null;
  }

  const sport = clean(event.sport?.title) || 'Athletics';
  const opponent = opponentName(event);
  const facility = clean(event.facility?.title) || null;
  const city = clean(event.location) || null;
  const tv = clean(event.media?.tv);

  const description = [
    `Texas ${sport} home game${opponent ? ` against ${opponent}` : ''}${facility ? ` at ${facility}` : ''}.`,
    'Game day on campus: come cheer on the Longhorns.',
    tv ? `TV: ${tv}.` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    source: SOURCE,
    sourceEventId: String(event.id),
    title: gameTitle(event),
    description,
    startDatetime,
    endDatetime,
    venueType: 'in_person',
    locationShort: facility ?? city,
    // "Moody Center, Austin, Texas". ingest resolves the venue to a building
    // (attachBuildingCoordinates), so coordinates are left null here.
    locationFull: [facility, city].filter(Boolean).join(', ') || null,
    latitude: null,
    longitude: null,
    organization: { sourceOrgId: null, name: ORG_NAME, profilePicture: null },
    eventUrl: `${SITE}/game-center/${event.id}`,
    rsvpUrl: clean(event.media?.tickets?.url) || null,
    imageUrl: null,
    imageAspectRatio: 'none',
    imageWidth: null,
    imageHeight: null,
    imageMimeType: null,
    imageAltText: null,
    theme: null,
    visibility: 'Public',
    rsvpTotal: 0,
    categories: [
      { id: 'texas_athletics', name: 'Athletics' },
      ...(event.sport?.shortname
        ? [{ id: `texas_athletics-${event.sport.shortname}`, name: sport }]
        : []),
    ],
    benefits: [],
  };
}

/**
 * Sidearm's `date` parameter ("12/1/2026") for this month and next, in Chicago
 * time. Each returns a six-week grid, so the two together reach five to nine
 * weeks ahead -- well past "this week", and no request for months that only
 * hold TBA placeholders.
 */
export function monthsToFetch(ms: number): string[] {
  const [y, m] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date(ms))
    .split('-')
    .map(Number);
  const next = m === 12 ? [y + 1, 1] : [y, m + 1];
  return [`${m}/1/${y}`, `${next[1]}/1/${next[0]}`];
}

export function calendarUrl(month: string): string {
  const params = new URLSearchParams({ type: 'month', sport: '0', date: month });
  return `${CALENDAR_URL}?${params.toString()}`;
}

export async function scrapeTexasAthletics(
  env: Env,
  options: { dryRun?: boolean } = {},
): Promise<ScraperResult> {
  const dryRun = options.dryRun ?? false;
  const t0 = Date.now();
  const errors: string[] = [];

  // One map across both months: their grids overlap by a week or so, and a
  // meet that straddles the 1st needs its span merged.
  const games = new Map<number, AthleticsGame>();
  for (const month of monthsToFetch(t0)) {
    try {
      const res = await fetchWithRetry(calendarUrl(month));
      // An empty or non-JSON body throws here and is reported like a failed
      // fetch; the other month still runs.
      for (const game of parseCalendar(await res.json())) mergeGame(games, game);
    } catch (err) {
      const msg = `Failed to fetch month ${month}: ${err}`;
      console.error(`[texasAthletics] ${msg}`);
      errors.push(msg);
    }
  }

  const normalized: NormalizedEvent[] = [];
  let eventsSkipped = 0;
  for (const game of games.values()) {
    const event = toNormalizedEvent(game, t0);
    if (!event) {
      eventsSkipped++;
      continue;
    }
    if (dryRun) console.log(`[DRY RUN] "${event.title}" ${event.startDatetime}`);
    else normalized.push(event);
  }

  let eventsUpserted = 0;
  if (!dryRun && normalized.length > 0) {
    const result = await ingestEvents(env, normalized);
    eventsUpserted = result.inserted + result.updated;
    errors.push(...result.errors);
  }

  const durationMs = Date.now() - t0;
  console.log(
    `[texasAthletics] Finished in ${(durationMs / 1000).toFixed(1)}s — ${games.size} events, ${eventsUpserted} upserted, ${eventsSkipped} skipped, ${errors.length} errors`,
  );
  return { eventsProcessed: games.size, eventsUpserted, eventsSkipped, errors, durationMs };
}

export async function run(env: Env): Promise<void> {
  console.log('[texasAthletics] Scraper started');
  await scrapeTexasAthletics(env);
}
