// Shown after a successful report submission. Confirms receipt and gives
// the user a clean "Return Home" exit (instead of leaving them on the
// event they just reported, which is now hidden for them anyway).

import { useGoToTab } from '@/app/lib/openInTabs';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function ReportSuccessScreen() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const goToTab = useGoToTab();

  // This screen sits in whichever tab's stack opened the event, on top of
  // [tab, event detail, report-success]. A replace to /home used to swap it
  // for a fresh Home on the root stack; inside a tab stack it would leave the
  // reported event underneath and a second Home on top. Instead: pop this
  // tab's stack back to its root (the event is hidden for this user now, so
  // nothing in it is worth returning to), then go to Home's root.
  const goHome = () => {
    router.dismissAll();
    goToTab('home');
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={styles.container}>
        <View style={styles.checkCircle}>
          <Text style={styles.checkMark}>✓</Text>
        </View>

        <Text style={styles.body}>
          Thanks for your report. We’re reviewing it, and we’ll let you know if we take it down.
        </Text>

        <Pressable accessibilityRole="button" onPress={goHome} style={styles.button}>
          <Text style={styles.buttonText}>RETURN HOME</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const makeStyles = (c: ThemeColors) => ({
  container: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: 32,
  },
  checkCircle: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: c.brand,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginBottom: 32,
  },
  checkMark: {
    color: '#fff',
    fontSize: 44,
    fontWeight: '700' as const,
    lineHeight: 48,
  },
  body: {
    fontSize: 18,
    color: c.ink,
    textAlign: 'center' as const,
    lineHeight: 26,
    marginBottom: 40,
  },
  button: {
    backgroundColor: c.brand,
    paddingHorizontal: 32,
    paddingVertical: 14,
    borderRadius: 8,
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700' as const,
    letterSpacing: 1,
  },
});
