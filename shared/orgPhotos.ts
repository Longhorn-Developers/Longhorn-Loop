// Multi-photo limits for point requests and org posts. Imported by the Worker
// (the routes enforce them) and the client (the pickers' selectionLimit and
// the "+ Add" tile), so the two can never disagree about how many fit.
//
// Before this, each surface held exactly one photo: org_point_requests.photo_key
// and org_posts.image_key. Those columns still exist and still hold the FIRST
// photo's key, so an older client reading `photo_url` / `image_url` keeps
// working; the full, ordered set lives in org_point_request_photos /
// org_post_photos (migration 0046).

/**
 * Proof photos per point request. Four, because proof is a couple of angles
 * -- the sign-in sheet, you at the site, the finished thing -- not an album:
 * an officer reviews a queue of these on a phone, and every extra photo is
 * one more thing to scroll past before Approve. It also bounds the upload: at
 * MAX_POINT_REQUEST_PHOTO_BYTES (10 MB) each, four is a 40 MB request, well
 * inside the Worker's 100 MB body limit and its 128 MB of memory (the whole
 * multipart body is parsed before the first byte reaches R2).
 */
export const MAX_POINT_REQUEST_PHOTOS = 4;

/**
 * Photos per org post. Six, because a recap ("here's how the gala went") is
 * the post that wants several, and six fills a swipeable gallery without
 * turning the Updates feed into a photo dump; the dots under the gallery stay
 * countable at a glance. At MAX_IMAGE_BYTES (5 MB) each, 30 MB per request.
 */
export const MAX_ORG_POST_PHOTOS = 6;

/**
 * One photo in a response. `id` is the child-table row id: stable for the
 * photo's life, so an edit can say which photos to keep (the server checks
 * each id belongs to that post), and the URL changes when a photo is replaced
 * -- an image cache keyed on URL never shows the old picture in a new slot.
 * `url` is a path on this API, fetched with the Authorization header; the R2
 * key never leaves the server.
 *
 * id 0 is the legacy single photo of a row written by a pre-0046 Worker (only
 * possible in the window between applying the migration and deploying this
 * code); the photo routes map it to the old column.
 */
export interface PhotoRef {
  id: number;
  url: string;
}

/** The message for too many photos, or null. Same text on server and client. */
export function photoCountProblem(count: number, max: number): string | null {
  return count > max ? `Add up to ${max} photos` : null;
}
