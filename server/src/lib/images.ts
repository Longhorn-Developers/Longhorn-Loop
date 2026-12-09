// Shared primitives for handling uploaded image bytes, used by any route that
// accepts a multipart file (event flyers in events.worker.ts, profile photos
// in users.worker.ts). Extracted so both stay pinned to the same allowed
// types, size cap, and extension mapping instead of drifting independently.

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);

export function isFileLike(value: FormDataEntryValue): value is File {
  return typeof File !== 'undefined' && value instanceof File;
}

export function extensionForMimeType(mimeType: string, filename: string | null): string {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/gif') return 'gif';
  if (mimeType === 'image/webp') return 'webp';
  const filenameMatch = filename?.match(/\.([a-z0-9]+)$/i);
  return filenameMatch?.[1].toLowerCase() ?? 'bin';
}

/**
 * Why an upload can't be stored, or null when it can: type, size (against the
 * caller's cap -- event flyers and avatars use MAX_IMAGE_BYTES, point-request
 * proof photos allow more), and whether the bucket is bound at all.
 */
export function imageUploadProblem(
  bucket: R2Bucket | undefined,
  mimeType: string,
  byteLength: number,
  maxBytes: number = MAX_IMAGE_BYTES,
): string | null {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) return 'Must be a JPEG, PNG, GIF, or WebP image';
  if (byteLength > maxBytes) return `Must be ${Math.round(maxBytes / (1024 * 1024))} MB or smaller`;
  if (!bucket) return 'Image upload storage is not configured';
  return null;
}

/**
 * The storage half of events.worker.ts's storeImageBytes, shared so every
 * uploader writes the same way: a random UUID under `keyPrefix`, the right
 * extension, and the content type on the object. Returns the R2 key. Callers
 * validate with imageUploadProblem first.
 *
 * Returns the KEY, not a URL: whether the object is public (event flyers,
 * avatars) or served only through an auth-checked route (point-request proof
 * photos, LOOP-373) is the caller's decision.
 */
export async function putImageBytes(
  bucket: R2Bucket,
  keyPrefix: string,
  bytes: Uint8Array,
  mimeType: string,
  filename: string | null,
  customMetadata: Record<string, string>,
): Promise<string> {
  const key = `${keyPrefix.replace(/\/+$/g, '')}/${crypto.randomUUID()}.${extensionForMimeType(mimeType, filename)}`;
  await bucket.put(key, bytes, { httpMetadata: { contentType: mimeType }, customMetadata });
  return key;
}
