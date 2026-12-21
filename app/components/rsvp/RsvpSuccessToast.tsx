// "You're going!" toast shown after a successful RSVP.
// Auto-dismisses after 3 seconds. X button dismisses early.

import CelebrationIcon from '@/assets/images/celebration.svg';
import XCloseIcon from '@/assets/images/x-close.svg';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { FONT } from '@/app/lib/typography';
import { MIN_TAP_TARGET } from '@/app/lib/sizing';
import { useAnimatedValue } from '@/app/lib/useAnimatedValue';
import React, { useEffect, useMemo } from 'react';
import { Animated, Easing, Pressable, Text, View } from 'react-native';
import { motionMs, useReduceMotion } from '@/app/lib/motion';

interface RsvpSuccessToastProps {
  visible: boolean;
  eventTitle: string;
  onClose: () => void;
}

const AUTO_DISMISS_MS = 3000;

export default function RsvpSuccessToast({ visible, eventTitle, onClose }: RsvpSuccessToastProps) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const opacity = useAnimatedValue(0);
  const translateY = useAnimatedValue(20);
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    if (!visible) return;

    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: motionMs(200, reduceMotion),
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: motionMs(200, reduceMotion),
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    ]).start();

    const timer = setTimeout(() => {
      onClose();
    }, AUTO_DISMISS_MS);

    return () => clearTimeout(timer);
  }, [visible, opacity, translateY, onClose, reduceMotion]);

  // Reset values when hidden so the next show animates fresh.
  useEffect(() => {
    if (!visible) {
      opacity.setValue(0);
      translateY.setValue(20);
    }
  }, [visible, opacity, translateY]);

  if (!visible) return null;

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        {
          opacity,
          transform: [{ translateY }],
        },
      ]}
    >
      <View style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={styles.closeButton}
        >
          <XCloseIcon width={14} height={15} color={colors.inkSecondary} />
        </Pressable>

        <View style={styles.headlineRow}>
          <Text style={styles.headline}>You&rsquo;re going!</Text>
          <View style={{ marginLeft: 6 }}>
            <CelebrationIcon width={26} height={26} />
          </View>
        </View>

        <Text style={styles.body}>You&rsquo;re RSVP&rsquo;d to &ldquo;{eventTitle}&rdquo;.</Text>

        <Text style={styles.subtext}>
          You&rsquo;ll receive notifications if there are updates, reminders, or important changes
          before the event.
        </Text>
      </View>
    </Animated.View>
  );
}

const makeStyles = (c: ThemeColors, elevation: Elevation) => ({
  wrapper: {
    position: 'absolute' as const,
    left: 16,
    right: 16,
    top: 60,
    zIndex: 100,
  },
  card: {
    // The card surface, not the brandSoft orange tint: the Figma toast is
    // white (LOOP-270 bug bash). Follows dark mode like every other card.
    backgroundColor: c.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 18,
    // floating: a toast over whatever is scrolling underneath.
    ...elevation.floating,
  },
  // A 44 box (app/lib/sizing.ts) on the same centre the old 28pt box had
  // (12 down, 14 in), so the cross doesn't move and no slop is needed.
  closeButton: {
    position: 'absolute' as const,
    top: 4,
    right: 6,
    width: MIN_TAP_TARGET,
    height: MIN_TAP_TARGET,
    // Drawn first, so lift it over the headline its box now overlaps.
    zIndex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  headlineRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    marginBottom: 8,
    paddingRight: 28,
  },
  headline: {
    // A family, not fontWeight: a bare weight renders in the system font
    // (see typography.ts).
    fontFamily: FONT.bold,
    fontSize: 20,
    color: c.ink,
  },
  body: {
    fontFamily: FONT.regular,
    fontSize: 16,
    color: c.ink,
    lineHeight: 22,
    marginBottom: 12,
  },
  subtext: {
    fontFamily: FONT.regular,
    fontSize: 13,
    color: c.inkSecondary,
    lineHeight: 18,
  },
});
