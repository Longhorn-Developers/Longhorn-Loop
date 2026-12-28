-- Longhorn Loop D1 Database Schema

-- Users table -- core profile info from onboarding
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  avatar INTEGER,
  year_classification TEXT,
  unique_classification TEXT,
  agreed_responsible_use INTEGER NOT NULL DEFAULT 0,
  agreed_visibility_acknowledgment INTEGER NOT NULL DEFAULT 0,
  agreed_community_guidelines INTEGER NOT NULL DEFAULT 0,
  notifications_enabled INTEGER NOT NULL DEFAULT 0,
  terms_accepted_at TEXT,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  -- Short profile bio, edited on Edit Profile (LOOP-181). NULL = unset.
  bio TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Bevo customization "recipe" JSON (shared/avatar.ts AvatarConfig) and an
  -- uploaded photo URL, both replacing `avatar` as what onboarding writes
  -- (migration 0018). See that file for display precedence.
  avatar_config TEXT,
  profile_photo_url TEXT,
  -- Home building code from lib/utBuildings.ts (LOOP-340, migration 0044),
  -- e.g. 'GDC'. NULL = unset. Drives My Orgs' "N min walk from GDC".
  home_building TEXT,
  -- UT eduPersonPrincipalName, lowercase (LOOP-408, migration 0050). Set by
  -- loop-auth on UT sign-in; how it finds the account when the email changes.
  ut_eppn TEXT,
  -- 'hidden' keeps the bio from other people until it is changed (LOOP-402,
  -- migration 0060). See shared/moderation.ts.
  moderation_state TEXT NOT NULL DEFAULT 'visible',
  -- NULL = not suspended; year 9999 = until reviewed (LOOP-402, migration 0061).
  suspended_until TEXT,
  suspension_reason TEXT,
  suspension_review_note TEXT,
  suspension_review_at TEXT,
  -- Uploaded picture across the top of the profile (migration 0062). NULL =
  -- the plain cover band.
  cover_photo_url TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ut_eppn ON users(ut_eppn);

-- Linked socials -- up to MAX_LINKED_SOCIALS (3) per user (LOOP-181).
-- One row per (user, platform); the 3-max cap is enforced in the route
-- handler because SQLite can't express it as a constraint.
CREATE TABLE IF NOT EXISTS user_socials (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform   TEXT    NOT NULL,  -- see shared/socialPlatforms.ts
  url        TEXT    NOT NULL,  -- normalized absolute https URL
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_user_socials_user ON user_socials(user_id);

-- User-to-user follows (Profile Main frame). Drives the "N followers -
-- N following" line on the profile header. Distinct from org_followers
-- (user->org) and org_follows (org->org).
CREATE TABLE IF NOT EXISTS user_follows (
  follower_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (follower_user_id, followed_user_id),
  CHECK (follower_user_id <> followed_user_id)
);

CREATE INDEX IF NOT EXISTS idx_user_follows_followed ON user_follows(followed_user_id);

-- Blocks (LOOP-180). A block means MUTUAL invisibility: neither side sees the
-- other's profile or events, and neither can follow the other. Blocking also
-- deletes any existing follow in both directions, which the route does rather
-- than a trigger, so the destructive part is visible in the handler.
--
-- The row is directional even though the effect is symmetric, so that A
-- unblocking B cannot silently lift a block B placed on A.
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (blocker_user_id, blocked_user_id),
  CHECK (blocker_user_id <> blocked_user_id)
);

-- The primary key answers "did I block them?"; every enforcement point also
-- asks the mirror question, which leads on the blocked column.
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_user_id);

-- User majors -- supports multiple majors per user
CREATE TABLE IF NOT EXISTS user_majors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  major TEXT NOT NULL,
  UNIQUE(user_id, major)
);

-- User interest tags -- selected during onboarding
CREATE TABLE IF NOT EXISTS user_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  UNIQUE(user_id, tag)
);

-- Verification codes -- replaces the in-memory authStore
CREATE TABLE IF NOT EXISTS verification_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER NOT NULL
);

-- Sign-in code sends in the last hour, for the per-address and per-network
-- limits (migration 0051, src/lib/codeSendLimits.ts). `key` is an HMAC, never
-- the email or IP itself.
CREATE TABLE IF NOT EXISTS auth_code_sends (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  key     TEXT    NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_code_sends_key ON auth_code_sends(key, sent_at);
CREATE INDEX IF NOT EXISTS idx_auth_code_sends_sent ON auth_code_sends(sent_at);

-- Organizations -- scraped from HornsLink
CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT,
  profile_picture TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  -- President on file, checked against a claimant's entered email (LOOP-185).
  -- NULL = nobody on record, which the route treats as a mismatch.
  president_email TEXT,
  -- unverified | pending_review | rejected. Distinct from `verified`,
  -- which only a human approval flips.
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  -- "What best describes this organization?" from the registration form
  -- (LOOP-141). One of shared/orgRegistration.ts ORG_CATEGORIES; NULL means
  -- unanswered, which is every scraped row. Written only once a claim's code
  -- is confirmed, so an unverified stranger can't relabel a public org.
  category TEXT,
  -- Org-framed bio shown on the public org profile (LOOP-180). Nullable, and
  -- NULL on every row today: nothing writes it yet -- the org console has no
  -- edit-profile screen -- so this is the read side only.
  bio TEXT,
  -- HornsLink's own description of the org, plain text, rewritten by the daily
  -- directory scrape (LOOP-347, migration 0049). Separate from `bio` on
  -- purpose: the scraper must never overwrite what officers wrote.
  description TEXT,
  -- Tagging queue for org_tags (LOOP-348, migration 0057). tags_stale 1 = the
  -- name, bio or description changed since the LLM last tagged this org, or it
  -- never has. tags_checked_at = last attempt, so failing orgs can't starve
  -- the rest. updated_at can't do this job: every scrape bumps it.
  tags_stale INTEGER NOT NULL DEFAULT 1,
  tags_checked_at TEXT,
  -- Public "Email the org" address the org chooses (LOOP-337, migration
  -- 0024). Never president_email, which is the private claim address.
  contact_email TEXT,
  -- How people join (LOOP-336, migration 0030). Values owned by
  -- shared/orgMembership.ts; see the migration for each column.
  join_method TEXT NOT NULL DEFAULT 'request',
  accepting_members INTEGER NOT NULL DEFAULT 1,
  join_question TEXT,
  join_question_required INTEGER NOT NULL DEFAULT 0,
  join_url TEXT,
  join_url_type TEXT,
  join_button_label TEXT,
  join_external_confirm TEXT NOT NULL DEFAULT 'officer_adds',
  notify_join_requests INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'hornslink',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Set when an admin deletes the org (migration 0053). Hidden everywhere, and
  -- every row kept, so it can be restored: lib/orgDeletion.ts.
  deleted_at TEXT,
  deleted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  -- When it last hosted a HornsLink event (migration 0054), ISO UTC. Orgs quiet
  -- for a year are left out of the org lists: lib/orgActivity.ts.
  last_event_at TEXT
);

-- Events -- scraped from HornsLink and other sources
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'hornslink',
  source_event_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  start_datetime TEXT NOT NULL,
  end_datetime TEXT,
  venue_type TEXT NOT NULL DEFAULT 'in_person',
  location_short TEXT,
  location_full TEXT,
  latitude REAL,
  longitude REAL,
  host_organization_id INTEGER REFERENCES organizations(id),
  host_organization_name TEXT,
  event_url TEXT,
  rsvp_url TEXT,
  image_url TEXT,
  image_width INTEGER,
  image_height INTEGER,
  image_aspect_ratio TEXT CHECK(image_aspect_ratio IN ('vertical', 'square', 'horizontal', 'none')),
  image_mime_type TEXT,
  image_alt_text TEXT,
  theme TEXT,
  visibility TEXT DEFAULT 'Public',
  rsvp_total INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Purge target for the cleanup job (LOOP-150); defaults to end_datetime + 7 days
  expires_at TEXT,
  -- Pins an event to the top of feeds
  is_featured INTEGER NOT NULL DEFAULT 0,
  -- NULL for scraped events; set for user-created events
  created_by_user_id INTEGER REFERENCES users(id),
  -- Soft-delete flag set by the cleanup job instead of a hard delete, so
  -- past user-linked events remain visible in profile history (LOOP-200)
  is_archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  -- Denormalized signal counters (Phase 1). Kept in sync inline by the
  -- save/rsvp/view endpoints; count distinct users, not raw pings.
  save_count INTEGER NOT NULL DEFAULT 0,
  rsvp_count INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 0,
  -- Headcount notifications to org officers (LOOP-345, migration 0025). The
  -- highest RSVP milestone already sent (only ever raised, so a dip and
  -- re-cross doesn't repeat it), when it was sent (one per event per hour),
  -- and when the day-of summary went out (once per event).
  headcount_milestone_notified INTEGER NOT NULL DEFAULT 0,
  headcount_notified_at TEXT,
  headcount_summary_sent_at TEXT,
  -- What the creator said this is in the Create Event wizard (LOOP-274,
  -- migration 0027): an id from shared/eventTypes.ts. NULL for scraped events
  -- and anything created before 0027; the profile chip filter falls back to
  -- event_tags for those rows.
  event_type TEXT,
  -- Drafts, capacity and Maybe RSVPs (LOOP-360, migration 0028). status gains
  -- 'draft' alongside 'active' / 'cancelled'; an undated draft stores '' in
  -- start_datetime (see the migration). capacity NULL = no limit. maybe_count
  -- is maintained beside rsvp_count, which stays going-only.
  capacity INTEGER,
  maybe_count INTEGER NOT NULL DEFAULT 0,
  -- Check-in window override (LOOP-363, migration 0029). NULL = the default,
  -- 30 min before start to 60 min after end (lib/checkinToken.ts).
  checkin_opens_at TEXT,
  checkin_closes_at TEXT,
  -- Door scans paused by an officer (LOOP-363, migration 0040). NULL = not
  -- paused. "End check-in" sets checkin_closes_at instead.
  checkin_paused_at TEXT,
  -- Points category (LOOP-369, migration 0032). NULL = earns no points.
  point_category_id INTEGER REFERENCES org_point_categories(id) ON DELETE SET NULL,
  -- Room-change history (LOOP-340, migration 0043): the location before the
  -- latest change to a published event, and when. NULL = never moved (or
  -- moved back). Drives My Orgs' "Room changed" chip.
  previous_location TEXT,
  location_changed_at TEXT,
  -- Event series (LOOP-399, migration 0047): one opaque id shared by every
  -- row a single multi-date create wrote. NULL = a standalone event.
  series_id TEXT,
  -- 1 = cancelled because its org was deleted (migration 0053), so restoring
  -- the org knows which events to bring back.
  cancelled_with_org INTEGER NOT NULL DEFAULT 0,
  -- 'visible' | 'limited' | 'hidden' | 'pending' (LOOP-402, migration 0059);
  -- shared/moderation.ts says what each means.
  moderation_state TEXT NOT NULL DEFAULT 'visible',
  UNIQUE(source, source_event_id)
);

-- Cleanup job (LOOP-150) and past-events view (LOOP-200) both filter on these
CREATE INDEX IF NOT EXISTS idx_events_is_archived ON events(is_archived);
CREATE INDEX IF NOT EXISTS idx_events_created_by_user_id ON events(created_by_user_id);
CREATE INDEX idx_events_venue_type ON events(venue_type);
-- Profile / org-console General / Academic / Social chips (LOOP-274)
CREATE INDEX IF NOT EXISTS idx_events_event_type ON events(event_type);
-- Org console Upcoming / Drafts / Past (LOOP-360)
CREATE INDEX IF NOT EXISTS idx_events_host_status ON events(host_organization_id, status);
-- Clearing a deleted points category off its events (LOOP-369)
CREATE INDEX IF NOT EXISTS idx_events_point_category ON events(point_category_id);
-- Finding a series' sibling dates (LOOP-399)
CREATE INDEX IF NOT EXISTS idx_events_series_id ON events(series_id);
-- The feed's candidate pool: filter on status and is_archived, order by start
-- (LOOP-351)
CREATE INDEX IF NOT EXISTS idx_events_feed ON events(status, is_archived, start_datetime);

-- User settings -- preferences, notification toggles, delivery channels
-- (LOOP-184). Created lazily; absent row means "all defaults".
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,

  -- Preferences
  dark_mode INTEGER NOT NULL DEFAULT 0,

  -- Notifications: from-activity toggles
  event_reminders     INTEGER NOT NULL DEFAULT 1,
  new_events          INTEGER NOT NULL DEFAULT 1,
  weekly_digest       INTEGER NOT NULL DEFAULT 0,
  rsvp_confirmations  INTEGER NOT NULL DEFAULT 1,

  -- How long before an event a reminder fires. Stored in minutes rather than
  -- a label so the reminder cron can do arithmetic without parsing strings;
  -- the UI maps these to "1 hour before" / "1 day before" etc.
  reminder_lead_minutes INTEGER NOT NULL DEFAULT 1440,

  -- Delivery channels
  channel_push   INTEGER NOT NULL DEFAULT 1,
  channel_email  INTEGER NOT NULL DEFAULT 0,
  channel_in_app INTEGER NOT NULL DEFAULT 1,

  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Feedback submissions from the Settings feedback form ("Let us know your
-- thoughts") and Report a Bug.
--
-- user_id is nullable and ON DELETE SET NULL: deleting an account must not
-- delete the feedback, or a bug report vanishes the moment the reporter
-- leaves -- exactly when the team still needs it.
CREATE TABLE IF NOT EXISTS feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind       TEXT    NOT NULL DEFAULT 'feedback'
             CHECK(kind IN ('feedback', 'bug', 'support')),
  message    TEXT    NOT NULL,
  -- Free-form client context (app version, platform) for triage.
  context    TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);

-- Org membership. Two roles, matching the badges in the Figma Members tab:
--   admin  -- can change roles, remove editors, and invite
--   editor -- can post/manage events, cannot manage people
CREATE TABLE IF NOT EXISTS org_members (
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT    NOT NULL CHECK(role IN ('admin', 'editor')),
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  -- Officer title shown on the People tab ("President"); role still decides
  -- permissions (LOOP-337, migration 0024).
  title      TEXT,
  PRIMARY KEY (org_id, user_id)
);

-- Regular org members (LOOP-336, migration 0030). Separate from org_members,
-- which stays the officer team, so console permission checks never see a
-- regular member. Officers get a row here too (source 'officer') so they count
-- as members and can hold points.
CREATE TABLE IF NOT EXISTS org_memberships (
  org_id    INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status    TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active')),
  source    TEXT    NOT NULL
            CHECK (source IN ('request', 'open', 'external', 'officer', 'added')),
  joined_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_org_memberships_user ON org_memberships(user_id);

-- Dues TRACKING (LOOP-340, migration 0045). Loop never moves money: officers
-- set what is owed and the org's own payment link, members tap Pay (the link),
-- officers mark them paid. One current period per org; DELETE ends it and its
-- payments, so the next period starts with nobody paid. See the migration.
CREATE TABLE IF NOT EXISTS org_dues (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id       INTEGER NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  label        TEXT,
  due_date     TEXT,
  payment_url  TEXT,
  updated_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- No row = unpaid for that period.
CREATE TABLE IF NOT EXISTS org_dues_payments (
  dues_id   INTEGER NOT NULL REFERENCES org_dues(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  marked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  marked_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (dues_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_org_dues_payments_user ON org_dues_payments(user_id);

-- "Request To Join" queue (LOOP-336). At most one pending row per person per
-- org (partial unique index); declined requesters may ask again as a new row.
CREATE TABLE IF NOT EXISTS org_join_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer      TEXT,
  status      TEXT    NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'declined')),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  -- 'in_app' | 'external' (an "I applied" confirmation from the org's external
  -- link, awaiting officer approval). Migration 0039.
  source      TEXT    NOT NULL DEFAULT 'in_app'
);
CREATE INDEX IF NOT EXISTS idx_org_join_requests_org ON org_join_requests(org_id, status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_org_join_requests_one_pending
  ON org_join_requests(org_id, user_id) WHERE status = 'pending';

-- Points program (LOOP-369, migration 0032). All-time totals: a member's
-- points are the sum of their ledger rows in the org; their tier is the
-- highest min_points reached. enabled = 0 hides everything, deletes nothing.
-- seeded_at marks the one-time default seed on first enable.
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_org_tiers_org_min ON org_tiers(org_id, min_points);

-- rule 'auto_checkin' awards on check-in; 'photo_proof' via an approved
-- point request (LOOP-373).
CREATE TABLE IF NOT EXISTS org_point_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  points     INTEGER NOT NULL CHECK (points >= 0),
  rule       TEXT    NOT NULL CHECK (rule IN ('auto_checkin', 'photo_proof')),
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_org_point_categories_org ON org_point_categories(org_id);

-- Every award. UNIQUE (org, user, event) = one award per person per event.
-- points / category_id are snapshots. event_id SET NULL so purging an old
-- event keeps the points. Undoing a check-in deletes only source 'checkin'.
CREATE TABLE IF NOT EXISTS org_point_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id    INTEGER REFERENCES events(id) ON DELETE SET NULL,
  category_id INTEGER REFERENCES org_point_categories(id) ON DELETE SET NULL,
  points      INTEGER NOT NULL,
  source      TEXT    NOT NULL CHECK (source IN ('checkin', 'request', 'manual')),
  awarded_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  -- Officer's note on a manual award / deduction (LOOP-383, migration 0042).
  -- Required for source 'manual' by the route; NULL for check-in / request.
  reason      TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (org_id, user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_org_point_ledger_user ON org_point_ledger(user_id, org_id);

-- Point requests with photo proof (LOOP-373, migration 0033). kind /
-- category_id / points are snapshots at submission. photo_key is an R2 key
-- served only through the auth-checked photo route, never as a public URL.
-- One request per member per event; approval writes the ledger.
CREATE TABLE IF NOT EXISTS org_point_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES org_point_categories(id) ON DELETE SET NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('photo_proof', 'missed_checkin')),
  points      INTEGER NOT NULL,
  reason      TEXT,
  photo_key   TEXT,
  status      TEXT    NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'declined')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (org_id, user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_org_point_requests_org ON org_point_requests(org_id, status, created_at);

-- Proof photos, up to MAX_POINT_REQUEST_PHOTOS per request (migration 0046,
-- see it for why a child table). photo_key above mirrors position 0 for older
-- clients. r2_key is never sent to a client.
CREATE TABLE IF NOT EXISTS org_point_request_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES org_point_requests(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  r2_key     TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (request_id, position)
);

-- Org files library (LOOP-364, migration 0034). r2_key is never sent to a
-- client: downloads are Worker-proxied and re-check audience every request.
CREATE TABLE IF NOT EXISTS org_files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  r2_key      TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  mime        TEXT    NOT NULL,
  size_bytes  INTEGER NOT NULL,
  kind        TEXT    NOT NULL DEFAULT 'other'
              CHECK (kind IN ('slides', 'pdf', 'form', 'other')),
  audience    TEXT    NOT NULL DEFAULT 'members'
              CHECK (audience IN ('public', 'members', 'officers')),
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_org_files_org ON org_files(org_id, audience, created_at);

-- Roster exports (LOOP-374, migration 0037): one row per CSV pulled.
CREATE TABLE IF NOT EXISTS org_export_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  who        TEXT    NOT NULL,
  cols       TEXT    NOT NULL,
  row_count  INTEGER NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_org_export_log_org ON org_export_log(org_id, created_at);

-- An org's linked socials (LOOP-337). Same platform ids and URL rules as
-- user_socials.
CREATE TABLE IF NOT EXISTS org_socials (
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  platform   TEXT    NOT NULL,  -- see shared/socialPlatforms.ts
  url        TEXT    NOT NULL,  -- normalized absolute https URL
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (org_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id);
CREATE INDEX IF NOT EXISTS idx_org_members_org  ON org_members(org_id);

-- Pending editor invites (the Invite Editor modal, LOOP-182).
--
-- Keyed by email rather than user_id on purpose: the Figma flow searches by UT
-- email and the invitee may not have an account yet. The row is created at
-- invite time and consumed when they accept, at which point an org_members row
-- is written.
--
-- UNIQUE(org_id, email) means re-inviting the same person updates the existing
-- invite instead of accumulating duplicates.
CREATE TABLE IF NOT EXISTS org_invites (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email      TEXT    NOT NULL,
  role       TEXT    NOT NULL DEFAULT 'editor' CHECK(role IN ('admin', 'editor')),
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status     TEXT    NOT NULL DEFAULT 'pending'
             CHECK(status IN ('pending', 'accepted', 'revoked', 'expired')),
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT    NOT NULL DEFAULT (datetime('now', '+14 days')),
  UNIQUE(org_id, email)
);

CREATE INDEX IF NOT EXISTS idx_org_invites_email ON org_invites(email);

-- Users following an org. Drives the "36 followers" count in the console
-- header and, later, follow-based feed signals.
CREATE TABLE IF NOT EXISTS org_followers (
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  -- "Mute updates" (LOOP-339, migration 0026): when this follower muted the
  -- org, NULL if not. Lives on the follow row so unfollowing clears it.
  muted_at   TEXT,
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_followers_org ON org_followers(org_id);

-- Orgs following other orgs. Separate from org_followers because the header
-- shows both numbers ("36 followers - 44 following") and they are genuinely
-- different relationships; collapsing them into one polymorphic table would
-- make every query carry a discriminator for no benefit.
CREATE TABLE IF NOT EXISTS org_follows (
  org_id          INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  followed_org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (org_id, followed_org_id),
  -- An org following itself would inflate its own numbers.
  CHECK (org_id <> followed_org_id)
);

-- An org's regular meeting times (LOOP-319, migration 0021). Visible only to
-- the org's members; the server withholds them from everyone else. Weekly
-- recurring only, Austin wall-clock "HH:MM". See shared/orgMeetings.ts.
CREATE TABLE IF NOT EXISTS org_meetings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  -- 0 = Sunday ... 6 = Saturday
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TEXT NOT NULL,
  end_time TEXT,
  location TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_org_meetings_org ON org_meetings(org_id, day_of_week, start_time);

-- Org Updates posts (LOOP-338, migration 0023). One pinned post per org at
-- most, enforced by the route. ISO timestamps: see the migration.
CREATE TABLE IF NOT EXISTS org_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  pinned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- Post Update v2 (LOOP-372, migration 0036); see the migration for each.
  type TEXT NOT NULL DEFAULT 'announcement',  -- announcement | reminder | recap
  title TEXT,
  image_key TEXT,                             -- R2, served via the post route
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  file_id INTEGER REFERENCES org_files(id) ON DELETE SET NULL,
  audience TEXT NOT NULL DEFAULT 'all',       -- all | going | officers
  push INTEGER NOT NULL DEFAULT 1,
  pinned_until TEXT,                          -- NULL = pinned until unpinned
  publish_at TEXT,                            -- scheduled time; NULL = now
  published_at TEXT,                          -- NULL = still scheduled
  -- Polls (LOOP-385, migration 0041); see the migration.
  poll_multi INTEGER NOT NULL DEFAULT 0,      -- 1 = several options per voter
  poll_closes_at TEXT,                        -- NULL = never closes
  -- 'visible' | 'limited' | 'hidden' | 'pending' (LOOP-402, migration 0059);
  -- shared/moderation.ts says what each means.
  moderation_state TEXT NOT NULL DEFAULT 'visible'
);

CREATE INDEX IF NOT EXISTS idx_org_posts_org ON org_posts(org_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_org_posts_scheduled ON org_posts(publish_at)
  WHERE published_at IS NULL;

-- Poll options and votes (LOOP-385, migration 0041). One vote row per
-- (option, voter); a single-choice poll's one-row-per-voter rule is the vote
-- route's, since a PK can't read org_posts.poll_multi.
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

CREATE INDEX IF NOT EXISTS idx_org_post_poll_votes_user
  ON org_post_poll_votes (user_id, post_id);

-- Post photos, up to MAX_ORG_POST_PHOTOS per post (migration 0046).
-- org_posts.image_key mirrors position 0 for older clients.
CREATE TABLE IF NOT EXISTS org_post_photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    INTEGER NOT NULL REFERENCES org_posts(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  r2_key     TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (post_id, position)
);

-- Per-org notification toggles (Figma Frame 470). One row per org; defaults
-- match the design's on-by-default state.
CREATE TABLE IF NOT EXISTS org_notification_settings (
  org_id            INTEGER PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  new_rsvps         INTEGER NOT NULL DEFAULT 1,
  new_followers     INTEGER NOT NULL DEFAULT 1,
  event_reports     INTEGER NOT NULL DEFAULT 1,
  org_team_invites  INTEGER NOT NULL DEFAULT 1,
  updated_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Notification toggles for the orgs a user follows (LOOP-180, Figma Frame
-- 471). GLOBAL, not per-org: one row per user, applying across every org they
-- follow, because the frame shows three switches and no per-org list. Per-org
-- muting is the obvious extension -- an (org_id, user_id) table with the same
-- three columns, falling back to this row.
--
-- The mirror image of org_notification_settings above: that one is what an
-- org's admins hear about their own org, this is what a follower hears about
-- the orgs they follow. Created lazily; no row means all defaults.
CREATE TABLE IF NOT EXISTS followed_org_notification_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Master switch. Off by default: following an org is asking to hear from it.
  paused               INTEGER NOT NULL DEFAULT 0,
  new_event_posts      INTEGER NOT NULL DEFAULT 1,
  event_detail_changes INTEGER NOT NULL DEFAULT 1,
  updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Event categories -- many-to-many
CREATE TABLE IF NOT EXISTS event_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL,
  category_name TEXT,
  UNIQUE(event_id, category_id)
);

-- Announcements posted by an event's host (Manage Event sheet). Stored rather
-- than fired-and-forgotten: someone who RSVPs tomorrow should still see that
-- the room changed, and a swiped-away notification should not be the only
-- record that the host said anything.
CREATE TABLE IF NOT EXISTS event_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  author_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  -- Whether the host asked for this to reach people rather than just sit on
  -- the event page. Today that means rows in `notifications`; when push
  -- delivery exists it reads the same flag.
  notify INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- 'visible' | 'limited' | 'hidden' | 'pending' (LOOP-402, migration 0059);
  -- shared/moderation.ts says what each means.
  moderation_state TEXT NOT NULL DEFAULT 'visible'
);
CREATE INDEX IF NOT EXISTS idx_event_announcements_event
  ON event_announcements(event_id, created_at DESC);

-- Event perks/benefits (Free Food, Free Stuff, etc.)
CREATE TABLE IF NOT EXISTS event_benefits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  benefit_name TEXT NOT NULL,
  UNIQUE(event_id, benefit_name)
);

-- Category lookup -- maps HornsLink category IDs to names
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'hornslink'
);

-- Saved events -- user bookmarks, drives the home screen bookmark icon
-- and the event-reminder notification cron job
CREATE TABLE IF NOT EXISTS saved_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  reminder_sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, event_id)
);

-- Event RSVPs -- deduped per user (LOOP-211). Drives rsvp_count.
CREATE TABLE IF NOT EXISTS event_rsvps (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- 'going' counts toward events.rsvp_count, 'maybe' toward maybe_count
  -- (LOOP-360, migration 0028).
  status TEXT NOT NULL DEFAULT 'going' CHECK (status IN ('going', 'maybe')),
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_event_rsvps_event ON event_rsvps(event_id);

-- Attendance (LOOP-363, migration 0029). One row per person who showed up,
-- by door-QR scan ('qr'), officer check-in of an RSVP ('manual') or officer
-- check-in of a Loop user with no RSVP ('walk_in'). The PK keeps check-ins
-- distinct per user. ISO timestamps, like the event datetimes.
CREATE TABLE IF NOT EXISTS event_attendance (
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method        TEXT    NOT NULL CHECK (method IN ('qr', 'manual', 'walk_in')),
  checked_in_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  checked_in_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (event_id, user_id)
);
-- Member activity buckets (LOOP-336): check-ins per user over 60 days.
CREATE INDEX IF NOT EXISTS idx_event_attendance_user ON event_attendance(user_id, checked_in_at);

-- Post-event feedback forms (LOOP-368, migration 0031). Not `feedback` (app
-- bug reports). A form row exists only once an officer saves or sends it;
-- questions JSON per shared/eventFeedback.ts. sent_at is claimed once.
CREATE TABLE IF NOT EXISTS event_feedback_forms (
  event_id           INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  questions          TEXT    NOT NULL,
  send_after_minutes INTEGER NOT NULL DEFAULT 120,
  auto_send          INTEGER NOT NULL DEFAULT 1,
  sent_at            TEXT,
  recipient_count    INTEGER,
  created_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_event_feedback_forms_due ON event_feedback_forms(sent_at, auto_send);

-- One response per attendee per event. user_id exists ONLY to enforce that;
-- team-facing reads never select it (anonymous to officers).
CREATE TABLE IF NOT EXISTS event_feedback_responses (
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answers    TEXT    NOT NULL,
  rating     INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (event_id, user_id)
);

-- Event views -- deduped per user (Phase 1). Drives view_count.
CREATE TABLE IF NOT EXISTS event_views (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Where the first view came from (LOOP-370, migration 0035); NULL = no hint.
  source TEXT,
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_event_views_event ON event_views(event_id);

-- Event tags -- classifier-assigned bucket + tag pairs (LOOP-221)
CREATE TABLE IF NOT EXISTS event_tags (
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  bucket_id TEXT    NOT NULL,
  tag       TEXT    NOT NULL,
  -- How the tag was assigned: 'semantic' (a Vectorize match) or 'keyword'
  -- (the classifier fallback). 'keyword' is truthful for every row written
  -- before semantic tagging existed.
  source    TEXT    NOT NULL DEFAULT 'keyword',
  -- Cosine similarity for semantic tags; NULL for keyword tags, which have
  -- no score to record.
  score     REAL,
  PRIMARY KEY (event_id, bucket_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_event_tags_event  ON event_tags(event_id);
CREATE INDEX IF NOT EXISTS idx_event_tags_bucket ON event_tags(bucket_id);

-- Org tags -- event_tags for organizations (LOOP-348, migration 0057)
CREATE TABLE IF NOT EXISTS org_tags (
  org_id    INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  bucket_id TEXT    NOT NULL,
  tag       TEXT    NOT NULL,
  -- 'semantic' (the LLM picked it) or 'keyword' (the classifier fallback).
  source    TEXT    NOT NULL DEFAULT 'keyword',
  -- Ranking confidence for semantic tags; NULL for keyword tags.
  score     REAL,
  PRIMARY KEY (org_id, bucket_id, tag)
);
-- By bucket only: lookups by org_id already use the primary key's prefix.
CREATE INDEX IF NOT EXISTS idx_org_tags_bucket ON org_tags(bucket_id);

-- Notifications -- activity center entries per user
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  subtitle TEXT,
  avatar_url TEXT,
  thumbnail_url TEXT,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  -- The org the row is about (LOOP-367, migration 0038), so the client opens
  -- it by id instead of searching for the org name in the title. NULL for
  -- rows with no org (reminders, personal events).
  org_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  read_at TEXT,
  -- Set when the push sender takes the row (LOOP-342, migration 0055).
  push_claimed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The only read this table has is "WHERE user_id = ? ORDER BY created_at
-- DESC", so the index carries both halves of it.
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_unpushed
  ON notifications(id) WHERE push_claimed_at IS NULL;

-- Push delivery (LOOP-342). See migration 0055.
CREATE TABLE IF NOT EXISTS push_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);

CREATE TABLE IF NOT EXISTS push_tickets (
  ticket_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Event reports -- user-submitted moderation reports. What they add up to is in
-- lib/moderation/reports.ts (LOOP-402). The reporter stops seeing the event
-- immediately regardless.
CREATE TABLE IF NOT EXISTS event_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  reasons TEXT NOT NULL,        -- JSON array of reason codes
  description TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  points REAL NOT NULL DEFAULT 1, -- what it was worth when made (migration 0060)
  outcome TEXT,                   -- NULL until reviewed: 'kept' | 'limited' | 'removed'
  needs_person INTEGER NOT NULL DEFAULT 1, -- 1: the AI finding nothing wrong is no answer
  UNIQUE(user_id, event_id)     -- one report per user per event
);

CREATE INDEX IF NOT EXISTS idx_event_reports_event ON event_reports(event_id);

-- Reports about people, organizations and org posts (migration 0052,
-- routes/reports.worker.ts). target_id has no foreign key: it points at three
-- tables. `snapshot` is what the target said when it was reported.
CREATE TABLE IF NOT EXISTS content_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT    NOT NULL CHECK (target_type IN ('user', 'org', 'post')),
  target_id   INTEGER NOT NULL,
  reasons     TEXT    NOT NULL,  -- JSON array of codes from shared/reports.ts
  description TEXT    NOT NULL,
  snapshot    TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- As on event_reports (LOOP-402, migration 0060).
  points      REAL    NOT NULL DEFAULT 1,
  outcome     TEXT,
  needs_person INTEGER NOT NULL DEFAULT 1,
  UNIQUE (user_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_content_reports_target ON content_reports(target_type, target_id);

-- LOOP-350: one row per item a feed response returned. This is the
-- denominator for click-through rate and the source of negative examples.
-- This will help substantiate future ML work.
CREATE TABLE IF NOT EXISTS feed_impressions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- null = signed out
  item_type    TEXT NOT NULL CHECK (item_type IN ('event','org')),
  item_id      INTEGER NOT NULL,
  surface      TEXT NOT NULL,          -- 'home' | 'explore' | 'bucket' | 'org_search'
  section_key  TEXT,                   -- e.g. 'upcoming', 'bucket:tech'
  position     INTEGER NOT NULL,
  score        REAL,                   -- ranking score; NULL until rankEvents exposes it
  shown_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_feed_impr_user_time ON feed_impressions(user_id, shown_at);
CREATE INDEX IF NOT EXISTS idx_feed_impr_item ON feed_impressions(item_type, item_id);

-- Moderation log (LOOP-402, migration 0058). One row per check of a post, opened
-- before any model is called so an outage leaves something to retry. content_json
-- is a copy of what was checked; it goes with the author's account and after 90
-- days. See the migration and lib/moderation/.
CREATE TABLE IF NOT EXISTS moderation_checks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  content_type    TEXT NOT NULL,
  content_id      INTEGER NOT NULL,
  trigger         TEXT NOT NULL,
  author_user_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  org_id          INTEGER,
  content_json    TEXT NOT NULL,
  word_hits       INTEGER NOT NULL DEFAULT 0,
  decision        TEXT CHECK (decision IN ('publish', 'limit', 'reject')),
  reason          TEXT,
  mode            TEXT NOT NULL,
  calls_json      TEXT NOT NULL DEFAULT '[]',
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  checked_at      TEXT,
  -- When followers were told (migration 0059). NULL = still owed.
  announced_at    TEXT,
  -- A rejection later reversed (migration 0061).
  overturned_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_moderation_checks_content
  ON moderation_checks(content_type, content_id);
CREATE INDEX IF NOT EXISTS idx_moderation_checks_author ON moderation_checks(author_user_id);
CREATE INDEX IF NOT EXISTS idx_moderation_checks_created ON moderation_checks(created_at);
CREATE INDEX IF NOT EXISTS idx_moderation_checks_retry
  ON moderation_checks(next_attempt_at) WHERE next_attempt_at IS NOT NULL;

-- Appeals, account flags and what moderators did (LOOP-402). See migration 0061.
CREATE TABLE IF NOT EXISTS moderators (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS moderation_appeals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  content_id   INTEGER NOT NULL,
  check_id     INTEGER NOT NULL,
  explanation  TEXT,
  outcome      TEXT CHECK (outcome IN ('upheld', 'overturned')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (content_type, content_id, check_id)
);

CREATE TABLE IF NOT EXISTS moderation_flags (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL CHECK (reason IN ('strikes', 'threat')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'suspended')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_flags_open
  ON moderation_flags(user_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS moderation_actions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  moderator_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action            TEXT NOT NULL,
  content_type      TEXT NOT NULL,
  content_id        INTEGER NOT NULL,
  reason            TEXT NOT NULL,
  undo_json         TEXT NOT NULL,
  undone_at         TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_moderation_actions_target
  ON moderation_actions(content_type, content_id);
