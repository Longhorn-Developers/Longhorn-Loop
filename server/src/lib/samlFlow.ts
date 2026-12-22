/**
 * The parts of UT sign-in around the SAML Response itself: starting it
 * (a signed AuthnRequest), remembering which request we sent (a signed state
 * cookie), and handing the result back to the app (a one-time code).
 *
 * THE FLOW
 *
 *   app ──GET /saml/login?code_challenge&return──▶ loop-auth
 *       sets state cookie {requestId, challenge, return}, 302 ──▶ UT login + Duo
 *   UT ──POST SAMLResponse──▶ /saml/acs
 *       verifies (samlResponse.ts) against the cookie's requestId,
 *       302 ──▶ return?code=<handoff>
 *   app ──POST /saml/token {code, code_verifier}──▶ { token, user }
 *
 * WHY A HANDOFF CODE, NOT THE TOKEN IN THE URL. The return URL is a custom
 * scheme (longhornloop://). On Android any app can register the same scheme,
 * and URLs end up in logs. So the redirect carries a short-lived code that is
 * useless without the PKCE verifier only the app that started sign-in holds —
 * the same reason OAuth uses PKCE for mobile apps.
 *
 * WHY A COOKIE, NOT RelayState. SAML caps RelayState at 80 bytes, too small
 * for a signed state. The cookie is SameSite=None because UT's POST to the ACS
 * is cross-site; it is HttpOnly, Path=/saml and lives 10 minutes.
 *
 * NO DATABASE. State, code and token are all self-contained and signed or
 * encrypted with keys derived from JWT_SECRET, so loop-auth needs no D1
 * binding or migration. The cost: a handoff code can be redeemed more than
 * once within its 2 minutes — harmless, since each redemption needs the
 * verifier and yields the same user's token.
 */

import { fromBase64Url, toBase64, toBase64Url, toHex, fromBase64 } from './bytes';

const enc = new TextEncoder();

export const b64url = toBase64Url;
const fromB64url = fromBase64Url;

function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function subKey(secret: string, label: string, usage: 'hmac' | 'aes'): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, [
    'deriveKey',
  ]);
  const params = {
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(0),
    info: enc.encode(`longhorn-loop/saml/${label}`),
  };
  return usage === 'hmac'
    ? crypto.subtle.deriveKey(params, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, [
        'sign',
        'verify',
      ])
    : crypto.subtle.deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
}

// ---------------------------------------------------------------------------
// PKCE (S256 only)
// ---------------------------------------------------------------------------

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
}

/** RFC 7636: 43-128 chars of [A-Za-z0-9-._~]. */
export function isValidVerifier(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9\-._~]{43,128}$/.test(v);
}

export function isValidChallenge(c: unknown): c is string {
  return typeof c === 'string' && /^[A-Za-z0-9_-]{43}$/.test(c);
}

// ---------------------------------------------------------------------------
// State cookie
// ---------------------------------------------------------------------------

export const STATE_COOKIE = 'loop_saml_state';
export const STATE_TTL_MS = 10 * 60 * 1000;

export type SamlState = {
  rid: string;
  ch: string;
  ret: string;
  exp: number;
  /** Hash of the ISO test key this sign-in started with, if any (saml.worker.ts signInPaused). */
  tk?: string;
};

export async function sealState(state: SamlState, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(state)));
  const key = await subKey(secret, 'state', 'hmac');
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return `${body}.${b64url(mac)}`;
}

export async function openState(
  value: string | undefined,
  secret: string,
  now = Date.now(),
): Promise<SamlState | null> {
  if (!value) return null;
  const [body, mac] = value.split('.');
  if (!body || !mac) return null;
  const key = await subKey(secret, 'state', 'hmac');
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', key, fromB64url(mac), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(fromB64url(body))) as SamlState;
    return typeof s.exp === 'number' && s.exp > now ? s : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Handoff code
// ---------------------------------------------------------------------------

export const HANDOFF_TTL_MS = 2 * 60 * 1000;

export type Handoff = {
  token: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  ch: string;
  exp: number;
  /** Carried over from SamlState.tk. */
  tk?: string;
};

export async function sealHandoff(h: Handoff, secret: string): Promise<string> {
  const key = await subKey(secret, 'handoff', 'aes');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(JSON.stringify(h)),
  );
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return b64url(out);
}

export async function openHandoff(
  code: string,
  secret: string,
  now = Date.now(),
): Promise<Handoff | null> {
  try {
    const raw = fromB64url(code);
    const key = await subKey(secret, 'handoff', 'aes');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.slice(0, 12) },
      key,
      raw.slice(12),
    );
    const h = JSON.parse(new TextDecoder().decode(plain)) as Handoff;
    return h.exp > now ? h : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// AuthnRequest (HTTP-Redirect binding, signed)
// ---------------------------------------------------------------------------

function xmlAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

async function deflateRaw(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const SIG_ALG_RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';

/**
 * Build the URL that sends the user to UT's login. The request is signed in
 * the redirect binding's way: the signature covers the exact query string
 * `SAMLRequest=…&SigAlg=…`, not the XML (our metadata promises signed
 * requests, so an unsigned one may be refused).
 */
export async function buildLoginRedirect(opts: {
  idpSsoUrl: string;
  spEntityId: string;
  acsUrl: string;
  spKeyPem: string;
  requestedAuthnContext?: string;
  now?: number;
}): Promise<{ url: string; requestId: string }> {
  // Must start with a letter or underscore (xs:ID).
  const requestId = `_${randomHex(20)}`;
  const instant = new Date(opts.now ?? Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const ctx = opts.requestedAuthnContext
    ? `<samlp:RequestedAuthnContext Comparison="exact"><saml:AuthnContextClassRef>${xmlAttr(opts.requestedAuthnContext)}</saml:AuthnContextClassRef></samlp:RequestedAuthnContext>`
    : '';
  const xml =
    `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"` +
    ` ID="${requestId}" Version="2.0" IssueInstant="${instant}" Destination="${xmlAttr(opts.idpSsoUrl)}"` +
    ` AssertionConsumerServiceURL="${xmlAttr(opts.acsUrl)}" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">` +
    `<saml:Issuer>${xmlAttr(opts.spEntityId)}</saml:Issuer>` +
    `<samlp:NameIDPolicy Format="urn:oasis:names:tc:SAML:2.0:nameid-format:transient" AllowCreate="true"/>` +
    ctx +
    `</samlp:AuthnRequest>`;

  const samlRequest = toBase64(await deflateRaw(enc.encode(xml)));
  const signed =
    `SAMLRequest=${encodeURIComponent(samlRequest)}` +
    `&SigAlg=${encodeURIComponent(SIG_ALG_RSA_SHA256)}`;

  const key = await crypto.subtle.importKey(
    'pkcs8',
    fromBase64(opts.spKeyPem.replace(/-----(BEGIN|END)[^-]+-----/g, '').replace(/\\n/g, '')),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(signed));
  const signature = toBase64(sig);

  const sep = opts.idpSsoUrl.includes('?') ? '&' : '?';
  return {
    url: `${opts.idpSsoUrl}${sep}${signed}&Signature=${encodeURIComponent(signature)}`,
    requestId,
  };
}
