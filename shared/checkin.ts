/**
 * Event check-in vocabulary shared by the client and the Worker (LOOP-363).
 *
 * The door QR encodes a deep link, `longhornloop://checkin/{eventId}?t=TOKEN`.
 * The app's scanner (or the OS camera, via the URL scheme) parses it with
 * parseCheckinDeepLink and POSTs the token to /events/:id/checkin. The Worker
 * builds it with buildCheckinDeepLink, so the two ends cannot disagree on the
 * shape.
 *
 * Design defaults (LOOP-359 brief): members scan the door QR; officers check
 * people in manually; walk-ins must be existing Loop users. "Scan a member"
 * -- an officer scanning a member's personal pass -- was deferred and is now
 * built (the member pass below).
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

// ---------------------------------------------------------------------------
// Member check-in pass ("Scan a member", LOOP-363/366).
//
// The reverse of the door QR: the MEMBER shows a code and an officer scans it
// from Live Check-in. The pass is `loop-pass:{userId}.{expSeconds}.{mac}`,
// where mac is an HMAC the Worker computes with JWT_SECRET (see
// server/src/lib/checkinToken.ts) -- the client only ever displays the string
// it was handed, so nothing secret lives in the app and a pass cannot be
// minted for someone else.
//
// Deliberately NOT a longhornloop:// link: a member's pass is meaningless to
// anyone but an officer's scanner, so the OS camera opening the app on it
// would only lead to a dead end. The custom prefix lets each scanner reject
// the other's code with a useful hint instead of a generic failure.
//
// Not bound to an event: one pass works at whichever event the officer is
// running, and the officer's route checks the team and the window. A short
// lifetime (below) is what stops a screenshot being reused later.

export const MEMBER_PASS_PREFIX = 'loop-pass:';

/** How long a minted pass is accepted. The pass screen refreshes before this. */
export const MEMBER_PASS_TTL_MS = 2 * 60_000;

export function buildMemberPass(userId: number, expSeconds: number, mac: string): string {
  return `${MEMBER_PASS_PREFIX}${userId}.${expSeconds}.${mac}`;
}

/** null for anything that is not a well-formed pass. Says nothing about validity. */
export function parseMemberPass(
  value: string,
): { userId: number; expSeconds: number; mac: string } | null {
  if (!value.startsWith(MEMBER_PASS_PREFIX)) return null;
  const match = /^(\d{1,15})\.(\d{1,15})\.([A-Za-z0-9_-]{10,64})$/.exec(
    value.slice(MEMBER_PASS_PREFIX.length).trim(),
  );
  if (!match) return null;
  const userId = Number(match[1]);
  const expSeconds = Number(match[2]);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(expSeconds)) {
    return null;
  }
  return { userId, expSeconds, mac: match[3] };
}
