// Regular org membership helpers (LOOP-336). The routes live in
// routes/orgs.worker.ts; this file holds what more than one place needs --
// the officer backfill statement every org_members write pairs with, the
// viewer's state for the org page, and the two notifications.
//
// org_members is the officer team; org_memberships is everyone who is "in"
// the org, officers included (migration 0030).

import { ACTIVITY_WINDOW_DAYS, type MembershipState } from '../../../shared/orgMembership';
import { insertNotifications } from './notifications';

export const ORG_JOIN_REQUEST_NOTIFICATION = 'org_join_request';
export const ORG_JOIN_APPROVED_NOTIFICATION = 'org_join_approved';

/**
 * The membership row every officer has. Paired with each org_members insert
 * (claim, invite redemption) so "officers are members" holds for officers
 * added after the 0030 backfill too. OR IGNORE: someone who was already a
 * regular member keeps their original source and joined_at -- becoming an
 * officer doesn't rewrite when they joined.
 */
export function officerMembershipStatement(
  db: D1Database,
  orgId: number,
  userId: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'officer')`,
    )
    .bind(orgId, userId);
}

export interface ViewerMembership {
  state: MembershipState;
  source: string | null;
  joined_at: string | null;
  /** The pending request, when state is 'pending'. */
  request_id: number | null;
  requested_at: string | null;
  /**
   * 'in_app' | 'external' for a pending request (migration 0039), so the org
   * page can say "Waiting for an officer to confirm your application" rather
   * than "Request sent". null otherwise.
   */
  request_source: string | null;
}

export async function viewerMembership(
  db: D1Database,
  orgId: number,
  userId: number,
): Promise<ViewerMembership> {
  const row = await db
    .prepare(
      `SELECT m.source, m.joined_at,
              (SELECT r.id FROM org_join_requests r
                WHERE r.org_id = ? AND r.user_id = ? AND r.status = 'pending') AS request_id,
              (SELECT r.created_at FROM org_join_requests r
                WHERE r.org_id = ? AND r.user_id = ? AND r.status = 'pending') AS requested_at,
              (SELECT r.source FROM org_join_requests r
                WHERE r.org_id = ? AND r.user_id = ? AND r.status = 'pending') AS request_source
         FROM (SELECT 1) one
         LEFT JOIN org_memberships m ON m.org_id = ? AND m.user_id = ? AND m.status = 'active'`,
    )
    .bind(orgId, userId, orgId, userId, orgId, userId, orgId, userId)
    .first<{
      source: string | null;
      joined_at: string | null;
      request_id: number | null;
      requested_at: string | null;
      request_source: string | null;
    }>();

  if (row?.source) {
    return {
      state: 'member',
      source: row.source,
      joined_at: row.joined_at,
      request_id: null,
      requested_at: null,
      request_source: null,
    };
  }
  if (row?.request_id) {
    return {
      state: 'pending',
      source: null,
      joined_at: null,
      request_id: Number(row.request_id),
      requested_at: row.requested_at,
      request_source: row.request_source ?? 'in_app',
    };
  }
  return {
    state: 'none',
    source: null,
    joined_at: null,
    request_id: null,
    requested_at: null,
    request_source: null,
  };
}

/**
 * Tell the org's ADMINS someone asked to join. Admins only, because only
 * admins can approve (people management is admin-only, LOOP-359 brief) -- an
 * editor notified of a request they cannot act on is noise. Gated by the org's
 * notify_join_requests toggle. Returns how many were written.
 */
export async function notifyAdminsOfJoinRequest(
  db: D1Database,
  orgId: number,
  requesterId: number,
  source: 'in_app' | 'external' = 'in_app',
): Promise<number> {
  const org = await db
    .prepare('SELECT name, profile_picture, notify_join_requests FROM organizations WHERE id = ?')
    .bind(orgId)
    .first<{ name: string; profile_picture: string | null; notify_join_requests: number }>();
  if (!org || Number(org.notify_join_requests) !== 1) return 0;

  const requester = await db
    .prepare('SELECT first_name, last_name FROM users WHERE id = ?')
    .bind(requesterId)
    .first<{ first_name: string | null; last_name: string | null }>();
  const name =
    [requester?.first_name, requester?.last_name].filter(Boolean).join(' ').trim() || 'Someone';

  const { results } = await db
    .prepare(`SELECT user_id FROM org_members WHERE org_id = ? AND role = 'admin' AND user_id <> ?`)
    .bind(orgId, requesterId)
    .all<{ user_id: number }>();

  return insertNotifications(
    db,
    (results ?? []).map((r) => ({
      userId: Number(r.user_id),
      type: ORG_JOIN_REQUEST_NOTIFICATION,
      title: org.name,
      // An external confirmation reads differently: the admin's job is to
      // check the org's own form for them, not to read an answer here.
      subtitle: source === 'external' ? `${name} says they applied` : `${name} asked to join`,
      avatarUrl: org.profile_picture,
      thumbnailUrl: null,
      eventId: null,
      orgId,
    })),
  );
}

/** The "You're in" notification for an approved requester. */
export function joinApprovedNotificationStatement(
  db: D1Database,
  userId: number,
  org: { id: number; name: string; profile_picture: string | null },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO notifications (user_id, type, title, subtitle, avatar_url, org_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      userId,
      ORG_JOIN_APPROVED_NOTIFICATION,
      org.name,
      'Your request to join was approved',
      org.profile_picture,
      org.id,
    );
}

/**
 * Check-ins per member at THIS org's events in the activity window, as a
 * correlated subquery over member alias `m`. Counts distinct events, which the
 * event_attendance PK already guarantees per user.
 */
export const MEMBER_CHECKINS_SQL = `(
  SELECT COUNT(*) FROM event_attendance a
    JOIN events e ON e.id = a.event_id
   WHERE a.user_id = m.user_id
     AND e.host_organization_id = m.org_id
     AND a.checked_in_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${ACTIVITY_WINDOW_DAYS} days')
)`;
