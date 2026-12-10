-- Migration 0036: Post Update v2 (LOOP-372)
--
-- Frame: Post Update 10463:42203. Extends org_posts (migration 0023,
-- LOOP-338). Routes: GET/POST/PATCH/DELETE /orgs/:orgId/posts in
-- orgs.worker.ts; queries and the scheduled publisher in lib/orgPosts.ts;
-- shared rules in shared/orgPosts.ts.
--
-- type -- 'announcement' | 'reminder' | 'recap'. Existing posts were all
--   announcements in effect, hence the default.
-- title -- optional headline above the body.
-- image_key -- R2 key under orgs/{orgId}/posts/ on EVENT_IMAGES. Served only
--   through GET /orgs/:orgId/posts/:postId/image, which applies the post's
--   audience, so an officers-only post's photo is not a public URL.
-- event_id / file_id -- optional attachments. SET NULL: deleting the event
--   or the file leaves the post, minus the card.
-- audience -- 'all' (followers + members; the public feed) | 'going'
--   (people RSVP'd going to event_id) | 'officers' (org_members). Only 'all'
--   posts are on the public Updates tab.
-- push -- 1 = notify the audience when it goes live (LOOP-338's behaviour,
--   so the default), 0 = post quietly.
-- pinned_until -- NULL with pinned_at set = pinned until unpinned (LOOP-338);
--   a time = the 48 h pin, which the feed ignores once it has passed.
-- publish_at -- when a scheduled post should go live; NULL = immediately.
-- published_at -- when it actually went live; NULL = still scheduled. The
--   */15 cron publishes due posts and sends their notifications, claiming
--   each row by setting this, so a post is never announced twice. Existing
--   rows are backfilled to created_at: they are all live.

ALTER TABLE org_posts ADD COLUMN type TEXT NOT NULL DEFAULT 'announcement';
ALTER TABLE org_posts ADD COLUMN title TEXT;
ALTER TABLE org_posts ADD COLUMN image_key TEXT;
ALTER TABLE org_posts ADD COLUMN event_id INTEGER REFERENCES events(id) ON DELETE SET NULL;
ALTER TABLE org_posts ADD COLUMN file_id INTEGER REFERENCES org_files(id) ON DELETE SET NULL;
ALTER TABLE org_posts ADD COLUMN audience TEXT NOT NULL DEFAULT 'all';
ALTER TABLE org_posts ADD COLUMN push INTEGER NOT NULL DEFAULT 1;
ALTER TABLE org_posts ADD COLUMN pinned_until TEXT;
ALTER TABLE org_posts ADD COLUMN publish_at TEXT;
ALTER TABLE org_posts ADD COLUMN published_at TEXT;

UPDATE org_posts SET published_at = created_at WHERE published_at IS NULL;

-- The cron's read: scheduled posts that are due.
CREATE INDEX IF NOT EXISTS idx_org_posts_scheduled ON org_posts (publish_at)
  WHERE published_at IS NULL;
