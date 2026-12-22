import ClassicTabBarLayout from '@/app/components/nav/ClassicTabBarLayout';
import { useProfileTabAvatarImage } from '@/app/components/nav/ProfileTabAvatarImage';
import { CreateEventProvider } from '@/app/context/CreateEventContext';
import { TabBarOverlapProvider, useGlassTabBar } from '@/app/lib/glassTabBar';
import { useThemeColors } from '@/app/lib/themeColors';
import { NativeTabs } from 'expo-router/native-tabs';
import { Platform } from 'react-native';

// iOS + Android. Web has its own file, _layout.web.tsx — see the note there
// for why it always uses the JS bar.
//
// TWO BARS, ONE PICKED AT RUNTIME (useGlassTabBar in app/lib/glassTabBar.tsx):
//  - iOS 26+, with Settings > Preferences > "Liquid Glass tab bar" on (the
//    default) and Reduce Transparency off: the system bar below (NativeTabs).
//  - everything else — iOS < 26, Android, the switch off, Reduce
//    Transparency on: ClassicTabBarLayout, the JS bar exactly as it was before
//    native tabs. On iOS < 26 NativeTabs would only give the plain system bar
//    and on Android a Material bar, neither of which matches the app's own
//    icons; the native bar earns its place only where it brings Liquid Glass.
//
// Switching swaps one navigator component for the other. Navigation state in
// this expo-router is held globally, keyed by the (tabs) route, and both
// navigators are TabRouters, so the focused tab and each tab's stack should
// carry across; if a future expo-router stops doing that, the cost is the
// tabs resetting to Home once, on a switch the user just made in Settings.
// Acceptable for a rarely-touched preference.
//
// The notes below are about the system bar.
//
// This replaced a JS <Tabs> bar with an expo-glass-effect GlassView behind it
// (LOOP-328). That imitated Liquid Glass but wasn't it: it couldn't float as
// the inset pill, didn't do press-and-hold-then-slide between tabs, and every
// bit of its sizing (content height, home-indicator padding, Reduce
// Transparency fallback) was ours to get right. NativeTabs hands the whole
// thing to UITabBarController (via react-native-screens): the real floating
// glass pill, with the drag-to-switch gesture and the system's own Increase
// Contrast handling. (The `md` icons below are kept so the native bar still
// renders sensibly if it is ever re-enabled on Android.)
//
// ICONS ARE OUR OWN ARTWORK, not SF Symbols (LOOP-396). The bar first shipped
// with house / safari / person.3 / plus.square / person.crop.circle, which
// read as a different app next to the classic bar: the Home house changed
// shape, Create lost its four-square grid, and Profile stopped showing your
// picture. The glyphs are now PNG exports of the classic bar's SVGs (see
// scripts/render-native-tab-icons.mjs for why PNG, and how to regenerate),
// passed as template images so the system still tints them — accent when
// selected, its own legibility-tuned grey otherwise — and the outline /
// filled pairs keep the classic bar's "solid means you are here" rule.
// Profile is your avatar, snapshotted into a round image by
// useProfileTabAvatarImage (that file explains why it can't just be the URL).
//
// Light/dark: the native bar follows the app's appearance, not ours directly.
// That still matches the Settings toggle, because ThemeContext's manual choice
// goes through Appearance.setColorScheme (app-wide override) on native.
//
// Each tab except Create is a Stack, so pushed screens (org console, event
// detail, profiles, See all) keep the bar visible — see
// (home,explore,orgs,profile)/_layout.tsx.
// Outline when not selected, solid when selected — the classic bar's pairs.
// Static requires so Metro bundles the @2x / @3x variants.
const TAB_ICONS = {
  home: {
    default: require('@/assets/images/native-tabs/home.png'),
    selected: require('@/assets/images/native-tabs/home-active.png'),
  },
  explore: {
    default: require('@/assets/images/native-tabs/explore.png'),
    selected: require('@/assets/images/native-tabs/explore-active.png'),
  },
  orgs: {
    default: require('@/assets/images/native-tabs/orgs.png'),
    selected: require('@/assets/images/native-tabs/orgs-active.png'),
  },
  create: {
    default: require('@/assets/images/native-tabs/create.png'),
    selected: require('@/assets/images/native-tabs/create-active.png'),
  },
  profile: {
    default: require('@/assets/images/native-tabs/profile.png'),
    selected: require('@/assets/images/native-tabs/profile-active.png'),
  },
};

export default function TabsLayout() {
  const colors = useThemeColors();

  // iOS only: turn OFF the "first scroll view gets automatic content insets"
  // behaviour. It only finds a scroll view down the subviews[0] chain, so it
  // hits some screens and misses most, and where it hits it doubles the
  // padding useTabBarOverlap() already adds. glassTabBar.tsx has the details.
  // (On Android the same flag would remove the bottom SafeAreaView that keeps
  // content above the Material bar, so it would stay on there — moot while
  // Android always gets the classic bar, but kept in case that changes.)
  const disableAutomaticContentInsets = Platform.OS === 'ios';

  const glass = useGlassTabBar();

  // Called unconditionally (hooks), though only the glass branch uses it. The
  // ring colours mirror ProfileTabIcon: accent when selected, muted otherwise.
  const avatar = useProfileTabAvatarImage({
    activeColor: colors.accent,
    inactiveColor: colors.inkMuted,
  });

  // Still reading the stored switch / Reduce Transparency (one async tick on
  // iOS 26+ only; everywhere else the answer is synchronous). Rendering
  // nothing for that tick, under the splash, beats mounting the wrong
  // navigator and swapping it straight away.
  if (glass === null) return null;

  // CreateEventProvider sits above the choice so a half-filled Create form
  // survives flipping the switch.
  if (!glass) {
    return (
      <CreateEventProvider>
        {/* No TabBarOverlapProvider: the classic bar takes its own space, so
            useTabBarOverlap() must stay 0 or screens get double padding. */}
        <ClassicTabBarLayout />
      </CreateEventProvider>
    );
  }

  return (
    <CreateEventProvider>
      {/* On iOS the bar is drawn over the screens and reported as bottom safe
          area, so useTabBarOverlap() reads it from there. */}
      <TabBarOverlapProvider overlaps={Platform.OS === 'ios'}>
        {/* tintColor is the selected icon + label. Unselected stays the
            system grey: over glass that is tuned by the OS to stay legible
            whatever is scrolling underneath, which our own inkMuted was not. */}
        <NativeTabs tintColor={colors.accent} backBehavior="history">
          <NativeTabs.Trigger
            name="(home)"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon src={TAB_ICONS.home} renderingMode="template" md="home" />
            <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          <NativeTabs.Trigger
            name="(explore)"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon
              src={TAB_ICONS.explore}
              renderingMode="template"
              md="explore"
            />
            <NativeTabs.Trigger.Label>Explore</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          {/* Orgs (LOOP-330), between Explore and Create per the design's
              Home · Explore · Orgs · Create · Profile order. */}
          <NativeTabs.Trigger
            name="(orgs)"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon src={TAB_ICONS.orgs} renderingMode="template" md="groups" />
            <NativeTabs.Trigger.Label>Orgs</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          <NativeTabs.Trigger
            name="create"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon src={TAB_ICONS.create} renderingMode="template" md="add_box" />
            <NativeTabs.Trigger.Label>Create</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          <NativeTabs.Trigger
            name="(profile)"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            {avatar.src ? (
              // A photograph must keep its colours, so "original", not
              // template; the ring baked into each image marks selection.
              <NativeTabs.Trigger.Icon
                src={avatar.src}
                renderingMode="original"
                md="account_circle"
              />
            ) : (
              <NativeTabs.Trigger.Icon
                src={TAB_ICONS.profile}
                renderingMode="template"
                md="account_circle"
              />
            )}
            <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>
        </NativeTabs>
        {avatar.renderer}
      </TabBarOverlapProvider>
    </CreateEventProvider>
  );
}
