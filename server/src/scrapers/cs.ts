// Department of Computer Science scraper: apps.cs.utexas.edu/calendar (LOOP-311).
//
// CS publishes nothing to calendar.utexas.edu (0 of 1,152 central events), so
// it needs its own adapter, like Cockrell. Its calendar is a Drupal room
// booking app, and that shapes everything below.
//
// SOURCE: THE HTML MONTH VIEW, NOT THE RSS. LOOP-311 planned on
// /calendar/events/rss/YYYY-MM, but the month in that URL is ignored: every
// month returns the same thing, the next 50 bookings from today. Fifty is
// about two weeks of term-time CS. /calendar/events/month/YYYY-MM honours its
// month, is not capped (Oct 2026 has 127 entries), and gives each occurrence
// its own start and end WITH a UTC offset, its room, and its categories. This
// month and next are fetched, so the window never shrinks to a few days at the
// end of a month.
//
// The RSS is still fetched once, for descriptions: the month view has none,
// and the classifier tags far better with one. Only bookings in the next 50
// get a description; the rest go in without. Its <dc:creator> is the person
// who booked the room and is never read.
//
// IDS. A recurring booking is ONE node: "LARG Meeting" is /calendar/rooms/332509
// on four Wednesdays in December. The node id alone would collapse a series
// into one row, so the key is `<node>-<YYYY-MM-DD>` (local date), the same
// rule as utDrupalCalendar's occurrenceId. It also dedups the two months when
// they overlap.
//
// NOISE. Roughly half the bookings aren't events: office hours, TA study
// sessions, room holds. isCsNoise() below drops them, and its list is pinned
// in test_cs.ts. Research group meetings ("LARG Meeting", "RobIn Lab
// Meeting") are kept, per LOOP-311.
//
// Event pages (/calendar/rooms/<id>) show the booker's name and email. They
// are linked to, never fetched.

import { ingestEvents } from '../events/ingest';
import { fetchWithRetry } from '../events/polite-fetch';
import type { NormalizedEvent } from '../events/types';
import type { Env } from '../worker';
import { decodeHtmlEntities, htmlToText, inferVenueType } from './helpers';

export const SOURCE = 'cs';
const BASE = 'https://apps.cs.utexas.edu/calendar';
const ORG_NAME = 'Department of Computer Science';

interface ScraperResult {
  eventsProcessed: number;
  eventsUpserted: number;
  eventsSkipped: number;
  errors: string[];
  durationMs: number;
}

/** One occurrence as the month view shows it. */
export interface CsBooking {
  nodeId: string;
  title: string;
  /** ISO 8601 with offset, straight from the page's `content` attribute. */
  start: string;
  end: string | null;
  /** "GDC 3.516" (the Room field) or "GDC 2.100 (Atrium)" (Location). */
  place: string | null;
  categories: string[];
}

// Each occurrence is a block opened by `<div class="calendar.<node>.field_date
// .<n>.<m> contents">` and closed by the view's `<div class="cutoff">`.
//
// Every pattern here allows whitespace and line breaks inside tags
// (`<span class="field-content"\n>`, `</span\n>`). The first version matched
// the live markup byte for byte and lost 9 of 50 bookings the moment the
// fixture was reformatted -- a template change on their side would do the same.
const BOOKING_BLOCK =
  /<div\s+class="calendar\.(\d+)\.field_date\.\d+\.\d+\s+contents"\s*>([\s\S]*?)<div\s+class="cutoff"/g;

function fieldText(block: string, field: string): string | null {
  const m = block.match(
    new RegExp(
      `views-field-${field}"\\s*>\\s*<(span|div)\\s+class="field-content"\\s*>([\\s\\S]*?)</\\1\\s*>`,
    ),
  );
  if (!m) return null;
  const text = decodeHtmlEntities(htmlToText(m[2])).trim();
  return text || null;
}

function dateAttr(block: string, kind: 'start' | 'end' | 'single'): string | null {
  const m = block.match(new RegExp(`date-display-${kind}"[^>]*content="([^"]+)"`));
  return m ? m[1] : null;
}

/** Every occurrence on a month page, in page order. Pure, for fixture tests. */
export function parseMonthView(html: string): CsBooking[] {
  const bookings: CsBooking[] = [];
  for (const m of html.matchAll(BOOKING_BLOCK)) {
    const [, nodeId, block] = m;
    const title = fieldText(block, 'title');
    const start = dateAttr(block, 'start') ?? dateAttr(block, 'single');
    if (!title || !start) continue;
    // "Room: GDC 3.516" -> "GDC 3.516". Some bookings fill Location instead.
    const room = fieldText(block, 'field-room-1')?.replace(/^Room:\s*/i, '') || null;
    const categories = [...block.matchAll(/categories\/[^"]+"[^>]*>([^<]+)</g)].map((c) =>
      decodeHtmlEntities(c[1]).trim(),
    );
    bookings.push({
      nodeId,
      title,
      start,
      end: dateAttr(block, 'end'),
      place: room ?? fieldText(block, 'field-location-1'),
      categories,
    });
  }
  return bookings;
}

/** Node id -> plain-text description, from the RSS. */
export function parseRssDescriptions(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
    const id = item.match(/<guid[^>]*>(\d+)<\/guid>/)?.[1];
    const raw = item.match(/<description>([\s\S]*?)<\/description>/)?.[1];
    if (!id || !raw || out.has(id)) continue;
    // The description is HTML escaped once inside the XML: unescape, then strip.
    const text = htmlToText(decodeHtmlEntities(raw));
    if (text) out.set(id, text);
  }
  return out;
}

// Bookings that are not events. Category first: "Office Hours" is what CS
// itself tags them with (it also catches "CS314 Co-Study Session", tagged
// Class + Office Hours). The title patterns catch the ones booked without a
// category: "CS 376 OH", "Departmental Hold".
const NOISE_CATEGORIES = new Set(['office hours']);
const NOISE_TITLES = [/\bOH$/, /\boffice hours?\b/i, /\bdepartmental hold\b/i, /^hold\b/i];

export function isCsNoise(booking: Pick<CsBooking, 'title' | 'categories'>): boolean {
  if (booking.categories.some((c) => NOISE_CATEGORIES.has(c.toLowerCase()))) return true;
  return NOISE_TITLES.some((re) => re.test(booking.title.trim()));
}

export function occurrenceKey(booking: Pick<CsBooking, 'nodeId' | 'start'>): string {
  // The page's own local date (the offset is part of the string), not UTC's.
  return `${booking.nodeId}-${booking.start.slice(0, 10)}`;
}

/** Null for noise and for anything already over. */
export function toNormalizedEvent(
  booking: CsBooking,
  description: string | null,
  now = Date.now(),
): NormalizedEvent | null {
  if (isCsNoise(booking)) return null;
  const startMs = Date.parse(booking.start);
  if (Number.isNaN(startMs)) return null;
  const endMs = booking.end ? Date.parse(booking.end) : startMs;
  if ((Number.isNaN(endMs) ? startMs : endMs) < now) return null;

  return {
    source: SOURCE,
    sourceEventId: occurrenceKey(booking),
    title: booking.title,
    description,
    startDatetime: booking.start,
    endDatetime: booking.end,
    venueType: inferVenueType(booking.place, null),
    locationShort: booking.place,
    locationFull: booking.place,
    // ingest resolves GDC and friends to coordinates (attachBuildingCoordinates).
    latitude: null,
    longitude: null,
    organization: { sourceOrgId: null, name: ORG_NAME, profilePicture: null },
    eventUrl: `${BASE}/rooms/${booking.nodeId}`,
    rsvpUrl: null,
    imageUrl: null,
    imageAspectRatio: 'none',
    imageWidth: null,
    imageHeight: null,
    imageMimeType: null,
    imageAltText: null,
    theme: null,
    visibility: 'Public',
    rsvpTotal: 0,
    categories: booking.categories.map((name) => ({
      id: `cs-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name,
    })),
    benefits: [],
  };
}

/** "2026-12" for the month containing `ms` in Chicago, and the month after it. */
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
  const fmt = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}`;
  return [fmt(y, m), fmt(next[0], next[1])];
}

export async function scrapeCs(
  env: Env,
  options: { dryRun?: boolean } = {},
): Promise<ScraperResult> {
  const dryRun = options.dryRun ?? false;
  const t0 = Date.now();
  const errors: string[] = [];

  const bookings: CsBooking[] = [];
  for (const month of monthsToFetch(t0)) {
    try {
      const res = await fetchWithRetry(`${BASE}/events/month/${month}`, {
        headers: { Accept: 'text/html' },
      });
      bookings.push(...parseMonthView(await res.text()));
    } catch (err) {
      const msg = `Failed to fetch month ${month}: ${err}`;
      console.error(`[cs] ${msg}`);
      errors.push(msg);
    }
  }

  // Descriptions are a nicety: a failed RSS fetch costs them, not the run.
  let descriptions = new Map<string, string>();
  try {
    const res = await fetchWithRetry(`${BASE}/events/rss`, {
      headers: { Accept: 'application/rss+xml' },
    });
    descriptions = parseRssDescriptions(await res.text());
  } catch (err) {
    console.warn(`[cs] RSS fetch failed, continuing without descriptions: ${err}`);
  }

  const seen = new Set<string>();
  const normalized: NormalizedEvent[] = [];
  let eventsSkipped = 0;
  for (const booking of bookings) {
    const key = occurrenceKey(booking);
    if (seen.has(key)) continue;
    seen.add(key);
    const event = toNormalizedEvent(booking, descriptions.get(booking.nodeId) ?? null, t0);
    if (!event) {
      eventsSkipped++;
      continue;
    }
    if (dryRun) console.log(`[DRY RUN] "${event.title}" (${event.sourceEventId})`);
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
    `[cs] Finished in ${(durationMs / 1000).toFixed(1)}s — ${seen.size} bookings, ${eventsUpserted} upserted, ${eventsSkipped} skipped, ${errors.length} errors`,
  );
  return { eventsProcessed: seen.size, eventsUpserted, eventsSkipped, errors, durationMs };
}

export async function run(env: Env): Promise<void> {
  console.log('[cs] Scraper started');
  await scrapeCs(env);
}
