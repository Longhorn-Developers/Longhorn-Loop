-- Migration 0029: attendance and QR check-in (LOOP-363)
--
-- The console's Live Check-in screen and the door QR overlay. Presence is
-- verified by a rotating QR the org shows at the door (members scan it in the
-- app) plus officer manual check-in. No geofence. See
-- server/src/routes/attendance.worker.ts and server/src/lib/checkinToken.ts.
--
-- event_attendance -- one row per person who actually showed up.
--   PRIMARY KEY (event_id, user_id) is what makes "check-in counts distinct
--   users" true by construction: scanning twice, or an officer checking in
--   someone who already scanned, is a no-op rather than a second row.
--   method -- 'qr' (self check-in by scanning the door code), 'manual' (an
--     officer checked in someone who had RSVP'd), 'walk_in' (an officer checked
--     in an existing Loop user with no RSVP). Walk-ins must have an account:
--     the roster, member activity and points all key on user_id.
--   checked_in_at -- ISO-8601 UTC (lib/eventDatetime.ts), so it compares with
--     the event datetimes and SQL_NOW_ISO byte for byte.
--   checked_in_by -- the officer, for manual / walk-in; NULL for 'qr'. SET NULL
--     on account deletion so an officer leaving doesn't erase attendance.
--
-- events.checkin_opens_at / checkin_closes_at -- an explicit window, NULL by
--   default. NULL means the computed default: 30 minutes before the start to
--   60 minutes after the end (or the start, when there is no end). Stored only
--   when an officer overrides it, so moving the event moves the window too.
--
-- The (user_id, checked_in_at) index backs the member activity buckets
-- (LOOP-336): "check-ins in the last 60 days" per member.

CREATE TABLE IF NOT EXISTS event_attendance (
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method        TEXT    NOT NULL CHECK (method IN ('qr', 'manual', 'walk_in')),
  checked_in_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  checked_in_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (event_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_event_attendance_user ON event_attendance (user_id, checked_in_at);

ALTER TABLE events ADD COLUMN checkin_opens_at TEXT;
ALTER TABLE events ADD COLUMN checkin_closes_at TEXT;
