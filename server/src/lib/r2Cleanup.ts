// R2 cleanup when an account or an org goes away (LOOP-382).
//
// D1 rows and R2 objects live in two systems with no transaction between
// them, so deleting the row that names an object leaves the object behind
// forever: nothing else records that it exists. For most of what sits in
// EVENT_IMAGES that is wasted storage; for point-request proof photos and
// avatars it is a departed student's photo outliving their account, which is
// the part that actually matters.
//
// The ORDER every caller follows, and why:
//   1. gather the keys while the rows still exist (afterwards there is no way
//      to find them -- the keys are random UUIDs);
//   2. run the D1 delete;
//   3. only if that succeeded, delete the objects.
// Deleting objects first would, on a failed D1 batch, leave live rows
// pointing at photos that are gone. A leaked object is the cheaper failure.
//
// Cleanup NEVER fails the request. By the time it runs the account or org is
// already gone in D1; answering 500 would tell the client the delete failed
// when it didn't. Failures are logged with their keys so they can be removed
// by hand.

/** R2's delete() takes at most 1000 keys per call. */
export const R2_DELETE_BATCH_SIZE = 1000;

/** The slice of R2Bucket this module uses, so tests can pass a small fake. */
export type R2CleanupBucket = Pick<R2Bucket, 'delete' | 'list'>;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Deletes `keys` in batches of R2_DELETE_BATCH_SIZE. Never throws: a failed
 * batch is logged with its keys and the remaining batches still run.
 *
 * Absent binding = nothing to do. Local `wrangler dev` and the route tests
 * run without R2, and there is nothing stored to clean up in that case.
 */
export async function deleteR2Keys(
  bucket: R2CleanupBucket | undefined,
  keys: Iterable<string | null | undefined>,
  label: string,
): Promise<void> {
  if (!bucket) return;
  const unique = [...new Set([...keys].filter((k): k is string => !!k))];
  for (const batch of chunk(unique, R2_DELETE_BATCH_SIZE)) {
    try {
      await bucket.delete(batch);
    } catch (err) {
      console.error(`[r2-cleanup] ${label}: failed to delete ${batch.length} keys`, batch, err);
    }
  }
}

/**
 * Every key under `prefix`, following list() pagination. Returns what it got
 * so far on error (logged) rather than throwing, for the same reason as above.
 */
export async function listR2Prefix(
  bucket: R2CleanupBucket | undefined,
  prefix: string,
  label: string,
): Promise<string[]> {
  if (!bucket) return [];
  const keys: string[] = [];
  let cursor: string | undefined;
  try {
    do {
      const page = await bucket.list({ prefix, cursor });
      for (const o of page.objects) keys.push(o.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  } catch (err) {
    console.error(`[r2-cleanup] ${label}: failed to list ${prefix}`, err);
  }
  return keys;
}

/**
 * Runs `task` after the response when the Worker gave us an ExecutionContext,
 * or awaits it inline when it didn't.
 *
 * Hono's c.executionCtx is a getter that THROWS when the app was invoked
 * without a ctx -- which is how the route tests call worker.fetch(req, env).
 * Awaiting inline there is also what lets a test assert on the bucket right
 * after the response.
 */
// Structural rather than workers-types' ExecutionContext: Hono declares its
// own ExecutionContext, and the two disagree on fields this never touches.
type WaitUntilContext = { waitUntil(promise: Promise<unknown>): void };

export async function runAfterResponse(
  c: { executionCtx: WaitUntilContext },
  task: Promise<void>,
): Promise<void> {
  let ctx: WaitUntilContext | null = null;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = null;
  }
  if (ctx) ctx.waitUntil(task);
  else await task;
}

/** Minimal D1 surface for the key queries below. */
type KeyDb = Pick<D1Database, 'prepare'>;

async function column(db: KeyDb, sql: string, ...binds: unknown[]): Promise<string[]> {
  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all<{ k: string | null }>();
  return results.map((r) => r.k).filter((k): k is string => !!k);
}

/**
 * Prefix of a user's uploaded avatar photos (users.worker.ts storeAvatarPhoto).
 * Cleaned by prefix, not from users.profile_photo_url, because every re-upload
 * writes a new UUID and the old ones were never removed: the column only knows
 * the latest photo.
 */
export const avatarPrefix = (userId: number): string => `users/avatars/${userId}/`;

/** The same for their cover photos (users.cover_photo_url). */
export const coverPrefix = (userId: number): string => `users/covers/${userId}/`;

/**
 * R2 keys that belong to the departing user and nobody else. Read BEFORE the
 * cascade in lib/accountDeletion.ts, which deletes the rows that name them.
 *
 * Included: their point-request proof photos (LOOP-373), in every org --
 * every photo of the set (org_point_request_photos, migration 0046), plus the
 * legacy photo_key, which mirrors the first one (UNION drops the duplicate).
 *
 * Deliberately NOT included:
 *   - org_files they uploaded and org_posts images they attached. Those are
 *     the org's -- the cascade keeps the rows (uploaded_by / author_user_id go
 *     NULL) and the org still serves them, so deleting the objects would break
 *     the org's files library and posts.
 *   - images of events they created (events/user-created/{userId}/). The
 *     cascade keeps those events (org-hosted ones stay with the org; solo ones
 *     are archived but stay readable in attendees' history), so their flyers
 *     are still referenced.
 *
 * Avatars are handled by prefix (avatarPrefix) rather than listed here.
 */
export function userOwnedR2Keys(db: KeyDb, userId: number): Promise<string[]> {
  return column(
    db,
    `SELECT photo_key AS k FROM org_point_requests WHERE user_id = ? AND photo_key IS NOT NULL
     UNION
     SELECT ph.r2_key FROM org_point_request_photos ph
       JOIN org_point_requests q ON q.id = ph.request_id
      WHERE q.user_id = ?`,
    userId,
    userId,
  );
}

/**
 * Everything an org stores in R2: its files library (LOOP-364), its members'
 * point-request photos (LOOP-373) and its post images (LOOP-372). All three
 * tables are ON DELETE CASCADE from organizations, so these are exactly the
 * keys whose rows an org delete removes. Read it BEFORE the delete.
 *
 * Event images are NOT included. events.host_organization_id has no ON DELETE
 * action, so an org delete does not delete its events -- they keep their
 * image_url and are still served. If a future org-delete handler archives or
 * deletes the org's events, it must add their images itself.
 *
 * NOT CALLED YET. DELETE /orgs/:orgId only hides the org (lib/orgDeletion.ts),
 * and a restored org needs its files back. This is for the day deleted orgs are
 * erased for good, tested against the schema so it can't miss a table.
 */
export async function orgR2Keys(db: KeyDb, orgId: number): Promise<string[]> {
  const [files, photos, posts] = await Promise.all([
    column(db, 'SELECT r2_key AS k FROM org_files WHERE org_id = ?', orgId),
    // Each with its 0046 photo set; the legacy column mirrors photo 0.
    column(
      db,
      `SELECT photo_key AS k FROM org_point_requests WHERE org_id = ? AND photo_key IS NOT NULL
       UNION
       SELECT ph.r2_key FROM org_point_request_photos ph
         JOIN org_point_requests q ON q.id = ph.request_id
        WHERE q.org_id = ?`,
      orgId,
      orgId,
    ),
    column(
      db,
      `SELECT image_key AS k FROM org_posts WHERE org_id = ? AND image_key IS NOT NULL
       UNION
       SELECT ph.r2_key FROM org_post_photos ph
         JOIN org_posts p ON p.id = ph.post_id
        WHERE p.org_id = ?`,
      orgId,
      orgId,
    ),
  ]);
  return [...files, ...photos, ...posts];
}

/** Deletes a departed user's own objects: proof photos, avatars and covers. */
export async function deleteUserR2Objects(
  bucket: R2CleanupBucket | undefined,
  userId: number,
  rowKeys: string[],
): Promise<void> {
  if (!bucket) return;
  const label = `account ${userId}`;
  const [avatars, covers] = await Promise.all([
    listR2Prefix(bucket, avatarPrefix(userId), label),
    listR2Prefix(bucket, coverPrefix(userId), label),
  ]);
  await deleteR2Keys(bucket, [...rowKeys, ...avatars, ...covers], label);
}
