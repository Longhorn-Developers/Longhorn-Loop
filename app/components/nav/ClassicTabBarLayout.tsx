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
import { Platform } from 'react-native';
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

/**
 * Floor for devices with no inset, so the bar is still taller than it was.
 * These two are now the Android / web values; iOS uses the IOS_* pair below.
 */
const MIN_BOTTOM_PADDING = 10;

/**
 * iOS-only content height and inset floor — i.e. the classic bar as people on
 * iOS < 26 see it (and anyone on 26+ with the glass switch off or Reduce
 * Transparency on: on iOS this component only mounts when the system glass bar
 * doesn't, see app/(tabs)/_layout.tsx, and the home indicator is the same
 * 34pt strip either way, so they get the same fix).
 *
 * WHY THE ICONS SAT HIGH. The JS tab item is laid out `justifyContent:
 * 'flex-start'` (expo-router's bottom-tabs `tabVerticalUiKit`), so the 42pt
 * icon box hangs from the TOP of the content area instead of centring in it.
 * With a 64pt content height and paddingTop 6 that left 64 - 6 - 42 = 16pt of
 * dead space under the icons before the inset even started: on a Face ID
 * iPhone (insets.bottom = 34) the icon box ended 34 + 16 = 50pt above the
 * screen edge, in a 98pt bar. A stock pre-glass UITabBar is 49 + 34 = 83pt
 * with its glyphs and labels ending just above the inset — hence "a little
 * high" next to every other app.
 *
 * 56 trims that dead space from 16pt to 8pt, so the icons drop 8pt (box now
 * ends 34 + 8 = 42pt up; bar 90pt) and still sit WHOLLY above the inset. The
 * inset itself is untouched as paddingBottom: the home indicator is a 5pt bar
 * ~8pt off the edge, so keeping the full 34pt under the icons leaves ~21pt of
 * clearance and the swipe-up gesture never lands on a tab.
 *
 * Android and web keep 64/10. Their item layout has the same flex-start gap,
 * but the complaint (and the measuring) was iOS, and Android's gesture /
 * 3-button nav insets differ enough to want their own look.
 */
const IOS_TAB_BAR_CONTENT_HEIGHT = 56;

/**
 * Home-button iPhones (SE, 8) report insets.bottom = 0, so this floor is the
 * whole gap between the bar's bottom edge and the screen's. 6pt plus the 8pt
 * left under the icon box keeps the glyphs and their baked-in labels ~14pt off
 * the edge — down from 10 + 16 = 26pt, but nowhere near touching it.
 */
const IOS_MIN_BOTTOM_PADDING = 6;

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

  const isIOS = Platform.OS === 'ios';
  const contentHeight = isIOS ? IOS_TAB_BAR_CONTENT_HEIGHT : TAB_BAR_CONTENT_HEIGHT;
  const bottomPadding = Math.max(
    insets.bottom,
    isIOS ? IOS_MIN_BOTTOM_PADDING : MIN_BOTTOM_PADDING,
  );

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
          height: contentHeight + bottomPadding,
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
