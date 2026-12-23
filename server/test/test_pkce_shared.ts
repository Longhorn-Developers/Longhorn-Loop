// LOOP-401: the app's PKCE helpers (shared/pkce.ts) must produce exactly what
// the Worker's /saml/token checks (lib/samlFlow.ts). A mismatch only surfaces
// as INVALID_CODE after a real UT password + Duo push, so pin it here.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  isValidPkceChallenge,
  isValidPkceVerifier,
  parseUtRedirect,
  pkceS256Challenge,
  pkceVerifierFromBytes,
  toBase64Url,
  UT_SIGN_IN_DUO_FAILED_CODES,
  classifyUtError,
} from '../../shared/pkce';
import { isValidChallenge, isValidVerifier, pkceChallenge } from '../src/lib/samlFlow';

const nodeSha256 = async (data: Uint8Array) =>
  new Uint8Array(createHash('sha256').update(data).digest());

// RFC 7636 Appendix B.
const RFC_VERIFIER_OCTETS = new Uint8Array([
  116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105,
  214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
]);
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('PKCE (RFC 7636 appendix B)', () => {
  it('encodes the RFC octets to the RFC verifier', () => {
    expect(pkceVerifierFromBytes(RFC_VERIFIER_OCTETS)).toBe(RFC_VERIFIER);
  });

  it('derives the RFC S256 challenge', async () => {
    expect(await pkceS256Challenge(RFC_VERIFIER, nodeSha256)).toBe(RFC_CHALLENGE);
  });

  it('agrees with the Worker for random verifiers', async () => {
    for (let i = 0; i < 20; i++) {
      const verifier = pkceVerifierFromBytes(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = await pkceS256Challenge(verifier, nodeSha256);
      expect(isValidVerifier(verifier)).toBe(true);
      expect(isValidChallenge(challenge)).toBe(true);
      expect(isValidPkceVerifier(verifier)).toBe(true);
      expect(isValidPkceChallenge(challenge)).toBe(true);
      expect(challenge).toBe(await pkceChallenge(verifier));
    }
  });

  it('refuses to mint a verifier from too few bytes', () => {
    expect(() => pkceVerifierFromBytes(new Uint8Array(16))).toThrow();
  });
});

describe('toBase64Url', () => {
  it('matches Node for every padding remainder', () => {
    for (const len of [0, 1, 2, 3, 4, 5, 31, 32, 33]) {
      const bytes = crypto.getRandomValues(new Uint8Array(len));
      expect(toBase64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    }
  });
});

describe('parseUtRedirect', () => {
  it('reads a handoff code', () => {
    expect(parseUtRedirect('longhornloop://auth/ut?code=abc.D-_e%2Ff')).toEqual({
      kind: 'code',
      code: 'abc.D-_e/f',
    });
  });

  it('reads an error, and prefers it over a code', () => {
    expect(parseUtRedirect('longhornloop://auth/ut?error=IDP_STATUS')).toEqual({
      kind: 'error',
      error: 'IDP_STATUS',
    });
    expect(parseUtRedirect('longhornloop://auth/ut?code=x&error=EXPIRED')).toEqual({
      kind: 'error',
      error: 'EXPIRED',
    });
  });

  it('treats a bare or malformed return as invalid', () => {
    expect(parseUtRedirect('longhornloop://auth/ut')).toEqual({ kind: 'invalid' });
    expect(parseUtRedirect('longhornloop://auth/ut?foo=1')).toEqual({ kind: 'invalid' });
    expect(parseUtRedirect('longhornloop://auth/ut?code=%E0%A4%A')).toEqual({ kind: 'invalid' });
  });

  it('classes UT refusals as Duo failures and our own errors as not', () => {
    expect(UT_SIGN_IN_DUO_FAILED_CODES.has('IDP_STATUS')).toBe(true);
    expect(UT_SIGN_IN_DUO_FAILED_CODES.has('SERVER_ERROR')).toBe(false);
    expect(UT_SIGN_IN_DUO_FAILED_CODES.has('NO_UT_EMAIL')).toBe(false);
  });

  it('gives each refusal the outcome its message depends on (LOOP-411)', () => {
    expect(classifyUtError('EXPIRED')).toBe('DUO_FAILED');
    expect(classifyUtError('NO_UT_EMAIL')).toBe('NO_UT_EMAIL');
    expect(classifyUtError('ACCOUNT_CONFLICT')).toBe('ACCOUNT_CONFLICT');
    expect(classifyUtError('SIGN_IN_PAUSED')).toBe('UT_SSO_UNAVAILABLE');
    expect(classifyUtError('NOT_CONFIGURED')).toBe('UT_SSO_UNAVAILABLE');
    expect(classifyUtError('SOMETHING_NEW')).toBe('FAILED');
    expect(classifyUtError(undefined)).toBe('FAILED');
  });
});
