// Post-event feedback forms (LOOP-368). Frame: Feedback Forms 10463:41851.
//
//   GET  /events/:id/feedback-form       org team: the form (defaults if unsaved)
//   PUT  /events/:id/feedback-form       org team: save questions / timing
//   POST /events/:id/feedback/send       org team: "Send now"
//   GET  /events/:id/feedback/results    org team: anonymous aggregate
//   GET  /events/:id/feedback            attendee: the form + "already answered?"
//   POST /events/:id/feedback            attendee: answer once
//
// Mounted at /events beside attendanceRoutes, for the same reason: every path
// is deeper than eventRoutes' `/:id`. "The org team" is the same gate as the
// check-in roster (attendance.worker.ts requireEventTeam): admins AND editors
// of the host org, because feedback is event work, not people management.
//
// "Attendee" means a row in event_attendance -- someone who checked in. That
// is who the form is sent to, so it is also who may answer it; an RSVP who
// never came has nothing to rate.
//
// ANONYMOUS TO OFFICERS (LOOP-359 brief default). The response row keeps
// user_id only to stop a second answer. The results query selects answers and
// rating and nothing else -- no user id, no timestamp -- and text answers come
// back as bare strings. test_feedback.ts pins that no team-facing response
// carries a user id.
//
// Lazy form rows: an event has no event_feedback_forms row until an officer
// saves or sends. GET shows the defaults with `saved: false`, and the cron
// only ever sends saved forms (see migration 0031).

import { Hono } from 'hono';
import {
  DEFAULT_FEEDBACK_QUESTIONS,
  DEFAULT_FEEDBACK_SEND_AFTER_MINUTES,
  type FeedbackQuestion,
  MAX_FEEDBACK_SEND_AFTER_MINUTES,
  validateFeedbackAnswers,
  validateFeedbackQuestions,
} from '../../../shared/eventFeedback';
import {
  aggregateFeedback,
  headlineRating,
  parseStoredQuestions,
  sendFeedbackForm,
} from '../lib/eventFeedback';
import type { Env } from '../worker';
import { loadCallerAndEvent, requireEventTeam, type EventRow } from './attendance.worker';

export const feedbackRoutes = new Hono<{ Bindings: Env }>();

type FormRow = {
  questions: string;
  send_after_minutes: number;
  auto_send: number;
  sent_at: string | null;
  recipient_count: number | null;
};

async function loadForm(db: D1Database, eventId: number): Promise<FormRow | null> {
  return db
    .prepare(
      `SELECT questions, send_after_minutes, auto_send, sent_at, recipient_count
         FROM event_feedback_forms WHERE event_id = ?`,
    )
    .bind(eventId)
    .first<FormRow>();
}

/** When the form is (or would be) auto-sent: end (or start) + the delay. */
function sendAt(event: EventRow, minutes: number): string | null {
  const anchor = event.end_datetime || event.start_datetime;
  if (!anchor) return null;
  const t = Date.parse(anchor);
  return Number.isNaN(t) ? null : new Date(t + minutes * 60_000).toISOString();
}

function presentForm(event: EventRow, form: FormRow | null) {
  const questions = form
    ? parseStoredQuestions(form.questions)
    : DEFAULT_FEEDBACK_QUESTIONS.map((q) => ({ ...q }));
  const minutes = form ? Number(form.send_after_minutes) : DEFAULT_FEEDBACK_SEND_AFTER_MINUTES;
  return {
    event_id: event.id,
    questions,
    send_after_minutes: minutes,
    auto_send: form ? Number(form.auto_send) === 1 : true,
    send_at: sendAt(event, minutes),
    sent_at: form?.sent_at ?? null,
    recipient_count: form?.recipient_count ?? null,
    saved: form !== null,
  };
}

async function countResponses(db: D1Database, eventId: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM event_feedback_responses WHERE event_id = ?')
    .bind(eventId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

function newQuestionId(): string {
  return `q_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
}

// GET /events/:id/feedback-form
feedbackRoutes.get('/:id/feedback-form', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const form = await loadForm(c.env.DB, team.event.id);
  return c.json({
    form: presentForm(team.event, form),
    response_count: await countResponses(c.env.DB, team.event.id),
  });
});

// PUT /events/:id/feedback-form { questions?, send_after_minutes?, auto_send? }
//
// Upsert. Omitted fields keep their stored (or default) value, so the toggle
// can save just auto_send. Allowed after sending -- fixing a typo in a label
// is reasonable -- but a question id can't change TYPE: its existing answers
// would then be read as the wrong kind. Add a new question instead.
feedbackRoutes.put('/:id/feedback-form', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const eventId = team.event.id;

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'INVALID_BODY' }, 400);
  }
  const b = body as Record<string, unknown>;
  const existing = await loadForm(c.env.DB, eventId);
  const current = presentForm(team.event, existing);
  const fields: Record<string, string> = {};

  let questions: FeedbackQuestion[] = current.questions;
  if (b.questions !== undefined) {
    const v = validateFeedbackQuestions(b.questions, newQuestionId);
    if (!v.ok) {
      fields.questions = v.error;
    } else {
      const previousType = new Map(current.questions.map((q) => [q.id, q.type]));
      const changed = v.questions.find(
        (q) => previousType.has(q.id) && previousType.get(q.id) !== q.type,
      );
      if (changed) fields.questions = `Question ${changed.id} can't change type`;
      questions = v.questions;
    }
  }

  let minutes = current.send_after_minutes;
  if (b.send_after_minutes !== undefined) {
    const n = b.send_after_minutes;
    if (
      typeof n !== 'number' ||
      !Number.isInteger(n) ||
      n < 0 ||
      n > MAX_FEEDBACK_SEND_AFTER_MINUTES
    ) {
      fields.send_after_minutes = `Must be a whole number from 0 to ${MAX_FEEDBACK_SEND_AFTER_MINUTES}`;
    } else {
      minutes = n;
    }
  }

  let autoSend = current.auto_send;
  if (b.auto_send !== undefined) {
    if (typeof b.auto_send !== 'boolean') fields.auto_send = 'Must be true or false';
    else autoSend = b.auto_send;
  }

  if (Object.keys(fields).length > 0) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  await c.env.DB.prepare(
    `INSERT INTO event_feedback_forms (event_id, questions, send_after_minutes, auto_send)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (event_id) DO UPDATE SET
       questions = excluded.questions,
       send_after_minutes = excluded.send_after_minutes,
       auto_send = excluded.auto_send,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  )
    .bind(eventId, JSON.stringify(questions), minutes, autoSend ? 1 : 0)
    .run();

  return c.json({
    form: presentForm(team.event, await loadForm(c.env.DB, eventId)),
    response_count: await countResponses(c.env.DB, eventId),
  });
});

// POST /events/:id/feedback/send -- "Send now".
//
// Saves the form with defaults first if it was never saved, so Send works
// from a fresh event. Refused before the event has started (nothing to rate
// yet), with nobody checked in (a send to nobody would burn the one send), and
// a second time (409 ALREADY_SENT -- a form goes out once).
feedbackRoutes.post('/:id/feedback/send', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const { event } = team;
  if (event.status === 'cancelled') return c.json({ error: 'EVENT_CANCELLED' }, 409);

  const start = event.start_datetime ? Date.parse(event.start_datetime) : NaN;
  if (Number.isNaN(start) || start > Date.now()) {
    return c.json({ error: 'EVENT_NOT_STARTED' }, 409);
  }

  const attendees = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM event_attendance WHERE event_id = ?',
  )
    .bind(event.id)
    .first<{ n: number }>();
  if (Number(attendees?.n ?? 0) === 0) return c.json({ error: 'NO_ATTENDEES' }, 409);

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO event_feedback_forms (event_id, questions, send_after_minutes)
     VALUES (?, ?, ?)`,
  )
    .bind(event.id, JSON.stringify(DEFAULT_FEEDBACK_QUESTIONS), DEFAULT_FEEDBACK_SEND_AFTER_MINUTES)
    .run();

  const result = await sendFeedbackForm(c.env.DB, event.id);
  if (!result.sent) return c.json({ error: result.reason }, 409);
  return c.json({ sent: true, recipients: result.recipients, sent_at: result.sent_at });
});

// GET /events/:id/feedback/results
//
// count, response rate, the headline average + 1..5 distribution, and per
// question: rating average/distribution, yes/no counts, or the text answers.
// The SELECT below is the anonymity boundary: answers and rating only.
feedbackRoutes.get('/:id/feedback/results', async (c) => {
  const team = await requireEventTeam(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const eventId = team.event.id;

  const form = await loadForm(c.env.DB, eventId);
  const questions = presentForm(team.event, form).questions;
  // ORDER BY RANDOM(): the order text answers are listed in must not line up
  // with check-in order or submission time, either of which an officer
  // standing at the door could match to a face.
  const { results } = await c.env.DB.prepare(
    `SELECT answers, rating FROM event_feedback_responses WHERE event_id = ? ORDER BY RANDOM()`,
  )
    .bind(eventId)
    .all<{ answers: string; rating: number | null }>();

  const agg = aggregateFeedback(questions, results ?? []);
  const recipients = form?.recipient_count ?? null;
  return c.json({
    event_id: eventId,
    sent_at: form?.sent_at ?? null,
    recipient_count: recipients,
    response_rate:
      recipients && recipients > 0
        ? Math.round((agg.response_count / recipients) * 1000) / 10
        : null,
    ...agg,
  });
});

/** The caller's check-in, which is what makes them an attendee. */
async function isAttendee(db: D1Database, eventId: number, userId: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS hit FROM event_attendance WHERE event_id = ? AND user_id = ?')
    .bind(eventId, userId)
    .first();
  return row !== null;
}

// GET /events/:id/feedback -- what the attendee's form screen needs.
//
// `available` is false until the form has been sent: the notification is the
// invitation, and answering before it goes out would mean answering questions
// the officers may still be editing.
feedbackRoutes.get('/:id/feedback', async (c) => {
  const loaded = await loadCallerAndEvent(c);
  if (!loaded.ok) return c.json({ error: loaded.error }, loaded.status);
  const { event, userId } = loaded;
  if (!(await isAttendee(c.env.DB, event.id, userId))) {
    return c.json({ error: 'NOT_AN_ATTENDEE' }, 403);
  }

  const form = await loadForm(c.env.DB, event.id);
  const answered = await c.env.DB.prepare(
    'SELECT 1 AS hit FROM event_feedback_responses WHERE event_id = ? AND user_id = ?',
  )
    .bind(event.id, userId)
    .first();
  const details = await c.env.DB.prepare(
    `SELECT e.image_url, o.id AS org_id, o.name AS org_name, o.profile_picture
       FROM events e LEFT JOIN organizations o ON o.id = e.host_organization_id
      WHERE e.id = ?`,
  )
    .bind(event.id)
    .first<Record<string, unknown>>();

  const available = form?.sent_at != null;
  return c.json({
    event: {
      id: event.id,
      title: event.title,
      start_datetime: event.start_datetime || null,
      end_datetime: event.end_datetime,
      image_url: (details?.image_url as string | null) ?? null,
      org: details?.org_id
        ? {
            id: Number(details.org_id),
            name: String(details.org_name ?? ''),
            profile_picture: (details.profile_picture as string | null) ?? null,
          }
        : null,
    },
    available,
    answered: answered !== null,
    questions: available ? parseStoredQuestions(form!.questions).filter((q) => q.enabled) : [],
  });
});

// POST /events/:id/feedback { answers: { [questionId]: number | string | boolean } }
//
// 201 on the first answer; 409 ALREADY_ANSWERED after that (the PK, via
// INSERT OR IGNORE, so a double tap can't land two rows).
feedbackRoutes.post('/:id/feedback', async (c) => {
  const loaded = await loadCallerAndEvent(c);
  if (!loaded.ok) return c.json({ error: loaded.error }, loaded.status);
  const { event, userId } = loaded;
  if (!(await isAttendee(c.env.DB, event.id, userId))) {
    return c.json({ error: 'NOT_AN_ATTENDEE' }, 403);
  }

  const form = await loadForm(c.env.DB, event.id);
  if (!form?.sent_at) return c.json({ error: 'FEEDBACK_NOT_OPEN' }, 409);
  const questions = parseStoredQuestions(form.questions);

  const body = await c.req.json().catch(() => null);
  const v = validateFeedbackAnswers(
    questions,
    body && typeof body === 'object' ? (body as { answers?: unknown }).answers : undefined,
  );
  if (!v.ok) return c.json({ error: 'INVALID_ANSWERS', message: v.error }, 400);

  const inserted = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO event_feedback_responses (event_id, user_id, answers, rating)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(event.id, userId, JSON.stringify(v.answers), headlineRating(questions, v.answers))
    .run();
  if (inserted.meta.changes === 0) return c.json({ error: 'ALREADY_ANSWERED' }, 409);
  return c.json({ submitted: true }, 201);
});
