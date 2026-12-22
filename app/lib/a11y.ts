// Screen-reader announcements, with every platform quirk in one place.
//
// Why this exists: error banners in the auth / onboarding flow were never
// spoken. They appear in response to a button press while VoiceOver / TalkBack
// focus stays on that button, so a blind user pressed "Next", heard nothing,
// and had no idea a "Please select your year" alert had appeared above the
// fold. Each platform needs a different nudge to speak a message that just
// appeared, and getting it wrong means either silence or the message read
// twice, so call sites use `announce` / `useAnnounceAlert` instead of reaching
// for AccessibilityInfo directly.
//
//   - iOS: VoiceOver ignores `accessibilityLiveRegion` entirely (it's an
//     Android prop), so the ONLY way to speak a new message is
//     announceForAccessibility. `queue: true` matters: without it an
//     announcement fired while VoiceOver is still saying "Next, button" is
//     dropped rather than waiting its turn.
//   - Android: a live region speaks when the text INSIDE an already-mounted
//     view changes, but not when the view itself is first attached — the
//     content-changed event comes from the parent, which isn't a live region.
//     Our banners are mounted conditionally (`{error && <Banner />}`), so the
//     first appearance has to be announced imperatively and later changes are
//     left to the live region (announcing those too would read them twice).
//   - Web: react-native-web's announceForAccessibility is an empty function,
//     so `announce` keeps its own visually hidden aria-live element. Banners
//     with role="alert" don't need it — browsers speak an inserted alert on
//     their own — which is why `useAnnounceAlert` skips web.

import { useEffect, useRef } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

let webLiveRegion: HTMLElement | null = null;

/**
 * Creates (once) the hidden aria-live node used for web announcements. Guarded
 * on `document` because Expo Router's static web render runs this
 * module where there is no DOM.
 */
function getWebLiveRegion(): HTMLElement | null {
  // `document.body` too: it is null if this ever runs from a <head> script.
  if (typeof document === 'undefined' || !document.body) return null;
  if (webLiveRegion && document.body.contains(webLiveRegion)) return webLiveRegion;
  const el = document.createElement('div');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  // The standard "visually hidden" recipe: still in the accessibility tree
  // (display:none / visibility:hidden would remove it), but takes no space.
  Object.assign(el.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: '0',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
    border: '0',
  });
  document.body.appendChild(el);
  webLiveRegion = el;
  return el;
}

// Create the web region up front rather than on the first announcement.
// Screen readers (Safari + VoiceOver especially) only watch live regions that
// already existed when the page's accessibility tree was built; a region
// created and filled in the same moment is often skipped, which would make the
// FIRST announcement of a session the one that goes silent.
if (Platform.OS === 'web') getWebLiveRegion();

/**
 * Speak `message` through whatever screen reader is running, on every
 * platform. For messages that have NO visible live-region element of their
 * own (e.g. a field helper that just appeared); for alert banners use
 * `useAnnounceAlert`, which avoids double-reading on Android and web.
 */
export function announce(message: string): void {
  if (!message) return;
  if (Platform.OS === 'ios') {
    AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
    return;
  }
  if (Platform.OS === 'web') {
    const region = getWebLiveRegion();
    if (!region) return;
    // Clear first, then set on the next tick: screen readers only speak an
    // aria-live region when its content CHANGES, so the same error twice in a
    // row (pressing Next again) would otherwise be silent.
    // 100ms rather than a bare next tick: shorter gaps get coalesced by some
    // browser / screen-reader pairs into "no change" and nothing is read.
    region.textContent = '';
    setTimeout(() => {
      region.textContent = message;
    }, 100);
    return;
  }
  AccessibilityInfo.announceForAccessibility(message);
}

/**
 * Announces an alert banner's message when it appears or changes. Pair it
 * with a view carrying `accessibilityRole="alert"` and
 * `accessibilityLiveRegion` that is UNMOUNTED while `message` is empty — the
 * Android branch relies on "message went from empty to text" meaning "the
 * live-region view was just mounted" (see the header comment).
 */
export function useAnnounceAlert(message: string | null | undefined): void {
  const previous = useRef('');
  useEffect(() => {
    const current = message ?? '';
    const before = previous.current;
    previous.current = current;
    if (!current || current === before) return;
    if (Platform.OS === 'ios') {
      announce(current);
    } else if (Platform.OS === 'android' && !before) {
      // Only the first appearance; changes while mounted are the live
      // region's job.
      announce(current);
    }
  }, [message]);
}
