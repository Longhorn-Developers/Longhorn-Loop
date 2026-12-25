// Which orgs GET /orgs/recommended offers a user (LOOP-349). The scoring itself
// is in lib/scoring.ts, next to the event scoring.
//
// Hosting events is not part of the score. It decides who is a candidate at
// all, through orgIsActiveSql.
//
// There is no "blocked org" check because an org can't be blocked: user_blocks
// only pairs users. If org blocking is added, exclude those orgs here.

import { orgIsActiveSql } from './orgActivity';
import { orgListColumnsSql } from './orgListSql';
import { orgGroup, rankOrgs, type OrgTag, type ScorableOrg, type UserInterest } from './scoring';
import { loadUserInterest } from './userInterest';

/** Most orgs one interest bucket may take while other buckets have some to offer. */
export const MAX_ORGS_PER_BUCKET = 3;

type OrgRow = Record<string, unknown>;

/**
 * The best `limit` of an already ranked list, with no bucket taking more than
 * MAX_ORGS_PER_BUCKET of the places. Returned in rank order.
 *
 * The cap makes room for the user's OTHER interests, not for unrelated orgs.
 * So an org with no group only gets a place its score earned (top `limit`
 * overall), and places still empty after the cap go to the next best orgs,
 * whatever their bucket. Someone with a single interest gets a full list of it.
 */
export function selectOrgs<T extends ScorableOrg>(
  ranked: T[],
  user: UserInterest,
  limit: number,
): T[] {
  const picked = new Set<number>();
  const perBucket = new Map<string, number>();

  for (const [rank, org] of ranked.entries()) {
    if (picked.size >= limit) break;
    const group = orgGroup(org, user);
    if (group === null) {
      if (rank < limit) picked.add(rank);
      continue;
    }
    const taken = perBucket.get(group) ?? 0;
    if (taken >= MAX_ORGS_PER_BUCKET) continue;
    perBucket.set(group, taken + 1);
    picked.add(rank);
  }

  for (let rank = 0; rank < ranked.length && picked.size < limit; rank++) picked.add(rank);

  return ranked.filter((_, rank) => picked.has(rank));
}

/** Every org we could suggest: listed, active, and not already the user's. */
async function loadCandidates(db: D1Database, userId: number): Promise<OrgRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${orgListColumnsSql('o')}
         FROM organizations o
        WHERE o.deleted_at IS NULL
          AND ${orgIsActiveSql('o')}
          AND NOT EXISTS (SELECT 1 FROM org_followers x WHERE x.org_id = o.id AND x.user_id = ?)
          -- Two tables: org_members is the officer team, org_memberships
          -- everyone who joined.
          AND NOT EXISTS (SELECT 1 FROM org_members x WHERE x.org_id = o.id AND x.user_id = ?)
          AND NOT EXISTS (SELECT 1 FROM org_memberships x
                           WHERE x.org_id = o.id AND x.user_id = ? AND x.status = 'active')`,
    )
    .bind(userId, userId, userId)
    .all();
  return results as OrgRow[];
}

/**
 * Tags by org. Only the user's own buckets are read when they have any: tags
 * outside them can't affect the score or the bucket cap.
 */
async function loadOrgTags(db: D1Database, user: UserInterest): Promise<Map<number, OrgTag[]>> {
  // At most one per taxonomy bucket, so well under D1's 100 bound parameters.
  const buckets = [...user.bucketIds];
  const where =
    buckets.length > 0 ? `WHERE bucket_id IN (${buckets.map(() => '?').join(', ')})` : '';
  const { results } = await db
    .prepare(`SELECT org_id, bucket_id, tag, score FROM org_tags ${where}`)
    .bind(...buckets)
    .all();

  const byOrg = new Map<number, OrgTag[]>();
  for (const r of results as OrgRow[]) {
    const orgId = r.org_id as number;
    if (!byOrg.has(orgId)) byOrg.set(orgId, []);
    byOrg.get(orgId)!.push({
      tag: r.tag as string,
      bucketId: r.bucket_id as string,
      score: (r.score as number | null) ?? null,
    });
  }
  return byOrg;
}

/** Recommended orgs, best first, as rows with the orgListColumnsSql columns. */
export async function recommendOrgs(
  db: D1Database,
  userId: number,
  limit: number,
): Promise<OrgRow[]> {
  const user = await loadUserInterest(db, userId);
  const [rows, tagsByOrg] = await Promise.all([loadCandidates(db, userId), loadOrgTags(db, user)]);

  const orgs = rows.map((row) => ({
    id: row.id as number,
    name: row.name as string,
    verified: Number(row.verified) === 1,
    follower_count: Number(row.follower_count ?? 0),
    followers_this_week: Number(row.trending_score ?? 0),
    orgTags: tagsByOrg.get(row.id as number) ?? [],
    row,
  }));
  return selectOrgs(rankOrgs(orgs, user), user, limit).map((org) => org.row);
}
