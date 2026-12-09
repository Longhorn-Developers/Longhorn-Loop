// Headcount notifications for org officers (LOOP-345, the development half of
// LOOP-322).
//
// The org settings screen has had a "New RSVPs" toggle
// (org_notification_settings.new_rsvps) since LOOP-180 that nothing sent. This
// is the sender. LOOP-322 says "when a headcount update is generated" without
// saying when; the rule below is the ticket's proposed default:
//
//   MILESTONES. When an event's RSVPs first reach 10, 25, 50, 100, then every
//   100 after that. Never more than one per event per hour. NOT one per RSVP --
//   a popular event would bury every officer's activity list.
//
//   DAY-OF SUMMARY. One notification on the morning of the event, 08:00 Austin
//   time ("42 going"), from the cron (lib/schedule.ts).
//
// The count in the body is always the count at send time (LOOP-322 scenario
// 2), not the milestone crossed: an event that jumped from 9 to 12 says 12.
//
// RECIPIENTS are the hosting org's admins and editors, when the org's "New
// RSVPs" toggle is on. The toggle is per ORG, not per officer -- that is the
// table that exists (org_notification_settings is keyed by org_id) -- so "off"
// silences it for the whole team. Events with no host org have no officers
// and never notify.
//
// STATE lives on the event row (migration 0025). Each send first CLAIMS it
// with a conditional UPDATE and only notifies if that UPDATE changed a row, so
// two RSVPs landing at once, or two overlapping cron ticks, cannot both send.

import { SQL_NOW_ISO } from './eventDatetime';
import { formatEventDateForNotification, insertNotifications } from './notifications';

export const ORG_HEADCOUNT_NOTIFICATION = 'org_headcount';

/** RSVP counts that trigger a milestone notification below 100. */
const EARLY_MILESTONES = [10, 25, 50] as const;

/** SQL_NOW_ISO's shape, an hour ago, so the two compare as strings. */
const SQL_ONE_HOUR_AGO_ISO = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour')`;

/**
 * The highest milestone `count` has reached: 0 below 10, then 10, 25, 50, and
 * every hundred from 100 up. Pure, so the rule is testable without a database.
 */
export function headcountMilestone(count: number): number {
  if (!Number.isFinite(count) || count < EARLY_MILESTONES[0]) return 0;
  if (count >= 100) return Math.floor(count / 100) * 100;
  let reached = 0;
  for (const m of EARLY_MILESTONES) if (count >= m) reached = m;
  return reached;
}

export function headcountSubtitle(count: number, kind: 'milestone' | 'summary'): string {
  if (kind === 'summary') return `${count} going today`;
  return `${count} ${count === 1 ? 'person is' : 'people are'} going`;
}

/** Officers of `orgId` who get headcount notifications. */
export async function findHeadcountRecipients(db: D1Database, orgId: number): Promise<number[]> {
  const { results } = await db
    .prepare(
      `SELECT m.user_id
         FROM org_members m
         LEFT JOIN org_notification_settings s ON s.org_id = m.org_id
        WHERE m.org_id = ?
          AND m.role IN ('admin', 'editor')
          AND COALESCE(s.new_rsvps, 1) = 1
        ORDER BY m.user_id`,
    )
    .bind(orgId)
    .all<{ user_id: number }>();
  return (results ?? []).map((r) => Number(r.user_id));
}

type HeadcountEvent = {
  id: number;
  title: string;
  image_url: string | null;
  rsvp_count: number;
  host_organization_id: number;
  headcount_milestone_notified: number;
  org_picture: string | null;
};

async function sendToOfficers(
  db: D1Database,
  event: HeadcountEvent,
  subtitle: string,
): Promise<number> {
  const recipients = await findHeadcountRecipients(db, Number(event.host_organization_id));
  return insertNotifications(
    db,
    recipients.map((userId) => ({
      userId,
      type: ORG_HEADCOUNT_NOTIFICATION,
      title: event.title,
      subtitle,
      avatarUrl: event.org_picture,
      thumbnailUrl: event.image_url,
      eventId: event.id,
      orgId: Number(event.host_organization_id),
    })),
  );
}

/**
 * Called after an RSVP raises an event's count. Sends a milestone notification
 * if the count has reached a milestone not yet sent and none was sent in the
 * last hour. Returns how many notifications were written.
 *
 * A milestone held back by the hourly cap is not lost: it is still above
 * headcount_milestone_notified, so the next RSVP after the hour sends it,
 * with the count as it stands then.
 */
export async function notifyHeadcountMilestone(db: D1Database, eventId: number): Promise<number> {
  const event = await db
    .prepare(
      `SELECT e.id, e.title, e.image_url, e.rsvp_count, e.host_organization_id,
              e.headcount_milestone_notified, o.profile_picture AS org_picture
         FROM events e
         JOIN organizations o ON o.id = e.host_organization_id
        WHERE e.id = ?`,
    )
    .bind(eventId)
    .first<HeadcountEvent>();
  if (!event) return 0;

  const count = Number(event.rsvp_count);
  const milestone = headcountMilestone(count);
  if (milestone <= Number(event.headcount_milestone_notified)) return 0;

  const claim = await db
    .prepare(
      `UPDATE events
          SET headcount_milestone_notified = ?,
              headcount_notified_at = ${SQL_NOW_ISO}
        WHERE id = ?
          AND headcount_milestone_notified < ?
          AND (headcount_notified_at IS NULL
               OR headcount_notified_at <= ${SQL_ONE_HOUR_AGO_ISO})`,
    )
    .bind(milestone, eventId, milestone)
    .run();
  if (!claim.meta.changes) return 0;

  return sendToOfficers(db, event, headcountSubtitle(count, 'milestone'));
}

/**
 * The 08:00 Austin day-of summary. Covers every org-hosted event that starts
 * between now and the end of the Austin day -- 16 hours after an 08:00 tick --
 * has at least one RSVP, and has not had its summary yet.
 *
 * Zero-RSVP events are skipped: "0 going today" is not news an officer can act
 * on, and it would be most of the notifications this sends.
 */
export async function sendHeadcountSummaries(
  db: D1Database,
  scheduledTime: number,
): Promise<{ events: number; notifications: number }> {
  const from = new Date(scheduledTime).toISOString();
  const to = new Date(scheduledTime + 16 * 60 * 60 * 1000).toISOString();

  const { results } = await db
    .prepare(
      `SELECT e.id, e.title, e.image_url, e.rsvp_count, e.host_organization_id,
              e.headcount_milestone_notified, e.start_datetime,
              o.profile_picture AS org_picture
         FROM events e
         JOIN organizations o ON o.id = e.host_organization_id
        WHERE e.headcount_summary_sent_at IS NULL
          AND e.rsvp_count > 0
          AND e.start_datetime >= ?
          AND e.start_datetime < ?
          AND e.is_archived = 0
          AND COALESCE(e.status, 'active') = 'active'`,
    )
    .bind(from, to)
    .all<HeadcountEvent & { start_datetime: string }>();

  let events = 0;
  let notifications = 0;
  for (const event of results ?? []) {
    const claim = await db
      .prepare(
        `UPDATE events SET headcount_summary_sent_at = ${SQL_NOW_ISO}
          WHERE id = ? AND headcount_summary_sent_at IS NULL`,
      )
      .bind(event.id)
      .run();
    if (!claim.meta.changes) continue;

    const when = formatEventDateForNotification(event.start_datetime);
    const base = headcountSubtitle(Number(event.rsvp_count), 'summary');
    notifications += await sendToOfficers(db, event, when ? `${base} · ${when}` : base);
    events += 1;
  }
  return { events, notifications };
}
