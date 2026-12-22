// Accounts (LOOP-402): flagging one for a person to look at, and suspensions.
//
// NOTHING HERE SUSPENDS ANYONE. Only a moderator does (moderators.ts). Until one
// decides, a flagged account posts as normal and each post is still checked.

import type { Context } from 'hono';
import { moderationReasonText, suspensionText } from '../../../../shared/moderation';
import { DEFAULT_EMAIL_FROM, sendEmail } from '../../email/send';
import { moderatorEmail, type EmailSection } from '../../email/templates';
import type { Env } from '../../worker';
import { FLAG_STRIKES, FLAG_WINDOW_DAYS } from './config';
import type { ModerationJob } from './types';

export async function emailModerators(
  env: Env,
  subject: string,
  sections: EmailSection[],
): Promise<number> {
  const { results } = await env.DB.prepare(
    'SELECT u.email FROM moderators m JOIN users u ON u.id = m.user_id',
  ).all<{ email: string }>();
  // Until moderators are added, the inbox that gets the reports gets these too.
  const to = results.map((r) => r.email);
  if (to.length === 0 && env.MODERATION_EMAIL) to.push(env.MODERATION_EMAIL);
  let sent = 0;
  for (const email of to) {
    try {
      const from = env.EMAIL_FROM || DEFAULT_EMAIL_FROM;
      await sendEmail(env, moderatorEmail(email, subject, sections, from));
      sent += 1;
    } catch (err) {
      console.error('[moderation] email to a moderator failed:', err);
    }
  }
  if (to.length === 0) console.error(`[moderation] no moderators to email: ${subject}`);
  return sent;
}

export type Strike = { title: string; reason: string | null; at: string; appeal: string | null };

/**
 * Posts of theirs rejected or hidden in the window, one per post however often
 * it was resubmitted. Overturned ones do not count, nor does anything a
 * moderator has already weighed by deciding on an earlier flag.
 */
export async function strikesOf(db: D1Database, userId: number): Promise<Strike[]> {
  const { results } = await db
    .prepare(
      `SELECT content_json, reason, MAX(created_at) AS at,
              (SELECT COALESCE(a.outcome, 'pending') || COALESCE(': ' || a.explanation, '')
                 FROM moderation_appeals a
                WHERE a.content_type = m.content_type AND a.content_id = m.content_id
                ORDER BY a.id DESC LIMIT 1) AS appeal
         FROM moderation_checks m
        WHERE author_user_id = ? AND mode = 'enforce' AND decision = 'reject'
          AND trigger <> 'appeal' AND overturned_at IS NULL
          AND created_at >= datetime('now', ?)
          AND created_at > COALESCE(
                (SELECT MAX(decided_at) FROM moderation_flags WHERE user_id = m.author_user_id), '')
        GROUP BY content_type, content_id
        ORDER BY at DESC`,
    )
    .bind(userId, `-${FLAG_WINDOW_DAYS} days`)
    .all<{ content_json: string; reason: string | null; at: string; appeal: string | null }>();
  return results.map((r) => {
    const content = JSON.parse(r.content_json) as { title?: string; body?: string };
    return {
      title: (content.title ?? content.body ?? 'Untitled').slice(0, 80),
      reason: r.reason,
      at: r.at,
      appeal: r.appeal,
    };
  });
}

/** After a rejection: enough of them, or one threat, and a person is asked. */
export async function considerFlag(
  env: Env,
  job: Pick<ModerationJob, 'authorUserId'>,
  reason: string | null,
): Promise<void> {
  const userId = job.authorUserId;
  if (userId === null) return;
  try {
    const db = env.DB;
    const threat = reason === 'violence';
    const strikes = await strikesOf(db, userId);
    if (!threat && strikes.length < FLAG_STRIKES) return;

    const added = await db
      .prepare(
        `INSERT INTO moderation_flags (user_id, reason) VALUES (?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(userId, threat ? 'threat' : 'strikes')
      .run();
    const isNew = (added.meta.changes ?? 0) > 0;
    if (!isNew && !threat) return;

    const user = await db
      .prepare(`SELECT first_name || ' ' || last_name AS name, email FROM users WHERE id = ?`)
      .bind(userId)
      .first<{ name: string; email: string }>();
    const who = `${user?.name} (${user?.email})`;
    const lines = strikes.map(
      (s) =>
        `${s.title}: ${moderationReasonText(s.reason)}${s.appeal ? ` Appeal ${s.appeal}` : ''}`,
    );
    if (threat) {
      await emailModerators(env, 'Urgent: a post was rejected as a threat', [
        {
          title: 'If anyone may be in immediate danger, call 911 first',
          lines: [`Posted by ${who}`, 'Longhorn Loop has not contacted anyone else.'],
        },
        { title: 'What was rejected', lines },
      ]);
    } else {
      await emailModerators(env, 'An account needs a decision', [
        {
          title: `${who} had ${strikes.length} posts rejected or hidden in ${FLAG_WINDOW_DAYS} days`,
          lines,
        },
      ]);
    }
  } catch (err) {
    // The rejection itself has already taken effect.
    console.error(`[moderation] flagging user ${userId} failed:`, err);
  }
}

export type Suspension = { until: string; reason: string | null };

export async function suspensionOf(db: D1Database, userId: number): Promise<Suspension | null> {
  return db
    .prepare(
      `SELECT suspended_until AS until, suspension_reason AS reason FROM users
        WHERE id = ? AND suspended_until > datetime('now')`,
    )
    .bind(userId)
    .first<Suspension>();
}

/** For every route that posts something. Null when they may go ahead. */
export async function refuseIfSuspended(
  c: Context<{ Bindings: Env }>,
  userId: number,
): Promise<Response | null> {
  const s = await suspensionOf(c.env.DB, userId);
  if (!s) return null;
  return c.json({ error: 'ACCOUNT_SUSPENDED', message: suspensionText(s.until, s.reason) }, 403);
}
