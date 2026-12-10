/**
 * Event check-in vocabulary shared by the client and the Worker (LOOP-363).
 *
 * The door QR encodes a deep link, `longhornloop://checkin/{eventId}?t=TOKEN`.
 * The app's scanner (or the OS camera, via the URL scheme) parses it with
 * parseCheckinDeepLink and POSTs the token to /events/:id/checkin. The Worker
 * builds it with buildCheckinDeepLink, so the two ends cannot disagree on the
 * shape.
 *
 * Design defaults until the open questions are answered (LOOP-359 brief):
 * members scan the door QR; officers check people in manually; "Scan a
 * member" (an officer scanning a member's pass) is deferred; walk-ins must be
 * existing Loop users.
 *
 * Dependency-free so both sides can import it.
 */

export const CHECKIN_METHODS = ['qr', 'manual', 'walk_in'] as const;
export type CheckinMethod = (typeof CHECKIN_METHODS)[number];

/** The token rotates this often; the Worker also accepts the previous slot. */
export const CHECKIN_TOKEN_ROTATION_MS = 60_000;

/** Default window when events.checkin_opens_at / _closes_at are NULL. */
export const CHECKIN_OPENS_BEFORE_START_MS = 30 * 60_000;
export const CHECKIN_CLOSES_AFTER_END_MS = 60 * 60_000;

export const CHECKIN_DEEP_LINK_PREFIX = 'longhornloop://checkin/';

export function buildCheckinDeepLink(eventId: number, token: string): string {
  return `${CHECKIN_DEEP_LINK_PREFIX}${eventId}?t=${encodeURIComponent(token)}`;
}

/** null for anything that is not a well-formed check-in link. */
export function parseCheckinDeepLink(url: string): { eventId: number; token: string } | null {
  if (!url.startsWith(CHECKIN_DEEP_LINK_PREFIX)) return null;
  const rest = url.slice(CHECKIN_DEEP_LINK_PREFIX.length);
  const match = /^(\d+)\?(?:.*&)?t=([^&#]+)/.exec(rest);
  if (!match) return null;
  const eventId = Number(match[1]);
  if (!Number.isSafeInteger(eventId) || eventId <= 0) return null;
  let token: string;
  try {
    token = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  return token ? { eventId, token } : null;
}
