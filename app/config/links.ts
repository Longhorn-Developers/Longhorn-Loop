// Public URLs the app links out to, and the one way to open them.
//
// PRIVACY_POLICY_URL is not a free choice. App Store Review (guideline 5.1.1)
// and Google Play both require the privacy policy to be reachable from INSIDE
// the app, and both also store a privacy policy URL in the listing itself
// (App Store Connect -> App Privacy, Play Console -> App content). Reviewers
// compare the two, so this must stay the exact URL submitted there.
//
// It is served by the static Worker in site/wrangler.jsonc (custom domain
// loop.longhorndevelopers.org, file site/public/privacy.html; the
// `auto-trailing-slash` html_handling is what makes the extension-less
// /privacy resolve). Moving the domain or renaming the page means changing
// this constant, the wrangler routes, AND both store listings together —
// change one alone and the in-app link or the listing link 404s.

import { openExternalUrl } from '@/app/lib/externalLink';
import { Platform } from 'react-native';

export const PRIVACY_POLICY_URL = 'https://loop.longhorndevelopers.org/privacy';
/** site/public/terms.html and support.html, same Worker. */
export const TERMS_URL = 'https://loop.longhorndevelopers.org/terms';
export const SUPPORT_URL = 'https://loop.longhorndevelopers.org/support';

/**
 * Web only: the props that turn a Pressable into a real `<a href>` that opens
 * `url` in a new tab. Spread onto the same Pressable that calls
 * openSitePage; on iOS/Android this is `{}` and changes nothing.
 *
 * Why this exists: react-native-web renders `accessibilityRole="link"` WITHOUT
 * an href as `<div role="link" tabindex="0">`, and its PressResponder
 * deliberately skips onPress on Enter for role "link" — it assumes the browser
 * will fire a native click, which only a real anchor does. So a role-link
 * Pressable with no href is announced as a link but cannot be activated from
 * the keyboard (or a screen reader's keyboard commands) at all. With
 * href/hrefAttrs, View renders `<a href target="_blank" rel="noopener">`,
 * Enter and click both follow it natively, and the browser handles the new
 * tab (no popup-blocker risk, middle-click / "copy link" work).
 *
 * Typed `object` so the spread can't trip RN's Pressable prop types, which do
 * not declare the web-only `href` / `hrefAttrs`.
 */
export function webAnchorProps(url: string): object {
  if (Platform.OS !== 'web') return {};
  return { href: url, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } };
}

/**
 * Open one of our own pages (privacy, terms, support) from Settings, the
 * onboarding terms step or the policy notice.
 *
 * Native goes through openExternalUrl: an in-app browser sheet
 * (SFSafariViewController / Chrome Custom Tab) so the user is one swipe from
 * the screen they came from, falling back to the system browser if the sheet
 * refuses (e.g. a double tap while one is already presenting).
 *
 * Web does NOTHING here, on purpose: the pressable carries
 * webAnchorProps(url), so the browser is already following the
 * anchor when onPress fires (PressResponder calls onPress from the same click
 * without preventDefault). Opening it here as well would open two tabs. (Not
 * expo-web-browser on web either: its openBrowserAsync opens a small sized
 * popup window without `noopener`, not a tab.) Only call this on web from an
 * element that has those props.
 *
 * Resolves false if nothing would open it, so the caller can say so. Never
 * throws.
 */
export async function openSitePage(url: string): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  return openExternalUrl(url);
}
