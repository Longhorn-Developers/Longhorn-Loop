/**
 * UT sign-in end to end, against a FAKE UT identity provider built here with
 * its own key pair: /saml/login → (UT) → /saml/acs → /saml/token.
 *
 * Most of this file is the negative cases, because the ACS is the place where
 * a forged or replayed message would become somebody's session. Each one is a
 * known SAML attack or mistake: unsigned responses, a key smuggled in through
 * KeyInfo, signature wrapping, a response meant for another SP, a response to
 * someone else's request, an expired one, an open redirect, a stolen code.
 *
 * Pure crypto, no database: runs on CI's Node 20 like the other static suites.
 */

import {
  constants,
  generateKeyPairSync,
  publicEncrypt,
  randomBytes,
  createCipheriv,
} from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { SignedXml } from 'xml-crypto';
import { samlRoutes, type SamlEnv } from '../src/routes/saml.worker';
import { openState, pkceChallenge, STATE_COOKIE } from '../src/lib/samlFlow';

// ---------------------------------------------------------------------------
// Fixtures: fake IdP, our SP keys, config
// ---------------------------------------------------------------------------

function rsa() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    pub: publicKey.export({ type: 'spki', format: 'pem' }) as string,
  };
}

const IDP = rsa();
const ATTACKER = rsa();
const SP = rsa();

const IDP_ENTITY = 'https://enterprise.login.utexas.edu/idp/shibboleth';
const SP_ENTITY = 'https://auth.longhorndevelopers.org/saml/sp';
const ACS = 'https://auth.longhorndevelopers.org/saml/acs';
const RETURN = 'longhornloop://auth/ut';
const SECRET = 'test-jwt-secret';

const ENV: SamlEnv = {
  SAML_SP_ENTITY_ID: SP_ENTITY,
  SAML_SP_BASE_URL: 'https://auth.longhorndevelopers.org',
  SAML_SP_KEY: SP.priv,
  SAML_IDP_ENTITY_ID: IDP_ENTITY,
  SAML_IDP_SSO_URL: 'https://enterprise.login.utexas.edu/idp/profile/SAML2/Redirect/SSO',
  // A bare public key stands in for UT's certificate; xml-crypto accepts both.
  SAML_IDP_CERT: IDP.pub,
  SAML_RETURN_URLS: `${RETURN},exp://127.0.0.1:8081/--/auth/ut`,
  JWT_SECRET: SECRET,
  // The flow tests run with sign-in switched on; the pause has its own block.
  SAML_SIGN_IN_ENABLED: 'true',
};

const VERIFIER = 'v'.repeat(20) + randomBytes(24).toString('hex'); // 68 chars, RFC 7636-valid

// ---------------------------------------------------------------------------
// Fake IdP: build, sign, encrypt
// ---------------------------------------------------------------------------

type Opts = {
  requestId: string;
  mail?: string | null;
  issuer?: string;
  audience?: string;
  recipient?: string;
  inResponseTo?: string;
  notOnOrAfterMs?: number;
  status?: string;
  authnContext?: string;
};

const iso = (ms: number) => new Date(ms).toISOString();

function assertionXml(o: Opts, id = '_a' + randomBytes(8).toString('hex')): string {
  const now = Date.now();
  const end = iso(now + (o.notOnOrAfterMs ?? 5 * 60 * 1000));
  const attr = (oid: string, v: string) =>
    `<saml:Attribute Name="${oid}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:uri"><saml:AttributeValue>${v}</saml:AttributeValue></saml:Attribute>`;
  const mail = o.mail === undefined ? 'bevo@utexas.edu' : o.mail;
  return (
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${iso(now)}">` +
    `<saml:Issuer>${o.issuer ?? IDP_ENTITY}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:transient">_t1</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData Recipient="${o.recipient ?? ACS}" InResponseTo="${o.inResponseTo ?? o.requestId}" NotOnOrAfter="${end}"/>` +
    `</saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${iso(now - 1000)}" NotOnOrAfter="${end}"><saml:AudienceRestriction><saml:Audience>${o.audience ?? SP_ENTITY}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${iso(now)}"><saml:AuthnContext><saml:AuthnContextClassRef>${o.authnContext ?? 'urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport'}</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `<saml:AttributeStatement>` +
    attr('urn:oid:1.3.6.1.4.1.5923.1.1.1.6', 'bevo123@utexas.edu') +
    (mail ? attr('urn:oid:0.9.2342.19200300.100.1.3', mail) : '') +
    attr('urn:oid:2.5.4.42', 'Bevo') +
    attr('urn:oid:2.5.4.4', 'Longhorn') +
    `</saml:AttributeStatement></saml:Assertion>`
  );
}

function sign(xml: string, local: 'Assertion' | 'Response', key = IDP.priv, keyInfoPem?: string) {
  const sx = new SignedXml({
    privateKey: key,
    publicCert: keyInfoPem,
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  });
  const target = local === 'Response' ? '/*' : "//*[local-name(.)='Assertion']";
  sx.addReference({
    xpath: target,
    digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/2001/10/xml-exc-c14n#',
    ],
  });
  sx.computeSignature(xml, {
    location: { reference: `${target}/*[local-name(.)='Issuer']`, action: 'after' },
  });
  return sx.getSignedXml();
}

function encrypt(assertion: string, mode: 'gcm' | 'cbc' = 'gcm'): string {
  const aesKey = randomBytes(16);
  let cipherBytes: Buffer;
  let alg: string;
  if (mode === 'gcm') {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-128-gcm', aesKey, iv);
    cipherBytes = Buffer.concat([iv, c.update(assertion, 'utf8'), c.final(), c.getAuthTag()]);
    alg = 'http://www.w3.org/2009/xmlenc11#aes128-gcm';
  } else {
    // ISO 10126 padding: random bytes, last byte = pad length (what Java/Shibboleth emit).
    const iv = randomBytes(16);
    const data = Buffer.from(assertion, 'utf8');
    const pad = 16 - (data.length % 16);
    const padded = Buffer.concat([data, randomBytes(pad - 1), Buffer.from([pad])]);
    const c = createCipheriv('aes-128-cbc', aesKey, iv);
    c.setAutoPadding(false);
    cipherBytes = Buffer.concat([iv, c.update(padded), c.final()]);
    alg = 'http://www.w3.org/2001/04/xmlenc#aes128-cbc';
  }
  const wrapped = publicEncrypt(
    { key: SP.pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
    aesKey,
  );
  return (
    `<saml:EncryptedAssertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">` +
    `<xenc:EncryptedData xmlns:xenc="http://www.w3.org/2001/04/xmlenc#" Type="http://www.w3.org/2001/04/xmlenc#Element">` +
    `<xenc:EncryptionMethod Algorithm="${alg}"/>` +
    `<ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><xenc:EncryptedKey>` +
    `<xenc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p"><ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/></xenc:EncryptionMethod>` +
    `<xenc:CipherData><xenc:CipherValue>${wrapped.toString('base64')}</xenc:CipherValue></xenc:CipherData>` +
    `</xenc:EncryptedKey></ds:KeyInfo>` +
    `<xenc:CipherData><xenc:CipherValue>${cipherBytes.toString('base64')}</xenc:CipherValue></xenc:CipherData>` +
    `</xenc:EncryptedData></saml:EncryptedAssertion>`
  );
}

function response(o: Opts, inner: string): string {
  return (
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"` +
    ` ID="_r${randomBytes(8).toString('hex')}" Version="2.0" IssueInstant="${iso(Date.now())}" Destination="${ACS}" InResponseTo="${o.requestId}">` +
    `<saml:Issuer>${o.issuer ?? IDP_ENTITY}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="${o.status ?? 'urn:oasis:names:tc:SAML:2.0:status:Success'}"/></samlp:Status>` +
    inner +
    `</samlp:Response>`
  );
}

/** Shibboleth's default shape: signed Response around an encrypted, signed Assertion. */
function shibbolethResponse(o: Opts): string {
  return sign(response(o, encrypt(sign(assertionXml(o), 'Assertion'))), 'Response');
}

// ---------------------------------------------------------------------------
// Driving the routes
// ---------------------------------------------------------------------------

async function startLogin(env: SamlEnv = ENV, query?: string) {
  const challenge = await pkceChallenge(VERIFIER);
  const res = await samlRoutes.request(
    `/login?${query ?? `code_challenge=${challenge}&code_challenge_method=S256&return=${encodeURIComponent(RETURN)}`}`,
    {},
    env,
  );
  const setCookie = res.headers.get('Set-Cookie') ?? '';
  const cookieValue = /loop_saml_state=([^;]+)/.exec(setCookie)?.[1];
  const state = await openState(cookieValue, SECRET);
  return { res, setCookie, cookie: `${STATE_COOKIE}=${cookieValue}`, requestId: state?.rid ?? '' };
}

async function postAcs(xml: string | null, cookie: string | null, env: SamlEnv = ENV) {
  const form = new URLSearchParams();
  if (xml !== null) form.set('SAMLResponse', Buffer.from(xml).toString('base64'));
  return samlRoutes.request(
    '/acs',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: form.toString(),
    },
    env,
  );
}

function redirectParams(res: Response) {
  expect(res.status).toBe(302);
  const loc = res.headers.get('Location') ?? '';
  expect(loc.startsWith(RETURN)).toBe(true);
  return new URL(loc).searchParams;
}

async function redeem(code: string, verifier = VERIFIER, env: SamlEnv = ENV) {
  return samlRoutes.request(
    '/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier }),
    },
    env,
  );
}

function jwtEmail(token: string): string {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString()).email;
}

/** Run the whole flow with a response built for the real request ID. */
async function signInWith(build: (requestId: string) => string) {
  const { cookie, requestId } = await startLogin();
  return postAcs(build(requestId), cookie);
}

async function expectRejected(build: (requestId: string) => string, code: string) {
  const params = redirectParams(await signInWith(build));
  expect(params.get('code')).toBeNull();
  expect(params.get('error')).toBe(code);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GET /saml/login', () => {
  it('redirects to UT with a signed, deflated AuthnRequest and sets the state cookie', async () => {
    const { res, setCookie, requestId } = await startLogin();
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('Location')!);
    expect(loc.origin + loc.pathname).toBe(ENV.SAML_IDP_SSO_URL);

    const xml = inflateRawSync(
      Buffer.from(loc.searchParams.get('SAMLRequest')!, 'base64'),
    ).toString();
    expect(xml).toContain(`ID="${requestId}"`);
    expect(xml).toContain(`AssertionConsumerServiceURL="${ACS}"`);
    expect(xml).toContain(`<saml:Issuer>${SP_ENTITY}</saml:Issuer>`);

    // Redirect-binding signature over the raw query string, with OUR key.
    const raw = res.headers.get('Location')!.split('?')[1];
    const signedPart = raw.slice(0, raw.indexOf('&Signature='));
    const sig = Buffer.from(loc.searchParams.get('Signature')!, 'base64');
    const { createVerify } = await import('node:crypto');
    expect(createVerify('RSA-SHA256').update(signedPart).verify(SP.pub, sig)).toBe(true);

    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=None/i);
    expect(setCookie).toMatch(/Path=\/saml/i);
  });

  it('refuses a return URL outside the allowlist (no open redirect)', async () => {
    const challenge = await pkceChallenge(VERIFIER);
    const { res } = await startLogin(
      ENV,
      `code_challenge=${challenge}&return=${encodeURIComponent('https://evil.example/cb')}`,
    );
    expect(res.status).toBe(400);
  });

  it('requires an S256 PKCE challenge', async () => {
    expect((await startLogin(ENV, 'return=' + encodeURIComponent(RETURN))).res.status).toBe(400);
    expect(
      (await startLogin(ENV, `code_challenge=${'a'.repeat(43)}&code_challenge_method=plain`)).res
        .status,
    ).toBe(400);
  });

  it('503s until every secret is configured', async () => {
    expect((await startLogin({ ...ENV, JWT_SECRET: undefined })).res.status).toBe(503);
    expect((await startLogin({ ...ENV, SAML_SP_KEY: undefined })).res.status).toBe(503);
  });
});

describe('sign-in pause (SAML_SIGN_IN_ENABLED, LOOP-390)', () => {
  const PAUSED: SamlEnv = { ...ENV, SAML_SIGN_IN_ENABLED: 'false' };

  it('fails closed: unset, "false" and anything but exactly "true" pause /saml/login', async () => {
    for (const value of [undefined, 'false', 'TRUE', '1', 'yes', '']) {
      const { res, setCookie } = await startLogin({ ...ENV, SAML_SIGN_IN_ENABLED: value });
      expect(res.status).toBe(503);
      // No AuthnRequest to UT and no state cookie.
      expect(res.headers.get('Location')).toBeNull();
      expect(setCookie).toBe('');
      expect(await res.text()).toContain('UT sign-in is paused');
    }
  });

  it('a sign-in started before the pause is refused at /saml/acs with no code', async () => {
    const { cookie, requestId } = await startLogin(ENV);
    const res = await postAcs(shibbolethResponse({ requestId }), cookie, PAUSED);
    const params = redirectParams(res);
    expect(params.get('code')).toBeNull();
    expect(params.get('error')).toBe('SIGN_IN_PAUSED');
  });

  it('a handoff code minted before the pause cannot be redeemed', async () => {
    const { cookie, requestId } = await startLogin(ENV);
    const code = redirectParams(await postAcs(shibbolethResponse({ requestId }), cookie)).get(
      'code',
    )!;
    const res = await samlRoutes.request(
      '/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: VERIFIER }),
      },
      PAUSED,
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string; token?: string };
    expect(body.error).toBe('SIGN_IN_PAUSED');
    expect(body.token).toBeUndefined();
  });

  it('keeps /saml/metadata and /saml/sp up for UT ISO while paused', async () => {
    // Any base64 will do: the metadata builder only reshapes it (as in test_saml_metadata.ts).
    const cert =
      '-----BEGIN CERTIFICATE-----\nMIIBszCCARygAwIBAgIUTESTONLY0123456789abcdef\n-----END CERTIFICATE-----\n';
    const env = { ...PAUSED, SAML_SP_CERT: cert };
    expect((await samlRoutes.request('/metadata', {}, env)).status).toBe(200);
    expect((await samlRoutes.request('/sp', {}, PAUSED)).status).toBe(200);
  });
});

describe('ISO test build while paused (SAML_TESTER_KEY, LOOP-390)', () => {
  const KEY = 'k'.repeat(20) + randomBytes(24).toString('hex');
  const PAUSED: SamlEnv = { ...ENV, SAML_SIGN_IN_ENABLED: 'false' };
  const ISO: SamlEnv = { ...PAUSED, SAML_TESTER_KEY: KEY };

  const loginAs = async (tester: string | null, env: SamlEnv) =>
    startLogin(
      env,
      `code_challenge=${await pkceChallenge(VERIFIER)}&return=${encodeURIComponent(RETURN)}` +
        (tester === null ? '' : `&tester=${encodeURIComponent(tester)}`),
    );
  const codeFor = async (env: SamlEnv) => {
    const { cookie, requestId } = await loginAs(KEY, env);
    return redirectParams(await postAcs(shibbolethResponse({ requestId }), cookie, env)).get(
      'code',
    )!;
  };

  it('signs in end to end with the key, and never sends the key on to UT or the app', async () => {
    const { res, cookie, requestId } = await loginAs(KEY, ISO);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).not.toContain(KEY);
    expect(Buffer.from(cookie.split('=')[1].split('.')[0], 'base64url').toString()).not.toContain(
      KEY,
    );
    const acs = await postAcs(shibbolethResponse({ requestId }), cookie, ISO);
    expect(acs.headers.get('Location')).not.toContain(KEY);
    const done = await redeem(redirectParams(acs).get('code')!, VERIFIER, ISO);
    expect(done.status).toBe(200);
    expect(jwtEmail(((await done.json()) as { token: string }).token)).toBe('bevo@utexas.edu');
  });

  it('everyone else stays paused: no key, a wrong key, or an empty one', async () => {
    for (const tester of [null, '', 'x'.repeat(68), KEY.slice(0, -1), KEY + 'x']) {
      const { res, setCookie } = await loginAs(tester, ISO);
      expect(res.status).toBe(503);
      expect(setCookie).toBe('');
    }
  });

  it('fails closed when the secret is unset, empty or too short', async () => {
    for (const secret of [undefined, '', 'short']) {
      const { res } = await loginAs(secret ?? KEY, { ...PAUSED, SAML_TESTER_KEY: secret });
      expect(res.status).toBe(503);
    }
  });

  it('a sign-in started without the key cannot finish on the paused server', async () => {
    const { cookie, requestId } = await startLogin(ENV);
    const acs = await postAcs(shibbolethResponse({ requestId }), cookie, ISO);
    expect(redirectParams(acs).get('error')).toBe('SIGN_IN_PAUSED');

    const open = await startLogin(ENV);
    const code = redirectParams(
      await postAcs(shibbolethResponse({ requestId: open.requestId }), open.cookie),
    ).get('code')!;
    expect((await redeem(code, VERIFIER, ISO)).status).toBe(503);
  });

  it('deleting or rotating the secret cuts off sign-ins already in progress', async () => {
    for (const env of [PAUSED, { ...PAUSED, SAML_TESTER_KEY: 'r'.repeat(64) }]) {
      const { cookie, requestId } = await loginAs(KEY, ISO);
      const acs = await postAcs(shibbolethResponse({ requestId }), cookie, env);
      expect(redirectParams(acs).get('error')).toBe('SIGN_IN_PAUSED');
      expect((await redeem(await codeFor(ISO), VERIFIER, env)).status).toBe(503);
    }
  });
});

describe('POST /saml/acs → POST /saml/token (happy paths)', () => {
  it('Shibboleth default (signed Response, encrypted signed Assertion) signs the user in', async () => {
    const params = redirectParams(
      await signInWith((rid) => shibbolethResponse({ requestId: rid })),
    );
    const code = params.get('code')!;
    expect(code).toBeTruthy();

    const res = await redeem(code);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.message).toBe('AUTHENTICATED');
    expect(body.user).toMatchObject({
      email: 'bevo@utexas.edu',
      firstName: 'Bevo',
      lastName: 'Longhorn',
    });
    expect(jwtEmail(body.token)).toBe('bevo@utexas.edu');
  });

  it('accepts only the Response signed (assertion encrypted, unsigned)', async () => {
    const params = redirectParams(
      await signInWith((rid) =>
        sign(response({ requestId: rid }, encrypt(assertionXml({ requestId: rid }))), 'Response'),
      ),
    );
    expect(params.get('code')).toBeTruthy();
  });

  it('accepts only the Assertion signed, in the clear', async () => {
    const params = redirectParams(
      await signInWith((rid) =>
        response({ requestId: rid }, sign(assertionXml({ requestId: rid }), 'Assertion')),
      ),
    );
    expect(params.get('code')).toBeTruthy();
  });

  it('decrypts AES-CBC with XML Encryption padding', async () => {
    const params = redirectParams(
      await signInWith((rid) =>
        sign(
          response(
            { requestId: rid },
            encrypt(sign(assertionXml({ requestId: rid }), 'Assertion'), 'cbc'),
          ),
          'Response',
        ),
      ),
    );
    expect(params.get('code')).toBeTruthy();
  });

  it('normalises the UT email the session is keyed by', async () => {
    const params = redirectParams(
      await signInWith((rid) => shibbolethResponse({ requestId: rid, mail: '  Bevo@UTexas.edu ' })),
    );
    const body = (await (await redeem(params.get('code')!)).json()) as any;
    expect(body.user.email).toBe('bevo@utexas.edu');
  });
});

describe('POST /saml/acs rejects', () => {
  it('a response with no signature at all', () =>
    expectRejected(
      (rid) => response({ requestId: rid }, assertionXml({ requestId: rid })),
      'UNSIGNED',
    ));

  it('a response signed by someone other than UT', () =>
    expectRejected(
      (rid) =>
        sign(
          response({ requestId: rid }, assertionXml({ requestId: rid })),
          'Response',
          ATTACKER.priv,
        ),
      'BAD_SIGNATURE',
    ));

  it('a signed assertion whose content was changed afterwards', () =>
    expectRejected(
      (rid) =>
        response({ requestId: rid }, sign(assertionXml({ requestId: rid }), 'Assertion')).replace(
          'bevo@utexas.edu',
          'victim@utexas.edu',
        ),
      'BAD_SIGNATURE',
    ));

  it('signature wrapping: an unsigned forged assertion next to the signed one', () =>
    expectRejected((rid) => {
      const signed = sign(assertionXml({ requestId: rid }), 'Assertion');
      const forged = assertionXml({ requestId: rid, mail: 'victim@utexas.edu' });
      return response({ requestId: rid }, forged + signed);
    }, 'BAD_RESPONSE'));

  it('signature wrapping: forged assertion reusing the signed one’s ID and signature', async () => {
    const res = await signInWith((rid) => {
      const signed = sign(assertionXml({ requestId: rid }, '_same'), 'Assertion');
      const sig = /<ds:Signature[\s\S]*<\/ds:Signature>|<Signature[\s\S]*<\/Signature>/.exec(
        signed,
      )![0];
      const forged = assertionXml({ requestId: rid, mail: 'victim@utexas.edu' }, '_same').replace(
        /(<saml:Issuer>[^<]*<\/saml:Issuer>)/,
        `$1${sig}`,
      );
      // Original hidden inside an extension element, forged one where we read.
      return response(
        { requestId: rid },
        `<samlp:Extensions>${signed}</samlp:Extensions>${forged}`,
      );
    });
    const params = redirectParams(res);
    // Either refused outright, or — if a signature verified — the identity must
    // be the SIGNED one. Never the forged victim.
    if (params.get('code')) {
      const body = (await (await redeem(params.get('code')!)).json()) as any;
      expect(body.user.email).toBe('bevo@utexas.edu');
    } else {
      expect(params.get('error')).toBeTruthy();
    }
  });

  it('an attacker key smuggled in through KeyInfo', () =>
    expectRejected(
      (rid) =>
        sign(
          response({ requestId: rid }, assertionXml({ requestId: rid })),
          'Response',
          ATTACKER.priv,
          ATTACKER.pub,
        ),
      'BAD_SIGNATURE',
    ));

  it('a response meant for another service provider', () =>
    expectRejected(
      (rid) => shibbolethResponse({ requestId: rid, audience: 'https://other.example/sp' }),
      'WRONG_AUDIENCE',
    ));

  it('a response from another issuer', () =>
    expectRejected(
      (rid) => shibbolethResponse({ requestId: rid, issuer: 'https://idp.evil/' }),
      'WRONG_ISSUER',
    ));

  it('a response answering someone else’s request', () =>
    expectRejected(
      () =>
        sign(
          response(
            { requestId: '_theirs' },
            encrypt(sign(assertionXml({ requestId: '_theirs' }), 'Assertion')),
          ),
          'Response',
        ),
      'BAD_CONFIRMATION',
    ));

  it('a response delivered to a different ACS', () =>
    expectRejected(
      (rid) => shibbolethResponse({ requestId: rid, recipient: 'https://other.example/acs' }),
      'BAD_CONFIRMATION',
    ));

  it('an expired assertion', () =>
    expectRejected(
      (rid) => shibbolethResponse({ requestId: rid, notOnOrAfterMs: -10 * 60 * 1000 }),
      'EXPIRED',
    ));

  it('a failed sign-in at UT', () =>
    expectRejected(
      (rid) =>
        sign(
          response({ requestId: rid, status: 'urn:oasis:names:tc:SAML:2.0:status:Responder' }, ''),
          'Response',
        ),
      'IDP_STATUS',
    ));

  it('an assertion with no usable UT email', async () => {
    await expectRejected(
      (rid) => shibbolethResponse({ requestId: rid, mail: null }),
      'NO_UT_EMAIL',
    );
    await expectRejected(
      (rid) => shibbolethResponse({ requestId: rid, mail: 'bevo@gmail.com' }),
      'NO_UT_EMAIL',
    );
  });

  it('a DTD (entity expansion) payload', () =>
    expectRejected(
      (rid) => `<!DOCTYPE x [<!ENTITY a "aaaa">]>` + shibbolethResponse({ requestId: rid }),
      'BAD_XML',
    ));

  it('a missing MFA context when one is required', async () => {
    const env = { ...ENV, SAML_REQUIRED_AUTHN_CONTEXT: 'https://refeds.org/profile/mfa' };
    const { cookie, requestId } = await startLogin(env);
    const params = redirectParams(await postAcs(shibbolethResponse({ requestId }), cookie, env));
    expect(params.get('error')).toBe('AUTHN_CONTEXT');

    const again = await startLogin(env);
    const ok = redirectParams(
      await postAcs(
        shibbolethResponse({
          requestId: again.requestId,
          authnContext: 'https://refeds.org/profile/mfa',
        }),
        again.cookie,
        env,
      ),
    );
    expect(ok.get('code')).toBeTruthy();
  });

  it('a POST without our state cookie (unsolicited / expired / CSRF) gets a page, not a redirect', async () => {
    const res = await postAcs(shibbolethResponse({ requestId: '_x' }), null);
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
  });

  it('a forged state cookie', async () => {
    const res = await postAcs(shibbolethResponse({ requestId: '_x' }), `${STATE_COOKIE}=e30.AAAA`);
    expect(res.status).toBe(400);
  });
});

describe('outcome logging (LOOP-405)', () => {
  const outcomes = async (run: () => Promise<unknown>) => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run();
      return spy.mock.calls.map((args) => args.join(' '));
    } finally {
      spy.mockRestore();
    }
  };

  // Exact strings on purpose: anything extra on the line could be identity.
  it('logs one line per sign-in, with the outcome and nothing about the person', async () => {
    expect(
      await outcomes(() => signInWith((rid) => shibbolethResponse({ requestId: rid }))),
    ).toEqual(['{"event":"saml_acs","outcome":"ok"}']);
    expect(
      await outcomes(() => signInWith((rid) => shibbolethResponse({ requestId: rid, mail: null }))),
    ).toEqual(['{"event":"saml_acs","outcome":"NO_UT_EMAIL"}']);
    expect(await outcomes(() => postAcs('<x/>', null))).toEqual([
      '{"event":"saml_acs","outcome":"NO_STATE"}',
    ]);
  });
});

describe('POST /saml/token rejects', () => {
  async function freshCode() {
    const params = redirectParams(
      await signInWith((rid) => shibbolethResponse({ requestId: rid })),
    );
    return params.get('code')!;
  }

  it('the right code with the wrong PKCE verifier (stolen redirect)', async () => {
    const res = await redeem(await freshCode(), 'w'.repeat(64));
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe('INVALID_CODE');
  });

  it('a tampered code', async () => {
    const code = await freshCode();
    const flipped = code.slice(0, 20) + (code[20] === 'A' ? 'B' : 'A') + code.slice(21);
    expect((await redeem(flipped)).status).toBe(400);
  });

  it('a malformed body', async () => {
    const res = await samlRoutes.request('/token', { method: 'POST', body: 'nope' }, ENV);
    expect(res.status).toBe(400);
  });
});

describe('informational GETs', () => {
  it('GET /saml/sp explains it is an identifier', async () => {
    const res = await samlRoutes.request('/sp', {}, ENV);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('/saml/metadata');
  });

  it('GET /saml/test exists only while its URL is an allowed return URL', async () => {
    const testUrl = 'https://auth.longhorndevelopers.org/saml/test';
    expect((await samlRoutes.request('/test', {}, ENV)).status).toBe(404);

    const on = { ...ENV, SAML_RETURN_URLS: `${RETURN},${testUrl}` };
    const res = await samlRoutes.request('/test', {}, on);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toContain("connect-src 'self'");
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    // And the login it starts is allowed to come back to it.
    const challenge = await pkceChallenge(VERIFIER);
    const login = await samlRoutes.request(
      `/login?code_challenge=${challenge}&return=${encodeURIComponent(testUrl)}`,
      {},
      on,
    );
    expect(login.status).toBe(302);
  });

  it('GET /saml/acs explains it is not a page', async () => {
    expect((await samlRoutes.request('/acs', {}, ENV)).status).toBe(405);
  });
});
