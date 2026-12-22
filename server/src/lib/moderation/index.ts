// Moderation checks (LOOP-402): run them, record them, retry them.
//
// LOG ONLY. Nothing here changes what anyone sees. Each check records the
// decision it WOULD have made, so we can find out how often it is wrong before
// it is allowed to hold back a student's post.
//
// THE POST ALWAYS WINS. Every entry point swallows its own errors: a broken
// model, a missing table or a bad row costs a log entry, never a post.

import type { Context } from 'hono';
import type { Env } from '../../worker';
import { runGuard, runPolicy, runSecondLook } from './aiChecks';
import {
  MAX_ATTEMPTS,
  moderationMode,
  RETENTION_DAYS,
  RETRY_BATCH,
  RETRY_DELAY_MINUTES,
} from './config';
import { loadContent } from './content';
import { decide, needsSecondLook } from './decide';
import {
  AI_UNAVAILABLE,
  type AiCall,
  type AiVerdict,
  type CheckOutcome,
  type ModerationContent,
  type ModerationJob,
} from './types';
import { countWordHits } from './wordFilter';

const answered = (call: AiCall): AiVerdict | null =>
  call.verdict === null ? null : { verdict: call.verdict, rule: call.rule };

/** Runs the checks on some text. No database access, never throws. */
export async function checkContent(
  ai: Ai | undefined,
  content: ModerationContent,
): Promise<CheckOutcome> {
  const wordHits = countWordHits(content);
  const unavailable = (calls: AiCall[]): CheckOutcome => ({
    decision: 'limit',
    reason: AI_UNAVAILABLE,
    calls,
    wordHits,
  });
  if (!ai) return unavailable([]);

  const [guardCall, policyCall] = await Promise.all([
    runGuard(ai, content),
    runPolicy(ai, content, wordHits),
  ]);
  const calls = [guardCall, policyCall];
  const guard = answered(guardCall);
  const policy = answered(policyCall);
  if (!guard || !policy) return unavailable(calls);

  let second: AiVerdict | null = null;
  if (needsSecondLook(guard, policy)) {
    const secondCall = await runSecondLook(ai, content);
    calls.push(secondCall);
    second = answered(secondCall);
    if (!second) return unavailable(calls);
  }
  return { ...decide(guard, policy, second), calls, wordHits };
}

/** Saves the pending row. Null when the post is already gone. */
async function openCheck(db: D1Database, mode: string, job: ModerationJob) {
  const loaded = await loadContent(db, job.contentType, job.contentId);
  if (!loaded) return null;
  const result = await db
    .prepare(
      `INSERT INTO moderation_checks
         (content_type, content_id, trigger, author_user_id, org_id, content_json, mode,
          next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', ?))`,
    )
    .bind(
      job.contentType,
      job.contentId,
      job.trigger,
      job.authorUserId,
      loaded.orgId,
      JSON.stringify(loaded.content),
      mode,
      `+${RETRY_DELAY_MINUTES} minutes`,
    )
    .run();
  return { id: Number(result.meta.last_row_id), content: loaded.content };
}

async function closeCheck(db: D1Database, checkId: number, outcome: CheckOutcome): Promise<void> {
  const failed = outcome.reason === AI_UNAVAILABLE;
  await db
    .prepare(
      `UPDATE moderation_checks
          SET decision = ?, reason = ?, calls_json = ?, word_hits = ?,
              attempts = attempts + 1,
              checked_at = datetime('now'),
              next_attempt_at = CASE WHEN ? = 1 AND attempts + 1 < ?
                                     THEN datetime('now', ?) END
        WHERE id = ?`,
    )
    .bind(
      outcome.decision,
      outcome.reason,
      JSON.stringify(outcome.calls),
      outcome.wordHits,
      failed ? 1 : 0,
      MAX_ATTEMPTS,
      `+${RETRY_DELAY_MINUTES} minutes`,
      checkId,
    )
    .run();
}

async function runCheck(env: Env, job: ModerationJob): Promise<void> {
  try {
    const check = await openCheck(env.DB, moderationMode(env), job);
    if (!check) return;
    await closeCheck(env.DB, check.id, await checkContent(env.AI, check.content));
  } catch (err) {
    console.error(`[moderation] check failed for ${job.contentType} ${job.contentId}:`, err);
  }
}

/**
 * Call after the post is saved. Runs behind the response, so posting takes no
 * longer than it did.
 *
 * Hono throws on c.executionCtx when the request has none, which is how the
 * vitest suites call the Worker; awaiting there lets them see the row (same
 * approach as runAfterResponse in feed.worker.ts).
 */
export async function queueModeration(
  c: Context<{ Bindings: Env }>,
  job: ModerationJob,
): Promise<void> {
  if (moderationMode(c.env) === 'off') return;
  const task = runCheck(c.env, job);
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    await task;
  }
}

/** Every 15 minutes: finish checks an AI outage or a crash left open. */
export async function retryPending(env: Env): Promise<{ retried: number }> {
  if (moderationMode(env) === 'off' || !env.AI) return { retried: 0 };
  const { results } = await env.DB.prepare(
    `SELECT id, content_json FROM moderation_checks
      WHERE next_attempt_at IS NOT NULL AND next_attempt_at <= datetime('now')
      ORDER BY next_attempt_at LIMIT ?`,
  )
    .bind(RETRY_BATCH)
    .all<{ id: number; content_json: string }>();

  // One at a time: this usually runs because the models are struggling, and
  // ten posts at once would not help them.
  for (const row of results) {
    const content = JSON.parse(row.content_json) as ModerationContent;
    await closeCheck(env.DB, row.id, await checkContent(env.AI, content));
  }
  return { retried: results.length };
}

/** Daily: the log keeps students' words, so it does not keep them forever. */
export async function purgeOldChecks(db: D1Database): Promise<number> {
  const result = await db
    .prepare(`DELETE FROM moderation_checks WHERE created_at < datetime('now', ?)`)
    .bind(`-${RETENTION_DAYS} days`)
    .run();
  return result.meta.changes ?? 0;
}
