-- Migration 0037: roster export log (LOOP-374)
--
-- Frame: Export Roster 10463:41064. Route: GET /orgs/:orgId/export in
-- server/src/routes/orgExport.worker.ts. Shared rules: shared/rosterExport.ts.
--
-- org_export_log -- one row per export. The file holds members' names and UT
-- emails, so the org (and, if it ever comes to it, the app) can see who
-- pulled a copy, of whom, and when.
--   who -- 'all' | 'active' | 'officers'
--   cols -- the column groups exported, comma-separated, in file order
--   row_count -- people in the file
--   user_id -- SET NULL: the record that an export happened outlives the
--     admin's account.

CREATE TABLE IF NOT EXISTS org_export_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  who        TEXT    NOT NULL,
  cols       TEXT    NOT NULL,
  row_count  INTEGER NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_org_export_log_org ON org_export_log (org_id, created_at);
