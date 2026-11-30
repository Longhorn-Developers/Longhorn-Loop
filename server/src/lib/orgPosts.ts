// Org Updates posts (LOOP-338). Queries only; who may call them is decided in
// routes/orgs.worker.ts: anyone READS (an org's updates are public, like its
// events), admins and editors WRITE.
//
// Every write is scoped to the org as well as the post id, so an officer of
// one org can't edit another org's post by guessing its id.

import type { OrgPost } from '../../../shared/orgPosts';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

const SELECT = `SELECT id, org_id, body, pinned_at IS NOT NULL AS pinned, created_at, updated_at
                  FROM org_posts`;

type Row = Omit<OrgPost, 'pinned'> & { pinned: number };
const toPost = (r: Row): OrgPost => ({ ...r, pinned: !!r.pinned });

/**
 * One page of an org's feed.
 *
 * The first page (no `beforeId`) leads with the pinned post, then the newest
 * unpinned ones; later pages are unpinned only, so the pinned post appears
 * once however far someone scrolls. `total` counts every post, pinned
 * included -- it is the "Updates N" on the tab.
 */
export async function listOrgPosts(
  db: D1Database,
  orgId: number,
  opts: { limit: number; beforeId: number | null },
): Promise<{ posts: OrgPost[]; total: number; nextCursor: number | null }> {
  const pinned =
    opts.beforeId === null
      ? await db
          .prepare(`${SELECT} WHERE org_id = ? AND pinned_at IS NOT NULL LIMIT 1`)
          .bind(orgId)
          .first<Row>()
      : null;

  const { results } = await db
    .prepare(
      `${SELECT}
        WHERE org_id = ? AND pinned_at IS NULL ${opts.beforeId === null ? '' : 'AND id < ?'}
        ORDER BY id DESC
        LIMIT ?`,
    )
    .bind(...(opts.beforeId === null ? [orgId] : [orgId, opts.beforeId]), opts.limit + 1)
    .all<Row>();
  const rows = results ?? [];
  const hasMore = rows.length > opts.limit;
  const page = rows.slice(0, opts.limit);

  const count = await db
    .prepare('SELECT COUNT(*) AS c FROM org_posts WHERE org_id = ?')
    .bind(orgId)
    .first<{ c: number }>();

  return {
    posts: [...(pinned ? [toPost(pinned)] : []), ...page.map(toPost)],
    total: Number(count?.c ?? 0),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}

// Clears the org's current pin. Run before setting a new one: one pin per org.
function unpinAll(db: D1Database, orgId: number): D1PreparedStatement {
  return db
    .prepare(`UPDATE org_posts SET pinned_at = NULL WHERE org_id = ? AND pinned_at IS NOT NULL`)
    .bind(orgId);
}

export async function createOrgPost(
  db: D1Database,
  orgId: number,
  authorUserId: number,
  input: { body: string; pinned: boolean },
): Promise<OrgPost | null> {
  if (input.pinned) await unpinAll(db, orgId).run();
  const row = await db
    .prepare(
      `INSERT INTO org_posts (org_id, author_user_id, body, pinned_at)
       VALUES (?, ?, ?, ${input.pinned ? NOW : 'NULL'})
       RETURNING id, org_id, body, pinned_at IS NOT NULL AS pinned, created_at, updated_at`,
    )
    .bind(orgId, authorUserId, input.body)
    .first<Row>();
  return row ? toPost(row) : null;
}

/** Null when the org has no such post. */
export async function updateOrgPost(
  db: D1Database,
  orgId: number,
  postId: number,
  input: { body?: string; pinned?: boolean },
): Promise<OrgPost | null> {
  const exists = await db
    .prepare('SELECT 1 AS x FROM org_posts WHERE id = ? AND org_id = ?')
    .bind(postId, orgId)
    .first();
  if (!exists) return null;

  if (input.pinned === true) await unpinAll(db, orgId).run();

  const sets: string[] = [];
  const binds: unknown[] = [];
  if (input.body !== undefined) {
    // An edit to the text is what updated_at means; pinning isn't an edit.
    sets.push('body = ?', `updated_at = ${NOW}`);
    binds.push(input.body);
  }
  if (input.pinned !== undefined) sets.push(`pinned_at = ${input.pinned ? NOW : 'NULL'}`);

  const row = await db
    .prepare(
      `UPDATE org_posts SET ${sets.join(', ')}
        WHERE id = ? AND org_id = ?
        RETURNING id, org_id, body, pinned_at IS NOT NULL AS pinned, created_at, updated_at`,
    )
    .bind(...binds, postId, orgId)
    .first<Row>();
  return row ? toPost(row) : null;
}

export async function deleteOrgPost(
  db: D1Database,
  orgId: number,
  postId: number,
): Promise<boolean> {
  const res = await db
    .prepare('DELETE FROM org_posts WHERE id = ? AND org_id = ?')
    .bind(postId, orgId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}
