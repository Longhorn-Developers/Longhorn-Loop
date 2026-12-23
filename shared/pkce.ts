// PKCE (RFC 7636) and the UT sign-in redirect, as pure functions (LOOP-401).
//
// WHY THIS LIVES IN shared/. The app's half of UT sign-in (app/lib/utSignIn.ts)
// and the Worker's half (server/src/lib/samlFlow.ts) must agree byte for byte
// on what a verifier and a challenge look like — a mismatch shows up only as
// INVALID_CODE after someone has already typed their password and approved a
// Duo push, which is the worst possible moment to find out. Keeping the
// encoding here lets vitest pin it against RFC 7636's own worked example.
//
// WHY THE HASH IS INJECTED. There is no SHA-256 or CSPRNG that runs in both
// React Native and a Worker without a dependency: the app uses expo-crypto, the
// Worker and the tests use WebCrypto / node:crypto. So this module does the
// encoding and validation, and callers hand it bytes and a digest function.
// It must stay free of React and platform imports (see CLAUDE.md).

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Unpadded base64url, RFC 4648 §5. Hand-rolled because `btoa` is absent on
 * older Hermes builds and `Buffer` is absent everywhere but Node.
 */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64_ALPHABET[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64_ALPHABET[n & 63];
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Random bytes the verifier is made from. 32 bytes → 43 base64url characters,
 * the RFC's minimum length and its recommended entropy (256 bits).
 */
export const PKCE_VERIFIER_BYTES = 32;

/** Same rule the Worker enforces in samlFlow.isValidVerifier (RFC 7636 §4.1). */
export function isValidPkceVerifier(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9\-._~]{43,128}$/.test(v);
}

/** Same rule the Worker enforces in samlFlow.isValidChallenge: S256 is always 43 chars. */
export function isValidPkceChallenge(c: unknown): c is string {
  return typeof c === 'string' && /^[A-Za-z0-9_-]{43}$/.test(c);
}

/** A verifier from CSPRNG bytes. Throws on too few bytes rather than minting a weak one. */
export function pkceVerifierFromBytes(bytes: Uint8Array): string {
  const verifier = toBase64Url(bytes);
  if (!isValidPkceVerifier(verifier)) {
    throw new Error(`PKCE verifier needs at least ${PKCE_VERIFIER_BYTES} random bytes`);
  }
  return verifier;
}

/** SHA-256 over raw bytes, supplied by the platform (expo-crypto, WebCrypto, node:crypto). */
export type Sha256 = (data: Uint8Array) => Promise<Uint8Array>;

/** ASCII bytes of a verifier. Its alphabet is ASCII-only, so no TextEncoder is needed. */
function asciiBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** S256 challenge: BASE64URL(SHA256(ASCII(verifier))), RFC 7636 §4.2. */
export async function pkceS256Challenge(verifier: string, sha256: Sha256): Promise<string> {
  return toBase64Url(await sha256(asciiBytes(verifier)));
}

// ---------------------------------------------------------------------------
// The redirect back from /saml/acs
// ---------------------------------------------------------------------------

/**
 * Where /saml/acs sends a native sign-in's result. Must be listed, exactly, in
 * SAML_RETURN_URLS (server/wrangler.auth.toml) or /saml/login refuses to start.
 * `longhornloop` is app.json's scheme. Here rather than in app/lib/utSignIn.ts
 * so app/+native-intent.tsx can read it without loading expo-crypto and React
 * at launch.
 */
export const UT_SIGN_IN_RETURN_URL = 'longhornloop://auth/ut';

/**
 * `?error=` codes that mean "UT did not let this person through", shown as the
 * Duo Failed screen whose answer is Try Again. The Worker can send many codes
 * (saml.worker.ts `fail()`: MISSING_RESPONSE, SERVER_ERROR, NO_UT_EMAIL, and
 * every SamlError in samlResponse.ts); the rest are our bugs or UT config
 * problems, where telling someone to re-check Duo Mobile would be a lie.
 *
 *   IDP_STATUS    UT's own Status was not Success: Duo push denied or timed
 *                 out, or they backed out of UT's page after it posted back.
 *   AUTHN_CONTEXT UT signed them in without the MFA profile we require, i.e.
 *                 Duo did not complete (only if SAML_REQUIRED_AUTHN_CONTEXT is set).
 *   EXPIRED       The assertion aged out before it reached us, i.e. they sat
 *                 on UT's page too long.
 */
export const UT_SIGN_IN_DUO_FAILED_CODES: ReadonlySet<string> = new Set([
  'IDP_STATUS',
  'AUTHN_CONTEXT',
  'EXPIRED',
]);

/** What a refusal from the auth Worker means to the person signing in. */
export type UtRefusal =
  'DUO_FAILED' | 'NO_UT_EMAIL' | 'ACCOUNT_CONFLICT' | 'UT_SSO_UNAVAILABLE' | 'FAILED';

/**
 * Sort a Worker error code (from the redirect or from /saml/token) into the
 * few outcomes worth different words. Unknown codes are FAILED, so a code added
 * on the server later still gets a sane message in builds already installed.
 */
export function classifyUtError(code: string | undefined): UtRefusal {
  if (code === undefined) return 'FAILED';
  if (UT_SIGN_IN_DUO_FAILED_CODES.has(code)) return 'DUO_FAILED';
  if (code === 'NO_UT_EMAIL') return 'NO_UT_EMAIL';
  // This UT email's Loop account is tied to a different EID (LOOP-408).
  // "Try again" would be a lie: only we can untangle it.
  if (code === 'ACCOUNT_CONFLICT') return 'ACCOUNT_CONFLICT';
  // Switched off on the server (SAML_SIGN_IN_ENABLED) or not configured.
  if (code === 'SIGN_IN_PAUSED' || code === 'NOT_CONFIGURED') return 'UT_SSO_UNAVAILABLE';
  return 'FAILED';
}

export type UtRedirect =
  | { kind: 'code'; code: string }
  | { kind: 'error'; error: string }
  /** Not a sign-in redirect at all, or one carrying neither param. */
  | { kind: 'invalid' };

/**
 * Read `code` / `error` off the return URL (`longhornloop://auth/ut?code=…`).
 *
 * Parsed by hand: React Native's URL polyfill does not implement searchParams
 * for custom schemes on every platform, and this is the one place a wrong
 * parse turns into "sign-in failed" with no clue why.
 */
export function parseUtRedirect(url: string): UtRedirect {
  const q = url.indexOf('?');
  if (q < 0) return { kind: 'invalid' };
  const query = url.slice(q + 1).split('#')[0];
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = eq < 0 ? pair : pair.slice(0, eq);
    const raw = eq < 0 ? '' : pair.slice(eq + 1);
    try {
      params[decodeURIComponent(key)] = decodeURIComponent(raw.replace(/\+/g, ' '));
    } catch {
      // A malformed escape is not something UT or our Worker ever sends.
      return { kind: 'invalid' };
    }
  }
  // An error wins over a code: the Worker never sends both, so seeing both
  // means something rewrote the URL, and refusing is the safe answer.
  if (params.error) return { kind: 'error', error: params.error };
  if (params.code) return { kind: 'code', code: params.code };
  return { kind: 'invalid' };
}
