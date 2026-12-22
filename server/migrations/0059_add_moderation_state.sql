-- Migration 0059: moderation decisions take effect (LOOP-402)
--
-- moderation_state on each kind of post. A column rather than a join to
-- moderation_checks because the feed reads it for every candidate on every
-- request, and because moderators and reports will set it too, not only the
-- AI. Meanings are in shared/moderation.ts.
--
-- Defaults to 'visible', so every existing row and every scraped event stays
-- exactly as it is. New posts only start as anything else while
-- MODERATION_MODE = "enforce".
--
-- moderation_checks.announced_at: when followers were told about the post a
-- create or publish check was for. A post held back at first and released later
-- still owes them that notification, exactly once.

ALTER TABLE events ADD COLUMN moderation_state TEXT NOT NULL DEFAULT 'visible';
ALTER TABLE org_posts ADD COLUMN moderation_state TEXT NOT NULL DEFAULT 'visible';
ALTER TABLE event_announcements ADD COLUMN moderation_state TEXT NOT NULL DEFAULT 'visible';
ALTER TABLE moderation_checks ADD COLUMN announced_at TEXT;
