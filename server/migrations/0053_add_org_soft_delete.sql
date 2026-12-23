-- Migration 0053: admins can delete their org, and we can bring it back
--
-- deleted_at IS NULL means the org is live. A deleted org keeps every row it
-- owns (officers, members, posts, files, points), because one tap by one admin
-- should not be able to destroy what a whole team built. It is hidden from
-- everywhere instead: see lib/orgDeletion.ts.
--
-- It also has to stay a row for a duller reason. Orgs come from HornsLink, and
-- the daily scrape re-inserts whatever is missing, so a real DELETE would bring
-- the org back empty the next morning.
--
-- cancelled_with_org marks the events that were cancelled BY the deletion, so
-- a restore can tell them from the ones the officers had cancelled themselves.
--
-- To restore an org, run scripts/restore-org.sql.

ALTER TABLE organizations ADD COLUMN deleted_at TEXT;
ALTER TABLE organizations ADD COLUMN deleted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE events ADD COLUMN cancelled_with_org INTEGER NOT NULL DEFAULT 0;
