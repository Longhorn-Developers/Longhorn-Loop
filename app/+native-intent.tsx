// Rewrites incoming deep links before expo-router navigates to them.
//
// WHY THIS EXISTS (LOOP-401): UT sign-in finishes by redirecting to
// `longhornloop://auth/ut?code=…`. On iOS the auth session swallows that URL.
// On Android it arrives as an ordinary deep link, so expo-router would try to
// navigate to /auth/ut — a route that doesn't exist — and stack an Unmatched
// Route screen on top of the login while openAuthSessionAsync, which hears the
// same URL through its own Linking listener, carries on with the token swap.
// Returning null leaves the router where it is.
//
// A cold start on that URL (Android killed the app while UT's page was open)
// has no auth session left to hand the code to, and the verifier died with
// the process, so the code is worthless: start from the entry screen instead.

import { UT_SIGN_IN_RETURN_URL } from '@/shared/pkce';

const UT_RETURN_PATH = UT_SIGN_IN_RETURN_URL.replace(/^[a-z]+:\/\//, '');

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  try {
    if (path.includes(UT_RETURN_PATH)) return initial ? '/' : null;
    return path;
  } catch {
    // Throwing here can crash the app at launch (expo-router docs).
    return initial ? '/' : path;
  }
}
