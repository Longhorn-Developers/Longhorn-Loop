/**
 * Verification code resend cooldown (LOOP-302).
 *
 * Lives in shared/ because both sides need the same number. The server
 * enforces it per EMAIL in /auth/send-code and /auth/resend-code. The client
 * needs it after a SUCCESSFUL send, the one case with no 429 to read
 * `retryAfterMs` from: Register and Login send the code themselves and then
 * push the verification screen, and that screen has to know the cooldown is
 * already running or it shows an enabled Resend the server will refuse.
 *
 * Every 429 path still uses the server's `retryAfterMs`, never this constant,
 * because the server knows when the code was really sent (another device, an
 * earlier visit) and the client does not.
 *
 * Was 60s, then 30, now 10: a minute of dead time with nothing on screen
 * explaining it is what made testers tap Resend, hit the cooldown again, and
 * conclude the app was broken. At 10 the wait is barely noticeable.
 *
 * At 10s this is a double-tap guard, not an email-abuse control. The hourly
 * limits per address and per network are in server/src/lib/codeSendLimits.ts;
 * tighten those rather than raising this — a longer wait is exactly what
 * LOOP-302 was about.
 */
export const RESEND_COOLDOWN_MS = 10 * 1000;

/** Shown for TOO_MANY_CODES: the hourly limit for this network, not this person. */
export const TOO_MANY_CODES_MESSAGE =
  'Too many codes were requested from this network. Please try again in a little while.';
