// "We changed our privacy policy", said once per device.
//
// The policy promises that when it changes what we collect or who sees it, we
// say so in the app (site/public/privacy.html, "Changes"). Bump POLICY_VERSION,
// and rewrite the summary, whenever that happens. Not for typos or rewording.
//
// On the device and not on the account, like themePreference.ts: the worst case
// is that someone with two phones reads it twice.

import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/** The policy's own "last updated" date. */
export const POLICY_VERSION = '2026-12-23';

export const POLICY_CHANGE_SUMMARY =
  'It now explains what we record about the events you open, how location is used, and what organization officers can see about you. We also added Terms of Use.';

const KEY = 'lhl.policy.seen';

/** localStorage on web, null where storage is blocked. */
function webStore(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? (globalThis as unknown as { localStorage: Storage }).localStorage
      : null;
  } catch {
    return null;
  }
}

export async function hasSeenPolicy(): Promise<boolean> {
  try {
    const seen =
      Platform.OS === 'web'
        ? (webStore()?.getItem(KEY) ?? null)
        : await SecureStore.getItemAsync(KEY);
    return seen === POLICY_VERSION;
  } catch {
    // If storage can't be read it can't be written either, and a notice that
    // comes back on every launch is worse than one that is missed.
    return true;
  }
}

export async function markPolicySeen(): Promise<void> {
  try {
    if (Platform.OS === 'web') webStore()?.setItem(KEY, POLICY_VERSION);
    else await SecureStore.setItemAsync(KEY, POLICY_VERSION);
  } catch {
    // Shown again next launch. Nothing to tell anyone.
  }
}
