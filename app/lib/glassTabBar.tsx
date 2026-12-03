// Liquid Glass tab bar (LOOP-328): when to use it, and how much of a screen it
// covers.
//
// On iOS 26+ the bottom tab bar is drawn as Liquid Glass and floats over the
// screen, so content scrolls underneath it. Everywhere else (older iOS,
// Android, web) and whenever the user has turned on Reduce Transparency, the
// bar stays the solid one it has always been and takes its own space.
//
// A floating bar covers the bottom of every tab screen, so each screen has to
// add that height to its bottom padding or its last items sit behind the bar.
// The tab layout knows the height; the screens don't. TabBarOverlapProvider
// carries it down: the bar's height when it floats, 0 when it is solid, so a
// screen can always write `paddingBottom: 32 + useTabBarOverlap()` and get
// exactly today's layout on the solid path.

import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/**
 * True when the tab bar should be Liquid Glass: iOS, a build and an OS that
 * support it (isLiquidGlassAvailable checks both), and Reduce Transparency off.
 * Follows Reduce Transparency live, so turning it on mid-session drops back to
 * the solid bar.
 */
export function useGlassTabBar(): boolean {
  const supported = Platform.OS === 'ios' && isLiquidGlassAvailable();
  // Solid until the OS answers, so someone with Reduce Transparency on never
  // sees a frame of glass at launch.
  const [reduceTransparency, setReduceTransparency] = useState(true);

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    AccessibilityInfo.isReduceTransparencyEnabled().then((enabled) => {
      if (!cancelled) setReduceTransparency(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener(
      'reduceTransparencyChanged',
      setReduceTransparency,
    );
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [supported]);

  return supported && !reduceTransparency;
}

const TabBarOverlapContext = createContext(0);

/** Set by the tab layout: the floating bar's height, or 0 when the bar is solid. */
export function TabBarOverlapProvider({ value, children }: { value: number; children: ReactNode }) {
  return <TabBarOverlapContext.Provider value={value}>{children}</TabBarOverlapContext.Provider>;
}

/**
 * How much of the bottom of a tab screen the tab bar covers. Add it to the
 * screen's bottom padding. 0 when the bar is solid (and outside the tabs).
 */
export function useTabBarOverlap(): number {
  return useContext(TabBarOverlapContext);
}
