-- LOOP-350: one row per item a feed response returned. This is the
-- denominator for CTR and the source of negative examples. Impressions
-- can't be backfilled, so we start collecting before any ML work.
CREATE TABLE IF NOT EXISTS feed_impressions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- null = signed out
  item_type    TEXT NOT NULL CHECK (item_type IN ('event','org')),
  item_id      INTEGER NOT NULL,
  surface      TEXT NOT NULL,          -- 'home' | 'explore' | 'bucket' | 'org_search'
  section_key  TEXT,                   -- e.g. 'upcoming', 'bucket:tech'
  position     INTEGER NOT NULL,
  score        REAL,                   -- ranking score; NULL until rankEvents exposes it
  shown_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_feed_impr_user_time ON feed_impressions(user_id, shown_at);
CREATE INDEX IF NOT EXISTS idx_feed_impr_item ON feed_impressions(item_type, item_id);