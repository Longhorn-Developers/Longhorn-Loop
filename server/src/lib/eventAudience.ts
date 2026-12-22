// Who hears about changes to an event, and telling them. Moved out of
// events.worker.ts so moderation can send an announcement's notifications when
// it releases one (LOOP-402).

import { insertNotifications } from './notifications';

/**
 * Everyone attached to an event: RSVP'd or saved, deduped.
 *
 * Both delete and announcements speak to the same audience — the people who
 * arranged their week around this event and would otherwise turn up to a
 * locked door. Saves count, not just RSVPs: saving is the weaker signal but
 * it is still someone planning to go.
 */
export async function getEventAudience(db: D1Database, eventId: number): Promise<number[]> {
  const rows = await db
    .prepare(
      `SELECT user_id FROM event_rsvps WHERE event_id = ?
       UNION
       SELECT user_id FROM saved_events WHERE event_id = ?`,
    )
    .bind(eventId, eventId)
    .all<{ user_id: number }>();
  return rows.results.map((r) => r.user_id);
}

/** Fan one notification out to a set of users, all or none. */
export async function notifyUsers(
  db: D1Database,
  userIds: number[],
  notification: {
    type: string;
    title: string;
    subtitle: string | null;
    eventId: number | null;
    thumbnailUrl: string | null;
  },
): Promise<void> {
  await insertNotifications(
    db,
    userIds.map((userId) => ({ ...notification, userId, avatarUrl: null, orgId: null })),
  );
}

/** Tell an event's audience about an announcement. Returns how many heard. */
export async function notifyAnnouncement(db: D1Database, announcementId: number): Promise<number> {
  const row = await db
    .prepare(
      `SELECT a.event_id, a.body, a.notify, e.title, e.image_url
         FROM event_announcements a JOIN events e ON e.id = a.event_id WHERE a.id = ?`,
    )
    .bind(announcementId)
    .first<{
      event_id: number;
      body: string;
      notify: number;
      title: string;
      image_url: string | null;
    }>();
  if (!row || Number(row.notify) !== 1) return 0;
  const audience = await getEventAudience(db, Number(row.event_id));
  await notifyUsers(db, audience, {
    type: 'event_announcement',
    title: row.title,
    subtitle: row.body,
    eventId: Number(row.event_id),
    thumbnailUrl: row.image_url ?? null,
  });
  return audience.length;
}
