-- Migration 0032: org points program (LOOP-369)
--
-- Frame: Points & Status 10463:42475 (console), Your Points 10463:39792
-- (member). Routes: server/src/routes/points.worker.ts; awarding on check-in:
-- server/src/lib/orgPoints.ts. Rules, defaults and tier maths:
-- shared/orgPoints.ts. Points are all-time -- no semester reset.
--
-- org_points_settings -- one row per org that has ever touched the program.
--   enabled -- 0 hides points everywhere (console, member screens, member
--     list, My Orgs) and stops new check-in awards. Nothing is deleted, so
--     turning it back on restores every total.
--   seeded_at -- when the default tiers / categories were written (the first
--     enable). Set once, so an org that deleted the defaults doesn't get them
--     back by toggling.
--
-- org_tiers -- status tiers (Bronze 0 / Silver 100 / Gold 250 by default).
--   A member's tier is the highest min_points their total reaches. UNIQUE
--   (org_id, min_points): two tiers at the same threshold would make "which
--   tier am I" a coin toss. `sort` is a display tiebreak only.
--
-- org_point_categories -- what events are worth.
--   rule 'auto_checkin' -- checking in awards `points`; undoing the check-in
--     removes them. 'photo_proof' -- earned by an approved request (LOOP-373).
--
-- events.point_category_id -- the event's category, set from the console.
--   NULL = earns nothing. SET NULL if the category is deleted (the route also
--   clears it explicitly, since D1 does not guarantee foreign_keys is on).
--
-- org_point_ledger -- every award.
--   UNIQUE (org_id, user_id, event_id) is the idempotency rule: one award per
--   person per event however many times they scan, an officer re-checks them
--   in, or a request for the same event is approved. Manual awards with no
--   event (event_id NULL) are not limited by it -- NULLs are distinct.
--   points -- copied from the category at award time, so editing a category's
--     value later doesn't rewrite history.
--   category_id -- likewise a snapshot, for "history by category"; SET NULL if
--     the category is deleted (the points stay).
--   event_id -- SET NULL, not CASCADE: points are all-time, and the cleanup
--     job hard-deleting an old event must not take members' points with it.
--   source -- 'checkin' | 'request' | 'manual'. Undoing a check-in deletes
--     only source 'checkin' rows, so it can't claw back an approved request.

CREATE TABLE IF NOT EXISTS org_points_settings (
  org_id     INTEGER PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled    INTEGER NOT NULL DEFAULT 0,
  seeded_at  TEXT,
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS org_tiers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  min_points INTEGER NOT NULL CHECK (min_points >= 0),
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_org_tiers_org_min ON org_tiers (org_id, min_points);

CREATE TABLE IF NOT EXISTS org_point_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  points     INTEGER NOT NULL CHECK (points >= 0),
  rule       TEXT    NOT NULL CHECK (rule IN ('auto_checkin', 'photo_proof')),
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_org_point_categories_org ON org_point_categories (org_id);

ALTER TABLE events ADD COLUMN point_category_id INTEGER
  REFERENCES org_point_categories(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_events_point_category ON events (point_category_id);

CREATE TABLE IF NOT EXISTS org_point_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id    INTEGER REFERENCES events(id) ON DELETE SET NULL,
  category_id INTEGER REFERENCES org_point_categories(id) ON DELETE SET NULL,
  points      INTEGER NOT NULL,
  source      TEXT    NOT NULL CHECK (source IN ('checkin', 'request', 'manual')),
  awarded_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (org_id, user_id, event_id)
);

-- Per-org totals (member list) use the UNIQUE index's (org_id, user_id)
-- prefix; this one serves "my points across orgs" (/orgs/mine, /orgs/joined).
CREATE INDEX IF NOT EXISTS idx_org_point_ledger_user ON org_point_ledger (user_id, org_id);
