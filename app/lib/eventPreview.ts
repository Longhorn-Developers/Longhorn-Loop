// What we already know about an event before its detail request answers.
//
// Every card that opens an event was drawn from some list the app has already
// fetched (Home's feed, Explore, saved, an org's events, view-all), so the
// QueryClient is usually holding that event's title, flyer and start time. The
// event screen shows those straight away in its loading skeleton — the way the
// YouTube app opens a video page with the thumbnail and title already in place
// — and only the rest of the page waits on GET /events/:id.
//
// Deliberately a PREVIEW, not placeholderData for the detail query: list rows
// are a different, smaller shape than EventDetail, and handing one to the full
// screen would render it half-empty (no org, no counts) and then jump. The
// skeleton uses just these three fields and nothing else.
//
// The search is a bounded walk over cached data (lists, infinite-query pages,
// feed sections). Cheap: it runs once per screen open, over a few hundred rows.

import type { QueryClient } from '@tanstack/react-query';

export type EventPreview = {
  title: string;
  image_url: string | null;
  image_aspect_ratio: string | null;
  start_datetime: string | null;
};

/** How deep to follow nested arrays/objects; feed responses nest 3-4 deep. */
const MAX_DEPTH = 6;

function asPreview(value: Record<string, unknown>): EventPreview | null {
  if (typeof value.title !== 'string') return null;
  return {
    title: value.title,
    image_url: typeof value.image_url === 'string' ? value.image_url : null,
    image_aspect_ratio:
      typeof value.image_aspect_ratio === 'string' ? value.image_aspect_ratio : null,
    start_datetime: typeof value.start_datetime === 'string' ? value.start_datetime : null,
  };
}

function search(node: unknown, id: number, depth: number): EventPreview | null {
  if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = search(item, id, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const record = node as Record<string, unknown>;
  // An event row: numeric id plus a title. Orgs and users have ids too, but
  // they carry `name`, not `title`, so they never match.
  if (Number(record.id) === id && 'start_datetime' in record) {
    const preview = asPreview(record);
    if (preview) return preview;
  }
  for (const value of Object.values(record)) {
    if (value !== null && typeof value === 'object') {
      const hit = search(value, id, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** The event's title / flyer / time from any cached list, or null if none has it. */
export function findCachedEventPreview(
  queryClient: QueryClient,
  eventId: string | number | undefined,
): EventPreview | null {
  const id = Number(eventId);
  if (!Number.isInteger(id) || id <= 0) return null;
  for (const query of queryClient.getQueryCache().getAll()) {
    const hit = search(query.state.data, id, 0);
    if (hit) return hit;
  }
  return null;
}
