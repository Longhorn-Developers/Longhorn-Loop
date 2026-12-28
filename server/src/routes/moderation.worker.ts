// The moderation screen's API (LOOP-402). Every route needs a row in
// `moderators`, which only someone with database access can add.

import { Hono, type Context } from 'hono';
import {
  actOnAccount,
  actOnContent,
  isContentAction,
  isContentType,
  isModerator,
  loadItem,
  loadQueue,
  undoAction,
  type AccountAction,
} from '../lib/moderation/moderators';
import { RULE_CODES } from '../lib/moderation/types';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';

type Ctx = Context<{ Bindings: Env; Variables: { moderatorId: number } }>;

export const moderationRoutes = new Hono<{
  Bindings: Env;
  Variables: { moderatorId: number };
}>();

const MAX_REASON = 300;
const MAX_SUSPENSION_DAYS = 365;

moderationRoutes.use('*', async (c, next) => {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return c.json({ error: 'UNAUTHORIZED' }, 401);
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId || !(await isModerator(c.env.DB, userId))) return c.json({ error: 'FORBIDDEN' }, 403);
  c.set('moderatorId', userId);
  await next();
});

/** Every action needs one: it is the only record of what they were thinking. */
async function readBody(c: Ctx): Promise<{ reason: string; body: Record<string, unknown> } | null> {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, MAX_REASON) : '';
  return body && reason ? { reason, body } : null;
}

const idParam = (c: Ctx): number => parseInt(c.req.param('id') ?? '', 10);

moderationRoutes.get('/queue', async (c) => c.json(await loadQueue(c.env.DB)));

moderationRoutes.get('/content/:type/:id', async (c) => {
  const type = c.req.param('type');
  const id = idParam(c);
  const item = isContentType(type) && !Number.isNaN(id) ? await loadItem(c.env.DB, type, id) : null;
  return item ? c.json({ item }) : c.json({ error: 'NOT_FOUND' }, 404);
});

// Body: { reason, rule? }. `rule` is what the author is told, for 'remove'.
moderationRoutes.post('/content/:type/:id/:action', async (c) => {
  const type = c.req.param('type');
  const action = c.req.param('action');
  const id = idParam(c);
  if (!isContentType(type) || !isContentAction(action) || Number.isNaN(id)) {
    return c.json({ error: 'NOT_FOUND' }, 404);
  }
  const input = await readBody(c);
  if (!input) return c.json({ error: 'MISSING_REASON' }, 400);
  const rule = RULE_CODES.find((r) => r === input.body.rule) ?? 'other';
  const ok = await actOnContent(c.env, c.get('moderatorId'), type, id, action, {
    reason: input.reason,
    rule,
  });
  return ok ? c.json({ ok: true }) : c.json({ error: 'NOT_FOUND' }, 404);
});

// Body: { reason, days? }. `days` null or missing = until reviewed.
moderationRoutes.post('/users/:id/:action', async (c) => {
  const kind = c.req.param('action');
  const userId = idParam(c);
  if ((kind !== 'suspend' && kind !== 'lift' && kind !== 'dismiss-flag') || Number.isNaN(userId)) {
    return c.json({ error: 'NOT_FOUND' }, 404);
  }
  if (userId === c.get('moderatorId')) return c.json({ error: 'NOT_YOURSELF' }, 400);
  const input = await readBody(c);
  if (!input) return c.json({ error: 'MISSING_REASON' }, 400);

  let action: AccountAction = { kind: 'lift' };
  if (kind === 'dismiss-flag') action = { kind };
  if (kind === 'suspend') {
    const days = input.body.days ?? null;
    const valid =
      days === null ||
      (Number.isInteger(days) && Number(days) >= 1 && Number(days) <= MAX_SUSPENSION_DAYS);
    if (!valid) return c.json({ error: 'INVALID_DAYS' }, 400);
    action = { kind, days: days as number | null };
  }
  const ok = await actOnAccount(c.env, c.get('moderatorId'), userId, action, input.reason);
  return ok ? c.json({ ok: true }) : c.json({ error: 'NOT_FOUND' }, 404);
});

moderationRoutes.post('/actions/:id/undo', async (c) => {
  const result = await undoAction(c.env, idParam(c));
  if (result === 'gone') return c.json({ error: 'NOT_FOUND' }, 404);
  if (result === 'not_last') return c.json({ error: 'NOT_THE_LATEST_ACTION' }, 409);
  return c.json({ ok: true });
});
