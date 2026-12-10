// Org points program (LOOP-369). Frames: Points & Status 10463:42475 (console),
// Your Points 10463:39792 (member).
//
//   GET    /orgs/:orgId/points/settings            org team
//   PATCH  /orgs/:orgId/points/settings { enabled } admin; first enable seeds
//   GET    /orgs/:orgId/points/tiers               org team
//   POST   /orgs/:orgId/points/tiers               admin
//   PATCH  /orgs/:orgId/points/tiers/:tierId       admin
//   DELETE /orgs/:orgId/points/tiers/:tierId       admin
//   GET    /orgs/:orgId/points/categories          org team
//   POST   /orgs/:orgId/points/categories          admin
//   PATCH  /orgs/:orgId/points/categories/:id      admin
//   DELETE /orgs/:orgId/points/categories/:id      admin
//   POST   /orgs/:orgId/points/awards              org team: manual award / deduction
//   GET    /orgs/:orgId/me/points                  member: total, tier, history
//
// Mounted at /orgs beside orgRoutes (worker.ts). Every path has at least two
// segments after :orgId, so nothing here competes with orgRoutes' routes.
//
// WHO MAY DO WHAT. Configuring the program -- on/off, tiers, what categories
// are worth -- is an org setting, so it is ADMIN only (LOOP-359 brief: admins
// hold "All permissions", editors "Events, check-in, updates, files"). The
// team can read it, because editors pick an event's category when they edit
// the event. Which category an event is in is set through PATCH /events/:id.
//
// Awarding lives in lib/orgPoints.ts and is called from the check-in routes.
// Manual awards (LOOP-383) are the TEAM's, like reviewing a point request:
// handing out points is event work, not configuring the program.

import { Hono } from 'hono';
import {
  DEFAULT_TIERS,
  isManualAwardPoints,
  isPointRule,
  isWholeNumberIn,
  MAX_MANUAL_AWARD_POINTS,
  MAX_POINT_CATEGORIES,
  MAX_POINTS_PER_CATEGORY,
  MAX_TIER_MIN_POINTS,
  MAX_TIERS,
  tierProgress,
  validateAwardReason,
  validatePointName,
} from '../../../shared/orgPoints';
import { insertNotifications } from '../lib/notifications';
import {
  listTiers,
  pointsEnabled,
  seedDefaultsStatements,
  tiersWithMemberCounts,
} from '../lib/orgPoints';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';
import { resolveMembership } from './orgs.worker';

export const pointsRoutes = new Hono<{ Bindings: Env }>();

type Ctx = Parameters<typeof resolveMembership>[0];

async function listCategories(db: D1Database, orgId: number) {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.name, c.points, c.rule, c.sort,
              (SELECT COUNT(*) FROM events e WHERE e.point_category_id = c.id) AS event_count
         FROM org_point_categories c
        WHERE c.org_id = ?
        ORDER BY c.sort ASC, c.id ASC`,
    )
    .bind(orgId)
    .all<Record<string, unknown>>();
  return (results ?? []).map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    points: Number(r.points),
    rule: r.rule as string,
    sort: Number(r.sort),
    event_count: Number(r.event_count ?? 0),
  }));
}

async function settingsPayload(db: D1Database, orgId: number, role: string, userId: number) {
  const row = await db
    .prepare('SELECT enabled, seeded_at FROM org_points_settings WHERE org_id = ?')
    .bind(orgId)
    .first<{ enabled: number; seeded_at: string | null }>();
  return {
    settings: { enabled: Number(row?.enabled ?? 0) === 1, seeded: Boolean(row?.seeded_at) },
    // member_count per tier (LOOP-369): see tiersWithMemberCounts.
    tiers: await tiersWithMemberCounts(db, orgId),
    categories: await listCategories(db, orgId),
    can_manage: role === 'admin',
    // So member rows can hide "Award points" on the viewer's own row
    // (CANNOT_AWARD_SELF, LOOP-383) without another request.
    viewer_user_id: userId,
  };
}

async function requireAdmin(c: Ctx) {
  const member = await resolveMembership(c);
  if (!member.ok) return member;
  if (member.role !== 'admin') {
    return { ok: false as const, status: 403 as const, error: 'FORBIDDEN' };
  }
  return member;
}

async function readBody(c: { req: { json: () => Promise<unknown> } }) {
  const body = await c.req.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// GET /orgs/:orgId/points/settings -- the whole Points & Status screen.
pointsRoutes.get('/:orgId/points/settings', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  return c.json(await settingsPayload(c.env.DB, member.orgId, member.role, member.userId));
});

// PATCH /orgs/:orgId/points/settings { enabled }
//
// The FIRST enable seeds the default tiers and categories (shared/orgPoints.ts)
// into whichever of the two lists is still empty, in the same batch, and
// stamps seeded_at so it never happens again -- an org that deletes "Socials"
// doesn't get it back by toggling the program off and on.
pointsRoutes.patch('/:orgId/points/settings', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const body = await readBody(c);
  if (!body || typeof body.enabled !== 'boolean') {
    return c.json({ error: 'VALIDATION_ERROR', fields: { enabled: 'Must be true or false' } }, 400);
  }
  const db = c.env.DB;
  const existing = await db
    .prepare('SELECT seeded_at FROM org_points_settings WHERE org_id = ?')
    .bind(admin.orgId)
    .first<{ seeded_at: string | null }>();

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO org_points_settings (org_id, enabled) VALUES (?, ?)
         ON CONFLICT (org_id) DO UPDATE SET
           enabled = excluded.enabled,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .bind(admin.orgId, body.enabled ? 1 : 0),
  ];
  if (body.enabled && !existing?.seeded_at) {
    const counts = await db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM org_tiers WHERE org_id = ?) AS tiers,
                (SELECT COUNT(*) FROM org_point_categories WHERE org_id = ?) AS categories`,
      )
      .bind(admin.orgId, admin.orgId)
      .first<{ tiers: number; categories: number }>();
    const seed = seedDefaultsStatements(db, admin.orgId);
    const tierCount = DEFAULT_TIERS.length;
    if (Number(counts?.tiers ?? 0) === 0) statements.push(...seed.slice(0, tierCount));
    if (Number(counts?.categories ?? 0) === 0) statements.push(...seed.slice(tierCount));
    statements.push(
      db
        .prepare(
          `UPDATE org_points_settings SET seeded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE org_id = ?`,
        )
        .bind(admin.orgId),
    );
  }
  await db.batch(statements);
  return c.json(await settingsPayload(db, admin.orgId, admin.role, admin.userId));
});

// ---- Tiers -----------------------------------------------------------------

pointsRoutes.get('/:orgId/points/tiers', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  return c.json({ tiers: await tiersWithMemberCounts(c.env.DB, member.orgId) });
});

/** Validate tier fields; `partial` for PATCH (absent = unchanged). */
function parseTierFields(body: Record<string, unknown>, partial: boolean) {
  const fields: Record<string, string> = {};
  const out: { name?: string; min_points?: number; sort?: number } = {};
  if (!partial || body.name !== undefined) {
    const v = validatePointName(body.name);
    if (v.ok) out.name = v.name;
    else fields.name = v.error;
  }
  if (!partial || body.min_points !== undefined) {
    if (isWholeNumberIn(body.min_points, 0, MAX_TIER_MIN_POINTS)) out.min_points = body.min_points;
    else fields.min_points = `Must be a whole number from 0 to ${MAX_TIER_MIN_POINTS}`;
  }
  if (body.sort !== undefined) {
    if (isWholeNumberIn(body.sort, 0, 1000)) out.sort = body.sort;
    else fields.sort = 'Must be a whole number from 0 to 1000';
  }
  return { fields, out };
}

/** Is min_points already used by another tier in this org? */
async function minPointsTaken(db: D1Database, orgId: number, min: number, exceptId: number | null) {
  const row = await db
    .prepare('SELECT id FROM org_tiers WHERE org_id = ? AND min_points = ? AND id IS NOT ?')
    .bind(orgId, min, exceptId)
    .first();
  return row !== null;
}

pointsRoutes.post('/:orgId/points/tiers', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const body = await readBody(c);
  if (!body) return c.json({ error: 'INVALID_BODY' }, 400);
  const { fields, out } = parseTierFields(body, false);
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  const tiers = await listTiers(c.env.DB, admin.orgId);
  if (tiers.length >= MAX_TIERS) return c.json({ error: 'TOO_MANY_TIERS', max: MAX_TIERS }, 409);
  if (await minPointsTaken(c.env.DB, admin.orgId, out.min_points!, null)) {
    return c.json({ error: 'DUPLICATE_MIN_POINTS' }, 409);
  }
  const res = await c.env.DB.prepare(
    'INSERT INTO org_tiers (org_id, name, min_points, sort) VALUES (?, ?, ?, ?)',
  )
    .bind(admin.orgId, out.name, out.min_points, out.sort ?? tiers.length)
    .run();
  const id = Number(res.meta.last_row_id);
  const tier = (await listTiers(c.env.DB, admin.orgId)).find((t) => t.id === id);
  return c.json({ tier }, 201);
});

pointsRoutes.patch('/:orgId/points/tiers/:tierId', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const tierId = parseId(c.req.param('tierId'));
  if (!tierId) return c.json({ error: 'INVALID_TIER_ID' }, 400);
  const body = await readBody(c);
  if (!body) return c.json({ error: 'INVALID_BODY' }, 400);
  const { fields, out } = parseTierFields(body, true);
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  // Org-scoped lookup: a tier id from another org is "not found" here.
  const exists = await c.env.DB.prepare('SELECT id FROM org_tiers WHERE id = ? AND org_id = ?')
    .bind(tierId, admin.orgId)
    .first();
  if (!exists) return c.json({ error: 'TIER_NOT_FOUND' }, 404);
  if (
    out.min_points !== undefined &&
    (await minPointsTaken(c.env.DB, admin.orgId, out.min_points, tierId))
  ) {
    return c.json({ error: 'DUPLICATE_MIN_POINTS' }, 409);
  }
  const columns = Object.keys(out) as (keyof typeof out)[];
  if (columns.length) {
    await c.env.DB.prepare(
      `UPDATE org_tiers SET ${columns.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND org_id = ?`,
    )
      .bind(...columns.map((k) => out[k]), tierId, admin.orgId)
      .run();
  }
  const tier = (await listTiers(c.env.DB, admin.orgId)).find((t) => t.id === tierId);
  return c.json({ tier });
});

pointsRoutes.delete('/:orgId/points/tiers/:tierId', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const tierId = parseId(c.req.param('tierId'));
  if (!tierId) return c.json({ error: 'INVALID_TIER_ID' }, 400);
  const res = await c.env.DB.prepare('DELETE FROM org_tiers WHERE id = ? AND org_id = ?')
    .bind(tierId, admin.orgId)
    .run();
  return c.json({ removed: res.meta.changes > 0 });
});

// ---- Categories --------------------------------------------------------------

pointsRoutes.get('/:orgId/points/categories', async (c) => {
  const member = await resolveMembership(c);
  if (!member.ok) return c.json({ error: member.error }, member.status);
  return c.json({ categories: await listCategories(c.env.DB, member.orgId) });
});

function parseCategoryFields(body: Record<string, unknown>, partial: boolean) {
  const fields: Record<string, string> = {};
  const out: { name?: string; points?: number; rule?: string; sort?: number } = {};
  if (!partial || body.name !== undefined) {
    const v = validatePointName(body.name);
    if (v.ok) out.name = v.name;
    else fields.name = v.error;
  }
  if (!partial || body.points !== undefined) {
    if (isWholeNumberIn(body.points, 0, MAX_POINTS_PER_CATEGORY)) out.points = body.points;
    else fields.points = `Must be a whole number from 0 to ${MAX_POINTS_PER_CATEGORY}`;
  }
  if (!partial || body.rule !== undefined) {
    if (isPointRule(body.rule)) out.rule = body.rule;
    else fields.rule = "Must be 'auto_checkin' or 'photo_proof'";
  }
  if (body.sort !== undefined) {
    if (isWholeNumberIn(body.sort, 0, 1000)) out.sort = body.sort;
    else fields.sort = 'Must be a whole number from 0 to 1000';
  }
  return { fields, out };
}

pointsRoutes.post('/:orgId/points/categories', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const body = await readBody(c);
  if (!body) return c.json({ error: 'INVALID_BODY' }, 400);
  const { fields, out } = parseCategoryFields(body, false);
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  const existing = await listCategories(c.env.DB, admin.orgId);
  if (existing.length >= MAX_POINT_CATEGORIES) {
    return c.json({ error: 'TOO_MANY_CATEGORIES', max: MAX_POINT_CATEGORIES }, 409);
  }
  const res = await c.env.DB.prepare(
    'INSERT INTO org_point_categories (org_id, name, points, rule, sort) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(admin.orgId, out.name, out.points, out.rule, out.sort ?? existing.length)
    .run();
  const id = Number(res.meta.last_row_id);
  const category = (await listCategories(c.env.DB, admin.orgId)).find((x) => x.id === id);
  return c.json({ category }, 201);
});

// PATCH /orgs/:orgId/points/categories/:id { name?, points?, rule?, sort? }
//
// Not retroactive: the ledger stores the points each award was worth, so
// changing "Workshops" from 20 to 25 affects check-ins from now on and leaves
// every existing total alone.
pointsRoutes.patch('/:orgId/points/categories/:categoryId', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const categoryId = parseId(c.req.param('categoryId'));
  if (!categoryId) return c.json({ error: 'INVALID_CATEGORY_ID' }, 400);
  const body = await readBody(c);
  if (!body) return c.json({ error: 'INVALID_BODY' }, 400);
  const { fields, out } = parseCategoryFields(body, true);
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  const columns = Object.keys(out) as (keyof typeof out)[];
  const exists = await c.env.DB.prepare(
    'SELECT id FROM org_point_categories WHERE id = ? AND org_id = ?',
  )
    .bind(categoryId, admin.orgId)
    .first();
  if (!exists) return c.json({ error: 'CATEGORY_NOT_FOUND' }, 404);
  if (columns.length) {
    await c.env.DB.prepare(
      `UPDATE org_point_categories SET ${columns.map((k) => `${k} = ?`).join(', ')}
        WHERE id = ? AND org_id = ?`,
    )
      .bind(...columns.map((k) => out[k]), categoryId, admin.orgId)
      .run();
  }
  const category = (await listCategories(c.env.DB, admin.orgId)).find((x) => x.id === categoryId);
  return c.json({ category });
});

// DELETE /orgs/:orgId/points/categories/:id
//
// Events in it go back to "no points" and ledger rows keep their points with
// category_id cleared -- points are all-time; deleting a category must not
// shrink anyone's total. Both done explicitly in one batch rather than leaning
// on ON DELETE SET NULL, which needs PRAGMA foreign_keys that D1 doesn't
// promise.
pointsRoutes.delete('/:orgId/points/categories/:categoryId', async (c) => {
  const admin = await requireAdmin(c);
  if (!admin.ok) return c.json({ error: admin.error }, admin.status);
  const categoryId = parseId(c.req.param('categoryId'));
  if (!categoryId) return c.json({ error: 'INVALID_CATEGORY_ID' }, 400);
  const exists = await c.env.DB.prepare(
    'SELECT id FROM org_point_categories WHERE id = ? AND org_id = ?',
  )
    .bind(categoryId, admin.orgId)
    .first();
  if (!exists) return c.json({ removed: false });

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE events SET point_category_id = NULL WHERE point_category_id = ?').bind(
      categoryId,
    ),
    c.env.DB.prepare(
      'UPDATE org_point_ledger SET category_id = NULL WHERE category_id = ? AND org_id = ?',
    ).bind(categoryId, admin.orgId),
    c.env.DB.prepare('DELETE FROM org_point_categories WHERE id = ? AND org_id = ?').bind(
      categoryId,
      admin.orgId,
    ),
  ]);
  return c.json({ removed: true });
});

// ---- Manual awards (LOOP-383) ------------------------------------------------

export const POINTS_AWARDED_NOTIFICATION = 'org_points_awarded';

// POST /orgs/:orgId/points/awards { user_id, points, category_id?, reason }
//
// 201 { entry, points, tier }: the ledger row, and the member's new total and
// tier name. points is a non-zero whole number within ±MAX_MANUAL_AWARD_POINTS
// (negative = deduction); reason is required, because a member whose total
// moved for no visible event deserves to know why. category_id is a label for
// "points by category" -- the officer's number is what is awarded, not the
// category's value.
//
// WHO. The org team (admins AND editors) -- the same resolveMembership gate as
// reviewing a point request. Nobody awards themselves (403
// CANNOT_AWARD_SELF), for the reason nobody reviews their own request:
// officers hold points too, and a self-award is a review of one.
//
// TARGET. An active member (org_memberships) or an officer (org_members).
// Officers normally have a membership row too; checking both means a legacy
// officer row without one isn't unawardable.
//
// BELOW ZERO IS REJECTED, NOT CLAMPED (409 WOULD_GO_NEGATIVE, with the current
// total). Clamping would write a different number than the officer typed and
// the reason describes ("-50 for missing the retreat" recorded as -20), and
// the history would no longer explain the total. Tiers start at 0, so a
// negative total also has no meaning on the member's screen. The check lives
// IN the INSERT ... SELECT, so two officers deducting at once can't both pass
// a read-then-write check and land the member below zero together.
//
// event_id stays NULL, so the ledger's UNIQUE (org, user, event) never limits
// manual rows (NULLs are distinct) and undoing a check-in, which deletes
// source 'checkin' only, never touches them.
pointsRoutes.post('/:orgId/points/awards', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const db = c.env.DB;
  const body = await readBody(c);
  if (!body) return c.json({ error: 'INVALID_BODY' }, 400);

  const fields: Record<string, string> = {};
  const userId = body.user_id;
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
    fields.user_id = 'Required';
  }
  if (!isManualAwardPoints(body.points)) {
    fields.points = `Must be a non-zero whole number from -${MAX_MANUAL_AWARD_POINTS} to ${MAX_MANUAL_AWARD_POINTS}`;
  }
  const reason = validateAwardReason(body.reason);
  if (!reason.ok) fields.reason = reason.error;
  let categoryId: number | null = null;
  if (body.category_id !== undefined && body.category_id !== null) {
    const id = body.category_id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
      fields.category_id = 'Must be a category id';
    } else categoryId = id;
  }
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);
  const targetId = userId as number;
  const points = body.points as number;

  if (targetId === team.userId) return c.json({ error: 'CANNOT_AWARD_SELF' }, 403);
  if (!(await pointsEnabled(db, team.orgId))) return c.json({ error: 'POINTS_DISABLED' }, 409);

  const target = await db
    .prepare(
      `SELECT 1 AS hit WHERE
         EXISTS (SELECT 1 FROM org_memberships
                  WHERE org_id = ? AND user_id = ? AND status = 'active')
         OR EXISTS (SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?)`,
    )
    .bind(team.orgId, targetId, team.orgId, targetId)
    .first();
  if (!target) return c.json({ error: 'MEMBER_NOT_FOUND' }, 404);

  if (categoryId !== null) {
    // Org-scoped: another org's category id is a validation error here, so an
    // officer of two orgs can't file one org's points under the other's label.
    const cat = await db
      .prepare('SELECT 1 AS hit FROM org_point_categories WHERE id = ? AND org_id = ?')
      .bind(categoryId, team.orgId)
      .first();
    if (!cat) {
      return c.json(
        {
          error: 'VALIDATION_ERROR',
          fields: { category_id: "Not one of this organization's point categories" },
        },
        400,
      );
    }
  }

  const res = await db
    .prepare(
      `INSERT INTO org_point_ledger
         (org_id, user_id, event_id, category_id, points, source, awarded_by, reason)
       SELECT ?, ?, NULL, ?, ?, 'manual', ?, ?
        WHERE (SELECT COALESCE(SUM(points), 0) FROM org_point_ledger
                WHERE org_id = ? AND user_id = ?) + ? >= 0`,
    )
    .bind(
      team.orgId,
      targetId,
      categoryId,
      points,
      team.userId,
      reason.ok ? reason.reason : null,
      team.orgId,
      targetId,
      points,
    )
    .run();

  const totalRow = await db
    .prepare(
      'SELECT COALESCE(SUM(points), 0) AS total FROM org_point_ledger WHERE org_id = ? AND user_id = ?',
    )
    .bind(team.orgId, targetId)
    .first<{ total: number }>();
  const total = Number(totalRow?.total ?? 0);
  if (res.meta.changes === 0) {
    return c.json({ error: 'WOULD_GO_NEGATIVE', points: total }, 409);
  }

  const entryId = Number(res.meta.last_row_id);
  const entry = await db
    .prepare(
      `SELECT l.id, l.points, l.source, l.reason, l.awarded_by, l.created_at,
              c.id AS category_id, c.name AS category_name
         FROM org_point_ledger l
         LEFT JOIN org_point_categories c ON c.id = l.category_id
        WHERE l.id = ?`,
    )
    .bind(entryId)
    .first<Record<string, unknown>>();
  const tier = tierProgress(total, await listTiers(db, team.orgId)).current;

  // After the award is committed and never failing it: a 500 here would make
  // the officer tap again and award twice.
  try {
    const org = await db
      .prepare('SELECT name, profile_picture FROM organizations WHERE id = ?')
      .bind(team.orgId)
      .first<{ name: string; profile_picture: string | null }>();
    const what = points > 0 ? `You were awarded ${points} pts` : `${-points} pts were deducted`;
    await insertNotifications(db, [
      {
        userId: targetId,
        type: POINTS_AWARDED_NOTIFICATION,
        title: org?.name ?? '',
        subtitle: `${what}: ${reason.ok ? reason.reason : ''}`,
        avatarUrl: org?.profile_picture ?? null,
        thumbnailUrl: null,
        eventId: null,
        orgId: team.orgId,
      },
    ]);
  } catch (err) {
    console.error(`[points] award notification failed for ledger row ${entryId}:`, err);
  }

  return c.json(
    {
      entry: {
        id: entryId,
        user_id: targetId,
        points: Number(entry?.points ?? points),
        source: 'manual',
        reason: (entry?.reason as string | null) ?? null,
        awarded_by: team.userId,
        created_at: (entry?.created_at as string) ?? null,
        category: entry?.category_id
          ? { id: Number(entry.category_id), name: String(entry.category_name) }
          : null,
      },
      points: total,
      tier: tier ? { id: tier.id, name: tier.name, min_points: tier.min_points } : null,
    },
    201,
  );
});

// ---- Member view -------------------------------------------------------------

/**
 * The signed-in caller, required to be a MEMBER of :orgId (org_memberships;
 * officers have a row too). Exported for the point request routes (LOOP-373).
 */
export async function resolveOrgMember(
  c: Ctx,
): Promise<
  | { ok: true; userId: number; orgId: number }
  | { ok: false; status: 400 | 401 | 403; error: string }
> {
  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!auth) return { ok: false, status: 401, error: 'UNAUTHORIZED' };
  const userId = await getUserId(c.env.DB, auth.email);
  if (!userId) return { ok: false, status: 401, error: 'USER_NOT_FOUND' };
  const orgId = parseId(c.req.param('orgId'));
  if (!orgId) return { ok: false, status: 400, error: 'INVALID_ORG_ID' };
  const row = await c.env.DB.prepare(
    `SELECT 1 AS hit FROM org_memberships WHERE org_id = ? AND user_id = ? AND status = 'active'`,
  )
    .bind(orgId, userId)
    .first();
  if (!row) return { ok: false, status: 403, error: 'NOT_A_MEMBER' };
  return { ok: true, userId, orgId };
}

// GET /orgs/:orgId/me/points -- Your Points.
//
// total, current tier, next tier and how far off it is, points by category,
// and the history (newest first, capped at 200 rows -- a member earning more
// than that in one org has the totals, which are exact regardless). With the
// program off: `enabled: false` and everything else empty, never a 403, so the
// screen can say "this org doesn't run points" rather than show an error.
pointsRoutes.get('/:orgId/me/points', async (c) => {
  const me = await resolveOrgMember(c);
  if (!me.ok) return c.json({ error: me.error }, me.status);
  const db = c.env.DB;

  if (!(await pointsEnabled(db, me.orgId))) {
    return c.json({
      enabled: false,
      points: null,
      tier: null,
      next_tier: null,
      tiers: [],
      by_category: [],
      history: [],
    });
  }

  const tiers = (await listTiers(db, me.orgId)).map(({ id, name, min_points }) => ({
    id,
    name,
    min_points,
  }));
  const totals = await db
    .prepare(
      `SELECT l.category_id, c.name, SUM(l.points) AS points, COUNT(*) AS count
         FROM org_point_ledger l
         LEFT JOIN org_point_categories c ON c.id = l.category_id
        WHERE l.org_id = ? AND l.user_id = ?
        GROUP BY l.category_id
        ORDER BY points DESC`,
    )
    .bind(me.orgId, me.userId)
    .all<{ category_id: number | null; name: string | null; points: number; count: number }>();
  const byCategory = (totals.results ?? []).map((r) => ({
    category_id: r.category_id === null ? null : Number(r.category_id),
    // A deleted category's points are still points; they show as "Other".
    name: r.name ?? 'Other',
    points: Number(r.points ?? 0),
    count: Number(r.count ?? 0),
  }));
  const points = byCategory.reduce((sum, r) => sum + r.points, 0);

  const { results: history } = await db
    .prepare(
      `SELECT l.id, l.points, l.source, l.reason, l.created_at,
              e.id AS event_id, e.title AS event_title, e.start_datetime,
              c.id AS category_id, c.name AS category_name
         FROM org_point_ledger l
         LEFT JOIN events e ON e.id = l.event_id
         LEFT JOIN org_point_categories c ON c.id = l.category_id
        WHERE l.org_id = ? AND l.user_id = ?
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 200`,
    )
    .bind(me.orgId, me.userId)
    .all<Record<string, unknown>>();

  const progress = tierProgress(points, tiers);
  return c.json({
    enabled: true,
    points,
    tier: progress.current,
    next_tier: progress.next ? { ...progress.next, points_to_next: progress.points_to_next } : null,
    tiers,
    by_category: byCategory,
    history: (history ?? []).map((r) => ({
      id: Number(r.id),
      points: Number(r.points),
      source: r.source as string,
      // The officer's note on a manual award / deduction (LOOP-383); null
      // for check-in and request rows, which the event explains.
      reason: (r.reason as string | null) ?? null,
      created_at: r.created_at as string,
      event: r.event_id
        ? {
            id: Number(r.event_id),
            title: String(r.event_title ?? ''),
            start_datetime: (r.start_datetime as string | null) || null,
          }
        : null,
      category: r.category_id ? { id: Number(r.category_id), name: String(r.category_name) } : null,
    })),
  });
});
