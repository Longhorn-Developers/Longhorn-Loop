// UT single sign-on ("Log in with Duo"), LOOP-401.
//
// THE FLOW (server half: server/src/routes/saml.worker.ts + lib/samlFlow.ts,
// served by the separate `loop-auth` Worker at AUTH_BASE_URL):
//
//   1. Make a PKCE verifier from CSPRNG bytes and its S256 challenge.
//   2. Open GET /saml/login?code_challenge=…&code_challenge_method=S256&return=…
//      in a system auth session. The Worker bounces to UT's own login page,
//      where UT takes the EID + password and runs the Duo push.
//   3. UT posts back to /saml/acs, which redirects to our return URL with
//      ?code=<2-minute one-time handoff> or ?error=<code>.
//   4. POST /saml/token { code, code_verifier } → { token, user }, the same
//      shape /auth/verify-code returns, so the session is stored the same way.
//
// WHY PKCE AND A CODE, not a token in the URL: a custom-scheme redirect can be
// claimed by any app that registers `longhornloop://`. The code is useless
// without the verifier, which never left this process.
//
// SECURITY, and why nothing here takes a password: the app must NEVER collect
// the UT password. Figma's Login frames show a Password field and a "Forgot
// password?" link; both are deliberately not built (LOOP-400). The password is
// typed only on UT's page, inside the OS auth session, so it never passes
// through our code, our logs or our server. Do not add a password parameter.
//
// NO EMAIL PRE-FILL. /saml/login accepts no login hint, and UT's IdP is asked
// for nothing but an AuthnRequest — so the address typed on LoginPage is not
// sent anywhere. UT's identity wins: whoever signs in at UT is who gets in.

import { AUTH_BASE_URL, API_BASE_URL } from '@/app/config/api';
import { useOnboarding } from '@/app/context/OnboardingContext';
import * as haptics from '@/app/lib/haptics';
import {
  PKCE_VERIFIER_BYTES,
  UT_SIGN_IN_DUO_FAILED_CODES,
  UT_SIGN_IN_RETURN_URL,
  parseUtRedirect,
  pkceS256Challenge,
  pkceVerifierFromBytes,
} from '@/shared/pkce';
import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';

/** See shared/pkce.ts; app/+native-intent.tsx handles the Android side. */
export const UT_RETURN_URL = UT_SIGN_IN_RETURN_URL;

export type UtSignInError =
  /** No allowlisted return URL for this platform (web), so UT can't hand back. */
  | 'UT_SSO_UNAVAILABLE'
  /** The person closed UT's page. Not an error to them: show nothing. */
  | 'CANCELLED'
  /** UT refused: Duo denied / timed out, or the handoff expired. → Duo Failed screen. */
  | 'DUO_FAILED'
  /** UT released no @utexas.edu address for this EID. */
  | 'NO_UT_EMAIL'
  /** Couldn't reach loop-auth or loop-db. */
  | 'NETWORK'
  /** Anything else: our Worker rejected the assertion, a config problem, a bug. */
  | 'FAILED';

export type UtSignInResult = { ok: true } | { ok: false; error: UtSignInError };

/**
 * Banner copy for the failures explained in place. CANCELLED and DUO_FAILED
 * have none on purpose: one is the person's own choice, the other has a screen.
 */
export function utSignInErrorMessage(error: UtSignInError): string | null {
  switch (error) {
    case 'CANCELLED':
    case 'DUO_FAILED':
      return null;
    case 'UT_SSO_UNAVAILABLE':
      return 'Log in with Duo isn\u2019t available here yet. Email yourself a code instead.';
    case 'NO_UT_EMAIL':
      return 'UT didn\u2019t share a @utexas.edu email for your EID, so we can\u2019t sign you in with Duo. Email yourself a code instead.';
    case 'NETWORK':
      return 'Network error. Please check your connection and try again.';
    case 'FAILED':
      return 'We couldn\u2019t sign you in with UT. Please try again.';
  }
}

export interface UtSignIn {
  /** False where no return URL is allowlisted (web); the screen offers the email code instead. */
  available: boolean;
  isLoading: boolean;
  /**
   * Runs UT SSO end to end. On success it stores the session and navigates
   * to Duo Success. Every failure is returned for the caller to handle:
   * DUO_FAILED → the Duo Failed screen, CANCELLED → nothing, the rest → the
   * message from utSignInErrorMessage().
   */
  signIn: () => Promise<UtSignInResult>;
}

/**
 * PAUSED until UT ISO approves the integration (LOOP-390). ISO said no real
 * users before then, and TestFlight beta testers are real UT students signing
 * in with real UT identities, so "private beta" doesn't exempt them.
 *
 * While false, `available` is false everywhere, so LoginPage behaves exactly
 * as it does on web: "Email me a code" is the primary button, Return sends the
 * code, and there is no Duo entry point (Duo Success / Duo Failed are only
 * reachable from LoginPage's Duo path). The flow itself is kept intact for the
 * day ISO signs off.
 *
 * This only covers builds made from here on. Builds already installed still
 * show the Duo button; the server-side switch (SAML_SIGN_IN_ENABLED in
 * server/wrangler.auth.toml) is what refuses them. Turn on BOTH after approval.
 */
// Off unless the build says exactly "true", so every ordinary build stays paused.
// Only the `iso` profile in eas.json sets it: UT ISO has to see the Duo flow to
// approve it, and that APK goes to ISO alone. The server stays paused for
// everyone else; UT_TESTER_KEY below is how ISO's build gets past it.
const UT_SIGN_IN_ENABLED: boolean = process.env.EXPO_PUBLIC_UT_SIGN_IN_ENABLED === 'true';

/**
 * What lets ISO's build through the server's pause (SAML_TESTER_KEY in
 * server/src/routes/saml.worker.ts). Lives in EAS, never in this public repo.
 * Behind the flag check so the bundler drops it from every other build, which
 * would otherwise inline it wherever the EAS variable is visible.
 */
const UT_TESTER_KEY: string =
  process.env.EXPO_PUBLIC_UT_SIGN_IN_ENABLED === 'true'
    ? (process.env.EXPO_PUBLIC_UT_TESTER_KEY ?? '')
    : '';

/**
 * Native only. On web the return URL would have to be this page's own origin,
 * and SAML_RETURN_URLS lists none (an exact-match allowlist can't cover every
 * dev port or preview deploy), so /saml/login would 400. Expo Go on Android
 * also can't receive `longhornloop://`; it needs a dev or release build.
 */
const AVAILABLE = UT_SIGN_IN_ENABLED && Platform.OS !== 'web';

/** expo-crypto's digest, shaped the way shared/pkce wants it. */
async function sha256(data: Uint8Array): Promise<Uint8Array> {
  // Copy into a fresh ArrayBuffer-backed view: digest() rejects a view over a
  // SharedArrayBuffer type in TS, and the copy is 43 bytes.
  const buf = new Uint8Array(data);
  return new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, buf));
}

type TokenResponse = {
  token?: string;
  user?: { email?: string; firstName?: string | null; lastName?: string | null };
  error?: string;
};

type Outcome =
  | { ok: true; token: string; email: string; firstName: string; lastName: string }
  | { ok: false; error: UtSignInError };

/** Steps 1–4 above. Pure of React so the hook stays about state and routing. */
async function runUtSignIn(): Promise<Outcome> {
  const verifier = pkceVerifierFromBytes(Crypto.getRandomBytes(PKCE_VERIFIER_BYTES));
  const challenge = await pkceS256Challenge(verifier, sha256);

  const loginUrl =
    `${AUTH_BASE_URL}/saml/login?code_challenge=${challenge}` +
    `&code_challenge_method=S256&return=${encodeURIComponent(UT_RETURN_URL)}` +
    (UT_TESTER_KEY ? `&tester=${encodeURIComponent(UT_TESTER_KEY)}` : '');

  let result: WebBrowser.WebBrowserAuthSessionResult;
  try {
    // preferEphemeralSession (iOS): no shared Safari cookies, so a UT session
    // left over from someone else on a shared or hand-me-down phone can never
    // sign this person in silently as that someone. It also skips iOS's
    // "wants to use utexas.edu to sign in" sheet. The /saml state cookie only
    // has to live inside this one session, which it does.
    result = await WebBrowser.openAuthSessionAsync(loginUrl, UT_RETURN_URL, {
      preferEphemeralSession: true,
    });
  } catch (err) {
    console.warn('[utSignIn] could not open auth session:', err);
    return { ok: false, error: 'FAILED' };
  }

  // 'cancel' (closed the sheet) and 'dismiss' (Android back) both mean the
  // person walked away. LoginPage shows nothing for it — not an error screen.
  if (result.type !== 'success') return { ok: false, error: 'CANCELLED' };

  const redirect = parseUtRedirect(result.url);
  if (redirect.kind === 'error') {
    // The code is safe to log (a machine word, never identity); it is the
    // only clue to which check in samlResponse.ts refused.
    console.warn('[utSignIn] UT sign-in refused:', redirect.error);
    if (UT_SIGN_IN_DUO_FAILED_CODES.has(redirect.error)) return { ok: false, error: 'DUO_FAILED' };
    if (redirect.error === 'NO_UT_EMAIL') return { ok: false, error: 'NO_UT_EMAIL' };
    return { ok: false, error: 'FAILED' };
  }
  if (redirect.kind !== 'code') return { ok: false, error: 'FAILED' };

  let res: Response;
  try {
    res = await fetch(`${AUTH_BASE_URL}/saml/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: redirect.code, code_verifier: verifier }),
    });
  } catch {
    return { ok: false, error: 'NETWORK' };
  }
  const body = (await res.json().catch(() => ({}))) as TokenResponse;

  if (!res.ok || !body.token || !body.user?.email) {
    // INVALID_CODE is one answer for expired, forged and wrong-verifier. The
    // only one a real person hits is expiry — the handoff lives 2 minutes and
    // a slow Duo approval or a backgrounded app eats it — so it gets the same
    // Try Again screen as a timed-out push.
    if (body.error === 'INVALID_CODE') return { ok: false, error: 'DUO_FAILED' };
    console.warn('[utSignIn] token exchange failed:', res.status, body.error);
    return { ok: false, error: 'FAILED' };
  }

  return {
    ok: true,
    token: body.token,
    email: body.user.email,
    firstName: body.user.firstName ?? '',
    lastName: body.user.lastName ?? '',
  };
}

export function useUtSignIn(): UtSignIn {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { update, setOnboardingComplete } = useOnboarding();
  const [isLoading, setIsLoading] = useState(false);
  // A second tap while UT's sheet is opening would start a second session with
  // a second verifier, and whichever returns first wins with the wrong one.
  const inFlight = useRef(false);

  const signIn = useCallback(async (): Promise<UtSignInResult> => {
    if (!AVAILABLE) return { ok: false, error: 'UT_SSO_UNAVAILABLE' };
    if (inFlight.current) return { ok: false, error: 'CANCELLED' };
    inFlight.current = true;
    setIsLoading(true);

    try {
      const outcome = await runUtSignIn();
      // Failures go back to the caller, DUO_FAILED included: LoginPage pushes
      // Duo Failed, while Duo Failed's own Try Again just stays put — the hook
      // pushing it would stack a second copy on every retry.
      if (!outcome.ok) return outcome;

      // Same order as Log Out (settings/preferences.tsx): drop any cached data
      // BEFORE the new session lands, so no screen renders another user's
      // saved events or notifications under this account.
      queryClient.clear();

      // update() with a new token is what persists the session to secure
      // storage (OnboardingContext), exactly as AccountVerification does.
      update({ token: outcome.token, email: outcome.email });

      // Same onboarding check as AccountVerification, so both sign-in paths
      // land in the same place — but only a real 404 (no Loop account yet)
      // means "new user". A 401, 5xx or dropped connection used to fall
      // through to onboarding too, which sent an existing user to
      // CreateAccount, whose POST /users/me/profile upserts and would
      // overwrite their saved name, year and avatar (LOOP-401). On those,
      // drop the half-made session and report the failure instead.
      let onboarded = false;
      let profileRes: Response;
      try {
        profileRes = await fetch(`${API_BASE_URL}/users/me`, {
          headers: { Authorization: `Bearer ${outcome.token}` },
        });
      } catch {
        update({ token: '' });
        return { ok: false, error: 'NETWORK' };
      }
      if (profileRes.ok) {
        const profile = await profileRes.json().catch(() => ({}));
        if (profile.user?.onboarding_completed) {
          onboarded = true;
          update({
            firstName: profile.user.first_name || '',
            lastName: profile.user.last_name || '',
          });
        }
      } else if (profileRes.status !== 404) {
        console.warn('[utSignIn] profile check failed:', profileRes.status);
        update({ token: '' });
        return { ok: false, error: profileRes.status >= 500 ? 'NETWORK' : 'FAILED' };
      }

      if (!onboarded) {
        // UT released the legal name; pre-fill CreateAccount with it rather
        // than making a new user retype what UT just told us.
        update({ firstName: outcome.firstName, lastName: outcome.lastName });
      }
      // Written both ways: the flag may still hold a previous session's value,
      // and Duo Success routes on it.
      setOnboardingComplete(onboarded);

      haptics.success();
      // Reset the auth stack, not just the top screen: a plain replace left
      // FrontPage (and LoginPage after a Duo Failed retry) underneath, so
      // back / swipe-back took a signed-in user to the login form.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/DuoSuccess');
      return { ok: true };
    } catch (err) {
      console.warn('[utSignIn] unexpected failure:', err);
      return { ok: false, error: 'FAILED' };
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  }, [queryClient, router, setOnboardingComplete, update]);

  return { available: AVAILABLE, isLoading, signIn };
}
