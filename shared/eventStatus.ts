/**
 * Event lifecycle and RSVP vocabulary shared by the client and the Worker
 * (LOOP-360).
 *
 * events.status has carried 'active' and 'cancelled' since LOOP-277; drafts
 * add a third value rather than a new column, so every read path that already
 * asks "is this live?" keeps answering correctly with one extra exclusion.
 *
 * Dependency-free so both sides can import it.
 */

export type EventStatus = 'active' | 'draft' | 'cancelled';

/** The statuses a create / PATCH body may ask for. 'cancelled' is DELETE /events/:id. */
export const WRITABLE_EVENT_STATUSES = ['active', 'draft'] as const;
export type WritableEventStatus = (typeof WRITABLE_EVENT_STATUSES)[number];

/**
 * 'published' is accepted as a synonym for 'active' because that is the word
 * the console's Publish button uses; storing two spellings of one state would
 * make every status filter in the Worker carry both.
 */
export function parseWritableEventStatus(value: unknown): WritableEventStatus | null {
  if (value === 'published') return 'active';
  return value === 'active' || value === 'draft' ? value : null;
}

export const RSVP_STATUSES = ['going', 'maybe'] as const;
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export function isRsvpStatus(value: unknown): value is RsvpStatus {
  return value === 'going' || value === 'maybe';
}

/** GET /orgs/:orgId/events?tab= (the console's Events segmented control). */
export const ORG_EVENT_TABS = ['upcoming', 'drafts', 'past'] as const;
export type OrgEventTab = (typeof ORG_EVENT_TABS)[number];

export function isOrgEventTab(value: unknown): value is OrgEventTab {
  return value === 'upcoming' || value === 'drafts' || value === 'past';
}

/**
 * Upper bound on events.capacity. Generous on purpose -- Gregory Gym is the
 * biggest room an org books -- and only there to reject typos like 1e9.
 */
export const MAX_EVENT_CAPACITY = 100_000;
