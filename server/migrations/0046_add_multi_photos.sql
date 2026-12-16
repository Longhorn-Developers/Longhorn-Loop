-- Migration 0046: several photos on point requests and org posts
--
-- Before: one photo each, in org_point_requests.photo_key (LOOP-373) and
-- org_posts.image_key (LOOP-372). Now up to MAX_POINT_REQUEST_PHOTOS (4) and
-- MAX_ORG_POST_PHOTOS (6), constants in shared/orgPhotos.ts.
--
-- WHY CHILD TABLES rather than a JSON array in the old column: a row per
-- photo gives each one a stable id. An edit names the photos to keep by id
-- (and the route checks every id belongs to that post), the photo URL is
-- built from the id so replacing a photo changes its URL (image caches keyed
-- on URL never show a stale picture), and R2 cleanup can read keys with
-- plain SQL instead of parsing JSON.
--
-- THE OLD COLUMNS STAY, mirroring the FIRST photo's key. That keeps an older
-- client's `photo_url` / `image_url` (and the old /photo, /image routes)
-- working, keeps has_photo meaningful, and means a Worker that hasn't been
-- deployed yet still finds the first photo where it expects it.
--
-- position: 0-based order, contiguous; the writers renumber on every change.
-- ON DELETE CASCADE from the parent: deleting a request or a post (or the
-- org/user cascade above them) drops its photo rows. The R2 objects are not
-- the database's to delete -- the routes and lib/r2Cleanup.ts read the keys
-- first and delete them after the D1 write.

CREATE TABLE IF NOT EXISTS org_point_request_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES org_point_requests(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  r2_key     TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (request_id, position)
);

CREATE TABLE IF NOT EXISTS org_post_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    INTEGER NOT NULL REFERENCES org_posts(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  r2_key     TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (post_id, position)
);

-- Backfill: every existing single photo becomes position 0. OR IGNORE so a
-- re-run (or a row a new Worker already wrote) is a no-op.
INSERT OR IGNORE INTO org_point_request_photos (request_id, position, r2_key)
  SELECT id, 0, photo_key FROM org_point_requests WHERE photo_key IS NOT NULL;

INSERT OR IGNORE INTO org_post_photos (post_id, position, r2_key)
  SELECT id, 0, image_key FROM org_posts WHERE image_key IS NOT NULL;
