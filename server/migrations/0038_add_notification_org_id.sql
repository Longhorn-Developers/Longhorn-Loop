-- Migration 0038: the org a notification is about (LOOP-367, LOOP-336)
--
-- Read by GET /notifications (routes/notifications.worker.ts, SELECT *), so
-- the row gains the field with no route change. Written by
-- lib/notifications.ts insertNotifications (NotificationRow.orgId) and the
-- single-row inserts in lib/orgMemberships.ts, lib/orgInvites.ts and the
-- transfer route.
--
-- notifications.org_id -- the organization the row is about: join requests and
--   approvals, role changes, invites, new events / posts, headcount
--   milestones, feedback requests, point request submissions and decisions.
--   NULL for rows with no org (reminders, a personal event's cancellation).
--   WHY A COLUMN: before this the client had only the title -- which is the
--   org's NAME for most org rows -- and resolved the org by searching for that
--   name. Names are not unique and change on rename, so a tap could open the
--   wrong org or none. event_id already sat beside it as a real column, so org
--   gets one too rather than a JSON blob nothing else in the table uses.
--   SET NULL: an org deleted later leaves its notifications readable, the same
--   rule event_id follows.
--   No index: the only read is by user_id (idx_notifications_user).
--
-- BACKFILL, best effort, for rows written before this:
--   1. Rows carrying an event_id of an org-sourced type take the event's host
--      org -- exact.
--   2. Org rows with no event (join request / approval, role change, invite,
--      a post with no event) match the title against organizations.name, and
--      only when exactly one org has that name. An ambiguous or renamed org
--      stays NULL, and the client keeps its old by-name fallback for those.

ALTER TABLE notifications ADD COLUMN org_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL;

UPDATE notifications
   SET org_id = (SELECT e.host_organization_id FROM events e WHERE e.id = notifications.event_id)
 WHERE org_id IS NULL
   AND event_id IS NOT NULL
   AND type IN ('org_new_event', 'org_new_post', 'org_headcount', 'event_feedback_request',
                'org_point_request_decided');

UPDATE notifications
   SET org_id = (SELECT o.id FROM organizations o WHERE o.name = notifications.title)
 WHERE org_id IS NULL
   AND type IN ('org_join_request', 'org_join_approved', 'org_role_change',
                'org_new_post', 'org_point_request_decided')
   AND (SELECT COUNT(*) FROM organizations o WHERE o.name = notifications.title) = 1;

-- Invite redemption titles read "You joined <org>".
UPDATE notifications
   SET org_id = (SELECT o.id FROM organizations o
                  WHERE 'You joined ' || o.name = notifications.title)
 WHERE org_id IS NULL
   AND type = 'org_invite'
   AND (SELECT COUNT(*) FROM organizations o
         WHERE 'You joined ' || o.name = notifications.title) = 1;
