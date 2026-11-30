-- Migration 0023: org Updates posts (LOOP-338)
--
-- The org page's Updates tab: posts written by an org's admins/editors and
-- attributed to the org, with one optional pinned post on top. Org-level, so
-- not event_announcements (which is per-event; see shared/orgPosts.ts).
--
-- Numbered 0023 because 0022 (normalize event datetimes, LOOP-296) was taken
-- on another branch. The two are independent; either may apply first.
--
-- Timestamps are ISO 8601 UTC with a T and a Z, not datetime('now')'s
-- "YYYY-MM-DD HH:MM:SS": the client turns created_at into "1d" with new Date(),
-- and the space-separated form is not a format every JS engine parses.

CREATE TABLE IF NOT EXISTS org_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Who typed it, for the console. SET NULL rather than CASCADE: the post is
  -- the org's, and an officer deleting their account shouldn't erase it.
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  -- NULL = not pinned. At most one non-NULL per org, enforced by the route.
  pinned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- The feed read: one org's posts, newest first (ids are monotonic, and the
-- cursor pages on id).
CREATE INDEX IF NOT EXISTS idx_org_posts_org ON org_posts(org_id, id DESC);
