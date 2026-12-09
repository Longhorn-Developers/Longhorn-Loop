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
//
// UPDATES POSTS (LOOP-338) use the same fan-out. A post on the org's Updates
// tab is the org talking to its followers, so the audience is the same people
// minus the two EVENT-specific toggles -- see findOrgFollowerRecipients.

import type { OrgPost } from '../../../shared/orgPosts';
import { formatEventDateForNotification, insertNotifications } from './notifications';

export const ORG_NEW_EVENT_NOTIFICATION = 'org_new_event';
export const ORG_NEW_POST_NOTIFICATION = 'org_new_post';

/** What the org just published. Decides which per-type toggles apply. */
export type OrgFollowerNotificationKind = 'event' | 'post';

/**
 * Followers of `orgId` who should hear about something `creatorUserId` just
 * published for it. Every skip rule is in the WHERE clause, so the rule and the
 * query cannot disagree:
 *
 *   - paused (followed_org_notification_settings), for every kind;
 *   - muted THIS org (org_followers.muted_at, LOOP-339), for every kind:
 *     "stop notifications, keep following". Pause is the all-orgs switch;
 *     this is the per-org one, and either is enough to skip;
 *   - EVENTS ONLY: "New event posts" off (followed_org_notification_settings)
 *     or "New events" off in their own notification settings (user_settings).
 *     Both toggles are labelled as being about events, and someone who turned
 *     off event alerts did not thereby say "and nothing else from orgs I
 *     follow" -- pausing is that switch. An Updates post (LOOP-338) is gated by
 *     pause (and mute) alone until a toggle of its own exists;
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
export async function findOrgFollowerRecipients(
  db: D1Database,
  orgId: number,
  creatorUserId: number,
  kind: OrgFollowerNotificationKind,
): Promise<number[]> {
  // A fixed fragment picked by an enum, never user input, so splicing it into
  // the SQL is safe -- and it keeps ONE query, so the shared rules (follow,
  // poster, members, blocks) cannot drift apart between the two kinds.
  const eventToggles =
    kind === 'event'
      ? `AND COALESCE(fs.new_event_posts, 1) = 1
          AND COALESCE(us.new_events, 1) = 1`
      : '';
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
          ${eventToggles}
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

/** Followers who should hear about a new EVENT. See findOrgFollowerRecipients. */
export function findNewEventRecipients(
  db: D1Database,
  orgId: number,
  creatorUserId: number,
): Promise<number[]> {
  return findOrgFollowerRecipients(db, orgId, creatorUserId, 'event');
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
      orgId: Number(event.host_organization_id),
    })),
  );
}

/**
 * Longest post excerpt a notification carries. The activity row shows two
 * lines at most; this keeps the stored subtitle near that instead of copying
 * a 1,000-character post into a row per follower.
 */
export const POST_NOTIFICATION_EXCERPT = 140;

/**
 * The post as one line for a notification subtitle: whitespace collapsed (a
 * row is not a paragraph) and cut at a word boundary with an ellipsis.
 */
export function postExcerpt(body: string, max = POST_NOTIFICATION_EXCERPT): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  // Back up to a space only if that keeps most of the excerpt; one very long
  // word (a pasted URL) is cut mid-word instead of dropped.
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Fan a new Updates post (LOOP-338) out to the org's followers. Returns how
 * many notifications were written.
 *
 * CREATION ONLY, like events: pinning, unpinning or editing a post is not news
 * to someone who already heard about it.
 *
 * Takes the post the create handler got back from INSERT ... RETURNING, so the
 * body is the normalized one that was stored, and reads only the org.
 * event_id stays NULL -- a post belongs to no event -- which the notifications
 * list already handles for invites and other non-event rows.
 */
export async function notifyFollowersOfNewPost(
  db: D1Database,
  post: Pick<OrgPost, 'org_id' | 'body'>,
  authorUserId: number,
): Promise<number> {
  const org = await db
    .prepare('SELECT name, profile_picture FROM organizations WHERE id = ?')
    .bind(post.org_id)
    .first<{ name: string; profile_picture: string | null }>();
  if (!org) return 0;

  const recipients = await findOrgFollowerRecipients(db, post.org_id, authorUserId, 'post');
  if (recipients.length === 0) return 0;

  const subtitle = postExcerpt(post.body);
  return insertNotifications(
    db,
    recipients.map((userId) => ({
      userId,
      type: ORG_NEW_POST_NOTIFICATION,
      title: org.name,
      subtitle,
      avatarUrl: org.profile_picture,
      thumbnailUrl: null,
      eventId: null,
      orgId: post.org_id,
    })),
  );
}

/**
 * Who a Post Update v2 (LOOP-372) reaches, by audience:
 *   all       followers (findOrgFollowerRecipients, every rule it applies)
 *             plus the org's regular members (org_memberships), minus the
 *             officer team, anyone who paused org notifications or muted this
 *             org, and anyone in a block with the author
 *   going     people RSVP'd going to the post's event
 *   officers  the officer team
 * Never the author.
 */
export async function findOrgPostRecipients(
  db: D1Database,
  post: { org_id: number; audience: 'all' | 'going' | 'officers'; event_id: number | null },
  authorUserId: number,
): Promise<number[]> {
  if (post.audience === 'officers') {
    const { results } = await db
      .prepare('SELECT user_id FROM org_members WHERE org_id = ? AND user_id <> ? ORDER BY user_id')
      .bind(post.org_id, authorUserId)
      .all<{ user_id: number }>();
    return (results ?? []).map((r) => Number(r.user_id));
  }
  if (post.audience === 'going') {
    if (post.event_id === null) return [];
    const { results } = await db
      .prepare(
        `SELECT user_id FROM event_rsvps
          WHERE event_id = ? AND status = 'going' AND user_id <> ? ORDER BY user_id`,
      )
      .bind(post.event_id, authorUserId)
      .all<{ user_id: number }>();
    return (results ?? []).map((r) => Number(r.user_id));
  }

  const followers = await findOrgFollowerRecipients(db, post.org_id, authorUserId, 'post');
  const { results: members } = await db
    .prepare(
      `SELECT m.user_id
         FROM org_memberships m
         LEFT JOIN followed_org_notification_settings fs ON fs.user_id = m.user_id
         LEFT JOIN org_followers f ON f.org_id = m.org_id AND f.user_id = m.user_id
        WHERE m.org_id = ? AND m.status = 'active' AND m.user_id <> ?
          AND COALESCE(fs.paused, 0) = 0
          AND f.muted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM org_members o
                           WHERE o.org_id = m.org_id AND o.user_id = m.user_id)
          AND NOT EXISTS (SELECT 1 FROM user_blocks ub
                           WHERE (ub.blocker_user_id = m.user_id AND ub.blocked_user_id = ?)
                              OR (ub.blocked_user_id = m.user_id AND ub.blocker_user_id = ?))`,
    )
    .bind(post.org_id, authorUserId, authorUserId, authorUserId)
    .all<{ user_id: number }>();
  return [...new Set([...followers, ...(members ?? []).map((r) => Number(r.user_id))])].sort(
    (a, b) => a - b,
  );
}

/**
 * Fan a published v2 post out to its audience (see findOrgPostRecipients).
 * Same notification type as LOOP-338 posts, so the activity list needs no new
 * case; the title leads the excerpt when there is one, and event_id is set
 * when the post is about an event so tapping it opens the event.
 */
export async function notifyOrgPostAudience(
  db: D1Database,
  post: {
    org_id: number;
    body: string;
    title: string | null;
    audience: 'all' | 'going' | 'officers';
    event_id: number | null;
  },
  authorUserId: number,
): Promise<number> {
  const org = await db
    .prepare('SELECT name, profile_picture FROM organizations WHERE id = ?')
    .bind(post.org_id)
    .first<{ name: string; profile_picture: string | null }>();
  if (!org) return 0;
  const recipients = await findOrgPostRecipients(db, post, authorUserId);
  if (recipients.length === 0) return 0;
  const subtitle = postExcerpt(post.title ? `${post.title}: ${post.body}` : post.body);
  return insertNotifications(
    db,
    recipients.map((userId) => ({
      userId,
      type: ORG_NEW_POST_NOTIFICATION,
      title: org.name,
      subtitle,
      avatarUrl: org.profile_picture,
      thumbnailUrl: null,
      eventId: post.event_id,
      orgId: post.org_id,
    })),
  );
}
