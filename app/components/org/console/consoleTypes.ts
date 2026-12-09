// Response shapes the org console reads (LOOP-359). One place, because the
// Overview and Events tabs read the SAME GET /orgs/:orgId/events?tab=upcoming
// cache entry and must agree on what is in it.

import type { OrgEventTab } from '@/shared/eventStatus';

/** One row of GET /orgs/:orgId/events. */
export interface OrgEvent {
  id: number;
  title: string;
  description: string | null;
  /** Null for an undated draft (LOOP-360: the column stores '', the API says null). */
  start_datetime: string | null;
  end_datetime: string | null;
  location_short: string | null;
  location_full: string | null;
  image_url: string | null;
  theme: string | null;
  /** Prefills the edit overlay's RSVP field (LOOP-282). */
  rsvp_url: string | null;
  view_count: number;
  /** Going only since LOOP-360; Maybe is maybe_count. */
  rsvp_count: number;
  save_count: number;
  maybe_count: number;
  /** Null = no limit. */
  capacity: number | null;
  /** event_attendance rows (LOOP-363). The Past card's "N attended". */
  checkin_count: number;
  /** 'active' | 'draft' | 'cancelled'. */
  status: string | null;
  is_draft: boolean;
  /** SQLite datetime('now') — see parseServerDate. */
  updated_at: string | null;
  /** Taxonomy bucket the edit overlay's tag picker opens on; null if untagged. */
  discovery_bucket: string | null;
  tags: string[];
  /** Server-computed (PAST_EVENT_CONDITION); end_datetime is nullable on scraped events. */
  is_past: boolean;
}

// Shared with the Worker's ?tab= validation, so the two cannot disagree.
export type { OrgEventTab };

export interface OrgEventsResponse {
  tab: OrgEventTab | null;
  counts: Record<OrgEventTab, number>;
  events: OrgEvent[];
  role: 'admin' | 'editor';
  can_manage: boolean;
}

/** GET /orgs/:orgId/join-requests (LOOP-336), only the fields the console reads. */
export interface JoinRequestsResponse {
  requests: { id: number; created_at: string; user: { first_name: string; last_name: string } }[];
  counts: { pending: number };
  can_manage: boolean;
}

/** GET /orgs/:orgId/memberships (LOOP-336), only the counts. */
export interface MembershipsResponse {
  counts: { all: number; active: number; casual: number; inactive: number };
}

/**
 * Hide cancelled rows.
 *
 * DELETE /events/:id cancels rather than removing (LOOP-277: attendees are
 * told it was CANCELLED), and GET /orgs/:orgId/events only filters drafts and
 * archives — so a deleted event would otherwise reappear in Upcoming or, for
 * an undated draft whose start is '', in Past. Filtered here so the list never
 * shows something the officer just deleted; the tab COUNTS still include
 * cancelled rows until the route excludes them server-side.
 */
export function withoutCancelled(events: OrgEvent[]): OrgEvent[] {
  return events.filter((event) => event.status !== 'cancelled');
}
