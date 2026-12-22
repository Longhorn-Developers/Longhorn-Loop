/**
 * Category filter chips on the profile's My Events section (Figma "Profile
 * Main" frame): All / General / Academic / Social.
 *
 * These are NOT the interest buckets in shared/taxonomy.ts — they're a
 * coarser grouping the design uses to keep the chip row to four items. Each
 * chip maps to a set of bucket ids, so the filter is expressed against the
 * classifier's existing event_tags rows rather than needing new data.
 *
 * Since LOOP-274 an event can also carry the creator's own event_type (the
 * Create Event wizard's picker, shared/eventTypes.ts), and that wins when it
 * is set: the person who posted a workshop knows it is a workshop better than
 * a keyword match on its description does. The bucket mapping below is the
 * fallback for every event without one -- all scraped events, and anything
 * created before migration 0027. The four chips themselves are unchanged;
 * design has not yet confirmed whether a real event type should reshape them.
 *
 * Dependency-free so both the client (chip state) and the Worker (the SQL
 * filter) derive from the same mapping and can't drift.
 */

import { EVENT_TYPE_IDS, PROFILE_FILTER_BY_EVENT_TYPE, type EventTypeId } from './eventTypes';
import { TAXONOMY_BUCKETS, type BucketId } from './taxonomy';

export type ProfileEventFilter = 'all' | 'general' | 'academic' | 'social';

export const PROFILE_EVENT_FILTERS: ProfileEventFilter[] = ['all', 'general', 'academic', 'social'];

export const PROFILE_EVENT_FILTER_LABELS: Record<ProfileEventFilter, string> = {
  all: 'All',
  general: 'General',
  academic: 'Academic',
  social: 'Social',
};

/**
 * Buckets that read as "academic" to a student browsing their own events.
 *
 * Only ids that exist in shared/taxonomy.ts. This list used to also name
 * 'science' and 'business', which are not buckets and so never appear in
 * event_tags.bucket_id: they matched nothing while reading like coverage
 * (fixed in LOOP-274). Science and business events land under education /
 * tech, which are still here.
 *
 * Typed as BucketId (LOOP-297) so that can't happen again: an id that isn't in
 * the taxonomy — a typo, or a bucket renamed or removed there — fails
 * `npm run typecheck` here, which CI runs, rather than silently matching no
 * rows. (test_profile_events_sql.ts asserts the same thing, but CI does not run
 * the server suite.)
 */
const ACADEMIC_BUCKETS: readonly BucketId[] = ['education', 'tech'];

/** Buckets that read as "social". */
const SOCIAL_BUCKETS: readonly BucketId[] = ['social', 'nightlife', 'food', 'gaming'];

/**
 * Bucket ids a filter matches.
 *
 * `general` is the complement of the other two rather than its own list, so a
 * bucket added to shared/taxonomy.ts lands somewhere automatically instead of
 * silently disappearing from every chip but All.
 */
export function bucketsForFilter(filter: ProfileEventFilter): string[] {
  switch (filter) {
    // Copies, so callers still get the plain mutable string[] they always have
    // while the lists themselves stay read-only and BucketId-typed.
    case 'academic':
      return [...ACADEMIC_BUCKETS];
    case 'social':
      return [...SOCIAL_BUCKETS];
    case 'general': {
      // Widened to string: this compares against every taxonomy id, which is the
      // point of `general` being the complement.
      const claimed = new Set<string>([...ACADEMIC_BUCKETS, ...SOCIAL_BUCKETS]);
      return TAXONOMY_BUCKETS.map((b) => b.id).filter((id) => !claimed.has(id));
    }
    case 'all':
    default:
      return [];
  }
}

/**
 * Event types (shared/eventTypes.ts) a filter matches (LOOP-274).
 *
 * Empty for `all`, same as bucketsForFilter. Every type maps to exactly one
 * chip, so -- unlike buckets -- `general` needs no complement trick: the
 * Record in eventTypes.ts refuses to compile with a type left out.
 */
export function eventTypesForFilter(filter: ProfileEventFilter): EventTypeId[] {
  if (filter === 'all') return [];
  return EVENT_TYPE_IDS.filter((id) => PROFILE_FILTER_BY_EVENT_TYPE[id] === filter);
}

export function isProfileEventFilter(value: string): value is ProfileEventFilter {
  return (PROFILE_EVENT_FILTERS as string[]).includes(value);
}

/** Which collection of the user's events a tab shows. */
export type ProfileEventTab = 'going' | 'saved' | 'posted';

export const PROFILE_EVENT_TABS: ProfileEventTab[] = ['going', 'saved', 'posted'];

export function isProfileEventTab(value: string): value is ProfileEventTab {
  return (PROFILE_EVENT_TABS as string[]).includes(value);
}

/**
 * The segmented toggle on a PUBLIC profile — someone else's, or an org's
 * (LOOP-180).
 *
 * Deliberately a different axis from ProfileEventTab above. Going / Saved /
 * Posted are three relationships the OWNER has to an event, and two of them
 * are nobody else's business: showing a stranger what you have saved would
 * turn a bookmark into a broadcast. A visitor gets the one collection that was
 * already public — what this account posted — split by time instead.
 */
export type PublicProfileTab = 'upcoming' | 'past';

export const PUBLIC_PROFILE_TABS: PublicProfileTab[] = ['upcoming', 'past'];

export const PUBLIC_PROFILE_TAB_LABELS: Record<PublicProfileTab, string> = {
  upcoming: 'Upcoming',
  past: 'Past',
};

export function isPublicProfileTab(value: string): value is PublicProfileTab {
  return (PUBLIC_PROFILE_TABS as string[]).includes(value);
}
