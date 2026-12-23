-- LOOP-351: the feed's candidate pool filters on status and is_archived and
-- orders by start_datetime, and no index covered that.
CREATE INDEX IF NOT EXISTS idx_events_feed ON events(status, is_archived, start_datetime);
