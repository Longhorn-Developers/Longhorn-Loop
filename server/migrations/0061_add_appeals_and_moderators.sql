-- Migration 0061: appeals, account flags and moderators (LOOP-402)
--
-- moderators: who may use the moderation screen and gets its emails. Added by
--   hand (server/README.md), so no request can make someone a moderator.
-- moderation_appeals: one per decision. check_id is the moderation_checks row
--   being appealed, or 0 for a post hidden before that log existed.
-- moderation_flags: accounts waiting for a person to decide on a suspension.
--   The system adds these and never acts on them.
-- moderation_actions: everything a moderator did. undo_json is what it takes to
--   put things back. For an account, content_type is 'account' and content_id
--   the user.
-- moderation_checks.overturned_at: a rejection later reversed. It stops counting
--   towards a flag.
-- users.suspended_until: NULL = not suspended; year 9999 = until reviewed.

CREATE TABLE IF NOT EXISTS moderators (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS moderation_appeals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  content_id   INTEGER NOT NULL,
  check_id     INTEGER NOT NULL,
  explanation  TEXT,
  outcome      TEXT CHECK (outcome IN ('upheld', 'overturned')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (content_type, content_id, check_id)
);

CREATE TABLE IF NOT EXISTS moderation_flags (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL CHECK (reason IN ('strikes', 'threat')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'suspended')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_flags_open
  ON moderation_flags(user_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS moderation_actions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  moderator_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action            TEXT NOT NULL,
  content_type      TEXT NOT NULL,
  content_id        INTEGER NOT NULL,
  reason            TEXT NOT NULL,
  undo_json         TEXT NOT NULL,
  undone_at         TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_moderation_actions_target
  ON moderation_actions(content_type, content_id);

ALTER TABLE moderation_checks ADD COLUMN overturned_at TEXT;
ALTER TABLE users ADD COLUMN suspended_until TEXT;
ALTER TABLE users ADD COLUMN suspension_reason TEXT;
ALTER TABLE users ADD COLUMN suspension_review_note TEXT;
ALTER TABLE users ADD COLUMN suspension_review_at TEXT;
