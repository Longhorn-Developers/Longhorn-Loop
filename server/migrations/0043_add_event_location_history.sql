-- Migration 0043: room-change history on events (LOOP-340)
--
-- Frame: My Orgs Up next card (10463:38904), the "Room changed" chip with the
-- old room struck through. Written by PATCH /events/:id
-- (routes/events.worker.ts) when the location of a PUBLISHED event changes;
-- read by the client through shared/eventLocationChange.ts, which decides
-- whether the change is recent enough to flag.
--
-- events.previous_location -- the location text (location_full, else
--   location_short) the event had immediately before its latest location
--   change. NULL = never moved, or moved back to where it started (the PATCH
--   clears both columns when the new location equals this one, so a revert
--   does not leave a chip pointing at the room people are already going to).
-- events.location_changed_at -- ISO-8601 UTC of that change.
--
-- WHY ONLY PUBLISHED EVENTS: a draft has no audience yet (LOOP-360), so
-- nobody holds the old room in their head; editing a draft's room is just
-- writing the draft.
--
-- WHY ONE LEVEL, NOT A LOG: the chip only ever shows "old -> new". An
-- A -> B -> C sequence shows B struck through, the last room the event was
-- advertised in, which is the one anyone checking recently would remember.

ALTER TABLE events ADD COLUMN previous_location TEXT;
ALTER TABLE events ADD COLUMN location_changed_at TEXT;
