// Tell an org's followers when it posts a new event (LOOP-344, the development
// half of LOOP-321).
//
// Before this, followed_org_notification_settings.paused / new_event_posts and
// user_settings.new_events were stored and returned by their settings screens
// and read by nothing -- toggles that changed no behaviour. This is the first
// reader of all three.
//
// CREATION ONLY. An edit to an event is LOOP-320's "event changed" notification,
// not a new post, so PATCH /events/:id never calls this.
//
// SCRAPED EVENTS DON'T FIRE THIS (LOOP-310). Only the disabled HornsLink
// scraper ever set host_organization_id, so today an event has an org only when
// an org member posts it in the app. That is correct, not a gap in this file,
// but it means the feature is quiet until LOOP-310 is decided.
//
// NOT YET: collapsing several posts within an hour into one "posted 3 new
// events" notification (LOOP-344 step 5, which the ticket allows to follow
// separately). Each post is one notification for now.

import { formatEventDateForNotification, insertNotifications } from './notifications';

export const ORG_NEW_EVENT_NOTIFICATION = 'org_new_event';

/**
 * Followers of `orgId` who should hear about a new event `creatorUserId` just
 * posted. Every skip rule is in the WHERE clause, so the rule and the query
 * cannot disagree:
 *
 *   - paused, or "New event posts" off (followed_org_notification_settings);
 *   - "New events" off in their own notification settings (user_settings);
 *   - muted THIS org (org_followers.muted_at, LOOP-339): "stop notifications,
 *     keep following". The pause above is the all-orgs switch; this is the
 *     per-org one, and either is enough to skip;
 *   - the poster themself, and any member of the org -- they already know;
 *   - a block in either direction between the follower and the poster or any
 *     member of the org. Blocks are mutual invisibility (lib/blocks.ts): a
 *     notification naming an event someone you blocked is running is exactly
 *     the contact a block exists to stop. Blocking an ORG (the rest of
 *     LOOP-339) does not exist yet; when it does, it belongs here too.
 *
 * Missing settings rows mean defaults (both tables are created lazily), hence
 * the COALESCEs -- and the defaults are "send", because following an org is
 * asking to hear from it.
 */
export async function findNewEventRecipients(
  db: D1Database,
  orgId: number,
  creatorUserId: number,
): Promise<number[]> {
  const { results } = await db
    .prepare(
      `SELECT f.user_id
         FROM org_followers f
         LEFT JOIN followed_org_notification_settings fs ON fs.user_id = f.user_id
         LEFT JOIN user_settings us ON us.user_id = f.user_id
        WHERE f.org_id = ?
          AND f.user_id <> ?
          AND f.muted_at IS NULL
          AND COALESCE(fs.paused, 0) = 0
          AND COALESCE(fs.new_event_posts, 1) = 1
          AND COALESCE(us.new_events, 1) = 1
          AND NOT EXISTS (
                SELECT 1 FROM org_members m
                 WHERE m.org_id = f.org_id AND m.user_id = f.user_id
              )
          AND NOT EXISTS (
                SELECT 1 FROM user_blocks ub
                 WHERE (ub.blocker_user_id = f.user_id
                        AND (ub.blocked_user_id = ?
                             OR ub.blocked_user_id IN
                                (SELECT user_id FROM org_members WHERE org_id = f.org_id)))
                    OR (ub.blocked_user_id = f.user_id
                        AND (ub.blocker_user_id = ?
                             OR ub.blocker_user_id IN
                                (SELECT user_id FROM org_members WHERE org_id = f.org_id)))
              )
        ORDER BY f.user_id`,
    )
    .bind(orgId, creatorUserId, creatorUserId, creatorUserId)
    .all<{ user_id: number }>();

  return (results ?? []).map((r) => Number(r.user_id));
}

/**
 * Fan a newly created event out to the hosting org's followers. Returns how
 * many notifications were written.
 *
 * Reads the event and org back from the database rather than taking them from
 * the create handler, so the notification shows what was stored (the org's
 * real name and picture, the normalized start time), not what was posted.
 */
export async function notifyFollowersOfNewEvent(db: D1Database, eventId: number): Promise<number> {
  const event = await db
    .prepare(
      `SELECT e.id, e.title, e.start_datetime, e.image_url,
              e.host_organization_id, e.created_by_user_id,
              o.name AS org_name, o.profile_picture AS org_picture
         FROM events e
         JOIN organizations o ON o.id = e.host_organization_id
        WHERE e.id = ?`,
    )
    .bind(eventId)
    .first<{
      id: number;
      title: string;
      start_datetime: string | null;
      image_url: string | null;
      host_organization_id: number;
      created_by_user_id: number | null;
      org_name: string;
      org_picture: string | null;
    }>();

  // No org (a personal post) means no followers to tell.
  if (!event) return 0;

  // -1 when there is no creator: matches no user, so the "not the poster" rule
  // excludes nobody rather than binding a NULL that makes `<>` UNKNOWN for
  // every row and silently notifies no one.
  const recipients = await findNewEventRecipients(
    db,
    Number(event.host_organization_id),
    event.created_by_user_id ?? -1,
  );
  if (recipients.length === 0) return 0;

  // Title is the org, body is what and when -- the ticket's copy, and the
  // order someone scanning the activity list reads: who, then what.
  const when = formatEventDateForNotification(event.start_datetime);
  const subtitle = when ? `${event.title} · ${when}` : event.title;

  return insertNotifications(
    db,
    recipients.map((userId) => ({
      userId,
      type: ORG_NEW_EVENT_NOTIFICATION,
      title: event.org_name,
      subtitle,
      avatarUrl: event.org_picture,
      thumbnailUrl: event.image_url,
      eventId: event.id,
    })),
  );
}
