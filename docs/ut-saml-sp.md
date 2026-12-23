# UT Austin sign-in — SAML service provider registration

What we give UT's identity / Duo team to register Longhorn Loop as a SAML service provider
(UT EID sign-in with Duo). Live since 2026-12-10.

## Values for UT

| Item                                 | Value                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Entity ID                            | `https://auth.longhorndevelopers.org/saml/sp`                                                     |
| Metadata URL                         | `https://auth.longhorndevelopers.org/saml/metadata`                                               |
| Assertion Consumer Service (ACS)     | `https://auth.longhorndevelopers.org/saml/acs`                                                    |
| ACS binding                          | `urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST`                                                  |
| NameID format                        | `urn:oasis:names:tc:SAML:2.0:nameid-format:transient`                                             |
| Signed AuthnRequests                 | Yes                                                                                               |
| Signed assertions required           | Yes                                                                                               |
| Certificate (signing and encryption) | Self-signed, RSA 3072 / SHA-256, in the metadata                                                  |
| Certificate SHA-256 fingerprint      | `CA:A1:0C:A3:A6:A4:6C:1F:45:2B:80:6A:A8:CC:3B:AD:3C:BB:82:AC:F0:EF:22:E0:0B:E0:2B:DC:7D:A5:BD:26` |
| Certificate validity                 | 2026-12-10 to 2036-12-07                                                                          |

The entity ID is an identifier, not a page: it is expected not to load in a browser. The metadata
URL does load and returns the XML above.

## Attributes requested

| Attribute                | OID                                 | Required | Why                                   |
| ------------------------ | ----------------------------------- | -------- | ------------------------------------- |
| `eduPersonPrincipalName` | `urn:oid:1.3.6.1.4.1.5923.1.1.1.6`  | Yes      | Stable unique ID (`eid@utexas.edu`)   |
| `mail`                   | `urn:oid:0.9.2342.19200300.100.1.3` | Yes      | Links to existing accounts (UT email) |
| `givenName`              | `urn:oid:2.5.4.42`                  | No       | Profile name                          |
| `sn`                     | `urn:oid:2.5.4.4`                   | No       | Profile name                          |
| `displayName`            | `urn:oid:2.16.840.1.113730.3.1.241` | No       | Profile name                          |

If UT prefers to release its own EID attribute instead of `eduPersonPrincipalName`, that is fine;
ask for its name and OID.

## Where it runs

- Worker `loop-auth` (`server/wrangler.auth.toml`, entry `server/src/authWorker.ts`), on the
  custom domain `auth.longhorndevelopers.org`. Separate from the main `loop-db` Worker; see the
  header of `server/src/routes/saml.worker.ts` for why.
- Deploy: `cd server && npx wrangler deploy -c wrangler.auth.toml`
- Secrets on `loop-auth`: `SAML_SP_CERT` (public cert) and `SAML_SP_KEY` (private key), made by
  `server/scripts/gen-saml-sp-cert.sh`. Worker secrets can't be read back, so the private key's
  only other copy belongs in the team password manager.

## Sign-in flow (server side, built 2026-12-10)

1. App opens `GET /saml/login?code_challenge=<S256>&return=longhornloop://auth/ut` in an
   auth browser session (ASWebAuthenticationSession / Custom Tabs via `expo-web-browser`).
2. loop-auth sets a signed state cookie and redirects to UT's login + Duo with a signed
   AuthnRequest.
3. UT posts the signed (and usually encrypted) response to `/saml/acs`. It is verified against UT's
   pinned certificate (`SAML_IDP_CERT` in `wrangler.auth.toml`), then the user is sent to
   `longhornloop://auth/ut?code=…` (or `?error=CODE`).
4. App posts `{ code, code_verifier }` to `/saml/token` and gets the same
   `{ message, token, user }` as `/auth/verify-code`, plus first/last name.

Details and the reasons behind them: `server/src/lib/samlFlow.ts` and
`server/src/lib/samlResponse.ts`. Tests with a fake IdP: `server/test/test_saml_sso.ts`.

**Before it works:** `JWT_SECRET` on loop-auth must be set to loop-db's value
(`npx wrangler secret put JWT_SECRET -c wrangler.auth.toml`). Until then `/saml/login` and
`/saml/token` answer 503.

## Testing before the app has a screen

`https://auth.longhorndevelopers.org/saml/test` runs the full flow in a browser (UT login + Duo,
then back) and shows the email and name UT released. It plays the app's part (PKCE, code
exchange) and never shows the session token. Use it when UT says "ready to test".

It is on only while its URL is in `SAML_RETURN_URLS` (`wrangler.auth.toml`). **Remove it from
there before public launch.**

## Review readiness (checked 2026-12-10)

| Check                                                              | Status                         |
| ------------------------------------------------------------------ | ------------------------------ |
| Metadata URL returns 200, `application/samlmetadata+xml`           | Done                           |
| Metadata validates against the OASIS SAML 2.0 metadata + MDUI XSDs | Done                           |
| Every URL in the metadata loads (site, privacy policy)             | Done                           |
| Attributes requested = attributes agreed at kickoff                | Done                           |
| UT IdP certificate pinned (valid to 2034-08-12)                    | Done                           |
| Signed AuthnRequests, encrypted + signed assertions handled        | Done (tested in workerd)       |
| Browser test page for UT's test phase                              | Done                           |
| `JWT_SECRET` set on loop-auth                                      | **To do** (needed for testing) |
| SP private key in the team password manager                        | **To do**                      |
| Contacts in metadata (`SAML_SP_CONTACT_EMAIL`) — UT must-have      | Done (2026-12-16)              |

## Monitoring

Each finished `/saml/acs` logs one line, `{"event":"saml_acs","outcome":"..."}`, where `outcome` is
`ok` or an error code. To see sign-ins by result: Cloudflare dashboard → Workers → `loop-auth` →
Observability, filter `event = saml_acs`, group by `outcome`.

- `IDP_STATUS` alone is people declining or missing a Duo push. A jump in it means trouble at UT.
- `BAD_SIGNATURE` on every attempt means UT rotated its certificate (`SAML_IDP_CERT`).
- No lines at all while people are trying means UT never posts back: its login page is down.

The lines never contain an email, name or EID. Keep it that way.

## Not built yet

- The app side: a "Sign in with UT" button, PKCE, and handling `longhornloop://auth/ut`.
- Expo Go / web return URLs: add them to `SAML_RETURN_URLS` when the client exists.
- Single logout. Not in the metadata, so UT won't expect it.

## Rotating the certificate

Never re-run the script over the existing key. Generate the new pair elsewhere, publish it in the
metadata **alongside** the old one, ask UT to refresh, then remove the old one. Changing the entity
ID is not a rotation — it means re-registering with UT.

## Agreed at the kickoff (2026-12-10, UT Identity/Auth team)

- Attributes: UT email, first/last/display name, EID. Nothing else — no affiliation, no academic
  data. The metadata requests exactly these; adding one means asking UT again.
- UT doesn't host SP metadata. Their usual route is an XML file in a UT Box folder; we host it at
  the metadata URL instead. `docs/ut-saml-sp-metadata.xml` is a copy if they ask for a file.
- Production is blocked until the AUP is signed by the department head (ISO review already passed).
- Duo may need a separate request through UT's authentication page.
