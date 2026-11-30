/**
 * Org socials, public contact email and officer titles (LOOP-337): limits and
 * validation shared by the console editor and the Worker.
 *
 * Social URLs reuse shared/socialPlatforms.ts (validateSocialUrl) unchanged:
 * an org's Instagram is checked exactly like a person's.
 *
 * Dependency-free so both app/ and server/ can import it.
 */

/** More than a person's 3: orgs commonly run Instagram, Discord, Linktree and LinkedIn. */
export const MAX_ORG_SOCIALS = 5;
/** "President", "VP of Outreach", "Events Co-Chair". */
export const MAX_OFFICER_TITLE = 40;
export const MAX_CONTACT_EMAIL = 254;

// Deliberately loose: one @, something on both sides, a dot in the domain, no
// spaces. Deliverability is the org's problem; this only stops typos that
// can't be an address at all.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type FieldResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Null clears it. Lowercased and trimmed. */
export function validateContactEmail(raw: unknown): FieldResult<string | null> {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: 'Must be an email address or null' };
  const email = raw.trim().toLowerCase();
  if (!email) return { ok: true, value: null };
  if (email.length > MAX_CONTACT_EMAIL || !EMAIL_SHAPE.test(email)) {
    return { ok: false, error: 'Enter a valid email address' };
  }
  return { ok: true, value: email };
}

/** Null or blank clears it. Inner whitespace collapsed. */
export function validateOfficerTitle(raw: unknown): FieldResult<string | null> {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: 'Must be text or null' };
  const title = raw.replace(/\s+/g, ' ').trim();
  if (!title) return { ok: true, value: null };
  if (title.length > MAX_OFFICER_TITLE) {
    return { ok: false, error: `Keep it under ${MAX_OFFICER_TITLE} characters` };
  }
  return { ok: true, value: title };
}
