/**
 * Crash reporting (Sentry).
 *
 * OFF UNTIL THERE IS A DSN. Everything here does nothing unless
 * EXPO_PUBLIC_SENTRY_DSN was set when the bundle was built, and never runs in
 * a dev build: a red box on your own phone is not a crash anyone needs mailed.
 * To turn it on:
 *
 *   1. Set EXPO_PUBLIC_SENTRY_DSN, SENTRY_ORG and SENTRY_PROJECT (plain) and
 *      SENTRY_AUTH_TOKEN (secret) as EAS environment variables.
 *   2. Remove SENTRY_DISABLE_AUTO_UPLOAD from the profile in eas.json, so
 *      traces show our file names instead of `main.jsbundle:1:482113`. With it
 *      removed and the variables missing, the build fails.
 *   3. Tell the stores: crash data, not linked to the user.
 *
 * WHAT LEAVES THE PHONE: the error, its stack, the device model and OS, and
 * which requests ran just before. Not who it was. The privacy policy says so,
 * which is why the scrubbing below is not optional:
 *   - no user is ever set, and sendDefaultPii stays false;
 *   - console output is dropped, because our own logs print server replies;
 *   - URLs lose their query string, which is where searches for people, sign-in
 *     codes and check-in tokens live;
 *   - no tracing, session replay or screenshots.
 *
 * HISTORY. The SDK was a stub here for months because 7.2.0 broke bundling
 * ("Unable to resolve ./profiler.js"). Metro resolves every require at BUILD
 * time, so guarding it with try/catch does not help. After upgrading it, run
 * `npx expo export --platform all` before anything else.
 */

import * as Sentry from '@sentry/react-native';

const DSN = process.env.EXPO_PUBLIC_SENTRY_DSN;
const ENABLED = !!DSN && !__DEV__;

/** The URL without its query string or fragment. */
export function stripUrl(url: string): string {
  return url.split(/[?#]/, 1)[0];
}

/** Breadcrumb data keys that hold a URL or a route with its parameters. */
const URL_KEYS = ['url', 'from', 'to'];

export function initMonitoring(): void {
  if (!ENABLED) return;
  Sentry.init({
    dsn: DSN,
    sendDefaultPii: false,
    // Native-side default is on, and it records failed request URLs by itself,
    // past the scrubbing below.
    enableCaptureFailedRequests: false,
    // Same reason: iOS would log every request itself, query string included.
    // The JS side already records them, scrubbed.
    enableNetworkBreadcrumbs: false,
    attachScreenshot: false,
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.category === 'console') return null;
      const data = breadcrumb.data;
      if (data) {
        for (const key of URL_KEYS) {
          if (typeof data[key] === 'string') data[key] = stripUrl(data[key]);
        }
      }
      return breadcrumb;
    },
    beforeSend(event) {
      delete event.user;
      delete event.request;
      return event;
    },
  });
}

/** Report an error we caught ourselves. `where` is the label to search by. */
export function captureError(where: string, error: unknown): void {
  if (!ENABLED) return;
  Sentry.captureException(error, { tags: { where } });
}

export function isMonitoringEnabled(): boolean {
  return ENABLED;
}
