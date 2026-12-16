// How much of a tab screen the native tab bar covers (LOOP-328).
//
// The tab bar is the system one now (expo-router NativeTabs, see
// app/(tabs)/_layout.tsx). On iOS it is drawn by UITabBarController: the
// floating Liquid Glass pill on iOS 26+, the classic translucent bar before
// that. Either way the screen's view runs to the bottom of the display and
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
//  - Android: NativeTabs wraps each tab in a bottom-edge SafeAreaView, so the
//    content already ends at the top of the Material bar.
//  - Web: the bar is the JS one (app/(tabs)/_layout.web.tsx) and takes its own
//    space.
//  - Outside the tabs (settings, onboarding): no bar to clear.

import { createContext, useContext, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const TabBarOverlapContext = createContext(false);

/**
 * Set by the tab layout: true when the tab bar is drawn OVER the screens and
 * reported through the safe area (iOS native tabs), false when it takes its
 * own space.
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
