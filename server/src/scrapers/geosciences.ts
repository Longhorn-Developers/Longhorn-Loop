// Jackson School of Geosciences scraper: www.jsg.utexas.edu/events.
//
// The school's calendar is WordPress, but it does NOT expose The Events
// Calendar's JSON API (/wp-json/tribe/events/v1/events answers 404 here, unlike
// socialWork.ts's site), so this reads the HTML. It is modelled on cs.ts: no
// HTML-parsing dependency in the Worker, so regexes, written to tolerate
// whitespace and attribute reformatting (the live markup and a prettier-formatted
// fixture differ in exactly those ways).
//
// THE PAGE. /events/?month=jan&yr=2027 is a month grid. A day cell lists each
// event as a link, <a class="event-modal" data-open="modal-2500"
// style="color:#1055cb !important">, whose text is "10:30 am - Title". That is all
// the grid has: no date (it is implied by the cell) and no place. The detail is
// in a hidden modal further down the page, <div id="modal-2500" class="reveal">,
// holding the title (<h3>), "Start:", "End:", "Location:" and "Contact:" lines, an
// optional "View Event" button, and the description paragraphs. So the modal is
// the source of truth and the grid link only contributes the unit colour.
//
// THE MODALS ARE MALFORMED. A modal's markup is not always closed, so a later
// block can end up NESTED inside an earlier one: on the December 2026 page,
// "modal-2494" sits inside "modal-2500". Counting tags to find where a modal
// ends would mis-assign it, so each modal runs from its own opening tag to the
// NEXT modal opening, and a block with no "Start:" line is not an event (that
// nested 2494 is a placeholder, "More details about this talk will be
// available soon."), so it is dropped.
//
// UNITS. Links are colour-coded by the unit that hosts them, and a legend at the
// top of the grid names the colours: JSG, BEG, UTIG, EPS. That is the one
// organising signal on the page, so it becomes the event's category. (The same
// colour is sometimes written without its "#": "bf5700".)
//
// WHAT WE DO NOT TAKE. "Contact:" is a person's name and email. It is never
// stored. A "View Event" link is the event's page (or its Zoom or Eventbrite
// link), kept as the event URL.
//
// WINDOW. The page shows one month, past days included. This month and the next
// few are fetched, because the calendar is sparse and posted well ahead (a
// January session was listed in December); events already over are dropped.

import { toExternalHttpUrl } from '../../../shared/externalUrl';
import { ingestEvents } from '../events/ingest';
import { truncateLocation } from '../events/normalize';
import { fetchWithRetry, sleep } from '../events/polite-fetch';
import type { NormalizedEvent } from '../events/types';
import { toStoredEventTiming } from '../lib/eventDatetime';
import type { Env } from '../worker';
import { decodeHtmlEntities, htmlToText, inferVenueType } from './helpers';

export const SOURCE = 'jsg';
export const BASE_URL = 'https://www.jsg.utexas.edu/events/';
export const ORG_NAME = 'Jackson School of Geosciences';

// This month plus this many more. The calendar is sparse (a handful of events a
// month) and filled in months ahead, so a short window is cheap and misses little.
const MONTHS_AHEAD = 3;
const MONTH_DELAY_MS = 500;

const MONTH_ABBR = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

interface ScraperResult {
  eventsProcessed: number;
  eventsUpserted: number;
  eventsSkipped: number;
  errors: string[];
  durationMs: number;
}

/** One event as the page shows it, before it is turned into a NormalizedEvent. */
export interface JsgEvent {
  /** The number in `modal-<id>`. Stable: the site assigns it. */
  id: string;
  title: string;
  /** "December 4, 2026 at 10:30 am", exactly as the modal prints it. */
  start: string;
  end: string | null;
  location: string | null;
  /** The "View Event" button, when there is one. */
  viewUrl: string | null;
  description: string | null;
  /** The unit named by the legend for this event's colour ("BEG"), if any. */
  unit: string | null;
  /** The month page it came from: the fallback event URL. */
  pageUrl: string;
}

/** `?month=jan&yr=2027` for a zero-based month. */
export function monthUrl(year: number, monthIndex: number): string {
  return `${BASE_URL}?month=${MONTH_ABBR[monthIndex]}&yr=${year}`;
}

// ---------------------------------------------------------------------------
// Parsing the month page. Pure, so it is tested against saved pages.
// ---------------------------------------------------------------------------

// "#BF5700", "bf5700" and "#bf5700" are the same colour; the page writes it all
// three ways.
function normalizeColor(raw: string): string {
  const hex = raw.trim().toLowerCase().replace(/^#/, '');
  return `#${hex}`;
}

// <td style="background-color:#38761d; ..." class="cat-key-cell"></td>
// <td class="cat-key-cell">&nbsp;BEG</td>
const LEGEND_ENTRY =
  /background-color:\s*(#?[0-9a-f]{3,8})\s*;[^"]*"\s+class="cat-key-cell"\s*>\s*<\/td>\s*<td\s+class="cat-key-cell"\s*>([\s\S]*?)<\/td>/gi;

/** colour -> unit label, from the legend. */
function parseLegend(html: string): Map<string, string> {
  const legend = new Map<string, string>();
  for (const m of html.matchAll(LEGEND_ENTRY)) {
    const label = htmlToText(m[2]);
    if (label) legend.set(normalizeColor(m[1]), label);
  }
  return legend;
}

// <a href="#" class="event-modal" data-open="modal-2500" style="color:#1055cb !important">
const EVENT_LINK = /<a\b[^>]*\bdata-open\s*=\s*"modal-(\d+)"[^>]*>/gi;

/** modal id -> colour of its link in the grid. */
function parseLinkColors(html: string): Map<string, string> {
  const colors = new Map<string, string>();
  for (const m of html.matchAll(EVENT_LINK)) {
    const color = m[0].match(/\bcolor:\s*(#?[0-9a-f]{3,8})/i);
    if (color && !colors.has(m[1])) colors.set(m[1], normalizeColor(color[1]));
  }
  return colors;
}

// "<strong>Start:</strong><br>December 4, 2026 at 10:30 am<br>". Whitespace and
// the <br /> spelling vary between the live page and a reformatted copy.
function labelled(block: string, label: string): string | null {
  const m = block.match(
    new RegExp(
      `<strong>\\s*${label}:\\s*</strong>\\s*<br\\s*/?>\\s*([\\s\\S]*?)\\s*<br\\s*/?>`,
      'i',
    ),
  );
  if (!m) return null;
  const text = htmlToText(m[1]);
  return text && text.toLowerCase() !== 'none' ? text : null;
}

/** Every event on one month page, in page order. */
export function parseMonthPage(html: string, pageUrl: string): JsgEvent[] {
  const legend = parseLegend(html);
  const linkColors = parseLinkColors(html);

  const opens = [...html.matchAll(/<div\b[^>]*\bid\s*=\s*"modal-(\d+)"[^>]*>/gi)];
  const events: JsgEvent[] = [];

  opens.forEach((open, i) => {
    const id = open[1];
    // To the next modal's opening tag, not to a closing tag: see THE MODALS ARE
    // MALFORMED above.
    const block = html.slice(open.index, opens[i + 1]?.index ?? html.length);

    const start = labelled(block, 'Start');
    const title = block.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
    // No Start line means not an event (the nested placeholder block).
    if (!start || !title) return;

    const view = [...block.matchAll(/<a\b([^>]*)>\s*View Event\s*<\/a>/gi)][0];
    const href = view?.[1].match(/\bhref\s*=\s*"([^"]+)"/i)?.[1];

    const paragraphs = [...block.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((p) => p[1])
      .join(' ');

    const color = linkColors.get(id);

    events.push({
      id,
      title: decodeHtmlEntities(htmlToText(title[1])).trim(),
      start,
      end: labelled(block, 'End'),
      location: labelled(block, 'Location'),
      viewUrl: href ? decodeHtmlEntities(href) : null,
      description: htmlToText(paragraphs) || null,
      unit: color ? (legend.get(color) ?? null) : null,
      pageUrl,
    });
  });

  return events;
}

// ---------------------------------------------------------------------------
// One event -> NormalizedEvent.
// ---------------------------------------------------------------------------

const MONTH_NAMES: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

// "December 4, 2026 at 10:30 am" -> "2026-12-04T10:30:00", or "December 4, 2026"
// -> "2026-12-04". No offset on purpose: these are Austin wall-clock times, and
// lib/eventDatetime.ts reads a zoneless time as Chicago (and a bare date as the
// whole Chicago day).
export function parseJsgDateTime(text: string): string | null {
  const m = text
    .trim()
    .match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s+at\s+(\d{1,2}):(\d{2})\s*([ap])\.?m\.?)?$/i);
  if (!m) return null;
  const month = MONTH_NAMES[m[1].toLowerCase()];
  if (!month) return null;
  const date = `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  if (m[4] === undefined) return date;
  let hours = parseInt(m[4], 10) % 12;
  if (m[6].toLowerCase() === 'p') hours += 12;
  if (parseInt(m[4], 10) < 1 || parseInt(m[4], 10) > 12 || parseInt(m[5], 10) > 59) return null;
  return `${date}T${String(hours).padStart(2, '0')}:${m[5]}:00`;
}

// There is no "online" field. Titles say it ("Virtual Info Session ..."), and a
// Zoom link is a strong hint too.
const VIRTUAL = /\b(virtual|online|zoom|webinar)\b/i;

export function parseJsgEvent(ev: JsgEvent, now = Date.now()): NormalizedEvent | null {
  const startRaw = parseJsgDateTime(ev.start);
  if (!startRaw) {
    console.warn(`[${SOURCE}] Event ${ev.id} has an unreadable start "${ev.start}" — skipping`);
    return null;
  }
  const endRaw = ev.end ? parseJsgDateTime(ev.end) : null;

  let timing: { startDatetime: string; endDatetime: string | null };
  try {
    timing = toStoredEventTiming(startRaw, endRaw);
  } catch {
    console.warn(`[${SOURCE}] Event ${ev.id} has an unreadable start "${startRaw}" — skipping`);
    return null;
  }

  // The month grid shows the whole month, past days included.
  if (Date.parse(timing.endDatetime ?? timing.startDatetime) < now) return null;

  const online = VIRTUAL.test(ev.title) || inferVenueType(ev.location, null) === 'online';

  return {
    source: SOURCE,
    sourceEventId: ev.id,
    title: ev.title,
    description: ev.description,
    startDatetime: timing.startDatetime,
    endDatetime: timing.endDatetime,
    venueType: online ? 'online' : 'in_person',
    locationShort: truncateLocation(ev.location),
    locationFull: ev.location,
    // Ingest resolves a UT building from the location label ("JGB 2.324").
    latitude: null,
    longitude: null,
    organization: {
      // The school hosts everything on this calendar, including what the legend
      // credits to a unit (BEG, UTIG, EPS). One organisation keeps them together;
      // the unit is kept as the event's category instead.
      sourceOrgId: null,
      name: ORG_NAME,
      profilePicture: null,
    },
    // The "View Event" link is the event's own page (or its Zoom / Eventbrite
    // link). Without one there is no page of its own, so the month it is listed
    // on. Run through the web-address check because ingest does not validate links
    // (LOOP-278).
    eventUrl: toExternalHttpUrl(ev.viewUrl) ?? ev.pageUrl,
    rsvpUrl: null,
    imageUrl: null,
    imageWidth: null,
    imageHeight: null,
    imageAspectRatio: 'none',
    imageMimeType: null,
    imageAltText: null,
    theme: null,
    visibility: 'Public',
    rsvpTotal: 0,
    categories: ev.unit ? [{ id: `jsg-unit-${ev.unit.toLowerCase()}`, name: ev.unit }] : [],
    benefits: [],
  };
}

// ---------------------------------------------------------------------------
// Fetching and the scrape loop.
// ---------------------------------------------------------------------------

/** The year and zero-based month it currently is in Austin. */
function chicagoYearMonth(now: number): { year: number; monthIndex: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date(now));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), monthIndex: get('month') - 1 };
}

/** The month pages to read: this month and the next MONTHS_AHEAD. */
export function monthsToFetch(now: number): string[] {
  const { year, monthIndex } = chicagoYearMonth(now);
  const urls: string[] = [];
  for (let i = 0; i <= MONTHS_AHEAD; i++) {
    const total = monthIndex + i;
    urls.push(monthUrl(year + Math.floor(total / 12), total % 12));
  }
  return urls;
}

export async function scrapeGeosciences(
  env: Env,
  options: { dryRun?: boolean } = {},
): Promise<ScraperResult> {
  const dryRun = options.dryRun ?? false;
  const t0 = Date.now();
  const now = Date.now();

  const errors: string[] = [];
  const raw: JsgEvent[] = [];
  let pagesFetched = 0;

  const urls = monthsToFetch(now);
  for (const [i, url] of urls.entries()) {
    if (i > 0) await sleep(MONTH_DELAY_MS);
    try {
      const res = await fetchWithRetry(url, { headers: { Accept: 'text/html' } });
      raw.push(...parseMonthPage(await res.text(), url));
      pagesFetched++;
    } catch (err) {
      // One month failing must not lose the others.
      const msg = `Failed to fetch ${url}: ${err}`;
      console.error(`[${SOURCE}] ${msg}`);
      errors.push(msg);
    }
  }

  // Nothing came back from ANY month: the site is down or the page changed
  // shape. Report that rather than an empty success.
  if (pagesFetched === 0) {
    return {
      eventsProcessed: 0,
      eventsUpserted: 0,
      eventsSkipped: 0,
      errors,
      durationMs: Date.now() - t0,
    };
  }

  // The same event never appears on two month pages in practice, but a
  // multi-day listing could; the id is the key either way.
  const unique = [...new Map(raw.map((e) => [e.id, e])).values()];
  console.log(`[${SOURCE}] Read ${pagesFetched} month pages, ${unique.length} events`);

  const normalized: NormalizedEvent[] = [];
  let eventsSkipped = 0;
  for (const ev of unique) {
    // One malformed event must not sink the rest of the sweep.
    try {
      const parsed = parseJsgEvent(ev, now);
      if (!parsed) {
        eventsSkipped++;
        continue;
      }
      normalized.push(parsed);
    } catch (err) {
      const msg = `Failed to process event ${ev.id}: ${err}`;
      console.error(`[${SOURCE}] ${msg}`);
      errors.push(msg);
    }
  }

  let eventsUpserted = 0;
  if (dryRun) {
    for (const event of normalized) {
      console.log(`[DRY RUN] "${event.title}" (${event.sourceEventId})`);
    }
  } else if (normalized.length > 0) {
    const result = await ingestEvents(env, normalized);
    eventsUpserted = result.inserted + result.updated;
    errors.push(...result.errors);
  }

  const durationMs = Date.now() - t0;
  console.log(
    `[${SOURCE}] Finished in ${(durationMs / 1000).toFixed(1)}s — ${eventsUpserted} upserted, ${eventsSkipped} skipped, ${errors.length} errors`,
  );

  return { eventsProcessed: unique.length, eventsUpserted, eventsSkipped, errors, durationMs };
}

export async function run(env: Env): Promise<void> {
  console.log(`[${SOURCE}] Scraper started`);
  await scrapeGeosciences(env);
}
