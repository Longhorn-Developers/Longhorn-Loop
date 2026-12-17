// Motion in one place: the OS Reduce Motion setting, the timings the app
// animates with, and which transition screens use when they push.
//
// Same idea as haptics.ts — screens say what they want and this file owns the
// numbers, so the feel of the whole app can be retuned here.
//
// WHAT REDUCE MOTION COVERS, AND WHAT IT ALREADY DID FOR US
//   - react-native-reanimated (4.x) respects the OS setting by default:
//     withTiming / withSpring / layout animations jump straight to their end
//     value when Reduce Motion is on (ReduceMotion.System is the default). The
//     step bars, sheets, drawers and swipe rows use it, so they need nothing.
//   - React Native's own `Animated` does NOT. Every use of it has to ask this
//     hook, which is the reason this file exists.
//   - iOS navigation: UIKit swaps the push slide for a cross-fade by itself
//     when Reduce Motion is on, so iOS keeps the native transition untouched.
//     Android does not, so Android is switched to a fade here.

import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/** Whether the OS asks apps to cut back on motion. Live: updates if toggled. */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (!cancelled) setReduce(enabled);
      })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  return reduce;
}

/**
 * The app's standard durations, in ms. Short for small state changes, longer for
 * things that travel. Nothing here is a hard rule; it is where new animations
 * should look first so they stay in step with each other.
 */
export const MOTION = {
  /** A control changing state: a chevron turning, a chip filling. */
  fast: 150,
  /** Something appearing or leaving: a toast, a notice, a sheet. */
  base: 250,
  /** Something that travels or introduces a screen. */
  slow: 350,
} as const;

/** `ms` normally, 0 when the user has asked for less motion. */
export function motionMs(ms: number, reduce: boolean): number {
  return reduce ? 0 : ms;
}

export type StackAnimation = 'default' | 'fade' | 'slide_from_right';

/**
 * The `animation` option for every navigation stack, so a push feels the same
 * wherever it happens.
 *
 * iOS keeps the native push ('default'): it is what people expect, it carries
 * the swipe-back gesture, and the OS already turns it into a cross-fade under
 * Reduce Motion. Android pushes from the right — the same direction — and
 * fades instead when Reduce Motion is on.
 */
export function useStackAnimation(): StackAnimation {
  const reduce = useReduceMotion();
  if (Platform.OS === 'ios') return 'default';
  return reduce ? 'fade' : 'slide_from_right';
}
