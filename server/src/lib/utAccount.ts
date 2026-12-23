/**
 * Which account a UT sign-in lands on (LOOP-408).
 *
 * Every session token carries an email, and getAuthUser resolves the account
 * by that email. Email is not a stable identity, though: a student can change
 * their preferred UT address, and utexas.edu vs my.utexas.edu are both live.
 * UT's eduPersonPrincipalName (EPPN, `eid@utexas.edu`) does not change, so
 * loop-auth records it on the account and looks it up FIRST, then mints the
 * token for whatever email that account has now.
 *
 *   1. EPPN matches a row  → that account. If UT's email changed, move the row
 *      to it, unless another row already owns the new address; then keep the
 *      old email (the EPPN account still wins) and log it for a human.
 *   2. Email matches a row → link it: store the EPPN. If the row already holds
 *      a DIFFERENT EPPN, the address now belongs to someone else per UT; refuse
 *      rather than hand one student another student's account.
 *   3. Nothing matches     → a new student. No row is created here: onboarding
 *      creates it (users.worker POST /users/me/profile), exactly as for an
 *      emailed-code sign-in, so both paths get the same defaults. The EPPN is
 *      linked by rule 2 on their next UT sign-in.
 *
 * No EPPN in the assertion (UT agreed to release it, but be defensive) falls
 * back to email-only, which is what every sign-in did before this.
 */

export type UtAccountResult =
  | { ok: true; email: string; linked: 'eppn' | 'email' | 'new' | 'none' }
  | { ok: false; error: 'ACCOUNT_CONFLICT' };

type Row = { id: number; email: string; ut_eppn: string | null };

/** EPPNs are case-insensitive scoped names; store one spelling. */
export function normalizeEppn(eppn: string | null | undefined): string | null {
  const v = eppn?.trim().toLowerCase();
  return v ? v : null;
}

export async function resolveUtAccount(
  db: D1Database,
  rawEppn: string | null | undefined,
  email: string,
): Promise<UtAccountResult> {
  const eppn = normalizeEppn(rawEppn);
  if (!eppn) return { ok: true, email, linked: 'none' };

  const byEppn = await db
    .prepare('SELECT id, email, ut_eppn FROM users WHERE ut_eppn = ?')
    .bind(eppn)
    .first<Row>();

  if (byEppn) {
    if (byEppn.email === email) return { ok: true, email, linked: 'eppn' };
    const owner = await db
      .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
      .bind(email, byEppn.id)
      .first<{ id: number }>();
    if (owner) {
      console.warn(
        `[saml] email change for user ${byEppn.id} collides with user ${owner.id}; kept old email`,
      );
      return { ok: true, email: byEppn.email, linked: 'eppn' };
    }
    await db.prepare('UPDATE users SET email = ? WHERE id = ?').bind(email, byEppn.id).run();
    return { ok: true, email, linked: 'eppn' };
  }

  const byEmail = await db
    .prepare('SELECT id, email, ut_eppn FROM users WHERE email = ?')
    .bind(email)
    .first<Row>();

  if (!byEmail) return { ok: true, email, linked: 'new' };
  if (byEmail.ut_eppn && byEmail.ut_eppn !== eppn) {
    console.warn(`[saml] user ${byEmail.id} is linked to another EPPN; refusing`);
    return { ok: false, error: 'ACCOUNT_CONFLICT' };
  }
  // `ut_eppn IS NULL` guards a race with a concurrent sign-in that linked it.
  await db
    .prepare('UPDATE users SET ut_eppn = ? WHERE id = ? AND ut_eppn IS NULL')
    .bind(eppn, byEmail.id)
    .run();
  return { ok: true, email, linked: 'email' };
}
