import TabCreateActiveIcon from '@/assets/images/tab-create-active.svg';
import TabCreateIcon from '@/assets/images/tab-create.svg';
import TabExploreActiveIcon from '@/assets/images/tab-explore-active.svg';
import TabExploreIcon from '@/assets/images/tab-explore.svg';
import TabHomeActiveIcon from '@/assets/images/tab-home-active.svg';
import TabHomeIcon from '@/assets/images/tab-home.svg';
import OrgsTabIcon from '@/app/components/OrgsTabIcon';
import ProfileTabIcon from '@/app/components/ProfileTabIcon';
import { CreateEventProvider } from '@/app/context/CreateEventContext';
import { useAppTheme } from '@/app/context/ThemeContext';
import { TabBarOverlapProvider, useGlassTabBar } from '@/app/lib/glassTabBar';
import { useThemeColors } from '@/app/lib/themeColors';
import { GlassView } from 'expo-glass-effect';
import { Tabs, usePathname } from 'expo-router';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Height of the bar ABOVE the home indicator — the part the icons live in.
 *
 * The bar used to be a flat 72 with paddingBottom: 0, which put the icons
 * inside the ~34pt gesture strip on a home-indicator iPhone. Reaching for
 * Profile and getting the app-switcher instead is the bug bash's "move navbar
 * icons up so the user does not swipe out by accident".
 *
 * Instagram (and every well-behaved iOS tab bar) does the same thing: a fixed
 * content height, plus the device's bottom inset underneath it as padding, so
 * the icons sit clear of the indicator rather than sharing space with it.
 */
const TAB_BAR_CONTENT_HEIGHT = 64;

/** Floor for devices with no inset, so the bar is still taller than it was. */
const MIN_BOTTOM_PADDING = 10;

// The tab bar sits above every screen, so leaving it white was the most
// visible thing dark mode missed. The icons are SVGs that used to carry their
// own greys and oranges; they now paint with `currentColor` and take the tint
// from here, which is why a single `color` prop is enough to flip all eight.
//
// The active icons are SOLID; the inactive ones are outlines. They used to be
// the same artwork in two colours — three of the four -active files were
// byte-identical to their inactive twin — so on a small screen, in sunlight, the
// only thing separating "you are here" from "you are not" was a hue shift on a
// 1.6pt stroke. Weight reads at a glance in a way colour does not, and it keeps
// working for the ~8% of men with a red-green deficiency.
export default function TabsLayout() {
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  // Liquid Glass on iOS 26+ (LOOP-328). The glass bar floats over the screen
  // so content scrolls under it; the solid bar below is untouched, so older
  // iOS, Android, web and Reduce Transparency get exactly what they had.
  const glass = useGlassTabBar();
  const { isDark } = useAppTheme();

  const active = colors.accent;
  // Over glass the bar shows whatever is scrolling underneath, and inkMuted's
  // outlines disappear over a bright flyer; inkSecondary keeps them readable.
  // The solid bar keeps inkMuted.
  const inactive = glass ? colors.inkSecondary : colors.inkMuted;

  const bottomPadding = Math.max(insets.bottom, MIN_BOTTOM_PADDING);
  const barHeight = TAB_BAR_CONTENT_HEIGHT + bottomPadding;

  // "See all" (/view-all) is a buttonless tab so the bar stays on screen, but it
  // is not one of the items, so no icon would otherwise be lit. It is mostly
  // reached from Home, so Home is the one that reads as "you are here".
  const onViewAll = usePathname() === '/view-all';

  return (
    <CreateEventProvider>
      <TabBarOverlapProvider value={glass ? barHeight : 0}>
        <Tabs
          // See all opens from both Home and Explore, and its back arrow is
          // router.back(). The default ('firstRoute') sends every back to Home,
          // so leaving Explore's "Trending this week" grid dumped you on the wrong
          // tab; 'history' returns to whichever tab opened it.
          backBehavior="history"
          screenOptions={{
            headerShown: false,
            tabBarShowLabel: false,
            tabBarActiveTintColor: 'transparent',
            tabBarInactiveTintColor: 'transparent',
            tabBarStyle: glass
              ? {
                  // Floats, so screens scroll under the glass. Each tab screen
                  // adds useTabBarOverlap() to its bottom padding to keep its
                  // last items clear of the bar.
                  position: 'absolute',
                  backgroundColor: 'transparent',
                  borderTopWidth: 0,
                  elevation: 0,
                  height: barHeight,
                  paddingTop: 6,
                  paddingBottom: bottomPadding,
                }
              : {
                  // Surface, not background: the bar is raised off the page in both
                  // themes, and in dark that separation is the only thing giving it
                  // an edge beyond the hairline.
                  backgroundColor: colors.surface,
                  borderTopColor: colors.divider,
                  height: barHeight,
                  paddingTop: 6,
                  // The inset, as padding rather than height, is what lifts the icons
                  // out of the gesture strip instead of just making the bar bigger.
                  paddingBottom: bottomPadding,
                },
            // The app's own theme, not 'auto': someone who picked Light in
            // Settings on a phone in dark mode gets light glass.
            tabBarBackground: glass
              ? () => (
                  <GlassView
                    style={StyleSheet.absoluteFill}
                    glassEffectStyle="regular"
                    colorScheme={isDark ? 'dark' : 'light'}
                  />
                )
              : undefined,
            tabBarItemStyle: {
              paddingVertical: 0,
            },
            tabBarIconStyle: {
              width: 42,
              height: 42,
            },
          }}
        >
          <Tabs.Screen
            name="home"
            options={{
              tabBarIcon: ({ focused }) =>
                focused || onViewAll ? (
                  <TabHomeActiveIcon width={42} height={39} color={active} />
                ) : (
                  <TabHomeIcon width={42} height={39} color={inactive} />
                ),
            }}
          />

          <Tabs.Screen
            name="explore"
            options={{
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
            name="orgs"
            options={{
              tabBarIcon: ({ focused }) => (
                <OrgsTabIcon focused={focused} color={focused ? active : inactive} />
              ),
            }}
          />

          <Tabs.Screen
            name="create"
            options={{
              tabBarIcon: ({ focused }) =>
                focused ? (
                  <TabCreateActiveIcon width={42} height={38} color={active} />
                ) : (
                  <TabCreateIcon width={42} height={38} color={inactive} />
                ),
            }}
          />

          <Tabs.Screen
            name="profile"
            options={{
              tabBarIcon: ({ focused }) => (
                <ProfileTabIcon focused={focused} activeColor={active} inactiveColor={inactive} />
              ),
            }}
          />

          {/* The See all grid. In the tabs so the bar stays visible. Its URL is
            still /view-all — the (tabs) group is not part of the path.

            NOT `href: null`. Since expo-router 58 that marks the tab `hidden`,
            and focusing a hidden tab immediately `replace`s to the first visible
            one (useVisibleTabsWithRedirect) — so every "See all" tap opened the
            grid for a frame and bounced back to Home. Instead the route stays a
            visible tab as far as the router is concerned, and simply draws no
            button and takes no room in the bar. */}
          <Tabs.Screen
            name="view-all"
            options={{
              tabBarButton: () => null,
              tabBarItemStyle: { display: 'none' },
            }}
          />
        </Tabs>
      </TabBarOverlapProvider>
    </CreateEventProvider>
  );
}
