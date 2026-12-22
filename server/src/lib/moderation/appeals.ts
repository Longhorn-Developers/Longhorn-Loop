// Appeals (LOOP-402). One per decision, answered by the larger model, which
// judges the post from scratch.
//
// The author's explanation is saved for moderators and never shown to the
// model. Otherwise the way to publish something awful would be to argue well.

import type { Context } from 'hono';
import { MAX_APPEAL_LENGTH, type ModerationState } from '../../../../shared/moderation';
import type { Env } from '../../worker';
import { moderationMode } from './config';
import { moderate } from './index';
import { canAppeal, getState, lastDecision, notifyAuthor, SAME_CONTENT } from './state';
import type { ContentType, ModerationJob } from './types';

/** The latest thing a moderator decided about it was to take it down. */
export async function removedByPerson(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT decision FROM moderation_checks
        WHERE content_type = ? AND ${SAME_CONTENT} AND trigger = 'moderator'
        ORDER BY id DESC LIMIT 1`,
    )
    .bind(type, id, id)
    .first<{ decision: string }>();
  return row?.decision === 'reject';
}

/** Stops counting this post's rejections against its author. Returns their ids. */
export async function overturn(db: D1Database, type: ContentType, id: number): Promise<number[]> {
  const { results } = await db
    .prepare(
      `UPDATE moderation_checks SET overturned_at = datetime('now')
        WHERE content_type = ? AND ${SAME_CONTENT}
          AND decision = 'reject' AND overturned_at IS NULL
        RETURNING id`,
    )
    .bind(type, id, id)
    .all<{ id: number }>();
  return results.map((r) => Number(r.id));
}

export async function settleAppeal(
  db: D1Database,
  job: ModerationJob,
  state: ModerationState,
): Promise<void> {
  const overturned = state === 'visible';
  await db
    .prepare(
      `UPDATE moderation_appeals SET outcome = ?
        WHERE content_type = ? AND content_id = ? AND outcome IS NULL`,
    )
    .bind(overturned ? 'overturned' : 'upheld', job.contentType, job.contentId)
    .run();
  if (overturned) {
    await overturn(db, job.contentType, job.contentId);
    return; // The author hears that it is live from applyDecision.
  }
  await notifyAuthor(
    db,
    job.authorUserId,
    job.contentType,
    job.contentId,
    'We reviewed your appeal, and the decision stands',
  );
}

export type AppealResult =
  | { error: 'NOT_HELD' | 'CANNOT_APPEAL' | 'UNAVAILABLE' }
  | { outcome: 'overturned' | 'upheld' | 'pending'; state: ModerationState };

/** The caller has checked that this person may edit the post. */
export async function fileAppeal(
  c: Context<{ Bindings: Env }>,
  type: ContentType,
  id: number,
  userId: number,
  explanation: unknown,
): Promise<AppealResult> {
  const db = c.env.DB;
  if (moderationMode(c.env) === 'off') return { error: 'UNAVAILABLE' };
  const before = await getState(db, type, id);
  if (before !== 'hidden' && before !== 'limited') return { error: 'NOT_HELD' };
  const last = await lastDecision(db, type, id);
  if (!canAppeal(last)) return { error: 'CANNOT_APPEAL' };

  const text = typeof explanation === 'string' ? explanation.trim() : '';
  const added = await db
    .prepare(
      `INSERT INTO moderation_appeals (user_id, content_type, content_id, check_id, explanation)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
    .bind(userId, type, id, last?.id ?? 0, text.slice(0, MAX_APPEAL_LENGTH) || null)
    .run();
  if ((added.meta.changes ?? 0) === 0) return { error: 'CANNOT_APPEAL' };

  await moderate(c, { contentType: type, contentId: id, trigger: 'appeal', authorUserId: userId });
  const row = await db
    .prepare(
      `SELECT outcome FROM moderation_appeals
        WHERE content_type = ? AND content_id = ? ORDER BY id DESC LIMIT 1`,
    )
    .bind(type, id)
    .first<{ outcome: 'overturned' | 'upheld' | null }>();
  return {
    outcome: row?.outcome ?? 'pending',
    state: (await getState(db, type, id)) ?? before,
  };
}

/** The JSON and status an appeal route answers with. */
export function appealResponse(c: Context<{ Bindings: Env }>, result: AppealResult): Response {
  if ('error' in result) return c.json(result, result.error === 'UNAVAILABLE' ? 503 : 409);
  return c.json(result);
}
