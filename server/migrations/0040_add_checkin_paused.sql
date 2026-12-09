-- Migration 0040: pause door check-in (LOOP-363)
--
-- Frame: Live Check-in 10463:41625 ("Pause" / "End check-in"). Written by
-- POST /events/:id/checkin/pause | resume | end (routes/attendance.worker.ts);
-- read by lib/checkinToken.ts checkinWindow.
--
-- events.checkin_paused_at -- ISO-8601 UTC when an officer paused door scans;
--   NULL = not paused. While set, the window keeps its times but reports
--   is_open = false and POST /events/:id/checkin answers 409 CHECKIN_PAUSED.
--   A timestamp rather than a 0/1 flag so the screen can say "Paused at 7:12"
--   for free.
--
-- WHY NO "ended" COLUMN: ending check-in sets the existing checkin_closes_at
-- (migration 0029) to now. A closed window is already what "ended" means to
-- every reader, and reopening is the same PATCH /events/:id that sets a custom
-- closing time today.

ALTER TABLE events ADD COLUMN checkin_paused_at TEXT;
