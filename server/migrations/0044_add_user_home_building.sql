-- Migration 0044: a user's home building (LOOP-340)
--
-- Frame: My Orgs Up next card (10463:38904), "12 min walk from GDC". Written
-- by PATCH /users/me/profile { home_building } from Edit Profile's "Home
-- building" picker; read by GET /users/me, which returns the building's name
-- and coordinates beside the code so the card can work out the walk.
--
-- users.home_building -- a building code from server/data/ut-buildings.json
--   (lib/utBuildings.ts), stored uppercase, e.g. 'GDC'. NULL = not set, and
--   then the card shows no walk line at all rather than guessing.
--
-- WHY A CODE, NOT COORDINATES: the building list is the single source of
-- truth for where buildings are (see lib/utBuildings.ts). Storing the code
-- means a corrected coordinate in that file reaches every user's walk time
-- with no backfill. A code that later disappears from the list simply stops
-- resolving, which reads as "not set".

ALTER TABLE users ADD COLUMN home_building TEXT;
