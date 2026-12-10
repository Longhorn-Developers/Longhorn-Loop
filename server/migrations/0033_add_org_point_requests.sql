-- Migration 0033: point requests with photo proof (LOOP-373)
--
-- Frames: Select a Point 10463:39927, Request Points 10463:40039 (member),
-- Point Requests review 10463:42651 (console). Routes:
-- server/src/routes/pointRequests.worker.ts. Builds on the points program
-- (migration 0032, LOOP-369).
--
-- org_point_requests -- a member asking for an event's points.
--   kind -- why it was requestable when submitted: 'photo_proof' (the event's
--     category is photo-proof) or 'missed_checkin' (an auto-checkin category,
--     the member RSVP'd, no check-in on record). Stored rather than re-derived
--     so the review screen keeps saying why even if the category changes.
--   category_id / points -- snapshots at submission: what the member was
--     shown is what approval awards. category_id SET NULL if it is deleted.
--   photo_key -- the R2 key under orgs/{orgId}/point-requests/. NULL when no
--     photo was attached (allowed for missed check-ins). Never sent to a
--     client: the photo is served only through the auth-checked route, so a
--     member's proof photo is not a public URL.
--   status -- 'pending' | 'approved' | 'declined'. Approving writes the
--     ledger (source 'request') in the same transaction.
--   reviewed_by -- SET NULL if that officer deletes their account.
--   UNIQUE (org_id, user_id, event_id) -- one request per member per event,
--     declined ones included: a decline is an answer, not an invitation to
--     resubmit the same claim.

CREATE TABLE IF NOT EXISTS org_point_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES org_point_categories(id) ON DELETE SET NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('photo_proof', 'missed_checkin')),
  points      INTEGER NOT NULL,
  reason      TEXT,
  photo_key   TEXT,
  status      TEXT    NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'declined')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (org_id, user_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_org_point_requests_org ON org_point_requests (org_id, status, created_at);
