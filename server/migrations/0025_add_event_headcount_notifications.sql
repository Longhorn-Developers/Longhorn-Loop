-- Migration 0025: headcount notification state on events (LOOP-345)
--
-- Org officers hear about RSVPs at milestones (10, 25, 50, 100, then every
-- 100) and once on the morning of the event, gated by the org's existing
-- "New RSVPs" toggle (org_notification_settings.new_rsvps), which nothing read
-- until now. See server/src/lib/orgHeadcountNotifications.ts.
--
-- headcount_milestone_notified -- the highest milestone already sent. Only
--   ever raised, never lowered, so RSVPs falling back under a milestone and
--   crossing it again does not notify twice. 0 = none sent.
-- headcount_notified_at -- when that milestone went out, in the
--   toISOString() shape the event datetimes use (lib/eventDatetime.ts). Caps
--   milestone notifications at one per event per hour, so a launch-day rush
--   from 9 to 26 sends one, not two in a minute.
-- headcount_summary_sent_at -- set when the day-of summary is sent, so a
--   repeated or overlapping cron tick cannot send it twice.

ALTER TABLE events ADD COLUMN headcount_milestone_notified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN headcount_notified_at TEXT;
ALTER TABLE events ADD COLUMN headcount_summary_sent_at TEXT;
