// Org points program (LOOP-369): what more than one route file needs. The
// console / member routes live in routes/points.worker.ts; check-in awards are
// called from routes/attendance.worker.ts; the member list and My Orgs rows in
// routes/orgs.worker.ts read totals through here. Rules and tier maths are in
// shared/orgPoints.ts, the tables in migration 0032.
//
// "ENABLED" GATES EVERYTHING VISIBLE AND EVERY NEW AUTO AWARD. With the
// program off, nobody earns points by checking in -- the org isn't running a
// program -- and every read reports points as null. Nothing is deleted, so
// turning it back on restores every total as it was.

import {
  DEFAULT_POINT_CATEGORIES,
  DEFAULT_TIERS,
  tierProgress,
  type Tier,
} from '../../../shared/orgPoints';

export async function pointsEnabled(db: D1Database, orgId: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT enabled FROM org_points_settings WHERE org_id = ?')
    .bind(orgId)
    .first<{ enabled: number }>();
  return Number(row?.enabled ?? 0) === 1;
}

/**
 * The default tiers and categories, as statements to run in the same batch
 * that first enables the program. The caller only includes them when the
 * org's seeded_at is NULL, so they are written once per org, ever.
 */
export function seedDefaultsStatements(db: D1Database, orgId: number): D1PreparedStatement[] {
  return [
    ...DEFAULT_TIERS.map((t, i) =>
      db
        .prepare(
          'INSERT OR IGNORE INTO org_tiers (org_id, name, min_points, sort) VALUES (?, ?, ?, ?)',
        )
        .bind(orgId, t.name, t.min_points, i),
    ),
    ...DEFAULT_POINT_CATEGORIES.map((c, i) =>
      db
        .prepare(
          'INSERT INTO org_point_categories (org_id, name, points, rule, sort) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(orgId, c.name, c.points, c.rule, i),
    ),
  ];
}

/**
 * Award an auto_checkin category's points for a check-in. One statement that
 * finds nothing to insert unless ALL hold: the event's category belongs to the
 * event's host org, its rule is auto_checkin, and the org's program is on.
 *
 * INSERT OR IGNORE on UNIQUE (org_id, user_id, event_id) is the idempotency:
 * a second scan, an officer re-checking them in, or an approved request for
 * the same event already holding the slot all leave exactly one row.
 *
 * Returns the points awarded (0 when nothing was written).
 */
export async function awardCheckinPoints(
  db: D1Database,
  eventId: number,
  userId: number,
  awardedBy: number | null,
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO org_point_ledger
         (org_id, user_id, event_id, category_id, points, source, awarded_by)
       SELECT e.host_organization_id, ?, e.id, c.id, c.points, 'checkin', ?
         FROM events e
         JOIN org_point_categories c
           ON c.id = e.point_category_id AND c.org_id = e.host_organization_id
         JOIN org_points_settings s
           ON s.org_id = e.host_organization_id AND s.enabled = 1
        WHERE e.id = ? AND c.rule = 'auto_checkin'`,
    )
    .bind(userId, awardedBy, eventId)
    .run();
  if (result.meta.changes === 0) return 0;
  const row = await db
    .prepare(
      `SELECT points FROM org_point_ledger
        WHERE event_id = ? AND user_id = ? AND source = 'checkin'`,
    )
    .bind(eventId, userId)
    .first<{ points: number }>();
  return Number(row?.points ?? 0);
}

/**
 * Undoing a check-in takes back the points THAT check-in gave -- source
 * 'checkin' only. An approved request (source 'request') for the same event is
 * an officer's separate decision and stays.
 */
export async function revokeCheckinPoints(
  db: D1Database,
  eventId: number,
  userId: number,
): Promise<number> {
  const result = await db
    .prepare(
      `DELETE FROM org_point_ledger WHERE event_id = ? AND user_id = ? AND source = 'checkin'`,
    )
    .bind(eventId, userId)
    .run();
  return result.meta.changes;
}

export async function listTiers(
  db: D1Database,
  orgId: number,
): Promise<(Tier & { sort: number })[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, min_points, sort FROM org_tiers
        WHERE org_id = ? ORDER BY min_points ASC, sort ASC, id ASC`,
    )
    .bind(orgId)
    .all<{ id: number; name: string; min_points: number; sort: number }>();
  return (results ?? []).map((t) => ({
    id: Number(t.id),
    name: String(t.name),
    min_points: Number(t.min_points),
    sort: Number(t.sort),
  }));
}

/** Every member's all-time total in one org, for the member list. */
export async function memberPointTotals(
  db: D1Database,
  orgId: number,
): Promise<Map<number, number>> {
  const { results } = await db
    .prepare(
      `SELECT user_id, SUM(points) AS total FROM org_point_ledger
        WHERE org_id = ? GROUP BY user_id`,
    )
    .bind(orgId)
    .all<{ user_id: number; total: number }>();
  return new Map((results ?? []).map((r) => [Number(r.user_id), Number(r.total ?? 0)]));
}

export interface OrgPointsSummary {
  points: number;
  tier: string | null;
}

// D1 allows 100 bound params per statement; ids are chunked at 90 like the
// feed (lib/scoring.ts), leaving room for the user id.
const ID_CHUNK = 90;

/**
 * One user's points and tier name in each of `orgIds` whose program is ON.
 * Orgs with the program off are absent from the map, which callers render as
 * null -- "hides points everywhere".
 */
export async function userPointsInOrgs(
  db: D1Database,
  userId: number,
  orgIds: readonly number[],
): Promise<Map<number, OrgPointsSummary>> {
  const out = new Map<number, OrgPointsSummary>();
  const ids = [...new Set(orgIds)];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const marks = chunk.map(() => '?').join(', ');
    const { results: enabled } = await db
      .prepare(
        `SELECT s.org_id,
                COALESCE((SELECT SUM(l.points) FROM org_point_ledger l
                           WHERE l.org_id = s.org_id AND l.user_id = ?), 0) AS total
           FROM org_points_settings s
          WHERE s.enabled = 1 AND s.org_id IN (${marks})`,
      )
      .bind(userId, ...chunk)
      .all<{ org_id: number; total: number }>();
    const enabledIds = (enabled ?? []).map((r) => Number(r.org_id));
    if (enabledIds.length === 0) continue;

    const { results: tiers } = await db
      .prepare(
        `SELECT id, org_id, name, min_points FROM org_tiers
          WHERE org_id IN (${enabledIds.map(() => '?').join(', ')})`,
      )
      .bind(...enabledIds)
      .all<{ id: number; org_id: number; name: string; min_points: number }>();
    const tiersByOrg = new Map<number, Tier[]>();
    for (const t of tiers ?? []) {
      const list = tiersByOrg.get(Number(t.org_id)) ?? [];
      list.push({ id: Number(t.id), name: String(t.name), min_points: Number(t.min_points) });
      tiersByOrg.set(Number(t.org_id), list);
    }
    for (const r of enabled ?? []) {
      const orgId = Number(r.org_id);
      const points = Number(r.total ?? 0);
      out.set(orgId, {
        points,
        tier: tierProgress(points, tiersByOrg.get(orgId) ?? []).current?.name ?? null,
      });
    }
  }
  return out;
}

/**
 * Validate a point_category_id sent on event create / PATCH. null / "" clears
 * it. A category must belong to the event's host org: an editor of two orgs
 * must not be able to tag one org's event with the other's category (and
 * award that org's points for it). A personal event has no org and no points.
 */
export async function parsePointCategoryId(
  db: D1Database,
  raw: unknown,
  hostOrgId: number | null,
): Promise<{ ok: true; value: number | null } | { ok: false; error: string }> {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, error: 'Must be a category id' };
  if (hostOrgId === null) return { ok: false, error: 'Only organization events can earn points' };
  const row = await db
    .prepare('SELECT 1 AS hit FROM org_point_categories WHERE id = ? AND org_id = ?')
    .bind(id, hostOrgId)
    .first();
  if (!row) return { ok: false, error: "Not one of this organization's point categories" };
  return { ok: true, value: id };
}
