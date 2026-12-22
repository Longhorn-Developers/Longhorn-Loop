// Reports (LOOP-402): what one is worth, and what happens as they add up.
//
//   first report   the AI checks the post again
//   5 points       it leaves feeds while the larger model decides
//   10 points      it stays out of feeds even if the AI finds nothing wrong
//
// Reports can take a post out of feeds on their own, but never hide it: hiding
// needs the AI (or a moderator) to agree that it breaks a rule. Otherwise ten
// friends could delete anyone's event.
//
// With MODERATION_MODE = "off" there is no AI to ask, so the old rule stands:
// OFF_MODE_HIDE_COUNT reports hide the post.

import type { Context } from 'hono';
import { REPORT_REASONS_BY_TARGET, type ReportTarget } from '../../../../shared/reports';
import type { Env } from '../../worker';
import { insertNotifications } from '../notifications';
import {
  moderationMode,
  NEW_ACCOUNT_DAYS,
  NEW_ACCOUNT_POINTS,
  OFF_MODE_HIDE_COUNT,
  STAY_OUT_POINTS,
  UNFEED_POINTS,
  WRONG_STREAK,
} from './config';
import { moderate } from './index';
import { authorOf, getState, notifyAuthor, setState } from './state';
import type { Decision, ReportableType, ReportOutcome } from './types';

/** What the event form offers. The other forms are in shared/reports.ts. */
const EVENT_REPORT_REASONS = new Set(['violent_harmful', 'misinformation', 'troll_spam', 'other']);

const ALL_REASONS = new Set([
  ...EVENT_REPORT_REASONS,
  ...Object.values(REPORT_REASONS_BY_TARGET).flatMap((reasons) => reasons.map((r) => r.code)),
]);

export type ReportInput = {
  reasons: string[];
  description: string;
  /** What it said at the time. content_reports keeps it; event_reports can't. */
  snapshot?: string | null;
};

export function parseReport(body: unknown): { value: ReportInput } | { error: string } {
  const { reasons, description } = (body ?? {}) as { reasons?: unknown; description?: unknown };
  if (!Array.isArray(reasons) || reasons.length === 0) return { error: 'MISSING_REASONS' };
  if (typeof description !== 'string' || !description.trim()) {
    return { error: 'MISSING_DESCRIPTION' };
  }
  const clean = reasons.filter(
    (r): r is string => typeof r === 'string' && EVENT_REPORT_REASONS.has(r),
  );
  if (clean.length === 0) return { error: 'INVALID_REASONS' };
  return { value: { reasons: clean, description: description.trim() } };
}

/** What content_reports calls each kind (shared/reports.ts). */
const TARGETS = { org_post: 'post', profile: 'user' } as const satisfies Record<
  Exclude<ReportableType, 'event'>,
  ReportTarget
>;

/** Where a kind of content keeps its reports; `on` takes one bind, the id. */
export function reportsOf(type: ReportableType): { table: string; on: string } {
  return type === 'event'
    ? { table: 'event_reports', on: 'event_id = ?' }
    : { table: 'content_reports', on: `target_type = '${TARGETS[type]}' AND target_id = ?` };
}

/** Pure, so the three rules can be read and tested in one place. */
export function reportPoints(accountAgeDays: number, lastOutcomes: string[]): number {
  const recent = lastOutcomes.slice(0, WRONG_STREAK);
  if (recent.length === WRONG_STREAK && recent.every((o) => o === 'kept')) return 0;
  return accountAgeDays < NEW_ACCOUNT_DAYS ? NEW_ACCOUNT_POINTS : 1;
}

async function pointsFor(db: D1Database, userId: number): Promise<number> {
  const user = await db
    .prepare(`SELECT julianday('now') - julianday(created_at) AS age FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ age: number }>();
  const { results } = await db
    .prepare(
      `SELECT outcome FROM (
         SELECT outcome, created_at FROM event_reports
          WHERE user_id = ? AND outcome IS NOT NULL
         UNION ALL
         SELECT outcome, created_at FROM content_reports
          WHERE user_id = ? AND outcome IS NOT NULL)
        ORDER BY julianday(created_at) DESC LIMIT ?`,
    )
    .bind(userId, userId, WRONG_STREAK)
    .all<{ outcome: string }>();
  return reportPoints(
    Number(user?.age ?? 0),
    results.map((r) => r.outcome),
  );
}

export async function reportTotals(
  db: D1Database,
  type: ReportableType,
  id: number,
): Promise<{ points: number; count: number }> {
  const { table, on } = reportsOf(type);
  const row = await db
    .prepare(`SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS n FROM ${table} WHERE ${on}`)
    .bind(id)
    .first<{ points: number; n: number }>();
  return { points: Number(row?.points ?? 0), count: Number(row?.n ?? 0) };
}

/** Saves the report. False when this person already reported it. */
async function saveReport(
  db: D1Database,
  type: ReportableType,
  id: number,
  userId: number,
  points: number,
  input: ReportInput,
): Promise<boolean> {
  const values = [JSON.stringify(input.reasons), input.description, points];
  const insert =
    type === 'event'
      ? db
          .prepare(
            `INSERT INTO event_reports (user_id, event_id, reasons, description, points)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .bind(userId, id, ...values)
      : db
          .prepare(
            `INSERT INTO content_reports
               (user_id, target_type, target_id, reasons, description, points, snapshot)
             VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .bind(userId, TARGETS[type], id, ...values, input.snapshot ?? null);
  return ((await insert.run()).meta.changes ?? 0) > 0;
}

type LastReview = { decision: Decision | null; open: number };

/** The newest review of the words as they are now, if there is one. A moderator
 * approving them counts, so one more report does not reopen it. */
function lastReview(db: D1Database, type: ReportableType, id: number): Promise<LastReview | null> {
  return db
    .prepare(
      `SELECT decision, next_attempt_at IS NOT NULL AS open FROM moderation_checks
        WHERE content_type = ? AND content_id = ?
          AND trigger IN ('report', 'report_threshold', 'moderator')
          AND id > COALESCE((SELECT MAX(id) FROM moderation_checks
                              WHERE content_type = ? AND content_id = ?
                                AND trigger IN ('create', 'edit', 'publish')), 0)
        ORDER BY id DESC LIMIT 1`,
    )
    .bind(type, id, type, id)
    .first<LastReview>();
}

/** The caller has checked that the reporter may see the content. */
export async function fileReport(
  c: Context<{ Bindings: Env }>,
  type: ReportableType,
  id: number,
  reporterId: number,
  input: ReportInput,
): Promise<{ alreadyReported: boolean }> {
  const db = c.env.DB;
  const points = await pointsFor(db, reporterId);
  if (!(await saveReport(db, type, id, reporterId, points, input))) {
    return { alreadyReported: true };
  }
  const total = await reportTotals(db, type, id);

  if (moderationMode(c.env) === 'off') {
    if (total.count >= OFF_MODE_HIDE_COUNT) await setState(db, type, id, 'hidden');
    return { alreadyReported: false };
  }

  const reached = (mark: number) => total.points >= mark && total.points - points < mark;
  const authorUserId = await authorOf(db, type, id);

  if (reached(UNFEED_POINTS) || reached(STAY_OUT_POINTS)) {
    // Straight away, before the slow part. Only downwards: a report must never
    // be what brings something hidden back.
    if ((await getState(db, type, id)) === 'visible') {
      await setState(db, type, id, 'limited');
      await notifyAuthor(db, authorUserId, type, id, { state: 'limited', reason: 'reported' });
    }
  }
  if (reached(UNFEED_POINTS)) {
    await moderate(c, {
      contentType: type,
      contentId: id,
      trigger: 'report_threshold',
      authorUserId,
    });
    return { alreadyReported: false };
  }

  const last = await lastReview(db, type, id);
  if (!last) {
    await moderate(c, { contentType: type, contentId: id, trigger: 'report', authorUserId });
  } else if (last.decision && !last.open) {
    // These exact words were just reviewed, so this reporter's answer is known.
    await settleReports(db, type, id, last.decision);
  }
  return { alreadyReported: false };
}

const OUTCOMES: Record<Decision, ReportOutcome> = {
  publish: 'kept',
  limit: 'limited',
  reject: 'removed',
};

const OUTCOME_TEXT: Record<ReportOutcome, string> = {
  kept: 'We reviewed it and it doesn’t break our rules. You won’t see it again.',
  limited: 'We’ve taken it out of feeds.',
  removed: 'It broke our rules, so we’ve hidden it.',
};

/**
 * Records how a review came out on every report behind it, and tells each
 * reporter once. Someone told "it doesn't break our rules" hears again only if
 * a later review takes it down after all.
 */
export async function settleReports(
  db: D1Database,
  type: ReportableType,
  id: number,
  decision: Decision,
): Promise<void> {
  const outcome = OUTCOMES[decision];
  const { table, on } = reportsOf(type);
  const { results } = await db
    .prepare(
      `UPDATE ${table} SET outcome = ?
        WHERE ${on} AND (outcome IS NULL OR (outcome <> ? AND ? <> 'kept'))
        RETURNING user_id`,
    )
    .bind(outcome, id, outcome, outcome)
    .all<{ user_id: number }>();
  await insertNotifications(
    db,
    results.map((r) => ({
      userId: Number(r.user_id),
      type: 'report_outcome',
      title: 'Thanks for your report',
      subtitle: OUTCOME_TEXT[outcome],
      avatarUrl: null,
      thumbnailUrl: null,
      // No link: whatever they reported is hidden from them.
      eventId: null,
      orgId: null,
    })),
  );
}

/** The reason codes picked so far, as a hint for the model. Never the free
 * text: that is a stranger's words, and could argue for a takedown. */
export async function reportedAs(
  db: D1Database,
  type: ReportableType,
  id: number,
): Promise<string[]> {
  const { table, on } = reportsOf(type);
  const { results } = await db
    .prepare(`SELECT reasons FROM ${table} WHERE ${on} LIMIT 50`)
    .bind(id)
    .all<{ reasons: string }>();
  const codes = results.flatMap((r) => JSON.parse(r.reasons) as string[]);
  return [...new Set(codes)].filter((code) => ALL_REASONS.has(code)).sort();
}
