/**
 * /saml/metadata — the document UT's IdP registers us from (UT EID + Duo).
 *
 * What matters is what UT would cache: the entity ID exactly as given, an ACS
 * on the configured host, our certificate, and nothing at all (503) when the
 * certificate is missing or is actually the private key. No database, so this
 * runs on CI's Node 20 like the other static suites.
 */

import { describe, expect, it } from 'vitest';
import { samlRoutes } from '../src/routes/saml.worker';
import { buildSpMetadata, certificateBody, escapeXml } from '../src/lib/samlMetadata';

// Any base64 will do: the builder only reshapes it. Not a real certificate.
const CERT_BODY = 'MIIBszCCARygAwIBAgIUTESTONLY0123456789abcdefABCDEF+/==';
const CERT_PEM = `-----BEGIN CERTIFICATE-----\n${CERT_BODY.slice(0, 20)}\n${CERT_BODY.slice(20)}\n-----END CERTIFICATE-----\n`;

const ENV = {
  SAML_SP_ENTITY_ID: 'https://auth.longhorndevelopers.org/saml/sp',
  SAML_SP_BASE_URL: 'https://auth.longhorndevelopers.org/',
  SAML_SP_CERT: CERT_PEM,
};

async function get(env: Record<string, string | undefined>) {
  return samlRoutes.request('/metadata', {}, env);
}

describe('GET /saml/metadata', () => {
  it('serves SAML metadata with the entity ID, ACS and certificate', async () => {
    const res = await get(ENV);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/samlmetadata+xml');

    const xml = await res.text();
    expect(xml).toContain('entityID="https://auth.longhorndevelopers.org/saml/sp"');
    // Trailing slash on the base URL must not become //saml/acs.
    expect(xml).toContain('Location="https://auth.longhorndevelopers.org/saml/acs"');
    expect(xml).toContain('urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST');
    expect(xml).toContain(`<ds:X509Certificate>${CERT_BODY}</ds:X509Certificate>`);
    expect(xml).toContain('<md:KeyDescriptor use="signing">');
    expect(xml).toContain('<md:KeyDescriptor use="encryption">');
    expect(xml).not.toContain('BEGIN CERTIFICATE');
  });

  it('requests exactly the attributes agreed with UT at the kickoff', async () => {
    const xml = await (await get(ENV)).text();
    for (const name of ['eduPersonPrincipalName', 'mail']) {
      expect(xml).toMatch(new RegExp(`FriendlyName="${name}"[^>]*isRequired="true"`));
    }
    for (const name of ['givenName', 'sn', 'displayName']) {
      expect(xml).toMatch(new RegExp(`FriendlyName="${name}"[^>]*isRequired="false"`));
    }
    // Not discussed with UT, so not requested. Adding one means asking them again.
    expect(xml).not.toContain('Affiliation');
    expect(xml.match(/<md:RequestedAttribute /g)).toHaveLength(5);
  });

  it('links to pages that exist: the app site and its privacy policy', async () => {
    const xml = await (await get(ENV)).text();
    expect(xml).toContain(
      '<mdui:PrivacyStatementURL xml:lang="en">https://loop.longhorndevelopers.org/privacy</mdui:PrivacyStatementURL>',
    );
    expect(xml).toContain(
      '<md:OrganizationURL xml:lang="en">https://loop.longhorndevelopers.org</md:OrganizationURL>',
    );
  });

  it('publishes the contacts UT requires, all at the configured address', async () => {
    expect(await (await get(ENV)).text()).not.toContain('ContactPerson');
    const xml = await (await get({ ...ENV, SAML_SP_CONTACT_EMAIL: 'team@example.org' })).text();
    for (const type of ['technical', 'administrative', 'support', 'other']) {
      expect(xml).toContain(`<md:ContactPerson contactType="${type}"`);
    }
    expect(xml).toContain('remd:contactType="http://refeds.org/metadata/contactType/security"');
    expect(xml.match(/<md:EmailAddress>mailto:team@example.org<\/md:EmailAddress>/g)).toHaveLength(
      4,
    );
  });

  it('503s rather than publish metadata UT would cache without a certificate', async () => {
    const res = await get({ ...ENV, SAML_SP_CERT: undefined });
    expect(res.status).toBe(503);
  });

  it('503s when the private key was pasted in place of the certificate', async () => {
    const res = await get({
      ...ENV,
      SAML_SP_CERT: '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----',
    });
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('MIIE');
  });
});

describe('samlMetadata helpers', () => {
  it('accepts bare base64 and PEM with literal \\n from an env layer', () => {
    expect(certificateBody(CERT_BODY)).toBe(CERT_BODY);
    expect(certificateBody(CERT_PEM.replace(/\n/g, '\\n'))).toBe(CERT_BODY);
  });

  it('rejects non-base64 garbage', () => {
    expect(() => certificateBody('not a cert!')).toThrow();
  });

  it('escapes interpolated values', () => {
    expect(escapeXml(`a"<&>'`)).toBe('a&quot;&lt;&amp;&gt;&apos;');
    const xml = buildSpMetadata({
      entityId: 'https://x/"><evil/>',
      acsUrl: 'https://x/saml/acs',
      certificate: CERT_BODY,
    });
    expect(xml).not.toContain('<evil/>');
  });
});
