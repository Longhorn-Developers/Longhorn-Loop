// Haptic feedback, with every intensity decision in one place.
//
// Call sites say WHAT happened (`tap`, `success`), never how hard to buzz, so
// the feel of the whole app can be retuned here without touching a screen. The
// guidance behind the choices: keep it subtle. A light impact for routine taps
// (save, follow), a selection tick for picking among options, and the
// notification patterns only for OUTCOMES (something succeeded, something is
// about to be destroyed) — a buzz on every tap stops meaning anything.
//
// Safe to call anywhere:
//   - web has no haptics engine, so every function is a no-op there;
//   - simulators and some Android devices reject the call, which must never
//     surface as an error or an unhandled rejection, so each one swallows it.
//
// Fire-and-forget on purpose: they return nothing and are never awaited, so a
// slow vibration motor can't delay the thing the user actually tapped.

import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

const supported = Platform.OS !== 'web';

function run(play: () => Promise<void>): void {
  if (!supported) return;
  play().catch(() => {});
}

/**
 * A routine tap: save, follow, a switch — and, since the tap-haptics pass, the
 * app's main navigation taps too (opening an event, a map pin, "See all", an
 * org tile, focusing a search bar, the shared Primary/Outlined buttons). Kept
 * at Light so a tick on every one of those still reads as texture, not noise.
 */
export function tap(): void {
  run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
}

/** Choosing among options: a chip, a picker row, a segment. */
export function select(): void {
  run(() => Haptics.selectionAsync());
}

/** Something worked and the user should feel it land: RSVP, a posted event. */
export function success(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
}

/** About to do something hard to undo, or an outcome that needs care. */
export function warning(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
}

/** It failed: a wrong code, a rejected action. */
export function error(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
}
