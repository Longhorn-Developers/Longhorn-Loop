-- Migration 0058: moderation log (LOOP-402)
--
-- One row per check of something a person posted: an event, an event
-- announcement or an org post. Holds what was checked, what each AI model
-- said, what it cost and what the decision was, so "why did this happen" and
-- "how often is the AI wrong" are both answerable from one table.
--
-- The row is written BEFORE any model is called, with decision NULL and
-- next_attempt_at set. A Worker that dies mid-check, or an AI outage, leaves a
-- row the 15-minute cron can pick up rather than a post nobody ever checked.
--
-- content_json is a snapshot, not a reference: the post may be edited or
-- deleted by the time someone asks what the AI actually read. Because it is a
-- copy of a student's words it goes when their account does, and after 90 days
-- regardless (lib/moderation/index.ts purgeOldChecks).
--
-- content_type and trigger have no CHECK (the values are in
-- lib/moderation/types.ts): SQLite cannot change one without rebuilding the
-- table. author_user_id is NULL for scraped events, which nobody posted.
--
-- calls_json is a JSON array, one entry per model call:
--   { model, verdict, rule, tokensIn, tokensOut, neurons, ms, error }

CREATE TABLE IF NOT EXISTS moderation_checks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  content_type    TEXT NOT NULL,
  content_id      INTEGER NOT NULL,
  trigger         TEXT NOT NULL,
  author_user_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  org_id          INTEGER,
  content_json    TEXT NOT NULL,
  word_hits       INTEGER NOT NULL DEFAULT 0,
  decision        TEXT CHECK (decision IN ('publish', 'limit', 'reject')),
  reason          TEXT,
  mode            TEXT NOT NULL,
  calls_json      TEXT NOT NULL DEFAULT '[]',
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  checked_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_moderation_checks_content
  ON moderation_checks(content_type, content_id);
CREATE INDEX IF NOT EXISTS idx_moderation_checks_author ON moderation_checks(author_user_id);
CREATE INDEX IF NOT EXISTS idx_moderation_checks_created ON moderation_checks(created_at);
CREATE INDEX IF NOT EXISTS idx_moderation_checks_retry
  ON moderation_checks(next_attempt_at) WHERE next_attempt_at IS NOT NULL;
