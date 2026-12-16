/**
 * SAML 2.0 Service Provider metadata for UT Austin sign-in (UT EID + Duo).
 *
 * UT's identity provider reads this XML once, when they register us, and again
 * whenever they refresh it. It tells them three things:
 *
 *   1. Who we are — the entity ID. This is an identifier, NOT a page: nothing
 *      has to answer at that URL. But it can NEVER change once UT registers it,
 *      because every assertion they issue is addressed to it. That is why it
 *      lives on our own domain (auth.longhorndevelopers.org) and not on the
 *      workers.dev hostname, which we could lose by moving off Workers.
 *   2. Where to send the signed-in user — the Assertion Consumer Service (ACS)
 *      URL, HTTP-POST binding.
 *   3. Our certificate — so they can verify our signed AuthnRequests and
 *      encrypt assertions to us. Public by design; the private key is a Worker
 *      secret (SAML_SP_KEY) and never appears here.
 *
 * It also lists the attributes we ask UT to release (AttributeConsumingService).
 * UT's attribute release is decided by people, not by this list, but they read
 * it when deciding, so keep it to what the app actually uses — and to exactly
 * what we told UT's Identity team at the 2026-12-10 kickoff: a stable ID (EID),
 * the UT email existing accounts are keyed by, and a name. Affiliation
 * (student/faculty/staff) was deliberately left out; adding an attribute later
 * means asking UT again, not just editing this list.
 *
 * Pure string building, no XML library: the document is fixed-shape and every
 * interpolated value goes through escapeXml().
 */

/**
 * The app's public site (site/, served by the longhorn-loop-site Worker).
 * Reviewers at UT click these links, so they must load: the bare
 * longhorndevelopers.org apex was down (Cloudflare 522) when this was written,
 * which is why it isn't used. /privacy is the same URL submitted to the stores.
 */
const SITE_URL = 'https://loop.longhorndevelopers.org';

export type SpMetadataInput = {
  entityId: string;
  /** Absolute https URL of the ACS endpoint (HTTP-POST). */
  acsUrl: string;
  /** PEM, or bare base64 DER. Headers and whitespace are stripped. */
  certificate: string;
  /**
   * Published as the technical, administrative, support and security contact.
   * UT requires contacts; omitted only in tests. It is public: anyone can read
   * the metadata URL.
   */
  technicalContactEmail?: string;
};

// eduPerson / inetOrgPerson OIDs, urn:oasis:names:tc:SAML:2.0:attrname-format:uri.
// This is the form Shibboleth IdPs (UT's included) release attributes in.
export const REQUESTED_ATTRIBUTES: readonly {
  oid: string;
  friendlyName: string;
  required: boolean;
}[] = [
  // Stable unique ID: eid@utexas.edu. UT may prefer to release its own EID
  // attribute instead; if so, swap the OID here and re-publish the metadata.
  {
    oid: 'urn:oid:1.3.6.1.4.1.5923.1.1.1.6',
    friendlyName: 'eduPersonPrincipalName',
    required: true,
  },
  // Existing accounts are keyed by UT email (auth.worker.ts), so this is how a
  // current user's SAML sign-in lands on their existing row.
  { oid: 'urn:oid:0.9.2342.19200300.100.1.3', friendlyName: 'mail', required: true },
  { oid: 'urn:oid:2.5.4.42', friendlyName: 'givenName', required: false },
  { oid: 'urn:oid:2.5.4.4', friendlyName: 'sn', required: false },
  { oid: 'urn:oid:2.16.840.1.113730.3.1.241', friendlyName: 'displayName', required: false },
];

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Reduce a PEM (or already-bare base64) certificate to the base64 body that
 * <ds:X509Certificate> wants. Throws on anything that isn't base64 afterwards,
 * so a mangled `wrangler secret put` (pasted key instead of cert, truncated
 * paste) fails loudly at the endpoint instead of publishing broken metadata
 * that UT would then cache.
 */
export function certificateBody(pem: string): string {
  if (/PRIVATE KEY/.test(pem)) {
    throw new Error('SAML_SP_CERT holds a private key; it must be the public certificate');
  }
  const body = pem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\\n/g, '') // a PEM pasted through a JSON/env layer keeps literal \n
    .replace(/\s+/g, '');
  if (!body || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new Error('SAML_SP_CERT is not a PEM or base64 certificate');
  }
  return body;
}

export function buildSpMetadata(input: SpMetadataInput): string {
  const cert = certificateBody(input.certificate);
  const keyInfo = `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${cert}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>`;

  const attrs = REQUESTED_ATTRIBUTES.map(
    (a) =>
      `      <md:RequestedAttribute Name="${a.oid}" FriendlyName="${a.friendlyName}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:uri" isRequired="${a.required}"/>`,
  ).join('\n');

  // UT's metadata requirements list "Contacts and Organization" as a MUST
  // (iamservices.utexas.edu → Vendor Guide → Metadata Requirements): it is how
  // they reach the service owner. Their example carries four contacts —
  // technical, administrative, support, and a REFEDS security contact (an
  // "other" contact tagged with remd:contactType). One address fills all four.
  const contactEmail = input.technicalContactEmail
    ? `mailto:${escapeXml(input.technicalContactEmail)}`
    : null;
  const person = (type: string, name: string, extraAttrs = '') => `
  <md:ContactPerson contactType="${type}"${extraAttrs}>
    <md:Company>Longhorn Developers</md:Company>
    <md:GivenName>${name}</md:GivenName>
    <md:EmailAddress>${contactEmail}</md:EmailAddress>
  </md:ContactPerson>`;
  const contact = contactEmail
    ? person('technical', 'Longhorn Loop Technical') +
      person('administrative', 'Longhorn Loop Administrative') +
      person('support', 'Longhorn Loop Support') +
      person(
        'other',
        'Longhorn Loop Security',
        ' xmlns:remd="http://refeds.org/metadata" remd:contactType="http://refeds.org/metadata/contactType/security"',
      )
    : '';

  // AuthnRequestsSigned / WantAssertionsSigned are both true: we will sign our
  // requests with SAML_SP_KEY, and an unsigned assertion must never sign
  // anyone in. Transient NameID because identity comes from the attributes,
  // not the subject — a persistent NameID would be one more ID to map.
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:mdui="urn:oasis:names:tc:SAML:metadata:ui" entityID="${escapeXml(input.entityId)}">
  <md:SPSSODescriptor AuthnRequestsSigned="true" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:Extensions>
      <mdui:UIInfo>
        <mdui:DisplayName xml:lang="en">Longhorn Loop</mdui:DisplayName>
        <mdui:Description xml:lang="en">UT Austin campus event discovery app by Longhorn Developers.</mdui:Description>
        <mdui:InformationURL xml:lang="en">${SITE_URL}</mdui:InformationURL>
        <mdui:PrivacyStatementURL xml:lang="en">${SITE_URL}/privacy</mdui:PrivacyStatementURL>
      </mdui:UIInfo>
    </md:Extensions>
    <md:KeyDescriptor use="signing">${keyInfo}</md:KeyDescriptor>
    <md:KeyDescriptor use="encryption">${keyInfo}
      <md:EncryptionMethod Algorithm="http://www.w3.org/2009/xmlenc11#aes128-gcm"/>
      <md:EncryptionMethod Algorithm="http://www.w3.org/2009/xmlenc11#aes256-gcm"/>
      <md:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
      <md:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
      <md:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p"/>
    </md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:transient</md:NameIDFormat>
    <md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${escapeXml(input.acsUrl)}" index="0" isDefault="true"/>
    <md:AttributeConsumingService index="0" isDefault="true">
      <md:ServiceName xml:lang="en">Longhorn Loop</md:ServiceName>
${attrs}
    </md:AttributeConsumingService>
  </md:SPSSODescriptor>
  <md:Organization>
    <md:OrganizationName xml:lang="en">Longhorn Developers</md:OrganizationName>
    <md:OrganizationDisplayName xml:lang="en">Longhorn Loop</md:OrganizationDisplayName>
    <md:OrganizationURL xml:lang="en">${SITE_URL}</md:OrganizationURL>
  </md:Organization>${contact}
</md:EntityDescriptor>
`;
}
