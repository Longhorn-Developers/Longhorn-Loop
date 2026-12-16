// Ordered photo sets for point requests and org posts (migration 0046).
//
// One module for both child tables (org_point_request_photos,
// org_post_photos) because the rules are the same: positions 0..n-1 with no
// gaps, the parent's legacy column (photo_key / image_key) mirroring
// position 0, R2 keys that never leave the server, and a photo URL built from
// the row id. The routes decide who may read or write; this file only knows
// the tables.
//
// THE LEGACY FALLBACK. A row with a legacy key but no child rows can only come
// from a pre-0046 Worker writing after the migration ran (the migration
// backfilled everything before it). Rather than show such a post with no
// photo, the readers below present the legacy key as photo id 0, and
// photoKeyById maps id 0 back to the column. Cheap, and it makes the deploy
// order (migrate, then ship the Worker) forgiving.

import { imageUploadProblem, isFileLike, putImageBytes } from './images';

export interface PhotoTable {
  table: 'org_point_request_photos' | 'org_post_photos';
  owner: 'request_id' | 'post_id';
}

export const REQUEST_PHOTOS: PhotoTable = {
  table: 'org_point_request_photos',
  owner: 'request_id',
};
export const POST_PHOTOS: PhotoTable = { table: 'org_post_photos', owner: 'post_id' };

/** D1 allows 100 bound params per statement; id lists are chunked under it (as in scoring). */
const ID_CHUNK = 90;

export interface StoredPhoto {
  id: number;
  key: string;
}

/**
 * Photo ids per owner, in position order, for many owners at once (a feed
 * page, a review queue). Owners with no rows are absent from the map.
 */
export async function photoIdsByOwner(
  db: D1Database,
  t: PhotoTable,
  ownerIds: number[],
): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>();
  const unique = [...new Set(ownerIds)];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    const { results } = await db
      .prepare(
        `SELECT id, ${t.owner} AS owner FROM ${t.table}
          WHERE ${t.owner} IN (${chunk.map(() => '?').join(', ')})
          ORDER BY ${t.owner}, position`,
      )
      .bind(...chunk)
      .all<{ id: number; owner: number }>();
    for (const r of results ?? []) {
      const owner = Number(r.owner);
      const list = out.get(owner) ?? [];
      list.push(Number(r.id));
      out.set(owner, list);
    }
  }
  return out;
}

/**
 * The ids to present for one owner: its child rows, or [0] when it has none
 * but a legacy key (see the header), or [].
 */
export function presentedPhotoIds(childIds: number[] | undefined, hasLegacy: boolean): number[] {
  if (childIds && childIds.length > 0) return childIds;
  return hasLegacy ? [0] : [];
}

/** One owner's photos with their keys, in order (legacy fallback included). */
export async function storedPhotos(
  db: D1Database,
  t: PhotoTable,
  ownerId: number,
  legacyKey: string | null,
): Promise<StoredPhoto[]> {
  const { results } = await db
    .prepare(`SELECT id, r2_key FROM ${t.table} WHERE ${t.owner} = ? ORDER BY position`)
    .bind(ownerId)
    .all<{ id: number; r2_key: string }>();
  const rows = (results ?? []).map((r) => ({ id: Number(r.id), key: String(r.r2_key) }));
  if (rows.length === 0 && legacyKey) return [{ id: 0, key: legacyKey }];
  return rows;
}

/** The R2 key of photo `photoId` of this owner, or null (not its photo, or gone). */
export async function photoKeyById(
  db: D1Database,
  t: PhotoTable,
  ownerId: number,
  photoId: number,
  legacyKey: string | null,
): Promise<string | null> {
  const photos = await storedPhotos(db, t, ownerId, legacyKey);
  return photos.find((p) => p.id === photoId)?.key ?? null;
}

/**
 * Statements that make `keys` the owner's whole photo set, in that order:
 * delete the old rows, insert the new ones at 0..n-1. Run them in the same
 * batch as the parent's legacy-column update so the two never disagree.
 * Re-inserting a kept photo gives it a new id, which is intended: its
 * position may have changed, and ids are only promised stable while the set
 * is untouched (the client re-reads the post after every save).
 */
export function replacePhotoRows(
  db: D1Database,
  t: PhotoTable,
  ownerId: number,
  keys: string[],
): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM ${t.table} WHERE ${t.owner} = ?`).bind(ownerId),
    ...keys.map((key, position) =>
      db
        .prepare(`INSERT INTO ${t.table} (${t.owner}, position, r2_key) VALUES (?, ?, ?)`)
        .bind(ownerId, position, key),
    ),
  ];
}

/**
 * The image files in a multipart form under any of `fields`, in form order.
 * The new clients send repeated `photos`; `photo` (point requests) and
 * `image` (posts) are the pre-0046 single-photo names, still accepted so an
 * older app build keeps uploading. Empty parts (a cleared web input) are
 * skipped.
 */
export function formPhotos(form: FormData, fields: string[]): File[] {
  const out: File[] = [];
  for (const field of fields) {
    for (const value of form.getAll(field)) {
      if (isFileLike(value) && value.size > 0) out.push(value);
    }
  }
  return out;
}

/** The first problem with any file (type, size, storage), or null. */
export function photosUploadProblem(
  bucket: R2Bucket | undefined,
  files: File[],
  maxBytes?: number,
): string | null {
  for (const f of files) {
    const problem = imageUploadProblem(bucket, f.type, f.size, maxBytes);
    if (problem) return problem;
  }
  return null;
}

/**
 * Uploads every file under `prefix` and returns the keys in order. All or
 * nothing: if one put fails, the ones already stored are deleted before the
 * error is rethrown, so a half-uploaded set never lingers in the bucket.
 */
export async function putPhotos(
  bucket: R2Bucket,
  prefix: string,
  files: File[],
  meta: Record<string, string>,
): Promise<string[]> {
  const keys: string[] = [];
  try {
    for (const f of files) {
      keys.push(
        await putImageBytes(
          bucket,
          prefix,
          new Uint8Array(await f.arrayBuffer()),
          f.type,
          f.name,
          meta,
        ),
      );
    }
  } catch (err) {
    await deletePhotoObjects(bucket, keys);
    throw err;
  }
  return keys;
}

/** Best-effort R2 delete; logged, never thrown (the D1 write already happened). */
export async function deletePhotoObjects(
  bucket: R2Bucket | undefined,
  keys: (string | null | undefined)[],
): Promise<void> {
  if (!bucket) return;
  for (const key of new Set(keys.filter((k): k is string => !!k))) {
    await bucket
      .delete(key)
      .catch((err) => console.error(`[photos] R2 delete failed for ${key}:`, err));
  }
}
