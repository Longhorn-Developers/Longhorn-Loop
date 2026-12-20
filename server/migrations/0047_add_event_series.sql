-- Migration 0047: event series (LOOP-399)
--
-- The create wizard's "When is it?" step (LOOP-398) can describe a repeating
-- series or a set of hand-picked dates, and "Review & post" publishes ALL of
-- them in one request: POST /events/create with an `occurrences` array writes
-- one events row per date.
--
-- WHY ONE ROW PER DATE, not one row with a rule: every surface downstream --
-- feeds, saves, RSVPs, check-in windows, reminders, the cleanup job's
-- expires_at -- is built around an event having ONE start and ONE end. A rule
-- column would have to be expanded by every one of those readers (and agree
-- on Austin DST with the client); a row per date needs none of them to change.
-- Each date gets its own page, attendees and counters, which is also what the
-- Figma promises ("Each gets its own event page").
--
-- series_id ties the rows back together: an opaque id (a UUID) minted once per
-- create request and shared by every row it wrote. NULL = a standalone event,
-- which is every row predating this migration and every single-date post. It
-- is a TEXT id rather than a FK to a series table because a series has no
-- data of its own yet -- the rows carry everything -- and "edit the whole
-- series" (the Figma's later promise) only needs to find its siblings.
--
-- The index serves exactly that lookup (WHERE series_id = ?).

ALTER TABLE events ADD COLUMN series_id TEXT;

CREATE INDEX IF NOT EXISTS idx_events_series_id ON events(series_id);
