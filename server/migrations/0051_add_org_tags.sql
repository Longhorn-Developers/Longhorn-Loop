-- Migration 0051: taxonomy tags on organizations (LOOP-348)
--
-- org_tags mirrors event_tags (0005 + 0012): one row per (bucket, tag), values
-- from shared/taxonomy.ts, assigned by the same classifier. Orgs had no tags,
-- so nothing could match them to a user's interests.
--
-- WHY TWO COLUMNS ON organizations. Tagging costs an LLM call and the daily
-- directory scrape rewrites every org, so something has to say which orgs
-- actually changed. updated_at can't: every scrape bumps it.
--
-- tags_stale -- 1 = the text the tags come from (name, bio, description)
--   changed since the LLM last tagged this org, or it never has. DEFAULT 1 so
--   every existing org is queued for its first tagging without a backfill
--   UPDATE. Stays 1 after a keyword-fallback result, so an org tagged during
--   a Workers AI outage is retried.
--
-- tags_checked_at -- last tagging attempt, successful or not. NULL = never.
--   The tagger takes the oldest first; without it, orgs that keep failing
--   would sit at the front of every run and starve the rest.
--
-- No index on tags_stale: about 1,200 rows, read by one daily job.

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

ALTER TABLE organizations ADD COLUMN tags_stale INTEGER NOT NULL DEFAULT 1;
ALTER TABLE organizations ADD COLUMN tags_checked_at TEXT;
