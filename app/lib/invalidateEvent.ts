// One place where "this event is gone for me" is written into the cache.
//
// Deleting an event (Profile > Posted, the org console's Events tab) and
// reporting one (event/[id]/report) used to each invalidate a different, partial
// set of keys -- Profile dropped user.*, the console dropped its own org list,
// the report screen dropped events.lists(), which no event-carrying screen has
// used since Home and Explore moved to /feed/*. Nobody touched feed.*, so the
// event stayed in Home, Explore and View All until the 30s staleTime ran out
// AND the screen happened to refetch, and tapping it opened a 404.
//
// removeEventEverywhere does two things, in this order:
//   1. Prunes the id out of every cached list that can hold it, synchronously,
//      so the card is gone on the very next render instead of after a round trip.
//   2. Invalidates the same lists, so the server stays the source of truth for
//      counts, ranking and whatever moved up to fill the gap.
// The ordering matters: invalidateQueries cancels any in-flight refetch by
// default (cancelRefetch), so a fetch that started BEFORE the delete can't land
// afterwards and put the stale row back.

import {
  events as eventsKeys,
  feed as feedKeys,
  org as orgKeys,
  saved as savedKeys,
  user as userKeys,
} from '@/app/lib/queryKeys';
import type { Query, QueryClient } from '@tanstack/react-query';

type EventId = number | string;

// Property names that hold a list of EVENTS in the responses we prune. Kept
// explicit rather than "any array of objects with an id": an event row can
// itself carry id-bearing arrays (attendee faces are user ids), and a generic
// walk would delete a face whose user id happened to equal the event id.
const EVENT_ARRAY_KEYS = new Set(['events', 'weeklyTop']);
// Containers we descend through to reach those lists: /feed/home's
// `sections: [{ events }]`, and `pages: [{ events }]` for any list that is (or
// later becomes) a useInfiniteQuery.
const CONTAINER_ARRAY_KEYS = new Set(['sections', 'pages']);

/**
 * Returns `data` with `eventId` removed from every event list in it, or the SAME
 * reference when nothing matched. Returning the original object matters: a new
 * reference for an unchanged cache entry would re-render every screen reading
 * it, for every list in the cache, on every delete.
 */
function pruneEvent(data: unknown, eventId: string): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const obj = data as Record<string, unknown>;
  let next: Record<string, unknown> | null = null;

  for (const [key, value] of Object.entries(obj)) {
    if (!Array.isArray(value)) continue;
    let replaced: unknown[] | null = null;

    if (EVENT_ARRAY_KEYS.has(key)) {
      // String() both sides: cached rows carry numeric ids, but callers have
      // the route param (a string) as often as the row.
      const kept = value.filter(
        (row) =>
          !(row && typeof row === 'object' && String((row as { id?: unknown }).id) === eventId),
      );
      if (kept.length !== value.length) replaced = kept;
    } else if (CONTAINER_ARRAY_KEYS.has(key)) {
      const mapped = value.map((item) => pruneEvent(item, eventId));
      if (mapped.some((item, i) => item !== value[i])) replaced = mapped;
    }

    if (replaced) {
      next ??= { ...obj };
      next[key] = replaced;
    }
  }

  return next ?? data;
}

// Per-entity event lists whose owner id we don't know at the call site (the
// org that hosted it, the profile it was opened from). Matched on the key's
// shape, which is fixed by queryKeys.ts: org.eventsAll(id) / publicEventsAll(id)
// are ['org', 'events' | 'public-events', id, ...] and user.publicEventsAll(id)
// is ['user', 'public-events', id, ...].
const [ORG_ROOT] = orgKeys.all;
const [USER_ROOT] = userKeys.all;
const ORG_EVENTS_SEGMENT = orgKeys.eventsAll(0)[1];
const ORG_PUBLIC_EVENTS_SEGMENT = orgKeys.publicEventsAll(0)[1];
const USER_PUBLIC_EVENTS_SEGMENT = userKeys.publicEventsAll(0)[1];

function isPerEntityEventList(query: Query): boolean {
  const [root, segment] = query.queryKey;
  return (
    (root === ORG_ROOT &&
      (segment === ORG_EVENTS_SEGMENT || segment === ORG_PUBLIC_EVENTS_SEGMENT)) ||
    (root === USER_ROOT && segment === USER_PUBLIC_EVENTS_SEGMENT)
  );
}

// Fixed prefixes: Home / Explore / View All (feed.*), View All's raw /events
// lists, the bookmark id set, and Profile's My Events grid (Saved / Going /
// Posted tabs all hang off myEventsAll).
const LIST_PREFIXES = [feedKeys.all, eventsKeys.lists(), savedKeys.list(), userKeys.myEventsAll()];

function startsWith(key: readonly unknown[], prefix: readonly unknown[]): boolean {
  return prefix.every((part, i) => key[i] === part);
}

function isEventList(query: Query): boolean {
  return (
    LIST_PREFIXES.some((prefix) => startsWith(query.queryKey, prefix)) ||
    isPerEntityEventList(query)
  );
}

/**
 * Prune + refetch every list that can show `eventId`, but leave its detail
 * query alone. The event detail screen calls this when its own fetch 404s:
 * removing the detail entry it is subscribed to would just make it refetch.
 */
export function pruneEventFromLists(queryClient: QueryClient, eventId: EventId): void {
  const id = String(eventId);
  // Not setQueriesData: it writes back every match, and setQueryData with an
  // unchanged value still bumps dataUpdatedAt and notifies observers. Only the
  // lists that actually held the event are written.
  for (const query of queryClient.getQueryCache().findAll({ predicate: isEventList })) {
    const old = query.state.data;
    const next = pruneEvent(old, id);
    if (next !== old) queryClient.setQueryData(query.queryKey, next);
  }
  // One predicate pass rather than six invalidate calls: same set of queries,
  // and each matching query refetches once even if two prefixes overlap.
  void queryClient.invalidateQueries({ predicate: isEventList });
}

/**
 * The event has been deleted or reported: take it out of every list now, have
 * the lists refetch, and drop the cached detail (plus attendees, check-in,
 * feedback -- they all hang off events.detail(id)) so no screen can open a
 * ghost copy of it from cache.
 */
export function removeEventEverywhere(queryClient: QueryClient, eventId: EventId): void {
  pruneEventFromLists(queryClient, eventId);
  queryClient.removeQueries({ queryKey: eventsKeys.detail(eventId) });
}

// ---------------------------------------------------------------------------
// Session-hidden events (reports).
//
// The feeds and GET /events/:id hide an event from the user who reported it
// (server/src/routes/feed.worker.ts loadCandidates, events.worker.ts GET /:id),
// but GET /users/me/events -- Profile's Saved and Going tabs -- does not filter
// event_reports, so after the refetch above a reported event that was saved or
// RSVP'd comes straight back, and tapping it 404s. Until that endpoint filters
// reports itself, the ids reported this session are remembered here and the
// Profile grid filters them out (see its eventsQuery `select`). Module memory,
// not storage: a cold start re-reads the server, which is where the real fix
// belongs.
const hiddenEventIds = new Set<string>();

/** Records a report so lists the server doesn't filter can hide the event. */
export function hideEventForSession(eventId: EventId): void {
  hiddenEventIds.add(String(eventId));
}

export function isEventHiddenForSession(eventId: EventId): boolean {
  return hiddenEventIds.has(String(eventId));
}
