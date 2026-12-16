// When does a room change deserve the "Room changed" chip? (LOOP-340)
//
// PATCH /events/:id records the room a PUBLISHED event moved out of
// (events.previous_location, location_changed_at -- migration 0043). Every
// move is recorded; whether it is still news is decided here, in shared/, so
// the server tests and the My Orgs card read the same rule.
//
// THE RULE: flag a move made within ROOM_CHANGE_FLAG_WINDOW_HOURS (48h) of the
// start, or after the start, until the event ends.
//
//   - 48h, because that is roughly when people stop re-reading the details:
//     a move announced a week out is just "where it is" by the time anyone
//     walks over, while one made the day before is exactly what someone who
//     saved it on Monday has missed. It also covers the reminder cron's 2h
//     window with room to spare, so a reminder never shows the new room
//     without the chip beside it.
//   - Until the END, not the start: a move during a long event (the room was
//     double-booked) is the most urgent case of all.
//   - No previous_location -> no chip, whatever the timestamp says.
//
// Dependency-free, as shared/ requires.

/** How close to the start a move must be to be flagged. */
export const ROOM_CHANGE_FLAG_WINDOW_HOURS = 48;

const HOUR_MS = 60 * 60 * 1000;

export interface LocationChangeFields {
  previous_location?: string | null;
  location_changed_at?: string | null;
  start_datetime?: string | null;
  end_datetime?: string | null;
}

/** Parse a stored timestamp; D1's datetime('now') form has no zone and is UTC. */
function parseStored(value: string | null | undefined): number {
  if (!value) return NaN;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

/** True when the card should show "Room changed" with the old room struck through. */
export function isRecentRoomChange(event: LocationChangeFields, nowMs: number): boolean {
  if (!event.previous_location || !event.previous_location.trim()) return false;
  const changedAt = parseStored(event.location_changed_at);
  const start = parseStored(event.start_datetime);
  if (!Number.isFinite(changedAt) || !Number.isFinite(start)) return false;
  const end = parseStored(event.end_datetime);
  const over = Number.isFinite(end) ? end : start;
  if (nowMs >= over) return false;
  return changedAt >= start - ROOM_CHANGE_FLAG_WINDOW_HOURS * HOUR_MS;
}

/**
 * Do two location strings name different places? Case and surrounding or
 * repeated whitespace are ignored, so fixing "gdc 2.216" to "GDC 2.216" is an
 * edit, not a move.
 */
export function isDifferentLocation(a: string | null | undefined, b: string | null | undefined) {
  const norm = (v: string | null | undefined) =>
    (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(a) !== norm(b);
}
