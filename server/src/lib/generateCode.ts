/**
 * The one place emailed codes are made: sign-in, account deletion and org
 * claims (LOOP-254).
 *
 * WHY NOT Math.random(), which all three used to call. It is not a secure
 * generator: its internal state can be worked out from a run of its outputs.
 * Someone could request codes to their own address, recover the state, and
 * predict the code the same isolate then sent to somebody else. That is taking
 * over, or deleting, another student's account without seeing their email.
 *
 * Codes are STRINGS and may start with 0 ("042317"). Never turn one into a
 * number: it would lose the zero and stop matching its hash.
 */
export function generateCode(digits: number): string {
  const max = 10 ** digits;
  // 2^32 is not a multiple of 10^digits, so a plain `% max` would make low
  // codes very slightly likelier. Redraw the few values past the last multiple.
  const limit = Math.floor(2 ** 32 / max) * max;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return String(buf[0] % max).padStart(digits, '0');
}
