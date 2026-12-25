// Telling attendees an event's date, time or place changed (LOOP-343).
//
// Only host edits (PATCH /events/:id) come through here. A scraper re-ingesting
// a source event goes through ingestEvents and stays silent on purpose, since
// notifying on every upstream edit would be noise.

import { isDifferentLocation } from '../../../shared/eventLocationChange';
import { formatEventDateForNotification, insertNotifications } from './notifications';

export const EVENT_CHANGED_NOTIFICATION = 'event_changed';

/** Edits this close together update one notification instead of adding more. */
const COLLAPSE_WINDOW = '-10 minutes';
const SEPARATOR = ' · ';

export type EventTimeAndPlace = {
  start: string | null;
  end: string | null;
  location: string | null;
};

// Each kind of change keeps a fixed opening, which is how a later edit knows
// which parts of an earlier notification it replaces.
const PREFIXES = {
  start: 'Moved to ',
  end: 'Now ends ',
  location: 'Now at ',
} as const;

type Kind = keyof typeof PREFIXES;

/** Compared as instants: the form resends times, not always in the same spelling. */
function isDifferentTime(a: string | null, b: string | null): boolean {
  if (!a || !b) return (a || null) !== (b || null);
  return new Date(a).getTime() !== new Date(b).getTime();
}

/** One line per thing that changed; empty when nothing an attendee cares about did. */
export function describeEventChanges(
  before: EventTimeAndPlace,
  after: EventTimeAndPlace,
): string[] {
  const parts: string[] = [];
  const startMoved = isDifferentTime(before.start, after.start);
  if (startMoved) {
    const when = formatEventDateForNotification(after.start);
    if (when) parts.push(PREFIXES.start + when);
  }
  // A moved start usually drags the end with it, so the end is only worth
  // saying when it changed on its own. A missing end means "same as start".
  if (!startMoved && isDifferentTime(before.end || before.start, after.end || after.start)) {
    const when = formatEventDateForNotification(after.end || after.start);
    if (when) parts.push(PREFIXES.end + when);
  }
  if (isDifferentLocation(before.location, after.location)) {
    parts.push(after.location ? PREFIXES.location + after.location.trim() : 'Location removed');
  }
  return parts;
}

function kindOf(part: string): Kind {
  if (part.startsWith(PREFIXES.start)) return 'start';
  if (part.startsWith(PREFIXES.end)) return 'end';
  return 'location';
}

/** The earlier notification's parts, with anything this edit restates replaced. */
function mergeChanges(earlier: string, latest: string[]): string {
  const restated = new Set(latest.map(kindOf));
  // A new start makes an earlier "Now ends" line stale.
  if (restated.has('start')) restated.add('end');
  const kept = earlier.split(SEPARATOR).filter((part) => !restated.has(kindOf(part)));
  return [...kept, ...latest].join(SEPARATOR);
}

/**
 * Notify everyone who RSVP'd to or saved the event -- the same audience as a
 * cancellation -- except the person editing it.
 *
 * Followers of the host org who turned off "Event detail changes", paused
 * followed orgs or muted this one are skipped. Someone who doesn't follow the
 * org has no such setting to honour, and is notified.
 */
export async function notifyEventChanged(
  db: D1Database,
  event: { id: number; title: string; imageUrl: string | null; orgId: number | null },
  editorUserId: number,
  changes: string[],
): Promise<number> {
  if (changes.length === 0) return 0;

  const { results } = await db
    .prepare(
      `SELECT a.user_id,
              (SELECT n.id FROM notifications n
                WHERE n.user_id = a.user_id AND n.event_id = ? AND n.type = ?
                  AND n.created_at >= datetime('now', ?)
                ORDER BY n.id DESC LIMIT 1) AS recent_id
         FROM (SELECT user_id FROM event_rsvps WHERE event_id = ?
               UNION
               SELECT user_id FROM saved_events WHERE event_id = ?) a
        WHERE a.user_id <> ?
          AND NOT EXISTS (
                SELECT 1 FROM org_followers f
                  LEFT JOIN followed_org_notification_settings fs ON fs.user_id = f.user_id
                 WHERE f.org_id = ? AND f.user_id = a.user_id
                   AND (f.muted_at IS NOT NULL
                        OR COALESCE(fs.paused, 0) = 1
                        OR COALESCE(fs.event_detail_changes, 1) = 0)
              )`,
    )
    .bind(
      event.id,
      EVENT_CHANGED_NOTIFICATION,
      COLLAPSE_WINDOW,
      event.id,
      event.id,
      editorUserId,
      event.orgId,
    )
    .all<{ user_id: number; recent_id: number | null }>();

  const fresh = results.filter((r) => r.recent_id === null);
  await insertNotifications(
    db,
    fresh.map((r) => ({
      userId: r.user_id,
      type: EVENT_CHANGED_NOTIFICATION,
      title: event.title,
      subtitle: changes.join(SEPARATOR),
      avatarUrl: null,
      thumbnailUrl: event.imageUrl,
      eventId: event.id,
      orgId: null,
    })),
  );

  for (const { recent_id } of results) {
    if (recent_id === null) continue;
    const row = await db
      .prepare('SELECT subtitle FROM notifications WHERE id = ?')
      .bind(recent_id)
      .first<{ subtitle: string | null }>();
    // Unread again: what it says is new even if they had seen the earlier one.
    await db
      .prepare('UPDATE notifications SET subtitle = ?, title = ?, read_at = NULL WHERE id = ?')
      .bind(mergeChanges(row?.subtitle ?? '', changes), event.title, recent_id)
      .run();
  }

  return results.length;
}
