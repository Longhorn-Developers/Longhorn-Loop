-- Migration 0041: Poll posts (LOOP-385)
--
-- Extends org_posts (0023, v2 in 0036) with a fourth type, 'poll' -- the
-- composer frame's fourth chip, left off in LOOP-377. Routes: POST/PATCH
-- /orgs/:orgId/posts (create and edit), POST /orgs/:orgId/posts/:postId/vote;
-- queries in lib/orgPolls.ts; the rules (2-6 options, 80 chars) in
-- shared/orgPosts.ts.
--
-- org_posts.poll_multi -- 1 = voters may pick several options. Columns
--   rather than a JSON blob because the vote route reads both on every vote
--   and the cron never needs them; two typed columns are cheaper to read and
--   to constrain than JSON.
-- org_posts.poll_closes_at -- ISO instant; NULL = open until the post is
--   deleted. A vote at or after it is 409 POLL_CLOSED. Compared as a string
--   against strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), like publish_at.
--
-- org_post_poll_options -- the choices, in `sort` order. Replaced wholesale
--   by an edit while the post is still scheduled (nobody can have voted on
--   an unpublished post); frozen once it is live.
--
-- org_post_poll_votes -- one row per (option, voter). The PK allows a voter
--   several rows on one post, which a multi-select poll needs; "one option
--   per voter" on a single-choice poll is the vote route's check, since
--   SQLite cannot make a constraint depend on another table's column. A vote
--   is replaced, not added to: the route deletes the voter's rows for the
--   post and inserts the new ones in one batch. Deleted with the account
--   (lib/accountDeletion.ts) and, explicitly, with the post (lib/orgPosts.ts)
--   -- the CASCADEs are declared but D1 does not promise foreign_keys is on.

ALTER TABLE org_posts ADD COLUMN poll_multi INTEGER NOT NULL DEFAULT 0;
ALTER TABLE org_posts ADD COLUMN poll_closes_at TEXT;

CREATE TABLE IF NOT EXISTS org_post_poll_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES org_posts(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_org_post_poll_options_post
  ON org_post_poll_options (post_id, sort);

CREATE TABLE IF NOT EXISTS org_post_poll_votes (
  post_id INTEGER NOT NULL REFERENCES org_posts(id) ON DELETE CASCADE,
  option_id INTEGER NOT NULL REFERENCES org_post_poll_options(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (post_id, option_id, user_id)
);

-- "Did this user vote, and for what" on every feed read, and account deletion.
CREATE INDEX IF NOT EXISTS idx_org_post_poll_votes_user
  ON org_post_poll_votes (user_id, post_id);
