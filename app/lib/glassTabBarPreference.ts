// The "Liquid Glass tab bar" switch in Settings > Preferences: where it lives
// between launches, and how the tab layout hears about a change instantly.
//
// ---------------------------------------------------------------------------
// ON THE DEVICE, LIKE APPEARANCE, FOR THE SAME REASONS.
//
// Whether the native glass bar shows is a fact about THIS phone (only iOS 26+
// has it at all), so syncing it to the account would be meaningless on the
// user's Android tablet, and a server round trip at launch would pick the
// wrong bar for a frame and then remount the whole tab navigator. Same storage
// as app/lib/themePreference.ts — SecureStore, which the app already ships,
// rather than adding AsyncStorage for one boolean.
//
// ---------------------------------------------------------------------------
// WHY A TINY STORE AND NOT A CONTEXT.
//
// The reader (app/(tabs)/_layout.tsx) and the writer (the Settings screen,
// which sits on the ROOT stack above the tabs) share no convenient parent
// short of app/_layout.tsx, and a provider there for one switch is more
// plumbing than the feature. useSyncExternalStore gives both of them the same
// value and re-renders the tab layout the moment the switch flips, which is
// the "no restart" requirement.

import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

const KEY = 'lhl.tabbar.liquidGlass';

/**
 * null = not read from storage yet. The tab layout waits on this instead of
 * guessing: guessing ON and then reading OFF would mount the native bar and
 * immediately tear it down for the classic one, resetting navigation at launch.
 */
let enabled: boolean | null = Platform.OS === 'ios' ? null : true;
const listeners = new Set<() => void>();
let loadStarted = false;

function emit() {
  for (const listener of listeners) listener();
}

function ensureLoaded() {
  if (loadStarted) return;
  loadStarted = true;
  // Only iOS can ever show the glass bar; nowhere else needs a storage read
  // (and SecureStore throws on web), so `enabled` starts at true there.
  if (Platform.OS !== 'ios') return;
  SecureStore.getItemAsync(KEY)
    .then((raw) => {
      // Default ON: anything other than an explicit '0' (never set, or a
      // corrupt value) means the user hasn't opted out. `??=` so a switch
      // flipped while the read was in flight isn't overwritten by it.
      enabled ??= raw !== '0';
    })
    .catch(() => {
      // Unreadable storage is not a reason to hide the system bar.
      enabled ??= true;
    })
    .finally(emit);
}

function subscribe(listener: () => void) {
  ensureLoaded();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return enabled;
}

/** The stored choice, or null for the first tick while it is read. Default ON. */
export function useLiquidGlassTabBarPreference(): boolean | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Applies immediately (every reader re-renders) and persists in the background. */
export function setLiquidGlassTabBarPreference(next: boolean): void {
  enabled = next;
  emit();
  if (Platform.OS !== 'ios') return;
  SecureStore.setItemAsync(KEY, next ? '1' : '0').catch(() => {
    // Still applied for this session; nothing useful to tell the user.
  });
}
