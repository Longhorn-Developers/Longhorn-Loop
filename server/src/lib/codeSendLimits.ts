// Hourly limits on sign-in code emails.
//
// The cooldown in auth.worker.ts (shared/verificationCode.ts) only stops
// double taps: at 10 seconds one address can still be sent six codes a minute,
// and nothing at all counted requests across addresses. Sign-up sends to any
// UT-shaped address without an account, so a short script could fill a
// student's inbox, or walk through made-up addresses until the email plan ran
// out and nobody could sign in.
//
// Two limits, both over a rolling hour:
//   - per ADDRESS: enough for a real person whose codes keep landing in spam.
//   - per IP: deliberately loose. Students on campus Wi-Fi can share one
//     address, and a full room signing up at a tabling event is the day this
//     must not get in the way.
//
// There is no app-wide limit on purpose: it would let one person lock everyone
// else out by using it up.

export const CODE_SEND_WINDOW_MS = 60 * 60 * 1000;
export const MAX_CODES_PER_EMAIL = 8;
export const MAX_CODES_PER_IP = 100;

export type CodeSendDecision =
  | {
      allowed: true;
      /** Undo the count, when the email never went out. */ release: () => Promise<void>;
    }
  | { allowed: false; limit: 'email' | 'ip'; retryAfterMs: number };

/** HMAC of the value, so the table never holds an email or IP in the clear. */
async function hashKey(value: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`code-send:${value}`));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Count one send against the address and the IP, or refuse it.
 *
 * The row is written BEFORE counting. Counting first would let a burst of
 * parallel requests all read the same "still under" number and all go through.
 * A refused request takes its rows back out, so retrying never extends the
 * wait.
 *
 * Fails OPEN: if the table can't be read (say, the Worker was deployed before
 * migration 0051), the code is sent as before. Losing the limit for a while is
 * much better than nobody being able to sign in.
 */
export async function claimCodeSend(
  db: D1Database,
  secret: string,
  email: string,
  ip: string | null | undefined,
  now: number = Date.now(),
): Promise<CodeSendDecision> {
  const ids: number[] = [];
  const release = async () => {
    try {
      for (const id of ids) {
        await db.prepare('DELETE FROM auth_code_sends WHERE id = ?').bind(id).run();
      }
    } catch (error) {
      console.error('[auth] could not release a code send', error);
    }
  };

  try {
    const since = now - CODE_SEND_WINDOW_MS;
    await db.prepare('DELETE FROM auth_code_sends WHERE sent_at <= ?').bind(since).run();

    const limits: { limit: 'email' | 'ip'; value: string; max: number }[] = [
      { limit: 'email', value: `email:${email}`, max: MAX_CODES_PER_EMAIL },
    ];
    // Absent outside Cloudflare (local dev, tests).
    if (ip) limits.push({ limit: 'ip', value: `ip:${ip}`, max: MAX_CODES_PER_IP });

    for (const { limit, value, max } of limits) {
      const key = await hashKey(value, secret);
      const inserted = await db
        .prepare('INSERT INTO auth_code_sends (key, sent_at) VALUES (?, ?)')
        .bind(key, now)
        .run();
      ids.push(Number(inserted.meta.last_row_id));

      const row = await db
        .prepare(
          `SELECT COUNT(*) AS sends, MIN(sent_at) AS oldest
             FROM auth_code_sends WHERE key = ? AND sent_at > ?`,
        )
        .bind(key, since)
        .first<{ sends: number; oldest: number }>();

      if (row && row.sends > max) {
        await release();
        return {
          allowed: false,
          limit,
          retryAfterMs: Math.max(1000, row.oldest + CODE_SEND_WINDOW_MS - now),
        };
      }
    }
  } catch (error) {
    console.error('[auth] code send limit unavailable, sending anyway', error);
  }

  return { allowed: true, release };
}
