// Which tab bar is showing, and how much of a tab screen it covers (LOOP-328).
//
// Two bars exist (see app/(tabs)/_layout.tsx):
//  - the SYSTEM bar (expo-router NativeTabs, drawn by UITabBarController) —
//    only on iOS 26+, where it is the floating Liquid Glass pill, and only
//    while the user hasn't turned it off in Settings or turned on Reduce
//    Transparency. useGlassTabBar() below decides.
//  - the CLASSIC JS bar (app/components/nav/ClassicTabBarLayout.tsx) —
//    everywhere else: iOS < 26, Android, web. It is solid and takes its own
//    space, exactly as before native tabs.
//
// On the system bar the screen's view runs to the bottom of the display and
// the bar sits on top of it, so a screen has to pad its last items clear of
// the bar or they end up behind it.
//
// UIKit already knows how tall that is: it reports the bar as part of the
// tab's bottom SAFE AREA. NativeTabs wraps every tab in its own
// SafeAreaProvider, and the stack inside a tab reuses it, so inside a tab
// `useSafeAreaInsets().bottom` is "tab bar + home indicator". That is exactly
// what the old hand-sized glass bar exposed here (its height, indicator
// included), so every `paddingBottom: 32 + useTabBarOverlap()` still lands in
// the same place without the screens changing.
//
// Why not let native tabs do it? NativeTabs can switch on
// contentInsetAdjustmentBehavior for "the first scroll view" of a tab, but it
// finds that scroll view by walking subviews[0] only. Our screens open with a
// SafeAreaView, a header and THEN the ScrollView, and the stack inside each
// tab adds more layers, so it would catch some screens and miss others — and
// where it caught one, it would add the bar a second time on top of this
// padding. The layout turns it off on iOS (disableAutomaticContentInsets) so
// there is exactly one source for the number: this hook.
//
// Everywhere else this is 0:
//  - The classic bar (iOS < 26, Android, web, or glass switched off): it is
//    not absolutely positioned, so the screen already ends at its top edge.
//    Adding its height too would double the padding. The classic layout
//    simply doesn't mount TabBarOverlapProvider, and the default is false.
//  - Outside the tabs (settings, onboarding): no bar to clear.

import { useLiquidGlassTabBarPreference } from '@/app/lib/glassTabBarPreference';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Can this device show the system glass bar at all? iOS 26 or later, and a
 * build that has it.
 *
 * Two checks because each misses a case. Platform.Version is the OS ("26.1"
 * as a string on iOS); isLiquidGlassAvailable() (expo-glass-effect, what
 * LOOP-328's original useGlassTabBar used) also checks that the binary was
 * built against the iOS 26 SDK — an app built with an older Xcode runs on iOS
 * 26 in compatibility mode with the old-style bar. The version check is the
 * cheap, explicit guard; isLiquidGlassAvailable is the one that knows about
 * the build. Constant for the life of the process, so computed once.
 */
export const GLASS_TAB_BAR_SUPPORTED: boolean =
  Platform.OS === 'ios' &&
  parseInt(String(Platform.Version), 10) >= 26 &&
  (() => {
    try {
      return isLiquidGlassAvailable();
    } catch {
      // A missing native module (an old dev client) means no glass.
      return false;
    }
  })();

/**
 * Should the tab layout mount the system glass bar? null while still finding
 * out (the stored Settings choice and the Reduce Transparency answer are both
 * async), and the layout renders nothing for that tick rather than guess:
 * guessing wrong mounts one navigator and immediately swaps it for the other.
 *
 * False whenever:
 *  - the device can't do it (GLASS_TAB_BAR_SUPPORTED) — decided synchronously,
 *    so iOS < 26 / Android never wait;
 *  - the user switched "Liquid Glass tab bar" off in Settings > Preferences;
 *  - Reduce Transparency is on. Kept from LOOP-328's original hook: someone
 *    who asked the OS for less translucency gets the solid classic bar rather
 *    than glass. Followed live, so flipping it mid-session swaps the bar.
 */
export function useGlassTabBar(): boolean | null {
  const preference = useLiquidGlassTabBarPreference();
  const [reduceTransparency, setReduceTransparency] = useState<boolean | null>(null);

  useEffect(() => {
    if (!GLASS_TAB_BAR_SUPPORTED) return;
    let cancelled = false;
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((enabled) => {
        if (!cancelled) setReduceTransparency(enabled);
      })
      .catch(() => {
        if (!cancelled) setReduceTransparency(false);
      });
    const subscription = AccessibilityInfo.addEventListener(
      'reduceTransparencyChanged',
      setReduceTransparency,
    );
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  if (!GLASS_TAB_BAR_SUPPORTED) return false;
  if (preference === false || reduceTransparency === true) return false;
  if (preference === null || reduceTransparency === null) return null;
  return true;
}

const TabBarOverlapContext = createContext(false);

/**
 * Set by the tab layout: true when the tab bar is drawn OVER the screens and
 * reported through the safe area (the iOS system bar), false when it takes
 * its own space (the classic bar).
 */
export function TabBarOverlapProvider({
  overlaps,
  children,
}: {
  overlaps: boolean;
  children: ReactNode;
}) {
  return <TabBarOverlapContext.Provider value={overlaps}>{children}</TabBarOverlapContext.Provider>;
}

/**
 * How much of the bottom of a tab screen the tab bar covers, home indicator
 * included. Add it to the screen's bottom padding. 0 when the bar takes its
 * own space, and outside the tabs.
 *
 * Don't add it to a padding that already uses `useSafeAreaInsets().bottom`:
 * inside a tab on iOS that inset already contains the bar.
 */
export function useTabBarOverlap(): number {
  const overlaps = useContext(TabBarOverlapContext);
  const insets = useSafeAreaInsets();
  return overlaps ? insets.bottom : 0;
}
