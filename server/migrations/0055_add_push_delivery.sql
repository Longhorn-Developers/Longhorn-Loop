-- Migration 0055: push delivery (LOOP-342)
--
-- push_tokens    one row per installed app that opted in. UNIQUE on the token,
--                so a phone that signs into another account moves with it.
-- push_tickets   what Expo accepted and has not yet confirmed. An uninstalled
--                app is usually only reported in the receipt, a while later.
-- notifications.push_claimed_at
--                set when the sender takes a row, so two sweeps can't both
--                send it. Rows that already exist are marked so that deploying
--                this doesn't push old notifications.
CREATE TABLE IF NOT EXISTS push_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);

CREATE TABLE IF NOT EXISTS push_tickets (
  ticket_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE notifications ADD COLUMN push_claimed_at TEXT;
UPDATE notifications SET push_claimed_at = datetime('now');
CREATE INDEX IF NOT EXISTS idx_notifications_unpushed
  ON notifications(id) WHERE push_claimed_at IS NULL;
