import TabCreateActiveIcon from '@/assets/images/tab-create-active.svg';
import TabCreateIcon from '@/assets/images/tab-create.svg';
import TabExploreActiveIcon from '@/assets/images/tab-explore-active.svg';
import TabExploreIcon from '@/assets/images/tab-explore.svg';
import TabHomeActiveIcon from '@/assets/images/tab-home-active.svg';
import TabHomeIcon from '@/assets/images/tab-home.svg';
import OrgsTabIcon from '@/app/components/OrgsTabIcon';
import ProfileTabIcon from '@/app/components/ProfileTabIcon';
import { useThemeColors } from '@/app/lib/themeColors';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReduceMotion } from '@/app/lib/motion';

// The CLASSIC tab bar: expo-router's JS <Tabs> with our SVG icons on a solid
// surface. It is what every platform had before native tabs (LOOP-328), and
// it is still what shows wherever the system Liquid Glass bar doesn't:
//  - web, always (app/(tabs)/_layout.web.tsx — NativeTabs on web is a
//    text-only pill pinned to the top of the page);
//  - iOS < 26 and Android, and iOS 26+ with the Settings switch off or Reduce
//    Transparency on (app/(tabs)/_layout.tsx, via useGlassTabBar()).
// One component so those two layouts can't drift apart.
//
// It renders the tab ROUTES, not just a bar: the <Tabs.Screen> names below are
// resolved against whichever _layout file mounts this component (expo-router
// reads the route node from context, not from this file's path), so it must
// only be rendered from app/(tabs)/_layout*.tsx. The names are the group
// folders — (home), (explore), (orgs), (profile) — plus the plain create.tsx:
// expo-router treats a group folder with its own _layout as a single screen,
// which is exactly how the JS Tabs and NativeTabs both see them, so route
// names (and app/lib/openInTabs.ts, which reads them off the navigation
// state) are identical under either bar.
//
// The bar takes its own space (not position: absolute), so useTabBarOverlap()
// must be 0 under it: the caller does NOT wrap this in TabBarOverlapProvider,
// and that context defaults to "doesn't overlap".
//
// CreateEventProvider is left to the caller, so a layout that swaps between
// this and the native bar keeps one provider (and a half-filled Create form)
// across the swap.

/**
 * Height of the bar ABOVE the home indicator — the part the icons live in.
 *
 * The bar used to be a flat 72 with paddingBottom: 0, which put the icons
 * inside the ~34pt gesture strip on a home-indicator iPhone (and in Safari's
 * bottom toolbar zone on web). A fixed content height, plus the bottom inset
 * underneath as padding, keeps the icons clear of it.
 */
const TAB_BAR_CONTENT_HEIGHT = 64;

/** Floor for devices with no inset, so the bar is still taller than it was. */
const MIN_BOTTOM_PADDING = 10;

// The icons are SVGs that paint with `currentColor` and take the tint from
// here, which is why a single `color` prop is enough to flip them for dark
// mode.
//
// The active icons are SOLID; the inactive ones are outlines. They used to be
// the same artwork in two colours — so on a small screen, in sunlight, the
// only thing separating "you are here" from "you are not" was a hue shift on a
// 1.6pt stroke. Weight reads at a glance in a way colour does not, and it keeps
// working for the ~8% of men with a red-green deficiency.
export default function ClassicTabBarLayout() {
  const colors = useThemeColors();
  const reduceMotion = useReduceMotion();
  const insets = useSafeAreaInsets();

  const active = colors.accent;
  const inactive = colors.inkMuted;

  const bottomPadding = Math.max(insets.bottom, MIN_BOTTOM_PADDING);

  return (
    <Tabs
      // Switching tabs and then pressing Back (the browser's, or Android's)
      // should return to the tab you came from, not always to Home
      // ('firstRoute'). Same as the native bar's backBehavior.
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        // A soft cross-fade between tabs (the JS bar's default is an abrupt cut);
        // none at all when the OS asks for reduced motion.
        animation: reduceMotion ? 'none' : 'fade',
        tabBarShowLabel: false,
        tabBarActiveTintColor: 'transparent',
        tabBarInactiveTintColor: 'transparent',
        tabBarStyle: {
          // Surface, not background: the bar is raised off the page in both
          // themes, and in dark that separation is the only thing giving it
          // an edge beyond the hairline.
          backgroundColor: colors.surface,
          borderTopColor: colors.divider,
          height: TAB_BAR_CONTENT_HEIGHT + bottomPadding,
          paddingTop: 6,
          // The inset, as padding rather than height, is what lifts the icons
          // out of the gesture strip instead of just making the bar bigger.
          paddingBottom: bottomPadding,
        },
        tabBarItemStyle: {
          paddingVertical: 0,
        },
        tabBarIconStyle: {
          width: 42,
          height: 42,
        },
      }}
    >
      {/* See all, event detail and the rest are pushed INSIDE these stacks,
          so whichever tab opened them stays lit. The old bar needed a
          pathname check to light Home on /view-all; that is gone. */}
      <Tabs.Screen
        name="(home)"
        options={{
          title: 'Home',
          tabBarIcon: ({ focused }) =>
            focused ? (
              <TabHomeActiveIcon width={42} height={39} color={active} />
            ) : (
              <TabHomeIcon width={42} height={39} color={inactive} />
            ),
        }}
      />

      <Tabs.Screen
        name="(explore)"
        options={{
          title: 'Explore',
          tabBarIcon: ({ focused }) =>
            focused ? (
              <TabExploreActiveIcon width={42} height={38} color={active} />
            ) : (
              <TabExploreIcon width={42} height={38} color={inactive} />
            ),
        }}
      />

      {/* Orgs (LOOP-330), between Explore and Create per the design's
          Home · Explore · Orgs · Create · Profile order. */}
      <Tabs.Screen
        name="(orgs)"
        options={{
          title: 'Orgs',
          tabBarIcon: ({ focused }) => (
            <OrgsTabIcon focused={focused} color={focused ? active : inactive} />
          ),
        }}
      />

      <Tabs.Screen
        name="create"
        options={{
          title: 'Create',
          tabBarIcon: ({ focused }) =>
            focused ? (
              <TabCreateActiveIcon width={42} height={38} color={active} />
            ) : (
              <TabCreateIcon width={42} height={38} color={inactive} />
            ),
        }}
      />

      <Tabs.Screen
        name="(profile)"
        options={{
          title: 'Profile',
          tabBarIcon: ({ focused }) => (
            <ProfileTabIcon focused={focused} activeColor={active} inactiveColor={inactive} />
          ),
        }}
      />
    </Tabs>
  );
}
