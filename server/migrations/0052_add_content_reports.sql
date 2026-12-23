-- Reports about people, organizations and org posts (routes/reports.worker.ts).
--
-- Events keep their own event_reports table (it drives the auto-hide at
-- REPORT_HIDE_THRESHOLD). One table covers the other three because they share
-- one form, one queue and one person reading them.
--
-- No foreign key on target_id: it points at three different tables.
-- `snapshot` is what the target said when it was reported, so editing or
-- deleting it afterwards doesn't leave a report about nothing.
CREATE TABLE IF NOT EXISTS content_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT    NOT NULL CHECK (target_type IN ('user', 'org', 'post')),
  target_id   INTEGER NOT NULL,
  reasons     TEXT    NOT NULL,  -- JSON array of codes from shared/reports.ts
  description TEXT    NOT NULL,
  snapshot    TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_content_reports_target ON content_reports(target_type, target_id);
