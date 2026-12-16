// Response shapes the org console reads (LOOP-359). One place, because the
// Overview and Events tabs read the SAME GET /orgs/:orgId/events?tab=upcoming
// cache entry and must agree on what is in it.

import type { OrgEventTab } from '@/shared/eventStatus';
import type {
  ActivityLevel,
  JoinExternalConfirm,
  JoinMethod,
  JoinRequestStatus,
  JoinUrlType,
  MembershipSource,
} from '@/shared/orgMembership';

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
  /**
   * Mean headline feedback rating, one decimal, and how many rated responses
   * it is over: the Past card's "4.6 rating" pill. Null / 0 with none; absent
   * from an older Worker.
   */
  average_rating?: number | null;
  rating_count?: number;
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
  /**
   * The event's points category (LOOP-369/365 follow-up); all three null when
   * it has none. Carrying the id is what lets the edit overlay skip its
   * GET /events/:id fallback for console rows.
   */
  point_category_id: number | null;
  point_category_name: string | null;
  point_category_points: number | null;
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

/** One row of GET /orgs/:orgId/join-requests (LOOP-336). */
export interface JoinRequest {
  id: number;
  /** The screening answer, or null when the org asks none / it was optional. */
  answer: string | null;
  status: JoinRequestStatus;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: number | null;
  user: {
    id: number;
    first_name: string;
    last_name: string;
    email: string;
    year_classification: string | null;
    major: string | null;
  };
}

/** GET /orgs/:orgId/join-requests (LOOP-336). */
export interface JoinRequestsResponse {
  status?: JoinRequestStatus;
  requests: JoinRequest[];
  counts: { pending: number };
  /** Admins only: people decisions are admin-only (LOOP-359 brief). */
  can_manage: boolean;
}

/** GET / PATCH /orgs/:orgId/join-settings (LOOP-336). */
export interface JoinSettings {
  join_method: JoinMethod;
  accepting_members: boolean;
  join_question: string | null;
  join_question_required: boolean;
  join_url: string | null;
  join_url_type: JoinUrlType | null;
  join_button_label: string | null;
  join_external_confirm: JoinExternalConfirm;
  notify_join_requests: boolean;
}

export interface JoinSettingsResponse {
  settings: JoinSettings;
  can_manage?: boolean;
}

/** One row of GET /orgs/:orgId/memberships (LOOP-336; points LOOP-369). */
export interface Membership {
  user: {
    id: number;
    first_name: string;
    last_name: string;
    email: string;
    year_classification: string | null;
    major: string | null;
  };
  source: MembershipSource;
  joined_at: string;
  /** Officer role when they are also on the team, else null. */
  role: 'admin' | 'editor' | null;
  title: string | null;
  checkins_60d: number;
  activity: ActivityLevel;
  /** Both null while the org's points program is off. */
  points: number | null;
  points_status: string | null;
}

/**
 * GET /orgs/:orgId/memberships. `counts` is over the WHOLE roster, before the
 * q / activity filters, which is what lets the chips keep their numbers while
 * a search narrows the list. The People tab's count query reads only counts.
 */
export interface MembershipsResponse {
  members?: Membership[];
  counts: { all: number; active: number; casual: number; inactive: number };
  can_manage?: boolean;
  points_enabled?: boolean;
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
