// Which events go in the feed's fixed slots (LOOP-273): Explore's "Trending
// this week" carousel and Home's Upcoming row. These are pure functions over
// the candidate pool feed.worker.ts has already loaded, so the rules can be
// tested without a database and each route still loads the pool only once.

import { popularityScore, type ScorableEvent, type UserInterest } from './scoring';

/** How many cards Explore's "Trending this week" carousel shows. */
export const WEEKLY_TOP_SIZE = 5;

/**
 * How many campus-wide events GET /feed/explore returns. The carousel shows the
 * first WEEKLY_TOP_SIZE, and "See all" shows the whole list.
 */
export const WEEKLY_TOP_LIMIT = 20;

/** The window "this week" means: from now through the next 7 days. */
export const WEEKLY_TOP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Sources whose every event is a campus-wide draw. Only athletics for now:
 * a home game is open to every student, whatever their interests.
 *
 * texas_today (the university news calendar) is deliberately NOT here. It
 * sounds campus-wide, but it lists over a thousand events in 60 days (see
 * LOOP-309), most of them departmental lectures, so letting the source qualify
 * would flood the carousel with exactly the small events this excludes.
 */
export const CAMPUS_WIDE_SOURCES: ReadonlySet<string> = new Set(['texas_athletics']);

/**
 * Taxonomy tags (shared/taxonomy.ts) that mark an event as campus-wide no
 * matter who posted it: things a large share of students go to regardless of
 * what they picked during onboarding. A test checks that every name here
 * still exists in the taxonomy, so a renamed tag can't quietly empty the
 * carousel.
 */
export const CAMPUS_WIDE_TAGS: ReadonlySet<string> = new Set([
  'Career Fairs',
  'Watch Parties & Game Day',
  'Food Festivals',
  'Hackathons & Tech Conferences',
]);

function startMs(event: ScorableEvent): number {
  return new Date(event.start_datetime).getTime();
}

/**
 * How strongly an event qualifies as campus-wide. 0 means it doesn't qualify,
 * and the carousel never shows it.
 *
 *   3  hand-featured (events.is_featured). Editorial judgement beats any rule.
 *   2  from a campus-wide source: a home football or soccer game.
 *   1  tagged with a campus-wide tag: a career fair, a game-day watch party, a
 *      food festival, a hackathon.
 */
export function campusWideTier(event: ScorableEvent & { source?: unknown }): number {
  if (event.is_featured) return 3;
  if (typeof event.source === 'string' && CAMPUS_WIDE_SOURCES.has(event.source)) return 2;
  if (event.scoredTags.some((t) => CAMPUS_WIDE_TAGS.has(t.tag))) return 1;
  return 0;
}

/**
 * Explore's "Trending this week": big campus-wide events, the same for every
 * viewer. It is not personalized on purpose. Football, a career fair and a
 * food festival are worth knowing about whatever interests you picked; the
 * personalized feed is everywhere else on the page.
 *
 * Only campus-wide events qualify (campusWideTier > 0). The list is short, or
 * even empty, in a quiet week, rather than padded with ordinary events.
 * Ordered by:
 *   1. tier: featured, then athletics, then campus-wide tags;
 *   2. popularity, the feed's RSVP 3 / save 2 / view 1 blend. With little real
 *      engagement yet this mostly ties at 0, so
 *   3. the soonest start decides.
 *
 * Only events starting after now and within WEEKLY_TOP_WINDOW_MS. One that has
 * already started is not something to spotlight; it may be half over.
 */
export function selectWeeklyTop<T extends ScorableEvent & { source?: unknown }>(
  events: T[],
  nowMs: number,
  size = WEEKLY_TOP_LIMIT,
): T[] {
  const horizon = nowMs + WEEKLY_TOP_WINDOW_MS;
  return events
    .filter((e) => {
      const s = startMs(e);
      return Number.isFinite(s) && s > nowMs && s <= horizon;
    })
    .map((event) => ({
      event,
      tier: campusWideTier(event),
      popularity: popularityScore(event),
      start: startMs(event),
    }))
    .filter((entry) => entry.tier > 0)
    .sort(
      (a, b) =>
        b.tier - a.tier ||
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
