/**
 * Post-event feedback forms (LOOP-368), shared by the client and the Worker.
 * Frame: Feedback Forms 10463:41851.
 *
 * Not the `feedback` table -- that is app bug reports from Settings. This is
 * an org asking the people who came to one of its events how it went.
 *
 * A form is a short list of questions stored as JSON on
 * event_feedback_forms.questions. Question ids are stable strings so an
 * answer keeps pointing at its question when an officer renames or reorders
 * questions after responses have come in; the four defaults use fixed ids.
 *
 * ANONYMOUS TO OFFICERS (LOOP-359 brief default). The response row stores the
 * user id only so a person can answer once; nothing that reads responses for
 * the team ever selects it. See routes/feedback.worker.ts.
 *
 * Dependency-free so both sides can import it.
 */

export const FEEDBACK_QUESTION_TYPES = ['rating', 'text', 'yes_no'] as const;
export type FeedbackQuestionType = (typeof FEEDBACK_QUESTION_TYPES)[number];
export const isFeedbackQuestionType = (v: unknown): v is FeedbackQuestionType =>
  (FEEDBACK_QUESTION_TYPES as readonly unknown[]).includes(v);

export interface FeedbackQuestion {
  id: string;
  type: FeedbackQuestionType;
  label: string;
  enabled: boolean;
}

/** A 1..5 star rating. */
export const FEEDBACK_RATING_MIN = 1;
export const FEEDBACK_RATING_MAX = 5;

export const MAX_FEEDBACK_QUESTIONS = 10;
export const MAX_FEEDBACK_LABEL = 120;
export const MAX_FEEDBACK_TEXT_ANSWER = 1000;

/** Default delay after the event ends before the form goes out: 2 hours. */
export const DEFAULT_FEEDBACK_SEND_AFTER_MINUTES = 120;
/** Upper bound on the delay: a week. Later than that nobody remembers the event. */
export const MAX_FEEDBACK_SEND_AFTER_MINUTES = 7 * 24 * 60;

/**
 * The id of the question whose answer is copied into
 * event_feedback_responses.rating -- the headline "average rating" on the
 * results card. When an officer has deleted it, the first enabled rating
 * question stands in (see headlineRatingQuestionId).
 */
export const OVERALL_RATING_QUESTION_ID = 'overall';

export const DEFAULT_FEEDBACK_QUESTIONS: readonly FeedbackQuestion[] = [
  { id: OVERALL_RATING_QUESTION_ID, type: 'rating', label: 'Overall rating', enabled: true },
  { id: 'enjoyed', type: 'text', label: 'What did you enjoy most?', enabled: true },
  { id: 'come_again', type: 'yes_no', label: 'Would you come again?', enabled: true },
  { id: 'suggestions', type: 'text', label: 'Suggestions for next time', enabled: true },
];

const QUESTION_ID_PATTERN = /^[a-z0-9_-]{1,40}$/;

export function headlineRatingQuestionId(questions: readonly FeedbackQuestion[]): string | null {
  const enabledRatings = questions.filter((q) => q.enabled && q.type === 'rating');
  return (
    enabledRatings.find((q) => q.id === OVERALL_RATING_QUESTION_ID)?.id ??
    enabledRatings[0]?.id ??
    null
  );
}

export type QuestionsValidation =
  { ok: true; questions: FeedbackQuestion[] } | { ok: false; error: string };

/**
 * Validate an officer's question list. A question sent without an id is new
 * and gets one from `makeId` (the server passes a random generator; ids are
 * never derived from the label, which would change when the label does).
 * At least one question must be enabled, or the form asks nothing.
 */
export function validateFeedbackQuestions(
  input: unknown,
  makeId: () => string,
): QuestionsValidation {
  if (!Array.isArray(input)) return { ok: false, error: 'questions must be an array' };
  if (input.length === 0) return { ok: false, error: 'Add at least one question' };
  if (input.length > MAX_FEEDBACK_QUESTIONS) {
    return { ok: false, error: `At most ${MAX_FEEDBACK_QUESTIONS} questions` };
  }

  const seen = new Set<string>();
  const questions: FeedbackQuestion[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'Invalid question' };
    const q = raw as Record<string, unknown>;
    const id = q.id === undefined || q.id === null || q.id === '' ? makeId() : q.id;
    if (typeof id !== 'string' || !QUESTION_ID_PATTERN.test(id)) {
      return { ok: false, error: 'Invalid question id' };
    }
    if (seen.has(id)) return { ok: false, error: `Duplicate question id ${id}` };
    seen.add(id);
    if (!isFeedbackQuestionType(q.type)) {
      return { ok: false, error: `type must be one of: ${FEEDBACK_QUESTION_TYPES.join(', ')}` };
    }
    const label = typeof q.label === 'string' ? q.label.trim() : '';
    if (!label || label.length > MAX_FEEDBACK_LABEL) {
      return {
        ok: false,
        error: `Each question needs a label of 1-${MAX_FEEDBACK_LABEL} characters`,
      };
    }
    if (q.enabled !== undefined && typeof q.enabled !== 'boolean') {
      return { ok: false, error: 'enabled must be a boolean' };
    }
    questions.push({ id, type: q.type, label, enabled: q.enabled !== false });
  }
  if (!questions.some((q) => q.enabled)) {
    return { ok: false, error: 'At least one question must be enabled' };
  }
  return { ok: true, questions };
}

export type FeedbackAnswer = number | string | boolean;

export type AnswersValidation =
  { ok: true; answers: Record<string, FeedbackAnswer> } | { ok: false; error: string };

/**
 * Validate an attendee's answers against the form's ENABLED questions.
 *
 * Every question is optional -- a one-tap star rating is a useful response
 * and requiring the essays would lose it -- but at least one must be
 * answered. Unknown or disabled question ids are refused rather than dropped,
 * so a stale client finds out instead of silently losing an answer. Empty
 * text is treated as "skipped", not as an answer.
 */
export function validateFeedbackAnswers(
  questions: readonly FeedbackQuestion[],
  input: unknown,
): AnswersValidation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'answers must be an object keyed by question id' };
  }
  const byId = new Map(questions.filter((q) => q.enabled).map((q) => [q.id, q]));
  const answers: Record<string, FeedbackAnswer> = {};
  for (const [id, value] of Object.entries(input as Record<string, unknown>)) {
    const q = byId.get(id);
    if (!q) return { ok: false, error: `Unknown question ${id}` };
    if (value === null || value === undefined) continue;
    if (q.type === 'rating') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < FEEDBACK_RATING_MIN ||
        value > FEEDBACK_RATING_MAX
      ) {
        return {
          ok: false,
          error: `${id} must be a whole number from ${FEEDBACK_RATING_MIN} to ${FEEDBACK_RATING_MAX}`,
        };
      }
      answers[id] = value;
    } else if (q.type === 'yes_no') {
      if (typeof value !== 'boolean') return { ok: false, error: `${id} must be true or false` };
      answers[id] = value;
    } else {
      if (typeof value !== 'string') return { ok: false, error: `${id} must be text` };
      const text = value.trim();
      if (text.length > MAX_FEEDBACK_TEXT_ANSWER) {
        return {
          ok: false,
          error: `${id} must be ${MAX_FEEDBACK_TEXT_ANSWER} characters or fewer`,
        };
      }
      if (text) answers[id] = text;
    }
  }
  if (Object.keys(answers).length === 0)
    return { ok: false, error: 'Answer at least one question' };
  return { ok: true, answers };
}
