// HornsLink scraper. Public discovery API, no auth.
// API:   https://utexas.campuslabs.com/engage/api/discovery/event/search
// Images: https://se-images.campuslabs.com/clink/images/
//
// WHAT IS LEFT OUT, AND WHY (LOOP-310). This scraper was switched off for
// filling the feed with club meetings. Most of that was repetition: the 30 days
// from 2026-09-14 held 1,091 events, but only 441 org + title pairs, because a
// weekly meeting is listed once per week. So:
//   - a series is stored one date at a time, the next one (seriesKey);
//   - an "event" longer than MAX_EVENT_DAYS is dropped. Those are a semester
//     of meetings entered as one block, and would sit in the feed for weeks.
// One-offs are kept, however small the club: that is what the app is for.
// It is also the only source that says which org hosts an event, so org pages
// have nothing on them without it.

import { ingestEvents } from '../events/ingest';
import {
  buildAbsoluteUrl,
  classifyAspectRatio,
  parseCoordinate,
  truncateLocation,
} from '../events/normalize';
import { fetchWithRetry, sleep } from '../events/polite-fetch';
import type { NormalizedEvent } from '../events/types';
import type { Env } from '../worker';
import { htmlToText, inferVenueType } from './helpers';

// Types

export interface HornsLinkEvent {
  id: string;
  institutionId: number;
  organizationId: number;
  organizationName: string;
  organizationProfilePicture: string | null;
  organizationNames: string[];
  name: string;
  description: string;
  location: string | null;
  startsOn: string;
  endsOn: string | null;
  imagePath: string | null;
  theme: string | null;
  categoryIds: string[];
  categoryNames: string[];
  benefitNames: string[];
  visibility: string;
  status: string;
  latitude: string | null;
  longitude: string | null;
  rsvpTotal: number;
  '@search.score': number;
}

interface HornsLinkSearchResponse {
  '@odata.count': number;
  value: HornsLinkEvent[];
}

interface ScraperResult {
  eventsProcessed: number;
  eventsInserted: number;
  eventsUpdated: number;
  eventsSkipped: number;
  errors: string[];
  durationMs: number;
}

// Constants

const HORNSLINK_API_BASE = 'https://utexas.campuslabs.com/engage/api/discovery/event/search';
const HORNSLINK_EVENT_URL_BASE = 'https://utexas.campuslabs.com/engage/event/';
const IMAGE_BASE_URL = 'https://se-images.campuslabs.com/clink/images/';

// The API's largest page. Bigger values are cut to this.
const PAGE_SIZE = 100;
// 1,500 listings, room above the ~1,100 of a busy September; about 430 of those
// survive the filter. This is the cron's limit as well: the cron calls the
// manual route with no options, not run() below.
const MAX_PAGES = 15;
const REQUEST_DELAY_MS = 500;
const DAYS_AHEAD = 30;

// Two nights away is an event; three weeks of "General Meeting" is not.
const MAX_EVENT_DAYS = 3;
// Results are ordered by endsOn asc, so if a run stops early the soonest events
// are in and the rest wait six hours. A minute, since most of it is waiting on
// HornsLink and on tagging, neither of which is CPU time.
const TIME_BUDGET_MS = 60_000;

// Helpers

function buildSearchUrl(page: number): string {
  const now = new Date();
  const endDate = new Date(now.getTime() + DAYS_AHEAD * 24 * 60 * 60 * 1000);

  const params = new URLSearchParams({
    endsAfter: now.toISOString(),
    endsBefore: endDate.toISOString(),
    orderByField: 'endsOn',
    orderByDirection: 'ascending',
    status: 'Approved',
    take: PAGE_SIZE.toString(),
    skip: (page * PAGE_SIZE).toString(),
  });

  return `${HORNSLINK_API_BASE}?${params.toString()}`;
}

// Filter

/**
 * What makes two listings the same series: same org, same title once case,
 * spacing and a "#4" are ignored ("Poker Meeting #1", "Poker Meeting #2").
 * Only "#" numbers go, since "Group 2" and "Group 3" can be different things.
 */
export function seriesKey(raw: Pick<HornsLinkEvent, 'organizationId' | 'name'>): string {
  const title = raw.name
    .toLowerCase()
    .replace(/#\s*\d+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return `${raw.organizationId}|${title}`;
}

/**
 * Drops repeats and semester-long blocks. `seen` carries across pages, and the
 * API returns soonest first, so the first of a series is its next date. When
 * that one has passed, a later run stores the one after.
 */
export function filterListings(
  listings: HornsLinkEvent[],
  seen: Set<string>,
  cutoffMs: number,
): HornsLinkEvent[] {
  return listings.filter((raw) => {
    const start = new Date(raw.startsOn).getTime();
    // An unreadable start goes through, so ingest can report it by name.
    if (start > cutoffMs) return false;
    const end = raw.endsOn ? new Date(raw.endsOn).getTime() : start;
    // Before `seen`: a bad block must not stand in for the real meetings.
    if (end - start > MAX_EVENT_DAYS * 24 * 60 * 60 * 1000) return false;
    const key = seriesKey(raw);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Normalize

function toNormalizedEvent(raw: HornsLinkEvent): NormalizedEvent {
  const imageUrl = buildAbsoluteUrl(IMAGE_BASE_URL, raw.imagePath);
  const profilePicture = buildAbsoluteUrl(IMAGE_BASE_URL, raw.organizationProfilePicture);

  const categories = raw.categoryIds.map((id, i) => ({
    id,
    name: raw.categoryNames[i] ?? null,
  }));

  return {
    source: 'hornslink',
    sourceEventId: raw.id,
    title: raw.name.trim(),
    // Not stripHtml: these are rich text, and it joins paragraphs ("7pm.Join us").
    description: raw.description ? htmlToText(raw.description) || null : null,
    startDatetime: raw.startsOn,
    endDatetime: raw.endsOn,
    venueType: inferVenueType(raw.location, null),
    locationShort: truncateLocation(raw.location),
    locationFull: raw.location,
    latitude: parseCoordinate(raw.latitude),
    longitude: parseCoordinate(raw.longitude),
    organization: {
      sourceOrgId: raw.organizationId,
      name: raw.organizationName,
      profilePicture,
    },
    eventUrl: `${HORNSLINK_EVENT_URL_BASE}${raw.id}`,
    rsvpUrl: null,
    imageUrl,
    imageAspectRatio: classifyAspectRatio(null, null, !!imageUrl),
    imageWidth: null,
    imageHeight: null,
    imageMimeType: null,
    imageAltText: null,
    theme: raw.theme,
    visibility: raw.visibility,
    rsvpTotal: raw.rsvpTotal,
    categories,
    benefits: raw.benefitNames,
  };
}

// Main scraper

export async function scrapeHornsLink(
  env: Env,
  options?: { maxPages?: number; dryRun?: boolean; timeBudgetMs?: number },
): Promise<ScraperResult> {
  const startTime = Date.now();
  const maxPages = options?.maxPages ?? MAX_PAGES;
  const dryRun = options?.dryRun ?? false;
  const timeBudgetMs = options?.timeBudgetMs ?? TIME_BUDGET_MS;
  const cutoffMs = startTime + DAYS_AHEAD * 24 * 60 * 60 * 1000;

  const result: ScraperResult = {
    eventsProcessed: 0,
    eventsInserted: 0,
    eventsUpdated: 0,
    eventsSkipped: 0,
    errors: [],
    durationMs: 0,
  };

  const seen = new Set<string>();

  console.log(`[HornsLink] Starting scrape (maxPages=${maxPages}, dryRun=${dryRun})`);

  for (let page = 0; page < maxPages; page++) {
    if (page > 0 && Date.now() - startTime > timeBudgetMs) {
      console.warn(
        `[HornsLink] Time budget (${timeBudgetMs}ms) exceeded after page ${page}, stopping early.`,
      );
      break;
    }

    try {
      const url = buildSearchUrl(page);
      console.log(`[HornsLink] Fetching page ${page + 1}/${maxPages}...`);

      const res = await fetchWithRetry(url);
      const data: HornsLinkSearchResponse = await res.json();

      if (!data.value || data.value.length === 0) {
        console.log(`[HornsLink] No more events on page ${page + 1}, stopping.`);
        break;
      }

      console.log(
        `[HornsLink] Got ${data.value.length} events (total available: ${data['@odata.count']})`,
      );

      const kept = filterListings(data.value, seen, cutoffMs);
      result.eventsProcessed += data.value.length;
      result.eventsSkipped += data.value.length - kept.length;

      if (dryRun) {
        for (const raw of kept) {
          console.log(
            `[DRY RUN] "${raw.name}" by ${raw.organizationName} @ ${raw.location || 'TBD'} on ${raw.startsOn}`,
          );
        }
      } else {
        const normalized = kept.map(toNormalizedEvent);
        const ingested = await ingestEvents(env, normalized);
        result.eventsInserted += ingested.inserted;
        result.eventsUpdated += ingested.updated;
        result.errors.push(...ingested.errors);
      }

      if (page < maxPages - 1) await sleep(REQUEST_DELAY_MS);
    } catch (err) {
      const msg = `Failed to fetch page ${page + 1}: ${err}`;
      console.error(`[HornsLink] ${msg}`);
      result.errors.push(msg);
    }
  }

  result.durationMs = Date.now() - startTime;
  console.log(
    `[HornsLink] Scrape complete: ${result.eventsProcessed} fetched, ` +
      `${result.eventsInserted + result.eventsUpdated} upserted ` +
      `(${result.eventsInserted} inserted, ${result.eventsUpdated} updated), ` +
      `${result.eventsSkipped} skipped, ${result.errors.length} errors ` +
      `in ${result.durationMs}ms`,
  );

  return result;
}

// Direct entrypoint, for the registry's shape. The cron goes through the route.
export async function run(env: Env): Promise<void> {
  console.log('[HornsLink] Cron scrape started');
  const result = await scrapeHornsLink(env);
  if (result.errors.length > 0) {
    console.error(
      `[HornsLink] Cron run had ${result.errors.length} event-level error(s):`,
      result.errors,
    );
  }
}
