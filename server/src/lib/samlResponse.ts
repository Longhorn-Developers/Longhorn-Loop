/**
 * Verify a SAML Response from UT's IdP and extract who signed in.
 *
 * This is the security boundary of UT sign-in: whatever this returns becomes a
 * session token. Read the rules below before changing anything here.
 *
 * TRUST ONLY WHAT WAS SIGNED. The classic SAML bug is "signature wrapping":
 * the signature checks out, but the code then reads a *different*, unsigned
 * element an attacker slipped into the document. So after a signature
 * verifies, we re-parse the exact bytes that were signed (xml-crypto's
 * getSignedReferences) and read ONLY from that. The original document is used
 * solely to find the signature and the ciphertext.
 *
 * WHAT MUST BE SIGNED. Either the whole <Response> (Shibboleth's default),
 * which then covers an <EncryptedAssertion>'s ciphertext too, or the
 * <Assertion> itself. Unsigned both ways = rejected. The IdP certificate is
 * PINNED from config; a certificate inside the message's KeyInfo is ignored,
 * or anyone could sign with their own key and include it.
 *
 * ENCRYPTION. Our metadata offers an encryption key, so UT will encrypt the
 * assertion to it: RSA-OAEP for the key, AES-GCM (or AES-CBC) for the data.
 * The metadata lists GCM first (samlMetadata.ts) because WebCrypto can't undo
 * XML Encryption's CBC padding; CBC goes through node:crypto instead.
 *
 * Everything else — audience, recipient, InResponseTo, time window — is the
 * standard SAML Web Browser SSO profile checklist, each an explicit check.
 */

import { createDecipheriv } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import { fromBase64 } from './bytes';

const NS = {
  samlp: 'urn:oasis:names:tc:SAML:2.0:protocol',
  saml: 'urn:oasis:names:tc:SAML:2.0:assertion',
  ds: 'http://www.w3.org/2000/09/xmldsig#',
  xenc: 'http://www.w3.org/2001/04/xmlenc#',
};

export const ATTR = {
  eppn: 'urn:oid:1.3.6.1.4.1.5923.1.1.1.6',
  mail: 'urn:oid:0.9.2342.19200300.100.1.3',
  givenName: 'urn:oid:2.5.4.42',
  sn: 'urn:oid:2.5.4.4',
  displayName: 'urn:oid:2.16.840.1.113730.3.1.241',
};

/** Clock skew allowed against UT's timestamps. */
const SKEW_MS = 3 * 60 * 1000;

export class SamlError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type SamlConfig = {
  spEntityId: string;
  acsUrl: string;
  idpEntityId: string;
  /** PEM of UT's signing certificate (or public key, in tests). */
  idpCert: string;
  /** PKCS#8 PEM of our private key, for decrypting assertions. */
  spKeyPem: string;
  /** If set, the assertion's AuthnContextClassRef must equal it (e.g. MFA). */
  requiredAuthnContext?: string;
};

export type SamlIdentity = {
  eppn: string | null;
  mail: string | null;
  givenName: string | null;
  sn: string | null;
  displayName: string | null;
  authnContext: string | null;
};

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------

function parseXml(xml: string): Document {
  // No DTDs at all: SAML never needs one, and they are the door to entity
  // expansion attacks. xmldom doesn't fetch external entities, but refusing
  // the whole construct is simpler than reasoning about it.
  if (/<!DOCTYPE/i.test(xml)) throw new SamlError('BAD_XML', 'DTD not allowed');
  const fail = (msg: string) => {
    throw new SamlError('BAD_XML', `XML parse error: ${msg}`);
  };
  const doc = new DOMParser({
    errorHandler: { warning: () => {}, error: fail, fatalError: fail },
  }).parseFromString(xml, 'text/xml');
  if (!doc?.documentElement) throw new SamlError('BAD_XML', 'Empty XML');
  return doc as unknown as Document;
}

function children(el: Element, ns: string, local: string): Element[] {
  const out: Element[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1) {
      const e = n as Element;
      if (e.namespaceURI === ns && e.localName === local) out.push(e);
    }
  }
  return out;
}

function child(el: Element, ns: string, local: string): Element | null {
  return children(el, ns, local)[0] ?? null;
}

/** Exactly one, or throw: two Assertions / two Subjects is never legitimate. */
function only(el: Element, ns: string, local: string, what: string): Element {
  const found = children(el, ns, local);
  if (found.length !== 1) {
    throw new SamlError('BAD_RESPONSE', `Expected exactly one ${what}, found ${found.length}`);
  }
  return found[0];
}

function text(el: Element | null): string | null {
  const t = el?.textContent?.trim();
  return t ? t : null;
}

const b64ToBytes = fromBase64;

// ---------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------

/**
 * If `el` carries an enveloped ds:Signature, verify it against the pinned
 * IdP cert and return the signed bytes (re-parsed). null when unsigned.
 * Throws when a signature is present but bad — never fall back to unsigned.
 */
function verifiedCopy(docXml: string, el: Element, idpCert: string): Element | null {
  const sigs = children(el, NS.ds, 'Signature');
  if (sigs.length === 0) return null;
  if (sigs.length > 1) throw new SamlError('BAD_SIGNATURE', 'Multiple signatures');

  const id = el.getAttribute('ID');
  if (!id) throw new SamlError('BAD_SIGNATURE', 'Signed element has no ID');

  const sx = new SignedXml({
    publicCert: idpCert,
    // Never take the key from the message itself.
    getCertFromKeyInfo: () => null,
  });
  let ok = false;
  try {
    sx.loadSignature(sigs[0] as unknown as Node);
    ok = sx.checkSignature(docXml);
  } catch (err) {
    throw new SamlError('BAD_SIGNATURE', `Signature check failed: ${(err as Error).message}`);
  }
  if (!ok) throw new SamlError('BAD_SIGNATURE', 'Signature does not verify');

  // The signature must cover THIS element, and only it.
  const refs = sx.getReferences();
  if (refs.length !== 1 || refs[0].uri !== `#${id}`) {
    throw new SamlError('BAD_SIGNATURE', 'Signature does not reference the signed element');
  }
  const signed = sx.getSignedReferences();
  if (signed.length !== 1) throw new SamlError('BAD_SIGNATURE', 'No signed reference');

  const copy = parseXml(signed[0]).documentElement as unknown as Element;
  if (copy.namespaceURI !== el.namespaceURI || copy.localName !== el.localName) {
    throw new SamlError('BAD_SIGNATURE', 'Signed reference is a different element');
  }
  return copy;
}

// ---------------------------------------------------------------------------
// Decryption
// ---------------------------------------------------------------------------

function pemBody(pem: string): Uint8Array<ArrayBuffer> {
  return b64ToBytes(pem.replace(/-----(BEGIN|END)[^-]+-----/g, '').replace(/\\n/g, ''));
}

const OAEP_DIGESTS: Record<string, string> = {
  'http://www.w3.org/2000/09/xmldsig#sha1': 'SHA-1',
  'http://www.w3.org/2001/04/xmlenc#sha256': 'SHA-256',
};

async function unwrapKey(encKey: Element, spKeyPem: string): Promise<Uint8Array<ArrayBuffer>> {
  const method = child(encKey, NS.xenc, 'EncryptionMethod');
  const alg = method?.getAttribute('Algorithm');
  // rsa-1_5 is deliberately unsupported (Bleichenbacher); WebCrypto lacks it anyway.
  if (
    alg !== 'http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p' &&
    alg !== 'http://www.w3.org/2009/xmlenc11#rsa-oaep'
  ) {
    throw new SamlError('UNSUPPORTED_ENCRYPTION', `Key transport ${alg}`);
  }
  // WebCrypto ties the MGF1 hash to the OAEP digest, so a mismatched MGF
  // (xmlenc11 rsa-oaep with an explicit non-matching MGF) is refused.
  const digestUri =
    (method && child(method, NS.ds, 'DigestMethod')?.getAttribute('Algorithm')) ||
    'http://www.w3.org/2000/09/xmldsig#sha1';
  const hash = OAEP_DIGESTS[digestUri];
  if (!hash) throw new SamlError('UNSUPPORTED_ENCRYPTION', `OAEP digest ${digestUri}`);
  const mgf =
    method && child(method, 'http://www.w3.org/2009/xmlenc11#', 'MGF')?.getAttribute('Algorithm');
  if (mgf && !mgf.endsWith(hash === 'SHA-1' ? 'mgf1sha1' : 'mgf1sha256')) {
    throw new SamlError('UNSUPPORTED_ENCRYPTION', `MGF ${mgf} with ${hash}`);
  }

  const cipherValue = text(child(child(encKey, NS.xenc, 'CipherData')!, NS.xenc, 'CipherValue'));
  if (!cipherValue) throw new SamlError('BAD_RESPONSE', 'EncryptedKey has no CipherValue');

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemBody(spKeyPem),
    { name: 'RSA-OAEP', hash },
    false,
    ['decrypt'],
  );
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, key, b64ToBytes(cipherValue)),
    );
  } catch {
    throw new SamlError('DECRYPT_FAILED', 'Could not unwrap the assertion key');
  }
}

async function decryptData(
  alg: string,
  keyBytes: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const gcm: Record<string, number> = {
    'http://www.w3.org/2009/xmlenc11#aes128-gcm': 16,
    'http://www.w3.org/2009/xmlenc11#aes256-gcm': 32,
  };
  const cbc: Record<string, string> = {
    'http://www.w3.org/2001/04/xmlenc#aes128-cbc': 'aes-128-cbc',
    'http://www.w3.org/2001/04/xmlenc#aes256-cbc': 'aes-256-cbc',
  };
  try {
    if (gcm[alg]) {
      if (keyBytes.length !== gcm[alg]) throw new Error('key length');
      // XML Encryption GCM layout: 12-byte IV, then ciphertext || 16-byte tag.
      const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: data.slice(0, 12), tagLength: 128 },
        key,
        data.slice(12),
      );
      return new TextDecoder().decode(plain);
    }
    if (cbc[alg]) {
      // 16-byte IV, then ciphertext. XML Encryption pads ISO 10126-style
      // (random bytes, last byte = pad length), which WebCrypto's strict PKCS#7
      // check rejects, hence node:crypto with auto-padding off.
      const d = createDecipheriv(cbc[alg], keyBytes, data.slice(0, 16));
      d.setAutoPadding(false);
      const head = d.update(data.slice(16));
      const tail = d.final();
      const plain = new Uint8Array(head.length + tail.length);
      plain.set(head);
      plain.set(tail, head.length);
      const pad = plain[plain.length - 1];
      if (pad < 1 || pad > 16) throw new Error('padding');
      return new TextDecoder().decode(plain.subarray(0, plain.length - pad));
    }
  } catch {
    throw new SamlError('DECRYPT_FAILED', 'Could not decrypt the assertion');
  }
  throw new SamlError('UNSUPPORTED_ENCRYPTION', `Data encryption ${alg}`);
}

/** <EncryptedAssertion> → the assertion's XML string. */
async function decryptAssertion(encAssertion: Element, spKeyPem: string): Promise<string> {
  const encData = only(encAssertion, NS.xenc, 'EncryptedData', 'EncryptedData');
  const alg = child(encData, NS.xenc, 'EncryptionMethod')?.getAttribute('Algorithm') ?? '';

  // The wrapped key is either inside EncryptedData's KeyInfo or a sibling
  // EncryptedKey (Shibboleth uses the former; both are valid).
  const keyInfo = child(encData, NS.ds, 'KeyInfo');
  const encKey =
    (keyInfo && child(keyInfo, NS.xenc, 'EncryptedKey')) ||
    child(encAssertion, NS.xenc, 'EncryptedKey');
  if (!encKey) throw new SamlError('BAD_RESPONSE', 'EncryptedAssertion has no EncryptedKey');

  const cipherValue = text(child(child(encData, NS.xenc, 'CipherData')!, NS.xenc, 'CipherValue'));
  if (!cipherValue) throw new SamlError('BAD_RESPONSE', 'EncryptedData has no CipherValue');

  const keyBytes = await unwrapKey(encKey, spKeyPem);
  return decryptData(alg, keyBytes, b64ToBytes(cipherValue));
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function parseTime(value: string | null, what: string): number {
  const t = value ? Date.parse(value) : NaN;
  if (Number.isNaN(t)) throw new SamlError('BAD_RESPONSE', `Bad ${what} timestamp`);
  return t;
}

function checkAssertion(a: Element, cfg: SamlConfig, expectedRequestId: string, now: number) {
  if (text(child(a, NS.saml, 'Issuer')) !== cfg.idpEntityId) {
    throw new SamlError('WRONG_ISSUER', 'Assertion is not from the configured IdP');
  }

  // Conditions: time window and audience (it was issued FOR us).
  const cond = only(a, NS.saml, 'Conditions', 'Conditions');
  const nb = cond.getAttribute('NotBefore');
  const noa = cond.getAttribute('NotOnOrAfter');
  if (nb && now + SKEW_MS < parseTime(nb, 'NotBefore')) {
    throw new SamlError('NOT_YET_VALID', 'Assertion not yet valid');
  }
  if (!noa) throw new SamlError('BAD_RESPONSE', 'Conditions has no NotOnOrAfter');
  if (now - SKEW_MS >= parseTime(noa, 'NotOnOrAfter')) {
    throw new SamlError('EXPIRED', 'Assertion expired');
  }
  const audiences = children(cond, NS.saml, 'AudienceRestriction').flatMap((r) =>
    children(r, NS.saml, 'Audience').map((x) => text(x)),
  );
  if (!audiences.includes(cfg.spEntityId)) {
    throw new SamlError('WRONG_AUDIENCE', 'Assertion is not addressed to this SP');
  }

  // Bearer confirmation: delivered to our ACS, in answer to OUR request, in time.
  const subject = only(a, NS.saml, 'Subject', 'Subject');
  const confirmed = children(subject, NS.saml, 'SubjectConfirmation').some((sc) => {
    if (sc.getAttribute('Method') !== 'urn:oasis:names:tc:SAML:2.0:cm:bearer') return false;
    const d = child(sc, NS.saml, 'SubjectConfirmationData');
    if (!d) return false;
    const exp = d.getAttribute('NotOnOrAfter');
    return (
      d.getAttribute('Recipient') === cfg.acsUrl &&
      d.getAttribute('InResponseTo') === expectedRequestId &&
      !!exp &&
      now - SKEW_MS < parseTime(exp, 'SubjectConfirmationData NotOnOrAfter')
    );
  });
  if (!confirmed) {
    throw new SamlError('BAD_CONFIRMATION', 'No valid bearer SubjectConfirmation for this request');
  }

  const authn = only(a, NS.saml, 'AuthnStatement', 'AuthnStatement');
  const ctx = text(
    child(child(authn, NS.saml, 'AuthnContext') ?? authn, NS.saml, 'AuthnContextClassRef'),
  );
  if (cfg.requiredAuthnContext && ctx !== cfg.requiredAuthnContext) {
    throw new SamlError('AUTHN_CONTEXT', `Sign-in did not meet ${cfg.requiredAuthnContext}`);
  }
  return ctx;
}

function readAttributes(a: Element): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of children(a, NS.saml, 'AttributeStatement')) {
    for (const attr of children(stmt, NS.saml, 'Attribute')) {
      const name = attr.getAttribute('Name');
      const value = text(child(attr, NS.saml, 'AttributeValue'));
      if (name && value && !out.has(name)) out.set(name, value);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * @param samlResponseB64 the SAMLResponse form field, as posted to the ACS.
 * @param expectedRequestId the ID of the AuthnRequest we sent (from the
 *   signed state cookie). Unsolicited responses are refused.
 */
export async function verifySamlResponse(
  samlResponseB64: string,
  cfg: SamlConfig,
  expectedRequestId: string,
  now = Date.now(),
): Promise<SamlIdentity> {
  let xml: string;
  try {
    xml = new TextDecoder().decode(b64ToBytes(samlResponseB64));
  } catch {
    throw new SamlError('BAD_XML', 'SAMLResponse is not base64');
  }
  const doc = parseXml(xml);
  const raw = doc.documentElement as unknown as Element;
  if (raw.namespaceURI !== NS.samlp || raw.localName !== 'Response') {
    throw new SamlError('BAD_RESPONSE', 'Not a SAML Response');
  }

  // A signed Response makes everything inside it trusted, ciphertext included.
  const signedResponse = verifiedCopy(xml, raw, cfg.idpCert);
  const resp = signedResponse ?? raw;

  // Status first: a failed sign-in at UT (cancelled Duo, etc.) lands here.
  const statusCode = child(child(resp, NS.samlp, 'Status') ?? resp, NS.samlp, 'StatusCode');
  const statusValue = statusCode?.getAttribute('Value');
  if (statusValue !== 'urn:oasis:names:tc:SAML:2.0:status:Success') {
    throw new SamlError('IDP_STATUS', `UT sign-in did not succeed (${statusValue ?? 'no status'})`);
  }

  if (signedResponse) {
    if (text(child(resp, NS.saml, 'Issuer')) !== cfg.idpEntityId) {
      throw new SamlError('WRONG_ISSUER', 'Response is not from the configured IdP');
    }
    const dest = resp.getAttribute('Destination');
    if (dest && dest !== cfg.acsUrl) {
      throw new SamlError('WRONG_DESTINATION', 'Response was sent to a different ACS');
    }
    const irt = resp.getAttribute('InResponseTo');
    if (irt && irt !== expectedRequestId) {
      throw new SamlError('BAD_CONFIRMATION', 'Response answers a different request');
    }
  }

  const plain = children(resp, NS.saml, 'Assertion');
  const encrypted = children(resp, NS.saml, 'EncryptedAssertion');
  if (plain.length + encrypted.length !== 1) {
    throw new SamlError('BAD_RESPONSE', 'Expected exactly one assertion');
  }

  let assertion: Element;
  if (plain.length === 1) {
    // Read from the signed copy of the Response, or require the assertion's
    // own signature (verified against the ORIGINAL document bytes).
    const own = signedResponse ? null : verifiedCopy(xml, plain[0], cfg.idpCert);
    if (!signedResponse && !own)
      throw new SamlError('UNSIGNED', 'Neither Response nor Assertion is signed');
    assertion = own ?? plain[0];
  } else {
    const assertionXml = await decryptAssertion(encrypted[0], cfg.spKeyPem);
    const decrypted = parseXml(assertionXml).documentElement as unknown as Element;
    if (decrypted.namespaceURI !== NS.saml || decrypted.localName !== 'Assertion') {
      throw new SamlError('BAD_RESPONSE', 'Decrypted content is not an Assertion');
    }
    const own = verifiedCopy(assertionXml, decrypted, cfg.idpCert);
    if (!signedResponse && !own)
      throw new SamlError('UNSIGNED', 'Neither Response nor Assertion is signed');
    assertion = own ?? decrypted;
  }

  const authnContext = checkAssertion(assertion, cfg, expectedRequestId, now);
  const attrs = readAttributes(assertion);
  return {
    eppn: attrs.get(ATTR.eppn) ?? null,
    mail: attrs.get(ATTR.mail) ?? null,
    givenName: attrs.get(ATTR.givenName) ?? null,
    sn: attrs.get(ATTR.sn) ?? null,
    displayName: attrs.get(ATTR.displayName) ?? null,
    authnContext,
  };
}
