-- Bring back an org an admin deleted (POST-migration 0053).
--
-- Replace ORG_ID, then run it from server/:
--   npx wrangler d1 execute loop-db --remote --file=scripts/restore-org.sql
--
-- Officers, members, posts and files were never removed, so they are simply
-- visible again. Upcoming events come back too, but the people going were told
-- they were cancelled, so ask the officers to message them.

UPDATE events
   SET status = 'active', cancelled_with_org = 0, updated_at = datetime('now')
 WHERE host_organization_id = ORG_ID AND cancelled_with_org = 1;

UPDATE organizations
   SET deleted_at = NULL, deleted_by_user_id = NULL, updated_at = datetime('now')
 WHERE id = ORG_ID;
