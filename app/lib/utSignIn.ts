// UT single sign-on ("Log in with Duo") — PLACEHOLDER until LOOP-401.
//
// WHY A STUB SHIPS FIRST. Login v2 (LOOP-400) puts "Log in with Duo" front and
// centre, but the real flow — open UT's own SAML login page in a system auth
// session, let UT run the password + Duo push, and trade the assertion for our
// JWT on the Worker — is blocked on UT ISO approving the app as a service
// provider (LOOP-390). The screen is built against this hook's shape now so
// LOOP-401 can swap the body without touching the UI.
//
// SECURITY, and why the hook only ever takes an email: the app must NEVER
// collect the UT password. Figma's Login frames show a Password field and a
// "Forgot password?" link; both are deliberately not built. The password is
// typed only on UT's SAML page, so it never passes through our code, our
// logs or our server. Do not add a password parameter here.

import { useCallback, useState } from 'react';

export type UtSignInError =
  /** SSO isn't wired up yet (this stub), or UT hasn't approved it (LOOP-390). */
  | 'UT_SSO_UNAVAILABLE'
  /** The person closed UT's page or denied / let the Duo push time out. */
  | 'CANCELLED'
  /** Anything else: network, a bad assertion, the Worker refusing it. */
  | 'FAILED';

export type UtSignInResult = { ok: true } | { ok: false; error: UtSignInError };

export interface UtSignIn {
  /** False until LOOP-401 lands; the screen points people at the email code. */
  available: boolean;
  isLoading: boolean;
  /** Starts UT SSO for this address. The email only pre-fills UT's page. */
  signIn: (email: string) => Promise<UtSignInResult>;
}

export function useUtSignIn(): UtSignIn {
  const [isLoading, setIsLoading] = useState(false);

  const signIn = useCallback(async (_email: string): Promise<UtSignInResult> => {
    setIsLoading(true);
    try {
      // LOOP-401 replaces this with the SAML hand-off. Resolving (rather than
      // throwing) keeps the caller's error banner the single failure path.
      return { ok: false, error: 'UT_SSO_UNAVAILABLE' };
    } finally {
      setIsLoading(false);
    }
  }, []);

  return { available: false, isLoading, signIn };
}
