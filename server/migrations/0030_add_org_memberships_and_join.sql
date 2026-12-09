-- Migration 0030: regular org members and join methods (LOOP-336)
--
-- DECISION (2026-12-09, LOOP-359): regular members get their OWN table rather
-- than a third org_members.role. org_members stays the officer team (admin |
-- editor), so resolveMembership and every console permission check are
-- untouched -- a member can never be mistaken for someone allowed into the
-- console. Officers ALSO get an org_memberships row, so they count in the
-- member total and can hold points (LOOP-369).
--
-- org_memberships -- one row per member.
--   status -- 'active' only, for now. A column rather than "row exists"
--     because suspensions / alumni are the obvious next states, and adding a
--     CHECK value later is cheaper than adding a column to a populated table.
--   source -- how they got in: 'request' (approved join request), 'open'
--     (joined an open org), 'external' (confirmed they joined through the
--     org's external form / site), 'officer' (on the officer team), 'added'
--     (an admin added them by hand).
--   joined_at -- ISO-8601 UTC (lib/eventDatetime.ts).
--
-- org_join_requests -- the in-app "Request To Join" queue.
--   answer -- the reply to the org's optional join question.
--   status -- 'pending' | 'approved' | 'declined'. A declined requester may ask
--     again, which writes a NEW row; history is kept. The partial unique index
--     allows at most ONE pending request per person per org, so a double tap
--     can't queue two.
--   reviewed_by -- the admin who decided; SET NULL if they delete their account.
--
-- organizations join columns -- the Join Method screens (10463:40814 in-app
-- request, 10463:40936 external link):
--   join_method 'request' (default: officers approve) | 'external' | 'open'
--   accepting_members      0 hides the Join button ("Open to new members" off)
--   join_question / join_question_required
--   join_url / join_url_type ('form' | 'website') / join_button_label
--   join_external_confirm  'officer_adds' (default: the link alone grants
--                          nothing; an officer adds them) | 'user_confirms'
--                          (tapping "I've joined" makes them a member)
--   notify_join_requests   admins hear about new requests (default on)
-- No CHECKs on these: widening a CHECK on organizations means rebuilding it.
-- The values are owned and validated by shared/orgMembership.ts.
--
-- BACKFILL: every existing officer gets a membership row (source 'officer'),
-- dated when they joined the team. INSERT OR IGNORE so a re-run is a no-op.

CREATE TABLE IF NOT EXISTS org_memberships (
  org_id    INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status    TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active')),
  source    TEXT    NOT NULL
            CHECK (source IN ('request', 'open', 'external', 'officer', 'added')),
  joined_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_memberships_user ON org_memberships (user_id);

CREATE TABLE IF NOT EXISTS org_join_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer      TEXT,
  status      TEXT    NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'declined')),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_org_join_requests_org ON org_join_requests (org_id, status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_org_join_requests_one_pending
  ON org_join_requests (org_id, user_id) WHERE status = 'pending';

ALTER TABLE organizations ADD COLUMN join_method TEXT NOT NULL DEFAULT 'request';
ALTER TABLE organizations ADD COLUMN accepting_members INTEGER NOT NULL DEFAULT 1;
ALTER TABLE organizations ADD COLUMN join_question TEXT;
ALTER TABLE organizations ADD COLUMN join_question_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN join_url TEXT;
ALTER TABLE organizations ADD COLUMN join_url_type TEXT;
ALTER TABLE organizations ADD COLUMN join_button_label TEXT;
ALTER TABLE organizations ADD COLUMN join_external_confirm TEXT NOT NULL DEFAULT 'officer_adds';
ALTER TABLE organizations ADD COLUMN notify_join_requests INTEGER NOT NULL DEFAULT 1;

INSERT OR IGNORE INTO org_memberships (org_id, user_id, source, joined_at)
SELECT org_id, user_id, 'officer',
       COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', created_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  FROM org_members;
