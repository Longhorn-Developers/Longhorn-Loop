-- Migration 0054: remember when each org last hosted a HornsLink event
--
-- HornsLink marks every org in its directory "Active", so its status can't tell
-- a running club from one that stopped meeting years ago. When it last hosted
-- something can: on 2026-12-23, 466 of the 1,152 listed orgs had hosted an
-- event in the past year. lib/orgActivity.ts leaves the rest out of the lists.
--
-- It has to be a column because the events themselves don't stay: the daily
-- cleanup deletes past events nobody saved or RSVP'd to.
--
-- ISO UTC, like events.start_datetime. NULL = no event seen in that year, or
-- not checked yet. The daily org job fills it in (scrapers/hornslinkOrgs.ts).

ALTER TABLE organizations ADD COLUMN last_event_at TEXT;
