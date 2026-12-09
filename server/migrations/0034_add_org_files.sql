-- Migration 0034: org files library (LOOP-364)
--
-- Frame: Files 10463:42321, plus the Files section on the org page. Routes:
-- server/src/routes/orgFiles.worker.ts. Shared rules: shared/orgFiles.ts.
--
-- org_files -- one uploaded document per row.
--   r2_key -- orgs/{orgId}/files/{uuid} on the EVENT_IMAGES bucket. Never sent
--     to a client: downloads are proxied by the Worker, which re-checks the
--     audience on every request, so a file id or key is never a capability.
--   name -- the display name (renameable); the original filename otherwise.
--   kind -- the Files screen's chip: 'slides' | 'pdf' | 'form' | 'other'.
--   audience -- 'public' | 'members' | 'officers' (see shared/orgFiles.ts).
--   uploaded_by -- SET NULL: the file is the org's, and an officer deleting
--     their account shouldn't take the org's slides with it.

CREATE TABLE IF NOT EXISTS org_files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  r2_key      TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  mime        TEXT    NOT NULL,
  size_bytes  INTEGER NOT NULL,
  kind        TEXT    NOT NULL DEFAULT 'other'
              CHECK (kind IN ('slides', 'pdf', 'form', 'other')),
  audience    TEXT    NOT NULL DEFAULT 'members'
              CHECK (audience IN ('public', 'members', 'officers')),
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_org_files_org ON org_files (org_id, audience, created_at);
