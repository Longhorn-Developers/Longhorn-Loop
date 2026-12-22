// Moderation checks (LOOP-402): run them, record them, retry them.
//
// TWO MODES (config.ts). In 'log' a check records the decision it WOULD have
// made and changes nothing. In 'enforce' the route saves the post as 'pending',
// waits for the check, and the decision takes effect.
//
// THE POST ALWAYS WINS. Every entry point swallows its own errors. In 'log' a
// failure costs a log row. In 'enforce' it costs the post its place in feeds
// until the retry cron gets an answer; it never costs the student their post.

import type { Context } from 'hono';
import type { ModerationResult, ModerationState } from '../../../../shared/moderation';
import type { Env } from '../../worker';
import { runGuard, runPolicy, runSecondLook } from './aiChecks';
import {
  isEnforcing,
  MAX_ATTEMPTS,
  moderationMode,
  RETENTION_DAYS,
  RETRY_BATCH,
  RETRY_DELAY_MINUTES,
} from './config';
import { loadContent } from './content';
import { decide, needsSecondLook } from './decide';
import { getState, notifyAuthor, release, setState } from './state';
import {
  AI_UNAVAILABLE,
  type AiCall,
  type AiVerdict,
  type CheckOutcome,
  type ContentType,
  type ModerationContent,
  type ModerationJob,
  type Trigger,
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

const STATE_FOR = { publish: 'visible', limit: 'limited', reject: 'hidden' } as const;

/** Makes a decision real. Returns where the post ended up. */
async function applyDecision(
  db: D1Database,
  job: ModerationJob,
  outcome: Pick<CheckOutcome, 'decision' | 'reason'>,
): Promise<ModerationResult> {
  const before = await getState(db, job.contentType, job.contentId);
  let state: ModerationState = STATE_FOR[outcome.decision];
  // An outage says nothing about an edit, so a post that was already public
  // keeps its place until the retry has a real answer.
  if (outcome.reason === AI_UNAVAILABLE && job.trigger === 'edit' && before) {
    state = before === 'pending' ? 'limited' : before;
  }

  if (state === 'visible') await release(db, job.contentType, job.contentId);
  else if (state !== before) await setState(db, job.contentType, job.contentId, state);

  // Going straight from unseen to live is just posting; anything else is news.
  if (state !== before && !(before === 'pending' && state === 'visible')) {
    await notifyAuthor(db, job.authorUserId, job.contentType, job.contentId, {
      state,
      reason: outcome.reason,
    });
  }
  return { state, reason: outcome.reason };
}

async function runCheck(env: Env, job: ModerationJob): Promise<ModerationResult | null> {
  const enforce = isEnforcing(env);
  try {
    const check = await openCheck(env.DB, moderationMode(env), job);
    if (!check) return null;
    const outcome = await checkContent(env.AI, check.content);
    await closeCheck(env.DB, check.id, outcome);
    return enforce ? await applyDecision(env.DB, job, outcome) : null;
  } catch (err) {
    console.error(`[moderation] check failed for ${job.contentType} ${job.contentId}:`, err);
    if (!enforce) return null;
    // Whatever broke, do not leave a new post invisible to everyone.
    const outcome = { decision: 'limit', reason: AI_UNAVAILABLE } as const;
    return applyDecision(env.DB, job, outcome).catch(() => null);
  }
}

/**
 * Call after the post is saved.
 *
 * 'log': runs behind the response, so posting takes no longer than it did, and
 * returns null. 'enforce': waits, and returns where the post ended up so the
 * route can tell the author. The first notification to followers is sent from
 * here in that mode, never by the route, because only here is it known whether
 * there should be one.
 *
 * Hono throws on c.executionCtx when the request has none, which is how the
 * vitest suites call the Worker; awaiting there lets them see the row (same
 * approach as runAfterResponse in feed.worker.ts).
 */
export async function moderate(
  c: Context<{ Bindings: Env }>,
  job: ModerationJob,
): Promise<ModerationResult | null> {
  const mode = moderationMode(c.env);
  if (mode === 'off') return null;
  const task = runCheck(c.env, job);
  if (mode === 'enforce') return task;
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    await task;
  }
  return null;
}

type OpenRow = {
  id: number;
  content_type: ContentType;
  content_id: number;
  trigger: Trigger;
  author_user_id: number;
  content_json: string;
  mode: string;
  superseded: number;
};

const finish = (db: D1Database, id: number) =>
  db.prepare('UPDATE moderation_checks SET next_attempt_at = NULL WHERE id = ?').bind(id).run();

/** Every 15 minutes: finish checks an AI outage or a crash left open. */
export async function retryPending(env: Env): Promise<{ retried: number }> {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.content_type, m.content_id, m.trigger, m.author_user_id, m.content_json, m.mode,
            EXISTS (SELECT 1 FROM moderation_checks n
                     WHERE n.content_type = m.content_type AND n.content_id = m.content_id
                       AND n.id > m.id) AS superseded
       FROM moderation_checks m
      WHERE m.next_attempt_at IS NOT NULL AND m.next_attempt_at <= datetime('now')
      ORDER BY m.next_attempt_at LIMIT ?`,
  )
    .bind(RETRY_BATCH)
    .all<OpenRow>();

  let retried = 0;
  // One at a time: this usually runs because the models are struggling, and
  // ten posts at once would not help them.
  for (const row of results) {
    const job: ModerationJob = {
      contentType: row.content_type,
      contentId: row.content_id,
      trigger: row.trigger,
      authorUserId: row.author_user_id,
    };
    if (row.mode === 'enforce') {
      // Turned off with posts still waiting: let them out rather than leave
      // them held back by a check that is never going to run.
      if (!isEnforcing(env)) {
        await release(env.DB, job.contentType, job.contentId);
        await finish(env.DB, row.id);
        continue;
      }
      // Edited since, and that edit has its own check. Deciding on the old
      // words now could undo the answer about the new ones.
      if (Number(row.superseded) === 1) {
        await finish(env.DB, row.id);
        continue;
      }
    }
    if (moderationMode(env) === 'off' || !env.AI) continue;
    const outcome = await checkContent(env.AI, JSON.parse(row.content_json) as ModerationContent);
    await closeCheck(env.DB, row.id, outcome);
    if (row.mode === 'enforce') await applyDecision(env.DB, job, outcome);
    retried += 1;
  }
  return { retried };
}

/** Daily: the log keeps students' words, so it does not keep them forever. */
export async function purgeOldChecks(db: D1Database): Promise<number> {
  const result = await db
    .prepare(`DELETE FROM moderation_checks WHERE created_at < datetime('now', ?)`)
    .bind(`-${RETENTION_DAYS} days`)
    .run();
  return result.meta.changes ?? 0;
}
