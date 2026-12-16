import { CreateEventProvider } from '@/app/context/CreateEventContext';
import { TabBarOverlapProvider } from '@/app/lib/glassTabBar';
import { useThemeColors } from '@/app/lib/themeColors';
import { NativeTabs } from 'expo-router/native-tabs';
import { Platform } from 'react-native';

// The system tab bar (iOS + Android). Web has its own file, _layout.web.tsx —
// see the note there for why it keeps the JS bar.
//
// This replaced a JS <Tabs> bar with an expo-glass-effect GlassView behind it
// (LOOP-328). That imitated Liquid Glass but wasn't it: it couldn't float as
// the inset pill, didn't do press-and-hold-then-slide between tabs, and every
// bit of its sizing (content height, home-indicator padding, Reduce
// Transparency fallback) was ours to get right. NativeTabs hands the whole
// thing to UITabBarController (via react-native-screens), so:
//  - iOS 26+: the real floating glass pill, with the drag-to-switch gesture,
//    and the system's own Reduce Transparency / Increase Contrast handling.
//  - iOS < 26: the standard translucent bar, same as any system app.
//  - Android: Material 3 bottom navigation, using the `md` icons.
//
// Light/dark: the native bar follows the app's appearance, not ours directly.
// That still matches the Settings toggle, because ThemeContext's manual choice
// goes through Appearance.setColorScheme (app-wide override) on native.
//
// Each tab except Create is a Stack, so pushed screens (org console, event
// detail, profiles, See all) keep the bar visible — see
// (home,explore,orgs,profile)/_layout.tsx.
export default function TabsLayout() {
  const colors = useThemeColors();

  // iOS only: turn OFF the "first scroll view gets automatic content insets"
  // behaviour. It only finds a scroll view down the subviews[0] chain, so it
  // hits some screens and misses most, and where it hits it doubles the
  // padding useTabBarOverlap() already adds. glassTabBar.tsx has the details.
  // On Android the same flag would remove the bottom SafeAreaView that keeps
  // content above the Material bar, so it stays on there.
  const disableAutomaticContentInsets = Platform.OS === 'ios';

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
            <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} md="home" />
            <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          <NativeTabs.Trigger
            name="(explore)"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon
              sf={{ default: 'safari', selected: 'safari.fill' }}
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
            <NativeTabs.Trigger.Icon
              sf={{ default: 'person.3', selected: 'person.3.fill' }}
              md="groups"
            />
            <NativeTabs.Trigger.Label>Orgs</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          <NativeTabs.Trigger
            name="create"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon
              sf={{ default: 'plus.square', selected: 'plus.square.fill' }}
              md="add_box"
            />
            <NativeTabs.Trigger.Label>Create</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>

          <NativeTabs.Trigger
            name="(profile)"
            disableAutomaticContentInsets={disableAutomaticContentInsets}
          >
            <NativeTabs.Trigger.Icon
              sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }}
              md="account_circle"
            />
            <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>
        </NativeTabs>
      </TabBarOverlapProvider>
    </CreateEventProvider>
  );
}
