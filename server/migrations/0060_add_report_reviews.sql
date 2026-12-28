-- Migration 0060: reports get reviewed (LOOP-402)
--
-- points: what the report was worth when it was made (1, 0.5 for a new account,
--   0 for someone whose last three were wrong). Stored, not recomputed, so a
--   reporter's later record cannot change what an old report did.
-- outcome: NULL until reviewed, then 'kept', 'limited' or 'removed'. 'kept' is
--   what counts against the reporter's record. Reports about organizations stay
--   NULL: only a person reads those (lib/reportAlert.ts).
-- needs_person: 1 when the AI's "nothing wrong" is no answer, because it only
--   reads words (needsPerson in lib/moderation/reports.ts). Such a report keeps
--   outcome NULL until a person settles it. 1 is the default so that reports
--   made before this, and reports about organizations, are never auto-answered.
--
-- users.moderation_state: 'hidden' hides the bio from other people until its
-- owner changes it.

ALTER TABLE event_reports ADD COLUMN points REAL NOT NULL DEFAULT 1;
ALTER TABLE event_reports ADD COLUMN outcome TEXT;
ALTER TABLE event_reports ADD COLUMN needs_person INTEGER NOT NULL DEFAULT 1;

ALTER TABLE content_reports ADD COLUMN points REAL NOT NULL DEFAULT 1;
ALTER TABLE content_reports ADD COLUMN outcome TEXT;
ALTER TABLE content_reports ADD COLUMN needs_person INTEGER NOT NULL DEFAULT 1;

ALTER TABLE users ADD COLUMN moderation_state TEXT NOT NULL DEFAULT 'visible';

-- "5 reports hide an event" used to be counted on every read. It is now the
-- event's state, so events already past it need that state.
UPDATE events SET moderation_state = 'hidden'
 WHERE (SELECT COUNT(*) FROM event_reports r WHERE r.event_id = events.id) >= 5;
