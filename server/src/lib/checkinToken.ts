// Rotating door-QR tokens and the check-in window (LOOP-363).
//
// THE TOKEN. HMAC-SHA256 with JWT_SECRET over `checkin:{eventId}.{slot}`,
// where slot = floor(now / 60 s). The officer's screen fetches a fresh one
// every minute (GET /events/:id/checkin-qr) and the Worker accepts the current
// slot and the one before it, so a scan that straddles the rotation still
// works while a screenshot of the door code stops working within two minutes.
// That is what "a replayed token from a past window is refused" means.
//
// Why HMAC and not a stored random code: nothing to write per rotation, no
// table to clean up, and the Worker can verify a scan with no read at all.
//
// Why JWT_SECRET: it is the one secret every environment already has. The
// `checkin:` prefix keeps the two uses apart -- a JWT's signing input is
// `base64url(header).base64url(payload)`, which can never start with
// "checkin:", so a check-in token can't double as a JWT signature or vice
// versa.
//
// The MAC is truncated to 128 bits (22 base64url characters). Still far
// beyond guessing within a two-minute validity, and short enough to keep the
// QR at a low density that scans from across a room.
//
// Web Crypto only (crypto.subtle), like lib/utils.ts, so it runs unchanged in
// the Worker and in Node's test runner.

import {
  buildMemberPass,
  CHECKIN_CLOSES_AFTER_END_MS,
  CHECKIN_OPENS_BEFORE_START_MS,
  CHECKIN_TOKEN_ROTATION_MS,
  MEMBER_PASS_TTL_MS,
  parseMemberPass,
} from '../../../shared/checkin';

const TOKEN_BYTES = 16;

export function checkinSlot(nowMs: number): number {
  return Math.floor(nowMs / CHECKIN_TOKEN_ROTATION_MS);
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Truncated HMAC-SHA256 of `message`, base64url. Shared by both token kinds. */
async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return base64Url(new Uint8Array(mac).slice(0, TOKEN_BYTES));
}

export async function signCheckinToken(
  secret: string,
  eventId: number,
  slot: number,
): Promise<string> {
  return hmac(secret, `checkin:${eventId}.${slot}`);
}

/** Length-independent of where the strings first differ. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when `token` is this event's code for the current or previous slot. */
export async function verifyCheckinToken(
  secret: string,
  eventId: number,
  token: string,
  nowMs: number,
): Promise<boolean> {
  const slot = checkinSlot(nowMs);
  // Both computed and compared, not short-circuited, so the response time
  // doesn't say which slot matched.
  const [current, previous] = await Promise.all([
    signCheckinToken(secret, eventId, slot),
    signCheckinToken(secret, eventId, slot - 1),
  ]);
  const a = timingSafeEqual(token, current);
  const b = timingSafeEqual(token, previous);
  return a || b;
}

export interface CheckinWindow {
  opens_at: string | null;
  closes_at: string | null;
  /** Inside the window AND not paused: a door scan is accepted right now. */
  is_open: boolean;
  /** An officer paused door scans (LOOP-363, migration 0040). */
  paused: boolean;
  paused_at: string | null;
}

/**
 * The event's check-in window. Explicit columns win; otherwise 30 minutes
 * before the start to 60 minutes after the end (the start, when there is no
 * end). An event with no usable start -- an undated draft -- has no window
 * and is never open.
 *
 * PAUSE (LOOP-363 Live Check-in "Pause"): checkin_paused_at set means the
 * window keeps its times but is_open reads false, so the door code stops
 * admitting scans until resumed. "End check-in" is not a third state -- it
 * sets checkin_closes_at to now, which is exactly "the window closed", so
 * nothing downstream (the scan route, the overlay, insights) needs to learn
 * a new concept. Pause only blocks DOOR scans; officers' manual check-ins
 * never looked at the window and still don't.
 */
export function checkinWindow(
  event: {
    start_datetime: string | null;
    end_datetime: string | null;
    checkin_opens_at: string | null;
    checkin_closes_at: string | null;
    checkin_paused_at?: string | null;
  },
  nowMs: number,
): CheckinWindow {
  const pausedAt = event.checkin_paused_at || null;
  const start = event.start_datetime ? Date.parse(event.start_datetime) : NaN;
  const end = event.end_datetime ? Date.parse(event.end_datetime) : NaN;
  const explicitOpen = event.checkin_opens_at ? Date.parse(event.checkin_opens_at) : NaN;
  const explicitClose = event.checkin_closes_at ? Date.parse(event.checkin_closes_at) : NaN;

  const opens = Number.isFinite(explicitOpen)
    ? explicitOpen
    : Number.isFinite(start)
      ? start - CHECKIN_OPENS_BEFORE_START_MS
      : NaN;
  const baseEnd = Number.isFinite(end) ? end : start;
  const closes = Number.isFinite(explicitClose)
    ? explicitClose
    : Number.isFinite(baseEnd)
      ? baseEnd + CHECKIN_CLOSES_AFTER_END_MS
      : NaN;

  if (!Number.isFinite(opens) || !Number.isFinite(closes)) {
    return { opens_at: null, closes_at: null, is_open: false, paused: false, paused_at: null };
  }
  return {
    opens_at: new Date(opens).toISOString(),
    closes_at: new Date(closes).toISOString(),
    // Close is EXCLUSIVE so "End check-in" (closes_at = now) is closed the
    // same millisecond it is written, rather than open for one more tick.
    is_open: pausedAt === null && nowMs >= opens && nowMs < closes,
    paused: pausedAt !== null,
    paused_at: pausedAt,
  };
}

// ---------------------------------------------------------------------------
// Member check-in pass ("Scan a member"). Format and rationale in
// shared/checkin.ts; this is the half that holds the secret.
//
// Signed input is `member-pass:{userId}.{expSeconds}` -- its own prefix, for
// the same reason as `checkin:` above: a door token, a JWT signature and a
// member pass can never be swapped for one another, even though all three
// are keyed by JWT_SECRET. The expiry is INSIDE the MAC, so editing the
// visible exp to stretch a screenshot's life breaks the signature.

export async function signMemberPass(
  secret: string,
  userId: number,
  nowMs: number,
): Promise<{ pass: string; expiresAtMs: number }> {
  const expSeconds = Math.floor((nowMs + MEMBER_PASS_TTL_MS) / 1000);
  const mac = await hmac(secret, `member-pass:${userId}.${expSeconds}`);
  return { pass: buildMemberPass(userId, expSeconds, mac), expiresAtMs: expSeconds * 1000 };
}

export type MemberPassResult =
  { ok: true; userId: number } | { ok: false; error: 'INVALID_PASS' | 'PASS_EXPIRED' };

/**
 * Who a scanned pass belongs to, if it is genuine and unexpired. The MAC is
 * checked BEFORE the expiry so an attacker can't learn anything about a
 * forged pass from which error comes back -- a forgery is always
 * INVALID_PASS, and only a real pass can be told it has expired.
 */
export async function verifyMemberPass(
  secret: string,
  value: string,
  nowMs: number,
): Promise<MemberPassResult> {
  const parsed = parseMemberPass(value);
  if (!parsed) return { ok: false, error: 'INVALID_PASS' };
  const expected = await hmac(secret, `member-pass:${parsed.userId}.${parsed.expSeconds}`);
  if (!timingSafeEqual(parsed.mac, expected)) return { ok: false, error: 'INVALID_PASS' };
  if (nowMs >= parsed.expSeconds * 1000) return { ok: false, error: 'PASS_EXPIRED' };
  return { ok: true, userId: parsed.userId };
}
