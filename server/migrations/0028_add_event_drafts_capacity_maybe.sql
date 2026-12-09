-- Migration 0028: event drafts, capacity and Maybe RSVPs (LOOP-360)
--
-- The org console's Events tab (Upcoming / Drafts / Past) and its "tonight"
-- card need three things the events table didn't carry.
--
-- DRAFTS reuse events.status, which already exists (DEFAULT 'active') and
-- already carries 'cancelled' (LOOP-277). 'draft' is a third value, so no
-- column is added for it: every public read path filters on status or on the
-- shared NOT_DRAFT condition in server/src/lib/eventVisibility.ts. A draft may
-- be saved with only a title, but start_datetime is NOT NULL and relaxing that
-- in SQLite means rebuilding the whole events table -- so an undated draft
-- stores '' there and the API reports it as null. Publishing (PATCH
-- /events/:id { status: 'active' }) refuses until a real start is set.
--
-- capacity -- nullable positive integer, editable on create/PATCH. NULL means
--   "no limit", which is every existing row. Not enforced on RSVP yet; the
--   console only displays "42 / 60".
-- maybe_count -- denormalized like rsvp_count and maintained by the same RSVP
--   endpoints. rsvp_count stays GOING-only so the feed's popularity score and
--   the headcount milestones keep meaning what they meant.
-- event_rsvps.status -- 'going' | 'maybe'. DEFAULT 'going' is exactly what
--   every existing row is. The CHECK is fine on ADD COLUMN because the default
--   satisfies it.
--
-- The index backs the console's per-tab list, which filters on
-- (host_organization_id, status).

ALTER TABLE events ADD COLUMN capacity INTEGER;
ALTER TABLE events ADD COLUMN maybe_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE event_rsvps ADD COLUMN status TEXT NOT NULL DEFAULT 'going'
  CHECK (status IN ('going', 'maybe'));
CREATE INDEX IF NOT EXISTS idx_events_host_status ON events (host_organization_id, status);
