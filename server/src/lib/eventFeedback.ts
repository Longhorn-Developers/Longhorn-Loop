// Post-event feedback forms (LOOP-368): sending and results. The routes are in
// routes/feedback.worker.ts; question types and validation in
// shared/eventFeedback.ts. Here: what both the routes and the cron need.
//
// SENT ONCE. A form goes out at most once, whichever of the */15 cron or an
// officer's "Send now" gets there first. The claim is a conditional
// `UPDATE ... SET sent_at WHERE sent_at IS NULL`: the loser of a race sees
// zero changed rows and notifies nobody, so nobody gets the form twice.
//
// RECIPIENTS ARE event_attendance. The people who actually came -- not RSVPs,
// who may not have -- per the ticket.

import {
  DEFAULT_FEEDBACK_QUESTIONS,
  type FeedbackAnswer,
  type FeedbackQuestion,
  isFeedbackQuestionType,
  FEEDBACK_RATING_MAX,
  FEEDBACK_RATING_MIN,
  headlineRatingQuestionId,
} from '../../../shared/eventFeedback';
import { SQL_NOW_ISO } from './eventDatetime';
import { insertNotifications } from './notifications';

export const EVENT_FEEDBACK_NOTIFICATION = 'event_feedback_request';

/**
 * Auto-send never reaches further back than this past the due time. A form
 * saved today on an event from last month has missed its moment; sending it
 * out of the blue on the next tick would surprise everyone. "Send now" still
 * works for it.
 */
export const FEEDBACK_AUTO_SEND_GRACE_DAYS = 7;

/** At most this many forms per cron tick; the rest go on the next one. */
const DUE_FORMS_PER_TICK = 50;

/**
 * When the form is due, as SQL over forms `f` joined to events `e`. Measured
 * from the END (the start, for an event with none). NULL for an undated event,
 * which is then never due.
 */
export const FEEDBACK_DUE_AT_SQL = `strftime('%Y-%m-%dT%H:%M:%fZ',
  COALESCE(NULLIF(e.end_datetime, ''), NULLIF(e.start_datetime, '')),
  '+' || f.send_after_minutes || ' minutes')`;

/**
 * The stored questions, tolerating a row a past bug or a hand edit broke:
 * unreadable JSON or entries reads as the defaults / are dropped, rather than
 * 500ing every attendee who opens the form.
 */
export function parseStoredQuestions(raw: unknown): FeedbackQuestion[] {
  if (typeof raw !== 'string') return DEFAULT_FEEDBACK_QUESTIONS.map((q) => ({ ...q }));
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return parsed.filter(
      (q): q is FeedbackQuestion =>
        q &&
        typeof q.id === 'string' &&
        isFeedbackQuestionType(q.type) &&
        typeof q.label === 'string' &&
        typeof q.enabled === 'boolean',
    );
  } catch {
    return DEFAULT_FEEDBACK_QUESTIONS.map((q) => ({ ...q }));
  }
}

export type SendResult =
  | { sent: true; recipients: number; sent_at: string }
  | { sent: false; reason: 'ALREADY_SENT' | 'NO_FORM' };

/**
 * Claim the form and notify every attendee. The form row must exist (the
 * manual route creates it first). If the notification write fails the claim
 * is released, so the next tick or tap can try again instead of the form
 * being marked sent to nobody.
 */
export async function sendFeedbackForm(db: D1Database, eventId: number): Promise<SendResult> {
  const sentAt = new Date().toISOString();
  const claim = await db
    .prepare(
      `UPDATE event_feedback_forms SET sent_at = ?, updated_at = ?
        WHERE event_id = ? AND sent_at IS NULL`,
    )
    .bind(sentAt, sentAt, eventId)
    .run();
  if (claim.meta.changes === 0) {
    const exists = await db
      .prepare('SELECT 1 AS hit FROM event_feedback_forms WHERE event_id = ?')
      .bind(eventId)
      .first();
    return { sent: false, reason: exists ? 'ALREADY_SENT' : 'NO_FORM' };
  }

  try {
    const event = await db
      .prepare(
        `SELECT e.title, e.image_url, e.host_organization_id, o.profile_picture
           FROM events e LEFT JOIN organizations o ON o.id = e.host_organization_id
          WHERE e.id = ?`,
      )
      .bind(eventId)
      .first<{
        title: string;
        image_url: string | null;
        host_organization_id: number | null;
        profile_picture: string | null;
      }>();
    const { results } = await db
      .prepare('SELECT user_id FROM event_attendance WHERE event_id = ?')
      .bind(eventId)
      .all<{ user_id: number }>();

    const recipients = await insertNotifications(
      db,
      (results ?? []).map((r) => ({
        userId: Number(r.user_id),
        type: EVENT_FEEDBACK_NOTIFICATION,
        title: event?.title ?? 'Event feedback',
        subtitle: 'How was it? Share quick, anonymous feedback',
        avatarUrl: event?.profile_picture ?? null,
        thumbnailUrl: event?.image_url ?? null,
        eventId,
        orgId: event?.host_organization_id == null ? null : Number(event.host_organization_id),
      })),
    );
    await db
      .prepare('UPDATE event_feedback_forms SET recipient_count = ? WHERE event_id = ?')
      .bind(recipients, eventId)
      .run();
    return { sent: true, recipients, sent_at: sentAt };
  } catch (err) {
    await db
      .prepare('UPDATE event_feedback_forms SET sent_at = NULL WHERE event_id = ? AND sent_at = ?')
      .bind(eventId, sentAt)
      .run()
      .catch(() => undefined);
    throw err;
  }
}

/**
 * The 15-minute cron job: every auto-send form whose time has come (within the
 * grace window), for live org events. A form due with nobody checked in is
 * still marked sent -- the check-in window has closed by then (it shuts an
 * hour after the end by default), so waiting would only rescan it forever.
 */
export async function sendDueFeedbackForms(
  db: D1Database,
): Promise<{ forms: number; notifications: number }> {
  const { results } = await db
    .prepare(
      `SELECT f.event_id
         FROM event_feedback_forms f
         JOIN events e ON e.id = f.event_id
        WHERE f.sent_at IS NULL AND f.auto_send = 1
          AND e.status = 'active' AND e.host_organization_id IS NOT NULL
          AND ${FEEDBACK_DUE_AT_SQL} <= ${SQL_NOW_ISO}
          AND ${FEEDBACK_DUE_AT_SQL} >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${FEEDBACK_AUTO_SEND_GRACE_DAYS} days')
        ORDER BY f.event_id
        LIMIT ${DUE_FORMS_PER_TICK}`,
    )
    .all<{ event_id: number }>();

  let forms = 0;
  let notifications = 0;
  for (const row of results ?? []) {
    // One form failing must not stop the others; its claim was released, so
    // it is retried next tick.
    try {
      const r = await sendFeedbackForm(db, Number(row.event_id));
      if (r.sent) {
        forms++;
        notifications += r.recipients;
      }
    } catch (err) {
      console.error(`[cron] feedback form for event ${row.event_id} failed:`, err);
    }
  }
  return { forms, notifications };
}

type QuestionResult =
  | {
      id: string;
      type: 'rating';
      label: string;
      enabled: boolean;
      count: number;
      average: number | null;
      distribution: Record<string, number>;
    }
  | { id: string; type: 'yes_no'; label: string; enabled: boolean; yes: number; no: number }
  | { id: string; type: 'text'; label: string; enabled: boolean; answers: string[] };

/**
 * One text answer with the headline rating from the SAME response (LOOP-368:
 * the results screen's quote cards show the star rating beside the quote).
 * Deliberately nothing else -- no user, no timestamp, no response index -- and
 * listed in the caller's random response order, so the pair can't be lined up
 * with the check-in list. The rating is already in the distribution, so a
 * quote reveals at most which star bucket its author is in.
 */
export interface FeedbackQuote {
  question_id: string;
  text: string;
  rating: number | null;
}

function emptyDistribution(): Record<string, number> {
  const d: Record<string, number> = {};
  for (let n = FEEDBACK_RATING_MIN; n <= FEEDBACK_RATING_MAX; n++) d[String(n)] = 0;
  return d;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Aggregate responses for the team. Takes ONLY the answers -- the caller's
 * query never selects user_id or a timestamp, so there is nothing here that
 * could identify who said what. Text answers are returned as bare strings.
 */
export function aggregateFeedback(
  questions: readonly FeedbackQuestion[],
  responses: readonly { answers: string; rating: number | null }[],
): {
  response_count: number;
  average_rating: number | null;
  distribution: Record<string, number>;
  questions: QuestionResult[];
  quotes: FeedbackQuote[];
} {
  const parsed: Record<string, FeedbackAnswer>[] = responses.map((r) => {
    try {
      const a = JSON.parse(r.answers);
      return a && typeof a === 'object' ? a : {};
    } catch {
      return {};
    }
  });

  const distribution = emptyDistribution();
  let ratingSum = 0;
  let ratingCount = 0;
  for (const r of responses) {
    if (r.rating === null || r.rating === undefined) continue;
    const key = String(r.rating);
    if (key in distribution) {
      distribution[key]++;
      ratingSum += Number(r.rating);
      ratingCount++;
    }
  }

  const perQuestion: QuestionResult[] = questions.map((q) => {
    const values = parsed.map((a) => a[q.id]).filter((v) => v !== undefined && v !== null);
    if (q.type === 'rating') {
      const d = emptyDistribution();
      let sum = 0;
      let n = 0;
      for (const v of values) {
        if (typeof v === 'number' && String(v) in d) {
          d[String(v)]++;
          sum += v;
          n++;
        }
      }
      return {
        ...q,
        type: 'rating',
        count: n,
        average: n ? round1(sum / n) : null,
        distribution: d,
      };
    }
    if (q.type === 'yes_no') {
      return {
        ...q,
        type: 'yes_no',
        yes: values.filter((v) => v === true).length,
        no: values.filter((v) => v === false).length,
      };
    }
    return {
      ...q,
      type: 'text',
      answers: values.filter((v): v is string => typeof v === 'string' && v.length > 0),
    };
  });

  // Walk responses (not questions) so quotes keep the caller's shuffled
  // response order; within one response, questions go in form order.
  const textQuestions = questions.filter((q) => q.type === 'text');
  const quotes: FeedbackQuote[] = [];
  parsed.forEach((a, i) => {
    const raw = responses[i].rating;
    const rating = raw === null || raw === undefined ? null : Number(raw);
    for (const q of textQuestions) {
      const v = a[q.id];
      if (typeof v === 'string' && v.length > 0)
        quotes.push({ question_id: q.id, text: v, rating });
    }
  });

  return {
    response_count: responses.length,
    average_rating: ratingCount ? round1(ratingSum / ratingCount) : null,
    distribution,
    questions: perQuestion,
    quotes,
  };
}

/** The headline rating to copy into event_feedback_responses.rating. */
export function headlineRating(
  questions: readonly FeedbackQuestion[],
  answers: Record<string, FeedbackAnswer>,
): number | null {
  const id = headlineRatingQuestionId(questions);
  const v = id ? answers[id] : undefined;
  return typeof v === 'number' ? v : null;
}
