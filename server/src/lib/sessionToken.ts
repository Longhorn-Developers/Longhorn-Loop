/**
 * The app's session token: an HS256 JWT carrying `{ email, iat, exp }`, good
 * for 7 days, signed with JWT_SECRET.
 *
 * Lives here, not in routes/auth.worker.ts, because two Workers mint it:
 * loop-db after an emailed code (/auth/verify-code) and loop-auth after UT
 * SAML sign-in (/saml/token). Both must produce byte-for-byte the same shape,
 * or a UT-signed-in user would be rejected by getAuthUser on every request.
 * loop-auth therefore needs the SAME JWT_SECRET as loop-db.
 *
 * The encoding is plain base64 with padding stripped, not base64url. That is
 * not standard JWT, but it is what every token in the wild was issued with and
 * what the verifier expects; changing it is a separate, coordinated change.
 */

export async function generateSessionToken(email: string, secret: string): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    email,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60, // 7 days
  };

  const encoder = new TextEncoder();
  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, '');
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, '');
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, '');

  return `${headerB64}.${payloadB64}.${sigB64}`;
}
