-- Migration 0035: where a view came from (LOOP-370)
--
-- Frames: Insights tab 10463:37176, Event Insights 10463:41992. Written by
-- POST /events/:id/view { source } (events.worker.ts), read by
-- GET /orgs/:orgId/analytics for "Where they found you".
--
-- event_views.source -- the client's hint: 'home_spotlight' | 'explore' |
--   'shared_link' | 'search' | 'org_page' | 'other' (shared/orgInsights.ts
--   VIEW_SOURCES). No CHECK: the allowlist is enforced by the route, which
--   maps an unrecognised hint to 'other', and adding a source later should be
--   a code change, not a table rebuild. NULL = no hint (an older client, or
--   any view recorded before this migration); reported as 'other'.
--   Views are deduped per (user, event), so this is the FIRST view's source.

ALTER TABLE event_views ADD COLUMN source TEXT;
