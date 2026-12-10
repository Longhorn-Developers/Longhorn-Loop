// Response shapes for post-event feedback (LOOP-368 server, LOOP-375 client).
// The question type itself is shared/eventFeedback's, the one the Worker
// validates against.

import type { FeedbackQuestion, FeedbackQuestionType } from '@/shared/eventFeedback';

/** GET / PUT /events/:id/feedback-form (the org team). */
export interface FeedbackFormResponse {
  form: {
    event_id: number;
    questions: FeedbackQuestion[];
    send_after_minutes: number;
    auto_send: boolean;
    /** When the cron would send it: end (or start) + the delay. */
    send_at: string | null;
    sent_at: string | null;
    recipient_count: number | null;
    /** False = the defaults; the cron never sends an unsaved form. */
    saved: boolean;
  };
  response_count: number;
}

export type FeedbackQuestionResult = FeedbackQuestion & {
  type: FeedbackQuestionType;
  count?: number;
  average?: number | null;
  distribution?: Record<string, number>;
  yes?: number;
  no?: number;
  answers?: string[];
};

/** GET /events/:id/feedback/results. Never carries a user id (anonymous). */
export interface FeedbackResultsResponse {
  event_id: number;
  sent_at: string | null;
  recipient_count: number | null;
  response_count: number;
  response_rate: number | null;
  average_rating: number | null;
  distribution: Record<string, number>;
  questions: FeedbackQuestionResult[];
  /**
   * One per non-empty text answer, still shuffled and anonymous (LOOP-368
   * follow-up): `rating` is that response's headline rating, or null. Absent
   * on an older Worker, where the screen falls back to questions[].answers.
   */
  quotes?: { question_id: string; text: string; rating: number | null }[];
}

/** GET /events/:id/feedback (the attendee). */
export interface AttendeeFeedbackResponse {
  event: {
    id: number;
    title: string;
    start_datetime: string | null;
    end_datetime: string | null;
    image_url: string | null;
    org: { id: number; name: string; profile_picture: string | null } | null;
  };
  /** False until the form has been sent. */
  available: boolean;
  answered: boolean;
  /** Enabled questions only, and only once sent. */
  questions: FeedbackQuestion[];
}

/** "2 hours", "30 minutes", "1 day" -- the auto-send delay in the row's subtitle. */
export function describeDelay(minutes: number): string {
  if (minutes <= 0) return 'Right';
  if (minutes < 60 || minutes % 60 !== 0) {
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  const hours = minutes / 60;
  if (hours < 24 || hours % 24 !== 0) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = hours / 24;
  return `${days} day${days === 1 ? '' : 's'}`;
}
