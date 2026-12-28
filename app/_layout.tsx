import AuthGate from './components/AuthGate';
import { Baloo2_400Regular, Baloo2_700Bold } from '@expo-google-fonts/baloo-2';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as NativeSplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, Platform, View } from 'react-native';
import './globals.css';
import AnimatedSplash from './components/AnimatedSplash';
import PolicyNotice from './components/modals/PolicyNotice';
import { OnboardingProvider } from './context/OnboardingContext';
import { ThemeProvider, useAppTheme } from './context/ThemeContext';
import { initMonitoring } from './lib/monitoring';
import PushRegistration from './components/PushRegistration';
import PushTaps from './components/PushTaps';
import { useThemeColors } from './lib/themeColors';
import { useStackAnimation } from '@/app/lib/motion';

// One QueryClient for the whole app. 30s staleTime means same-key queries
// won't refetch within 30s of the last fetch. Mutations still force fresh
// data via queryClient.invalidateQueries().
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

// Refetch stale queries when the app comes back to the foreground.
//
// TanStack's focus signal is the browser's `visibilitychange`, which does not
// exist on iOS / Android, so on native nothing on screen ever refreshed after
// the app sat in the background: an officer who reopened the app to a "1 join
// request" push still saw the list cached before the request existed. This is
// TanStack's documented React Native wiring; web keeps its default listener.
// Only queries past staleTime refetch, so a quick app switch costs nothing.
if (Platform.OS !== 'web') {
  focusManager.setEventListener((handleFocus) => {
    const subscription = AppState.addEventListener('change', (status) => {
      handleFocus(status === 'active');
    });
    return () => subscription.remove();
  });
}

// Prevent the native splash screen from auto-hiding before assets are loaded
NativeSplashScreen.preventAutoHideAsync();

// Crash reporting, started before any screen mounts so an error during the
// first render is still captured. No-op without the SDK or a DSN — see
// lib/monitoring.ts for why that matters.
initMonitoring();

/**
 * The navigator, plus the two themed things that live outside any screen.
 *
 * Split out of RootLayout because both hooks have to run INSIDE ThemeProvider.
 *
 *  - The status bar has no colour of its own; it only chooses whether the
 *    clock and battery glyphs are drawn dark or light. Left alone it draws
 *    dark, which on a dark page is invisible.
 *  - `contentStyle` is the canvas React Navigation paints behind a screen
 *    during a push or pop. It defaults to white, so every transition flashed
 *    white before the dark screen faded in.
 */
function ThemedStack() {
  const { isDark } = useAppTheme();
  const colors = useThemeColors();
  const animation = useStackAnimation();

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          // One push animation for every screen on this stack — see lib/motion.ts.
          animation,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        {/* Entry: FrontPage */}
        <Stack.Screen name="index" />

        {/* Auth flow */}
        <Stack.Screen name="(auth)" />

        {/* Onboarding flow */}
        <Stack.Screen name="(onboarding)" />

        {/* Main tabs — disable swipe back to prevent returning to onboarding.

            Most of what used to be pushed here (the org console, event
            detail, public profiles, See all) now lives in a Stack INSIDE each
            tab, so the tab bar stays visible under it — see
            app/(tabs)/(home,explore,orgs,profile)/_layout.tsx. The URLs did
            not change. What remains below is deliberately full-screen. */}
        <Stack.Screen name="(tabs)" options={{ gestureEnabled: false }} />

        {/* Edit Profile + Past Events, pushed from the Profile tab */}
        <Stack.Screen name="profile/edit" />
        {/* Edit Profile Picture (LOOP-253), pushed from Edit Profile */}
        <Stack.Screen name="profile/edit-picture" />
        <Stack.Screen name="profile/past" />

        {/* Org registration: a one-off full-screen flow from Settings / Orgs. */}
        <Stack.Screen name="org/register" />

        {/* Member check-in (LOOP-366): the door-QR scanner, and the result
            screen the scanner and the longhornloop://checkin/:id?t= deep
            link both land on.

            Kept on the ROOT stack on purpose, so the tab bar is hidden: the
            scanner is a full-screen camera, and it hands off to the result
            with router.replace (so Back never returns to a live camera that
            rescans). A replace from a root screen into a tab's stack would
            push a second tab navigator, so the result screen has to live on
            the same stack as the scanner. */}
        <Stack.Screen name="checkin/scan" />
        <Stack.Screen name="checkin/[eventId]" />
        {/* The member's own pass for an officer to scan ("Scan a member").
            Root stack like the scanner it is reached from. */}
        <Stack.Screen name="checkin/pass" />

        {/* Settings */}
        <Stack.Screen name="settings/index" />
        <Stack.Screen name="settings/preferences" />
        <Stack.Screen name="settings/feedback" />
        {/* Delete Account code confirmation (LOOP-131). */}
        <Stack.Screen name="settings/delete-account" />
        {/* Followed-org notification toggles (LOOP-180, Frame 471). */}
        <Stack.Screen name="settings/followed-orgs" />
        {/* Blocked accounts list with Unblock (Guideline 1.2: blocking must be reversible). */}
        <Stack.Screen name="settings/blocked" />
        {/* LOOP-402 */}
        <Stack.Screen name="settings/moderation" />
        <Stack.Screen name="settings/suspension" />
        <Stack.Screen name="appeal" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  // Each weight is a separate static file with its own family name. React
  // Native can't pick a weight off a single variable font, so a shared family
  // collides and renders one weight everywhere. tailwind maps font-roboto-*
  // onto these.

  const [showAnimatedSplash, setShowAnimatedSplash] = useState(true);

  const [fontsLoaded, fontError] = useFonts({
    'Roboto-Flex': require('../assets/fonts/RobotoFlex-VariableFont.ttf'),
    'Roboto-Flex-Medium': require('../assets/fonts/RobotoFlex-Medium.ttf'),
    'Roboto-Flex-SemiBold': require('../assets/fonts/RobotoFlex-SemiBold.ttf'),
    'Roboto-Flex-Bold': require('../assets/fonts/RobotoFlex-Bold.ttf'),
    // Customize Bevo (Figma "Content" panel: Baloo, 400 Regular) — its own
    // font, distinct from the app's Roboto Flex default.
    'Baloo2-Regular': Baloo2_400Regular,
    'Baloo2-Bold': Baloo2_700Bold,
  });

  // Hide the native splash screen once the font is loaded (or fails)
  useEffect(() => {
    if (fontsLoaded || fontError) {
      NativeSplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  // Prevent rendering anything until the font asset is fully ready
  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <OnboardingProvider>
        <PushRegistration />
        <ThemeProvider>
          {/* The splash floats OVER the navigator rather than replacing it. As
              a ternary it faded out over nothing and the first screen mounted
              cold afterwards — a pop, not a cross-fade. This also lets session
              hydration happen behind the video. */}
          <View className="flex-1">
            <AuthGate>
              <ThemedStack />
            </AuthGate>

            {showAnimatedSplash && <AnimatedSplash onFinish={() => setShowAnimatedSplash(false)} />}
            {/* After the splash: a modal would open on top of the video. */}
            {!showAnimatedSplash && <PolicyNotice />}
            <PushTaps />
          </View>
        </ThemeProvider>
      </OnboardingProvider>
    </QueryClientProvider>
  );
}
