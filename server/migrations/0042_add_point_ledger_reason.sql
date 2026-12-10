-- Migration 0042: reason on point ledger rows (LOOP-383)
--
-- Written by POST /orgs/:orgId/points/awards (routes/points.worker.ts), an
-- officer awarding or deducting points by hand; read by GET
-- /orgs/:orgId/me/points so the member sees WHY their total moved.
--
-- org_point_ledger.reason -- the officer's note, 1-200 characters after
--   trimming (MAX_MANUAL_AWARD_REASON in shared/orgPoints.ts). Required for
--   source 'manual' by the route, not by a CHECK: SQLite can't add a CHECK
--   with ALTER TABLE, and existing check-in / request rows have no reason,
--   so the column is nullable. Check-in and request rows leave it NULL --
--   the event (and the request's own reason) already explain them.
--   Who gave the award is the existing awarded_by column (migration 0032).

ALTER TABLE org_point_ledger ADD COLUMN reason TEXT;
