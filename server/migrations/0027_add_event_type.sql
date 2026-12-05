-- Migration 0027: persist the Create Event wizard's event type (LOOP-274)
--
-- The wizard has asked "what kind of event is this?" (General Meeting, Social,
-- Career, Workshop, ...) since the first create flow and sent the answer as
-- `event_type`, but nothing on the server read it, so the creator's own
-- classification was thrown away and the profile's General / Academic / Social
-- chips had to guess from the classifier's interest-bucket tags instead.
--
-- event_type -- one of the ids in shared/eventTypes.ts, or NULL. NULL is the
--   normal state for every scraped event and for anything created before this
--   migration; readers fall back to event_tags for those rows. TEXT with no
--   CHECK constraint on purpose: the list is owned by shared/eventTypes.ts and
--   validated in the create/patch handlers, and widening a CHECK in SQLite
--   means rebuilding the whole events table.
--
-- The index backs the profile / org-console chip filter, which now tests
-- event_type before falling back to the tag subquery.

ALTER TABLE events ADD COLUMN event_type TEXT;
CREATE INDEX IF NOT EXISTS idx_events_event_type ON events (event_type);
