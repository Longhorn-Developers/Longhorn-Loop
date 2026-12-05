-- Migration 0026: per-org mute for followers (LOOP-339)
--
-- "Mute updates" in the org page's ••• sheet: "Stop notifications, keep
-- following". A column on the follow row rather than a table of its own,
-- because a mute only means anything while you follow: unfollowing deletes the
-- row and the mute with it, and following again starts unmuted. A separate
-- table would need its own cleanup on unfollow to get the same behaviour.
--
-- muted_at -- when the follower muted this org; NULL = not muted. A timestamp
--   rather than a 0/1 flag for the price of nothing, so "muted since" is
--   answerable later without another migration.
--
-- Read by lib/orgFollowerNotifications.ts, which skips muted followers for
-- every org-follower notification. The global pause in
-- followed_org_notification_settings still applies on top.

ALTER TABLE org_followers ADD COLUMN muted_at TEXT;
