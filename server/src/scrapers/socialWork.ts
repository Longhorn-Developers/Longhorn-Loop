// Steve Hicks School of Social Work scraper: socialwork.utexas.edu/events.
//
// The site is WordPress running The Events Calendar plugin, which publishes a
// JSON API of its own at /wp-json/tribe/events/v1/events. That is a different
// shape from the plain WP REST post type cockrell.ts reads (/wp/v2/event), so
// cockrell.ts is the template for the structure of this file — fetch, parse
// each event purely, enrich, ingest — not for the field names.
//
// Flow, as in cockrell.ts: fetch every page (fetchAllEvents) -> parse each event
// purely (parseTribeEvent) -> measure its image (withImageMeta) -> ingest the lot
// (ingestEvents, which upserts the organisation and the events by
// (source, source_event_id), so a repeat run updates rather than duplicates).
// Registered in scrapers/registry.ts.
//
// Things the feed cannot give us:
//   - RSVP links, except the event's own "website" field when an editor filled it
//     in. A registration link written into the body text (several events say
//     "RSVP via 12Twenty available here") is not a structured field and is lost
//     when the body is turned to plain text.
//   - Coordinates. Ingest resolves a UT building from the location label.
//   - A real organiser. The feed credits sub-units ("DiNitto Career Center"); the
//     school is the host for all of them.

import { toExternalHttpUrl } from '../../../shared/externalUrl';
import { classifyAspectRatio, fetchImageMeta, truncateLocation } from '../events/normalize';
import { fetchWithRetry } from '../events/polite-fetch';
import type { NormalizedEvent } from '../events/types';
import { ingestEvents } from '../events/ingest';
import { toStoredEventTiming } from '../lib/eventDatetime';
import type { Env } from '../worker';
import { decodeHtmlEntities, htmlToText, inferVenueType } from './helpers';

export const SOURCE = 'social_work';

export const API_BASE = 'https://socialwork.utexas.edu/wp-json/tribe/events/v1/events';
export const DEFAULT_ORG_NAME = 'Steve Hicks School of Social Work';

// Events per request. The plugin's default is 10, which on a bigger calendar is
// many round trips; this site has a handful of upcoming events today, so one page
// is the normal case.
const PER_PAGE = 50;

// A ceiling on pages, so a response whose `total_pages` is wrong (or a site that
// starts ignoring `page`) cannot loop forever. 50 pages x 50 events is far more
// than this calendar will ever hold.
const MAX_PAGES = 50;

interface ScraperResult {
  eventsProcessed: number;
  eventsUpserted: number;
  eventsSkipped: number;
  errors: string[];
  durationMs: number;
}

// ---------------------------------------------------------------------------
// The Events Calendar REST API (/wp-json/tribe/events/v1/events).
//
// Shapes below are written from a real response (18 Dec 2026), not from the
// plugin's docs, and list only what this scraper reads. By default the endpoint
// returns events from today to roughly two years out, so past events are already
// excluded and no date parameters are needed.
// ---------------------------------------------------------------------------

interface TribeCategory {
  id: number;
  name: string;
  slug: string;
  taxonomy: string;
}

interface TribeVenue {
  venue: string;
  address?: string;
  city?: string;
}

interface TribeOrganizer {
  organizer: string;
}

// Not seen in a live response yet: every event on the calendar today has
// `image: false`. This is the plugin's documented shape for an event that has
// one, so treat it as unverified until a real one turns up.
interface TribeImage {
  url: string;
  width?: number;
  height?: number;
}

export interface TribeEvent {
  id: number;
  url: string;
  title: string;
  description: string;
  excerpt: string;
  slug: string;
  all_day: boolean;
  // Local time, "YYYY-MM-DD HH:MM:SS", in `timezone`.
  start_date: string;
  end_date: string;
  // The same instants in UTC, same format. Prefer these: no offset to compute.
  utc_start_date: string;
  utc_end_date: string;
  timezone: string;
  // `false` (not null) when the event has no image.
  image: false | TribeImage;
  categories: TribeCategory[];
  // PHP encodes "no venue" as an EMPTY ARRAY, not null, so a missing venue
  // arrives as `[]`. Check with Array.isArray before reading it.
  venue: TribeVenue | [];
  organizer: TribeOrganizer[];
  // Set by the site's editors and not reliable: three events titled "(virtual)"
  // were seen with this false.
  is_virtual: boolean;
  website: string;
}

interface TribeEventsPage {
  events: TribeEvent[];
  total: number;
  total_pages: number;
}

// ---------------------------------------------------------------------------
// Parsing: one Tribe event -> one NormalizedEvent. Pure and synchronous, so it is
// tested against saved API responses with no network.
// ---------------------------------------------------------------------------

// `description` is not just what the editor wrote: the plugin wraps it.
//   - It STARTS with an empty <div class="tribe-events-schedule"> holding the
//     date and time spans, which the site fills in client-side and which arrive
//     blank. Left in, a tag-strip turns it into a stray "@" before every
//     description.
//   - It ENDS with generated blocks, each a <div class="tribe-block ...">: the
//     price, the organizer's phone and email, a Google Maps iframe, and the
//     "Google Calendar / iCalendar" links. Left in, an event with no body of its
//     own gets "DiNitto Career Center 512-232-7362 View Organizer Website ...
//     Google Calendar iCalendar" as its description.
// The editor's text is everything between, so cut the first and drop everything
// from the first tribe-block on. (The blocks are always last; none of them can
// contain editor text.)
const SCHEDULE_BLOCK = /<div[^>]*tribe-events-schedule[^>]*>[\s\S]*?<\/div>/gi;
const FIRST_GENERATED_BLOCK = /<div[^>]*\btribe-block\b/i;

function editorText(html: string | null | undefined): string {
  let body = (html ?? '').replace(SCHEDULE_BLOCK, '');
  const cut = body.search(FIRST_GENERATED_BLOCK);
  if (cut !== -1) body = body.slice(0, cut);
  return htmlToText(body);
}

// The calendar's `is_virtual` flag is set by hand and is not reliable: three
// events titled "(virtual)" came back with it false. The title is the signal the
// editors actually maintain.
const VIRTUAL_TITLE = /\b(virtual|online|zoom)\b/i;

// "2027-01-20 18:00:00" (the API's UTC fields) -> "2027-01-20T18:00:00Z".
function utcToIso(utc: string | null | undefined): string | null {
  const m = utc?.trim().match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/);
  return m ? `${m[1]}T${m[2]}Z` : null;
}

// "2027-01-20 00:00:00" -> "2027-01-20".
function dateOnly(local: string | null | undefined): string | null {
  const m = local?.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

// PHP serialises a missing venue as `[]`, so this is the only place that has to
// know.
function venueText(venue: TribeEvent['venue']): { name: string | null; address: string | null } {
  if (Array.isArray(venue)) return { name: null, address: null };
  return {
    name: venue.venue ? htmlToText(venue.venue) || null : null,
    address: venue.address ? htmlToText(venue.address) || null : null,
  };
}

export function parseTribeEvent(ev: TribeEvent, now = Date.now()): NormalizedEvent | null {
  // Timed events use the UTC fields: unambiguous, and independent of whatever
  // timezone the site is set to. An all-day event is passed as bare dates, which
  // the stored-format rules read as midnight-to-end-of-day in Chicago — see
  // lib/eventDatetime.ts. (The API gives an all-day event 00:00:00 to 23:59:59 in
  // `start_date` / `end_date`; the UTC fields would put its edges on the wrong
  // Austin day.)
  const startRaw = ev.all_day ? dateOnly(ev.start_date) : utcToIso(ev.utc_start_date);
  const endRaw = ev.all_day ? dateOnly(ev.end_date) : utcToIso(ev.utc_end_date);
  if (!startRaw) {
    console.warn(`[${SOURCE}] Event ${ev.id} has no usable start date — skipping`);
    return null;
  }

  let timing: { startDatetime: string; endDatetime: string | null };
  try {
    timing = toStoredEventTiming(startRaw, endRaw);
  } catch {
    console.warn(`[${SOURCE}] Event ${ev.id} has an unreadable start "${startRaw}" — skipping`);
    return null;
  }

  // Already over: skip. The default query only returns upcoming events, so this
  // is a guard (and what lets a fixture from the past still be tested).
  if (Date.parse(timing.endDatetime ?? timing.startDatetime) < now) return null;

  const title = decodeHtmlEntities(ev.title).trim();

  const { name: venueName, address } = venueText(ev.venue);
  // Venue name first, then the street address. `city` is ignored on purpose: it
  // is free text and this site has "Ausitn" in it.
  const locationFull = [venueName, address].filter(Boolean).join(', ') || null;

  const online =
    ev.is_virtual || VIRTUAL_TITLE.test(title) || inferVenueType(locationFull, null) === 'online';

  // The excerpt is the editor's own summary when there is one; most events have
  // only the full description.
  const description = editorText(ev.description) || editorText(ev.excerpt) || null;

  const image = ev.image || null;

  return {
    source: SOURCE,
    sourceEventId: String(ev.id),
    title,
    description,
    startDatetime: timing.startDatetime,
    endDatetime: timing.endDatetime,
    venueType: online ? 'online' : 'in_person',
    locationShort: truncateLocation(venueName ?? address),
    locationFull,
    // Ingest resolves a UT building from the location label where it can.
    latitude: null,
    longitude: null,
    organization: {
      // The school hosts everything on this calendar, including events the
      // feed credits to a sub-unit ("DiNitto Career Center" on all five seen so
      // far). One organisation keeps them together; settled with the ticket
      // owner rather than minting a new org per sub-unit.
      sourceOrgId: null,
      name: DEFAULT_ORG_NAME,
      profilePicture: null,
    },
    eventUrl: ev.url,
    // The event's own "website" field, when an editor filled it in. Ingest does
    // not validate links, so only a real web address gets through (LOOP-278).
    rsvpUrl: toExternalHttpUrl(ev.website),
    imageUrl: image ? image.url : null,
    imageWidth: image && Number.isFinite(image.width) ? (image.width ?? null) : null,
    imageHeight: image && Number.isFinite(image.height) ? (image.height ?? null) : null,
    // Provisional ('horizontal' is the fallback when nothing can be measured);
    // withImageMeta() classifies it properly from the image itself.
    imageAspectRatio: image ? 'horizontal' : 'none',
    imageMimeType: null,
    imageAltText: null,
    theme: null,
    visibility: 'Public',
    rsvpTotal: 0,
    categories: ev.categories.map((c) => ({
      id: `${c.taxonomy}-${c.id}`,
      name: decodeHtmlEntities(c.name).trim() || null,
    })),
    benefits: [],
  };
}

/**
 * Fill in an event's image size, type and aspect ratio.
 *
 * Reads the first 64KB of the image (fetchImageMeta range-requests the header
 * rather than downloading the file) and classifies from the real dimensions,
 * with the tight 0.05 band for "square" that scrapers using real image headers
 * use. If the header cannot be read the API's own width and height are used
 * when it gave them; if neither is known the provisional 'horizontal' stays,
 * the same fallback cockrell.ts keeps, rather than guessing 'square' for an
 * image nobody measured.
 *
 * Returns a new event. `fetchMeta` is a parameter so tests can run it without a
 * network. fetchImageMeta never throws (it returns nulls on any failure), so a
 * broken image link costs the aspect ratio, never the event.
 */
export async function withImageMeta(
  event: NormalizedEvent,
  fetchMeta: typeof fetchImageMeta = fetchImageMeta,
): Promise<NormalizedEvent> {
  if (!event.imageUrl) return event;

  const meta = await fetchMeta(event.imageUrl, SOURCE);
  const width = meta.width ?? event.imageWidth;
  const height = meta.height ?? event.imageHeight;

  return {
    ...event,
    imageWidth: width,
    imageHeight: height,
    imageMimeType: meta.mimeType ?? event.imageMimeType,
    imageAspectRatio:
      width && height ? classifyAspectRatio(width, height, true, 0.05) : event.imageAspectRatio,
  };
}

/**
 * Every upcoming event, across all pages.
 *
 * Paging is read from the response body (`total_pages`), not from headers: this
 * plugin exposes X-TEC-TotalPages, not the X-WP-TotalPages header cockrell.ts
 * reads. A failed request throws (fetchWithRetry has already retried), so the
 * caller decides what a failed sweep means.
 */
export async function fetchAllEvents(): Promise<TribeEvent[]> {
  const events: TribeEvent[] = [];
  let page = 1;
  let totalPages = 1;

  do {
    const res = await fetchWithRetry(`${API_BASE}?per_page=${PER_PAGE}&page=${page}`, {
      headers: { Accept: 'application/json' },
    });
    const body = (await res.json()) as TribeEventsPage;
    events.push(...(body.events ?? []));
    totalPages = Number.isFinite(body.total_pages) ? body.total_pages : 1;
    page++;
  } while (page <= totalPages && page <= MAX_PAGES);

  return events;
}

export async function scrapeSocialWork(
  env: Env,
  options: { dryRun?: boolean } = {},
): Promise<ScraperResult> {
  const dryRun = options.dryRun ?? false;
  const t0 = Date.now();

  let tribeEvents: TribeEvent[];
  try {
    tribeEvents = await fetchAllEvents();
  } catch (err) {
    const msg = `Fatal error fetching events: ${err}`;
    console.error(`[${SOURCE}] ${msg}`);
    return {
      eventsProcessed: 0,
      eventsUpserted: 0,
      eventsSkipped: 0,
      errors: [msg],
      durationMs: Date.now() - t0,
    };
  }

  console.log(`[${SOURCE}] Fetched ${tribeEvents.length} events`);

  const now = Date.now();
  const normalized: NormalizedEvent[] = [];
  const errors: string[] = [];
  let eventsSkipped = 0;

  for (const ev of tribeEvents) {
    // One malformed event must not sink the rest of the sweep.
    try {
      const parsed = parseTribeEvent(ev, now);
      if (!parsed) {
        eventsSkipped++;
        continue;
      }
      normalized.push(await withImageMeta(parsed));
    } catch (err) {
      const msg = `Failed to process event ${ev.id}: ${err}`;
      console.error(`[${SOURCE}] ${msg}`);
      errors.push(msg);
    }
  }

  console.log(`[${SOURCE}] Parsed ${normalized.length}, skipped ${eventsSkipped}`);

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

  return {
    eventsProcessed: tribeEvents.length,
    eventsUpserted,
    eventsSkipped,
    errors,
    durationMs,
  };
}

export async function run(env: Env): Promise<void> {
  console.log(`[${SOURCE}] Scraper started`);
  await scrapeSocialWork(env);
}
