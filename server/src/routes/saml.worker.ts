/**
 * UT Austin sign-in (UT EID + Duo) over SAML. Mounted at /saml by the
 * separate `loop-auth` Worker (src/authWorker.ts, wrangler.auth.toml), NOT by
 * the main `loop-db` Worker. That split was deliberate: UT needed a live
 * metadata URL while loop-db's checkout was ahead of production (unapplied
 * migrations, unreleased features), and a tiny Worker that only does SAML
 * deploys on its own schedule and can't take the app down. The entity ID
 * names the SP, not a Worker, so this can move into loop-db later without UT
 * re-registering anything.
 *
 *   GET  /saml/metadata  what UT registers us from (lib/samlMetadata.ts)
 *   GET  /saml/login     start: signed AuthnRequest → UT's login page
 *   POST /saml/acs       UT posts the signed result here
 *   POST /saml/token     the app swaps its one-time code for a session token
 *
 * login / acs / token are PAUSED unless SAML_SIGN_IN_ENABLED = "true" — off
 * until UT ISO approves (LOOP-390); see signInPaused(). ISO's own test build is
 * let through while paused, if SAML_TESTER_KEY is set.
 *
 * The flow, and why it hands the app a code instead of a token, is in
 * lib/samlFlow.ts; what makes a Response trustworthy is in
 * lib/samlResponse.ts. Sessions are the same JWT loop-db issues
 * (lib/sessionToken.ts), so loop-auth must share loop-db's JWT_SECRET.
 */

import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { isAllowedUTEmail, normalizeUTEmail } from '../../../shared/utEmail';
import { toBase64Url } from '../lib/bytes';
import { buildSpMetadata } from '../lib/samlMetadata';
import {
  STATE_COOKIE,
  STATE_TTL_MS,
  HANDOFF_TTL_MS,
  buildLoginRedirect,
  isValidChallenge,
  isValidVerifier,
  openHandoff,
  openState,
  pkceChallenge,
  sealHandoff,
  sealState,
} from '../lib/samlFlow';
import { SamlError, verifySamlResponse, type SamlConfig } from '../lib/samlResponse';
import { generateSessionToken } from '../lib/sessionToken';
import { resolveUtAccount } from '../lib/utAccount';

export type SamlEnv = {
  // [vars] in wrangler.auth.toml. ENTITY_ID must NEVER change once UT has it.
  SAML_SP_ENTITY_ID?: string;
  SAML_SP_BASE_URL?: string;
  // Public certificate, PEM. A secret only so it can be rotated without a commit.
  SAML_SP_CERT?: string;
  // Its private key: signs AuthnRequests, decrypts assertions.
  SAML_SP_KEY?: string;
  SAML_SP_CONTACT_EMAIL?: string;
  // UT's IdP, from https://enterprise.login.utexas.edu/idp/shibboleth.
  // The certificate is PINNED here; when UT rotates it, update this var.
  SAML_IDP_ENTITY_ID?: string;
  SAML_IDP_SSO_URL?: string;
  SAML_IDP_CERT?: string;
  // Comma-separated, exact-match allowlist of where a finished sign-in may be
  // sent. The first is the default. An open redirect here would hand a
  // handoff code to any URL an attacker chose.
  SAML_RETURN_URLS?: string;
  // Optional: require this AuthnContextClassRef (e.g. an MFA profile) if UT
  // says Duo must be asserted explicitly. Unset = accept what UT sends.
  SAML_REQUIRED_AUTHN_CONTEXT?: string;
  // Same value as loop-db's. Mints sessions and keys the state/handoff crypto.
  JWT_SECRET?: string;
  // Kill switch for signing people in. Anything but exactly "true" pauses
  // /saml/login, /saml/acs and /saml/token (see signInPaused below).
  SAML_SIGN_IN_ENABLED?: string;
  // Secret, normally unset. While paused, a sign-in that presents this key
  // (only UT ISO's test build carries it) is let through. Delete the secret to
  // shut that build out again, sign-ins in progress included.
  SAML_TESTER_KEY?: string;
  // loop-db's D1 (same database_id), for linking a UT sign-in to its account
  // by EPPN (lib/utAccount.ts). Optional so the crypto-only tests and a
  // half-configured deploy still work: without it sign-in is keyed by email
  // alone, as it was before LOOP-408.
  DB?: D1Database;
};

type C = Context<{ Bindings: SamlEnv }>;

export const samlRoutes = new Hono<{ Bindings: SamlEnv }>();

function acsUrl(env: SamlEnv): string {
  return `${(env.SAML_SP_BASE_URL ?? '').replace(/\/+$/, '')}/saml/acs`;
}

function returnUrls(env: SamlEnv): string[] {
  return (env.SAML_RETURN_URLS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Everything sign-in needs, or null (→ 503) if any of it is missing. */
function signInConfig(env: SamlEnv): (SamlConfig & { idpSsoUrl: string; secret: string }) | null {
  const {
    SAML_SP_ENTITY_ID,
    SAML_SP_BASE_URL,
    SAML_SP_KEY,
    SAML_IDP_ENTITY_ID,
    SAML_IDP_SSO_URL,
    SAML_IDP_CERT,
    JWT_SECRET,
  } = env;
  if (
    !SAML_SP_ENTITY_ID ||
    !SAML_SP_BASE_URL ||
    !SAML_SP_KEY ||
    !SAML_IDP_ENTITY_ID ||
    !SAML_IDP_SSO_URL ||
    !SAML_IDP_CERT ||
    !JWT_SECRET ||
    returnUrls(env).length === 0
  ) {
    return null;
  }
  return {
    spEntityId: SAML_SP_ENTITY_ID,
    acsUrl: acsUrl(env),
    idpEntityId: SAML_IDP_ENTITY_ID,
    idpSsoUrl: SAML_IDP_SSO_URL,
    idpCert: SAML_IDP_CERT.replace(/\\n/g, '\n'),
    spKeyPem: SAML_SP_KEY,
    requiredAuthnContext: env.SAML_REQUIRED_AUTHN_CONTEXT || undefined,
    secret: JWT_SECRET,
  };
}

/**
 * UT sign-in is PAUSED until UT ISO approves the integration (LOOP-390): ISO
 * said no real users until then, and beta testers are real UT students on
 * real UT identities. The app's own switch (UT_SIGN_IN_ENABLED in
 * app/lib/utSignIn.ts) hides the button in new builds, but builds already on
 * testers' phones still show "Log in with Duo" — this is what stops them.
 *
 * Opt-in, so a missing or misspelled var fails closed. Only the routes that
 * sign someone in are paused: /saml/metadata and /saml/sp stay up because
 * UT's review needs the metadata URL live. To turn sign-in on after approval,
 * set SAML_SIGN_IN_ENABLED = "true" in wrangler.auth.toml and redeploy
 * loop-auth (and flip the app's switch).
 *
 * THE ONE EXCEPTION is UT ISO's test build: ISO has to see Duo working to
 * approve it, and flipping the switch would let every installed beta build in
 * too. That build sends SAML_TESTER_KEY to /saml/login; its hash then travels in
 * the signed state and the encrypted handoff code, and all three routes check it
 * against the current secret. So deleting or rotating the secret takes effect at
 * once. Anyone who has ISO's APK can read the key out of it: it limits who can
 * start UT sign-in, it is not proof of who they are. UT + Duo still does that.
 */
async function signInPaused(env: SamlEnv, testerKeyHash?: string): Promise<boolean> {
  if (env.SAML_SIGN_IN_ENABLED === 'true') return false;
  const key = env.SAML_TESTER_KEY;
  // A short key is a mistake (a placeholder, a stray newline): stay closed.
  if (!key || key.length < MIN_TESTER_KEY_LENGTH || !testerKeyHash) return true;
  // Comparing hashes, so timing says nothing about the key itself.
  return testerKeyHash !== (await hashTesterKey(key));
}

const MIN_TESTER_KEY_LENGTH = 32;

async function hashTesterKey(key: string): Promise<string> {
  return toBase64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
}

const PAUSED_TITLE = 'UT sign-in is paused';
const PAUSED_BODY = 'Go back to Longhorn Loop and use “Email me a code” to log in.';

function withParams(base: string, params: Record<string, string>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

/** Plain page for the dead ends where there is nowhere safe to redirect. */
function page(c: C, status: 400 | 405 | 503, title: string, body: string) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return c.html(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `<title>${esc(title)}</title><body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem">` +
      `<h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(body)}</p></body>`,
    status,
  );
}

// ---------------------------------------------------------------------------
// GET /saml/metadata
// ---------------------------------------------------------------------------

samlRoutes.get('/metadata', (c) => {
  const { SAML_SP_ENTITY_ID, SAML_SP_BASE_URL, SAML_SP_CERT, SAML_SP_CONTACT_EMAIL } = c.env;

  // 503, not a half-filled document: UT's IdP caches metadata, and a copy
  // with no certificate would have to be chased out of their cache later.
  if (!SAML_SP_ENTITY_ID || !SAML_SP_BASE_URL || !SAML_SP_CERT) {
    return c.json({ error: 'SAML service provider is not configured' }, 503);
  }

  let xml: string;
  try {
    xml = buildSpMetadata({
      entityId: SAML_SP_ENTITY_ID,
      acsUrl: acsUrl(c.env),
      certificate: SAML_SP_CERT,
      technicalContactEmail: SAML_SP_CONTACT_EMAIL || undefined,
    });
  } catch (err) {
    // certificateBody() rejects a private key or a mangled paste. Log the
    // reason (never the value) and fail closed for the same cache reason.
    console.error('[saml] metadata not served:', (err as Error).message);
    return c.json({ error: 'SAML service provider is misconfigured' }, 503);
  }

  return c.body(xml, 200, {
    'Content-Type': 'application/samlmetadata+xml; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
  });
});

// The entity ID is a name, not a page, but people click it in tickets.
samlRoutes.get('/sp', (c) =>
  c.text(
    `This is the SAML entity ID of Longhorn Loop. It is an identifier, not a page.\nMetadata: ${(c.env.SAML_SP_BASE_URL ?? '').replace(/\/+$/, '')}/saml/metadata\n`,
  ),
);

// ---------------------------------------------------------------------------
// GET /saml/login?code_challenge=…&code_challenge_method=S256&return=…[&tester=…]
// ---------------------------------------------------------------------------

samlRoutes.get('/login', async (c) => {
  // Before anything else, so no AuthnRequest ever reaches UT while paused.
  const tester = c.req.query('tester');
  const tk = tester ? await hashTesterKey(tester) : undefined;
  if (await signInPaused(c.env, tk)) return page(c, 503, PAUSED_TITLE, PAUSED_BODY);
  const cfg = signInConfig(c.env);
  if (!cfg) return page(c, 503, 'UT sign-in is not available', 'Please try again later.');

  const challenge = c.req.query('code_challenge');
  const method = c.req.query('code_challenge_method') ?? 'S256';
  if (method !== 'S256' || !isValidChallenge(challenge)) {
    return page(c, 400, 'Sign-in link is invalid', 'Start UT sign-in again from the app.');
  }
  const allowed = returnUrls(c.env);
  const ret = c.req.query('return') ?? allowed[0];
  if (!allowed.includes(ret)) {
    return page(c, 400, 'Sign-in link is invalid', 'Start UT sign-in again from the app.');
  }

  const { url, requestId } = await buildLoginRedirect({
    idpSsoUrl: cfg.idpSsoUrl,
    spEntityId: cfg.spEntityId,
    acsUrl: cfg.acsUrl,
    spKeyPem: cfg.spKeyPem,
    requestedAuthnContext: cfg.requiredAuthnContext,
  });

  const state = await sealState(
    { rid: requestId, ch: challenge, ret, exp: Date.now() + STATE_TTL_MS, tk },
    cfg.secret,
  );
  setCookie(c, STATE_COOKIE, state, {
    path: '/saml',
    httpOnly: true,
    secure: true,
    // UT's POST back to /saml/acs is cross-site; Lax would drop the cookie.
    sameSite: 'None',
    maxAge: STATE_TTL_MS / 1000,
  });
  return c.redirect(url, 302);
});

// ---------------------------------------------------------------------------
// POST /saml/acs
// ---------------------------------------------------------------------------

samlRoutes.get('/acs', (c) =>
  page(
    c,
    405,
    'Nothing to see here',
    'This address receives the result of UT sign-in from UT’s login page. It is not meant to be opened directly.',
  ),
);

/**
 * One structured line per finished /saml/acs, so Workers Logs can count
 * sign-ins by outcome and a UT outage shows up as a spike (LOOP-405; the query
 * is in docs/ut-saml-sp.md). `outcome` is "ok" or one of our own error codes.
 * Never add anything about the person: no email, name or EID.
 */
function logAcsOutcome(outcome: string): void {
  console.log(JSON.stringify({ event: 'saml_acs', outcome }));
}

samlRoutes.post('/acs', async (c) => {
  const cfg = signInConfig(c.env);
  if (!cfg) return page(c, 503, 'UT sign-in is not available', 'Please try again later.');

  const state = await openState(getCookie(c, STATE_COOKIE), cfg.secret);
  deleteCookie(c, STATE_COOKIE, { path: '/saml', secure: true, sameSite: 'None' });
  if (!state) {
    // No (valid) state: sign-in took over 10 minutes, cookies were blocked,
    // or this POST wasn't started by us. No trusted return URL to use.
    logAcsOutcome('NO_STATE');
    return page(
      c,
      400,
      'Your sign-in session expired',
      'Go back to Longhorn Loop and tap “Sign in with UT” again.',
    );
  }

  const fail = (code: string) => {
    logAcsOutcome(code);
    return c.redirect(withParams(state.ret, { error: code }), 302);
  };

  // A sign-in started just before the pause flipped. The state is valid, so
  // send the app an error (older builds show their generic "couldn't sign you
  // in" banner) instead of stranding the person on a page inside UT's sheet.
  // Checked before the assertion is read: nothing about the person is
  // processed, and no session is minted.
  if (await signInPaused(c.env, state.tk)) return fail('SIGN_IN_PAUSED');

  const body = await c.req.parseBody();
  const samlResponse = body['SAMLResponse'];
  if (typeof samlResponse !== 'string' || !samlResponse) return fail('MISSING_RESPONSE');

  let identity;
  try {
    identity = await verifySamlResponse(samlResponse, cfg, state.rid);
  } catch (err) {
    if (err instanceof SamlError) {
      // The code goes to the app; the detail only to the logs.
      console.warn(`[saml] rejected response: ${err.code}: ${err.message}`);
      return fail(err.code);
    }
    console.error('[saml] unexpected error verifying response', err);
    return fail('SERVER_ERROR');
  }

  // Existing accounts are keyed by UT email, so the mail attribute is what
  // lands a UT sign-in on the same account as an emailed-code sign-in.
  if (!identity.mail || !isAllowedUTEmail(identity.mail)) {
    console.warn('[saml] no usable UT email in assertion');
    return fail('NO_UT_EMAIL');
  }
  let email = normalizeUTEmail(identity.mail);

  // Find the account by UT's stable EPPN first (LOOP-408); the token is minted
  // for whatever email that account has. A database hiccup falls back to the
  // email-only behaviour rather than failing a sign-in UT already approved.
  if (c.env.DB) {
    try {
      const account = await resolveUtAccount(c.env.DB, identity.eppn, email);
      if (!account.ok) return fail(account.error);
      email = account.email;
    } catch (err) {
      console.error('[saml] account lookup failed; using email only', err);
    }
  }

  const token = await generateSessionToken(email, cfg.secret);
  const code = await sealHandoff(
    {
      token,
      email,
      firstName: identity.givenName,
      lastName: identity.sn,
      ch: state.ch,
      exp: Date.now() + HANDOFF_TTL_MS,
      tk: state.tk,
    },
    cfg.secret,
  );
  logAcsOutcome('ok');
  return c.redirect(withParams(state.ret, { code }), 302);
});

// ---------------------------------------------------------------------------
// POST /saml/token  { code, code_verifier }
// ---------------------------------------------------------------------------

// The web build calls this with fetch() from another origin.
samlRoutes.use('/token', cors({ origin: '*', allowMethods: ['POST', 'OPTIONS'] }));

samlRoutes.post('/token', async (c) => {
  // With no test key set, a pause refuses everything before reading the body.
  if (!c.env.SAML_TESTER_KEY && (await signInPaused(c.env))) {
    return c.json({ error: 'SIGN_IN_PAUSED' }, 503);
  }
  const secret = c.env.JWT_SECRET;
  if (!secret) return c.json({ error: 'NOT_CONFIGURED' }, 503);

  let input: { code?: unknown; code_verifier?: unknown };
  try {
    input = await c.req.json();
  } catch {
    return c.json({ error: 'INVALID_REQUEST' }, 400);
  }
  if (typeof input.code !== 'string' || !isValidVerifier(input.code_verifier)) {
    return c.json({ error: 'INVALID_REQUEST' }, 400);
  }

  const handoff = await openHandoff(input.code, secret);
  // One answer for expired, forged and wrong-verifier alike.
  if (!handoff || (await pkceChallenge(input.code_verifier)) !== handoff.ch) {
    return c.json({ error: 'INVALID_CODE' }, 400);
  }
  // A handoff code minted before the pause lives two minutes; don't honour it,
  // unless it came from ISO's test build.
  if (await signInPaused(c.env, handoff.tk)) return c.json({ error: 'SIGN_IN_PAUSED' }, 503);

  // Same shape as loop-db's /auth/verify-code, so the client stores it the
  // same way; the names are extra, for prefilling onboarding.
  return c.json({
    message: 'AUTHENTICATED',
    token: handoff.token,
    user: {
      email: handoff.email,
      isVerified: true,
      firstName: handoff.firstName,
      lastName: handoff.lastName,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /saml/test — a browser page that runs the whole flow
// ---------------------------------------------------------------------------
//
// So the team (and UT's integration staff) can test a real UT + Duo sign-in
// the day UT says "ready to test", before the app has a Sign in with UT
// screen. It plays the app's part: makes a PKCE verifier, goes through
// /saml/login, and on return swaps the code at /saml/token, then shows the
// identity UT released. The session token is never displayed or stored.
//
// Switched on and off by one thing: whether this page's URL is listed in
// SAML_RETURN_URLS. Remove it there at launch and this page 404s, and
// /saml/login refuses to return here.

const TEST_PAGE_SCRIPT = `
const out = document.getElementById('out');
const show = (html) => { out.innerHTML = html; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const here = location.origin + location.pathname;
document.getElementById('go').onclick = async () => {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  sessionStorage.setItem('saml_test_verifier', verifier);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  location.href = 'login?code_challenge=' + challenge + '&code_challenge_method=S256&return=' + encodeURIComponent(here);
};
(async () => {
  const q = new URLSearchParams(location.search);
  if (q.get('error')) return show('<p class="bad">Sign-in was refused: <code>' + esc(q.get('error')) + '</code></p>');
  const code = q.get('code');
  if (!code) return;
  history.replaceState(null, '', here);
  const verifier = sessionStorage.getItem('saml_test_verifier');
  sessionStorage.removeItem('saml_test_verifier');
  if (!verifier) return show('<p class="bad">No verifier in this tab. Start again.</p>');
  const res = await fetch('token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, code_verifier: verifier }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return show('<p class="bad">Token exchange failed: <code>' + esc(body.error || res.status) + '</code></p>');
  show('<p class="ok">Signed in through UT.</p><table>' +
    '<tr><th>UT email</th><td>' + esc(body.user.email) + '</td></tr>' +
    '<tr><th>First name</th><td>' + esc(body.user.firstName) + '</td></tr>' +
    '<tr><th>Last name</th><td>' + esc(body.user.lastName) + '</td></tr>' +
    '<tr><th>Session token</th><td>issued (' + (body.token ? body.token.length : 0) + ' chars, not shown)</td></tr></table>');
})();
`;

samlRoutes.get('/test', (c) => {
  const self = `${(c.env.SAML_SP_BASE_URL ?? '').replace(/\/+$/, '')}/saml/test`;
  if (!returnUrls(c.env).includes(self)) return c.notFound();

  return c.html(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `<title>Longhorn Loop — UT sign-in test</title>` +
      `<style>body{font-family:system-ui;max-width:36rem;margin:3rem auto;padding:0 1rem}` +
      `button{font:inherit;padding:.6rem 1rem;background:#bf5700;color:#fff;border:0;border-radius:6px;cursor:pointer}` +
      `th{text-align:left;padding-right:1rem}.ok{color:#1a7f37}.bad{color:#b42318}</style>` +
      `<h1 style="font-size:1.25rem">Longhorn Loop — UT sign-in test</h1>` +
      `<p>Runs the same sign-in the app will use: UT login and Duo, then back here. ` +
      `Shows only what UT sent about you.</p>` +
      `<button id="go">Sign in with UT</button><div id="out"></div>` +
      `<script>${TEST_PAGE_SCRIPT}</script>`,
    200,
    {
      // Inline script only, talking only to this origin: nothing else can run
      // on a page that briefly holds a session token.
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  );
});
