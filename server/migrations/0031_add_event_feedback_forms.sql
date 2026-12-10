-- Migration 0031: post-event feedback forms (LOOP-368)
--
-- Frame: Feedback Forms 10463:41851. Not the `feedback` table, which is app
-- bug reports from Settings; this is an org asking the people who came to its
-- event how it went. Routes: server/src/routes/feedback.worker.ts. Question
-- types, defaults and validation: shared/eventFeedback.ts.
--
-- event_feedback_forms -- at most one form per event (event_id is the key).
--   A row exists only once an officer has saved or sent the form. An event
--   without a row is shown the default questions but is never auto-sent: on
--   deploy, no past event suddenly mails its attendees.
--   questions -- JSON [{id, type 'rating'|'text'|'yes_no', label, enabled}].
--     Ids are stable so answers survive a rename or reorder.
--   send_after_minutes -- how long after the event ENDS the form goes out.
--     Default 120 (two hours).
--   auto_send -- 1: the */15 cron sends it when due. 0: only "Send now".
--   sent_at -- when it went out (ISO-8601 UTC); NULL until then. Set once;
--     a form is sent at most once, by whichever of cron / manual gets there
--     first (the claim is a conditional UPDATE ... WHERE sent_at IS NULL).
--   recipient_count -- how many attendees were notified, for the response
--     rate on the results card. Frozen at send time so late roster edits
--     don't move the denominator under responses already counted.
--
-- event_feedback_responses -- one per attendee per event.
--   PRIMARY KEY (event_id, user_id) is the "answer once" rule. user_id is
--   stored ONLY for that: no team-facing read selects it (anonymous to
--   officers, LOOP-359 brief default).
--   answers -- JSON {questionId: number | string | boolean}.
--   rating -- the headline rating answer copied out of `answers`, so the
--     average and distribution are one indexed aggregate rather than a JSON
--     walk. NULL when the person skipped it.
--
-- The (sent_at, auto_send) index backs the cron's "unsent, auto" scan.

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

CREATE INDEX IF NOT EXISTS idx_event_feedback_forms_due ON event_feedback_forms (sent_at, auto_send);

CREATE TABLE IF NOT EXISTS event_feedback_responses (
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answers    TEXT    NOT NULL,
  rating     INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (event_id, user_id)
);
