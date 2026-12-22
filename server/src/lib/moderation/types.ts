// Shared shapes for the moderation checks (LOOP-402).

export type ContentType = 'event' | 'announcement' | 'org_post' | 'profile';
/** An announcement is reported by reporting its event. */
export type ReportableType = Exclude<ContentType, 'announcement'>;

/**
 * Why a check ran. The first three follow something the author did.
 *   report            the first report
 *   report_threshold  enough reports to leave feeds; only the larger model
 *   appeal            the author disagrees; only the larger model
 *   moderator         a person decided, and no model was asked
 */
export type Trigger =
  'create' | 'edit' | 'publish' | 'report' | 'report_threshold' | 'appeal' | 'moderator';

export type ReportOutcome = 'kept' | 'limited' | 'removed';

/** The words a reader would see, and nothing else. */
export type ModerationContent = {
  title?: string;
  body?: string;
  location?: string;
  /** Perks on an event, options on a poll. */
  extras?: string[];
};

export const RULE_CODES = [
  'violence',
  'hate',
  'sexual',
  'harassment',
  'scam',
  'fake_or_troll',
  'self_harm',
  'other',
] as const;
export type RuleCode = (typeof RULE_CODES)[number];

export type Verdict = 'ok' | 'violates' | 'unsure';
export type Decision = 'publish' | 'limit' | 'reject';
export type AiVerdict = { verdict: Verdict; rule: RuleCode | null };

/** One model call. verdict is null when the call failed or was unreadable. */
export type AiCall = {
  model: string;
  verdict: Verdict | null;
  rule: RuleCode | null;
  tokensIn: number | null;
  tokensOut: number | null;
  neurons: number | null;
  ms: number;
  error: string | null;
};

/** Recorded as the reason when no usable answer came back from a model. */
export const AI_UNAVAILABLE = 'ai_unavailable';

export type CheckOutcome = {
  decision: Decision;
  reason: RuleCode | typeof AI_UNAVAILABLE | null;
  calls: AiCall[];
  wordHits: number;
};

export type ModerationJob = {
  contentType: ContentType;
  contentId: number;
  trigger: Trigger;
  /**
   * Whoever wrote the words being checked, which on an edit is the editor. Null
   * for a scraped event, which nobody here posted.
   */
  authorUserId: number | null;
};
