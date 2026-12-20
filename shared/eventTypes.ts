/**
 * The "Event type" picker in the Create Event wizard (LOOP-274).
 *
 * The wizard has always asked this and sent the answer as `event_type`, but
 * until LOOP-274 the Worker never read it. It now lands in events.event_type
 * (migration 0027), and the profile / org-console chip filter prefers it over
 * guessing from the classifier's interest-bucket tags.
 *
 * This file is the single list: the client renders the picker from it, the
 * Worker validates against it, and the chip mapping below derives from it.
 * Dependency-free (type-only import aside) so both sides can import it.
 */

import type { ProfileEventFilter } from './profileEventFilters';

export type EventTypeId =
  | 'general_meeting'
  | 'social'
  | 'career'
  | 'workshop'
  | 'performance'
  | 'fundraiser'
  | 'sports'
  | 'other';

/**
 * Picker order and labels. Sentence case since LOOP-397, matching the
 * refreshed create wizard's chips ("General meeting"); the wizard is the only
 * place these labels are drawn. The ids -- what the Worker stores -- are
 * unchanged.
 */
export const EVENT_TYPES: { id: EventTypeId; label: string }[] = [
  { id: 'general_meeting', label: 'General meeting' },
  { id: 'social', label: 'Social' },
  { id: 'career', label: 'Career' },
  { id: 'workshop', label: 'Workshop' },
  { id: 'performance', label: 'Performance' },
  { id: 'fundraiser', label: 'Fundraiser' },
  { id: 'sports', label: 'Sports' },
  { id: 'other', label: 'Other' },
];

export const EVENT_TYPE_IDS: EventTypeId[] = EVENT_TYPES.map((t) => t.id);

export function isEventType(value: unknown): value is EventTypeId {
  return typeof value === 'string' && (EVENT_TYPE_IDS as string[]).includes(value);
}

/**
 * Which profile chip (General / Academic / Social) each event type files under.
 *
 * Design has not signed off on how the eight wizard types relate to the four
 * chips -- or on whether the chips themselves survive now that a real type
 * exists -- so the chip row is left exactly as it was and this mapping is the
 * engineering default:
 *
 *   - workshop, career -> academic. Both are about learning or a job, which is
 *     what a student scanning for "academic" means; it is also where the
 *     tag-based fallback puts education / tech events.
 *   - social, performance, sports, fundraiser -> social. Things you go to with
 *     friends. Fundraisers are bake sales and benefit nights far more often
 *     than anything resembling a lecture.
 *   - general_meeting, other -> general. A GM is an org's business meeting,
 *     and "other" is by definition unclassified; General is the chip that
 *     already means "neither of the other two".
 *
 * Typed as a full Record so adding a type to EventTypeId is a compile error
 * here until someone decides where it goes, rather than the new type silently
 * vanishing from every chip but All.
 */
export const PROFILE_FILTER_BY_EVENT_TYPE: Record<
  EventTypeId,
  Exclude<ProfileEventFilter, 'all'>
> = {
  workshop: 'academic',
  career: 'academic',
  social: 'social',
  performance: 'social',
  sports: 'social',
  fundraiser: 'social',
  general_meeting: 'general',
  other: 'general',
};
