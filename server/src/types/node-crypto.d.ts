/**
 * The one node:crypto API the server uses: AES-CBC with padding turned off,
 * for SAML assertions (lib/samlResponse.ts — WebCrypto can't, see there).
 * Provided at runtime by `nodejs_compat` (wrangler.auth.toml). Declared by
 * hand because @types/node conflicts with @cloudflare/workers-types.
 */
declare module 'node:crypto' {
  interface Decipher {
    setAutoPadding(autoPadding: boolean): Decipher;
    update(data: Uint8Array): Uint8Array;
    final(): Uint8Array;
  }
  export function createDecipheriv(algorithm: string, key: Uint8Array, iv: Uint8Array): Decipher;
}
