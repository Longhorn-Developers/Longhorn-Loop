// POST /reports -- report a person, an organization, or an org's post.
//
// Body: { target_type: 'user' | 'org' | 'post', target_id, reasons: string[],
//         description: string }
//
// Events are reported through POST /events/:id/report, which also feeds the
// auto-hide. The number of reports alone hides nothing from everyone here: for a
// person or an org that would let five accounts take someone down. A post or a
// bio can be hidden if the AI agrees that it breaks a rule (LOOP-402,
// lib/moderation/reports.ts); an org is only ever judged by a person. What the
// reporter gets straight away is that a post they reported leaves THEIR
// feed (visibility() in lib/orgPosts.ts), and Block for a person.

import { Hono } from 'hono';
import {
  MAX_REPORT_DESCRIPTION,
  REPORT_REASONS_BY_TARGET,
  isReportTarget,
  type ReportTarget,
} from '../../../shared/reports';
import { fileReport, type ReportInput } from '../lib/moderation/reports';
import { sendReportAlert } from '../lib/reportAlert';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';

export const reportRoutes = new Hono<{ Bindings: Env }>();

// What the target says right now, as one text column. No row: not found.
// A post only counts once published; a scheduled one is still private.
const SNAPSHOT_SQL: Record<ReportTarget, string> = {
  user: `SELECT first_name || ' ' || last_name || COALESCE(char(10) || bio, '') AS snapshot
           FROM users WHERE id = ?`,
  org: `SELECT name || COALESCE(char(10) || bio, '') AS snapshot
          FROM organizations WHERE id = ?`,
  post: `SELECT COALESCE(title || char(10), '') || body AS snapshot
           FROM org_posts WHERE id = ? AND published_at IS NOT NULL
            AND moderation_state IN ('visible', 'limited')`,
};

/** Stored for a person to read. Orgs are not reviewed automatically. */
async function saveOrgReport(
  db: D1Database,
  orgId: number,
  userId: number,
  input: ReportInput,
): Promise<{ alreadyReported: boolean; needsPerson: boolean }> {
  const inserted = await db
    .prepare(
      `INSERT INTO content_reports (user_id, target_type, target_id, reasons, description, snapshot)
       VALUES (?, 'org', ?, ?, ?, ?)
       ON CONFLICT (user_id, target_type, target_id) DO NOTHING`,
    )
    .bind(userId, orgId, JSON.stringify(input.reasons), input.description, input.snapshot ?? null)
    .run();
  return { alreadyReported: inserted.meta.changes === 0, needsPerson: true };
}

reportRoutes.post('/', async (c) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 401);

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const target = body?.target_type;
  const targetId = Number(body?.target_id);
  if (!isReportTarget(target) || !Number.isInteger(targetId) || targetId <= 0) {
    return c.json({ error: 'INVALID_TARGET' }, 400);
  }

  const allowed = new Set(REPORT_REASONS_BY_TARGET[target].map((r) => r.code));
  const reasons = Array.isArray(body?.reasons)
    ? [...new Set(body.reasons as unknown[])].filter(
        (r): r is string => typeof r === 'string' && allowed.has(r),
      )
    : [];
  if (reasons.length === 0) return c.json({ error: 'MISSING_REASONS' }, 400);

  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  if (!description) return c.json({ error: 'MISSING_DESCRIPTION' }, 400);
  if (description.length > MAX_REPORT_DESCRIPTION) {
    return c.json({ error: 'DESCRIPTION_TOO_LONG' }, 400);
  }

  if (target === 'user' && targetId === userId) {
    return c.json({ error: 'CANNOT_REPORT_SELF' }, 400);
  }

  const row = await c.env.DB.prepare(SNAPSHOT_SQL[target])
    .bind(targetId)
    .first<{ snapshot: string | null }>();
  if (!row) return c.json({ error: 'TARGET_NOT_FOUND' }, 404);

  // One report per person per thing. A repeat is a success to them, and sends
  // no second email.
  const input = { reasons, description, snapshot: row.snapshot };
  const { alreadyReported, needsPerson } =
    target === 'org'
      ? await saveOrgReport(c.env.DB, targetId, userId, input)
      : await fileReport(c, target === 'post' ? 'org_post' : 'profile', targetId, userId, input);
  if (alreadyReported) return c.json({ ok: true, alreadyReported: true });

  await sendReportAlert(c.env, {
    target,
    targetId,
    reasons,
    description,
    snapshot: row.snapshot,
    needsPerson,
  });
  return c.json({ ok: true }, 201);
});
