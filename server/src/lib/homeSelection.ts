// Which events go in the feed's fixed slots (LOOP-273): Explore's "Trending
// this week" carousel and Home's Upcoming row. These are pure functions over
// the candidate pool feed.worker.ts has already loaded, so the rules can be
// tested without a database and each route still loads the pool only once.

import { popularityScore, type ScorableEvent, type UserInterest } from './scoring';

/** How many cards Explore's "Trending this week" carousel shows. */
export const WEEKLY_TOP_SIZE = 5;

/** The window "this week" means: from now through the next 7 days. */
export const WEEKLY_TOP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function startMs(event: ScorableEvent): number {
  return new Date(event.start_datetime).getTime();
}

/**
 * The week's top events: the same list for every viewer, not personalized.
 *
 * Hand-picked first, then popularity. The ticket's plan was "a toggle first,
 * RSVP-derived later". Both live in this one ordering, so neither needs a
 * client change:
 *
 *   1. events.is_featured = 1. The column already exists (migration 0002) and
 *      already adds a small term to every feed score. Nothing in the app writes
 *      it yet, so during beta it is set by hand with an UPDATE. That makes it
 *      the hand-pick toggle without a new column.
 *   2. The derived ranking fills the slots that are left: popularityScore, the
 *      same RSVP 3 / save 2 / view 1 blend the feed already ranks with. Once
 *      engagement is real this is "the top events of the week", and nobody has
 *      to pick anything. Until then (no event in prod has more than 5 RSVPs)
 *      most scores tie at 0, the tie-break below decides, and the list falls
 *      back to "soonest this week", which is still a fair thing to spotlight.
 *
 * Only events starting after now and within WEEKLY_TOP_WINDOW_MS. One that has
 * already started is not something to spotlight; it may be half over.
 */
export function selectWeeklyTop<T extends ScorableEvent>(
  events: T[],
  nowMs: number,
  size = WEEKLY_TOP_SIZE,
): T[] {
  const horizon = nowMs + WEEKLY_TOP_WINDOW_MS;
  return events
    .filter((e) => {
      const s = startMs(e);
      return Number.isFinite(s) && s > nowMs && s <= horizon;
    })
    .map((event) => ({
      event,
      featured: event.is_featured ? 1 : 0,
      popularity: popularityScore(event),
      start: startMs(event),
    }))
    .sort(
      (a, b) =>
        b.featured - a.featured ||
        b.popularity - a.popularity ||
        a.start - b.start ||
        a.event.id - b.event.id,
    )
    .slice(0, size)
    .map((entry) => entry.event);
}

/**
 * Home's "Upcoming" row: the soonest events from the viewer's recommendations.
 *
 * TIGHTENED (LOOP-273, "ranking surfaces events on tags only distantly related
 * to my interests"). This used to take every event matching one of the user's
 * tags OR one of their buckets, then keep the soonest. A bucket is broad: pick
 * "AI & Machine Learning" and you are in the Technology bucket, so every
 * hackathon, cybersecurity talk and IT workshop qualified as well. Being sooner,
 * they routinely pushed the actual matches off the row.
 *
 * Now an exact tag match always gets in first. Bucket-only matches only fill
 * the slots that tag matches leave empty, so a user with few exact matches
 * still sees a full row. Within whatever qualifies, chronology still wins:
 * this is "Upcoming", not "Best".
 *
 * Returns null when nothing matches at all (a signed-out viewer, or interests
 * nothing upcoming touches), so the caller can fall back to the general
 * ranking instead of showing an empty row.
 */
export function selectUpcoming<T extends ScorableEvent>(
  events: T[],
  interest: UserInterest,
  nowMs: number,
  size: number,
): T[] | null {
  const future = events.filter((e) => {
    const s = startMs(e);
    return Number.isFinite(s) && s > nowMs;
  });
  const soonestFirst = (a: T, b: T) => startMs(a) - startMs(b) || a.id - b.id;

  const tagMatches = future
    .filter((e) => e.scoredTags.some((t) => interest.tags.has(t.tag)))
    .sort(soonestFirst);
  const tagMatchIds = new Set(tagMatches.map((e) => e.id));
  const bucketOnly = future
    .filter((e) => !tagMatchIds.has(e.id) && e.bucketIds.some((b) => interest.bucketIds.has(b)))
    .sort(soonestFirst);

  if (tagMatches.length === 0 && bucketOnly.length === 0) return null;

  const picked = [...tagMatches.slice(0, size)];
  for (const e of bucketOnly) {
    if (picked.length >= size) break;
    picked.push(e);
  }
  return picked.sort(soonestFirst);
}
