-- Migration 0024: org socials, public contact email, officer titles (LOOP-337)
--
-- Storage for three pieces of the redesigned org page:
--   - the social squares under the bio (org_socials, same platform ids and URL
--     rules as user_socials; see shared/socialPlatforms.ts)
--   - "Email the org": organizations.contact_email, a PUBLIC address the org
--     chooses. Not president_email, which is the private claim address and
--     must never be shown.
--   - Leadership rows that read "President" / "Events" / "Outreach":
--     org_members.title, free text, alongside the admin|editor role that still
--     decides permissions.
--
-- Numbered 0024: 0022 (LOOP-296) and 0023 (LOOP-338) are on other branches.
-- All three are independent.

CREATE TABLE IF NOT EXISTS org_socials (
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  platform   TEXT    NOT NULL,  -- see shared/socialPlatforms.ts
  url        TEXT    NOT NULL,  -- normalized absolute https URL
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (org_id, platform)
);

ALTER TABLE organizations ADD COLUMN contact_email TEXT;

ALTER TABLE org_members ADD COLUMN title TEXT;
