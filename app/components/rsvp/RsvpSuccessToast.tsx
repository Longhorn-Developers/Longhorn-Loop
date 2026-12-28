// "You're going!" banner shown after a successful RSVP.
// Auto-dismisses after 3 seconds. X button dismisses early.
//
// Figma "Confirmation Modal (Small)" (10236:36889): 389 x 61 green banner, a
// 35pt disc with a tick, a 16pt title over one 14pt line.

import CheckmarkIcon from '@/assets/images/checkmark.svg';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';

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
  const insets = useSafeAreaInsets();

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
          top: Math.max(insets.top, 12),
          opacity,
          transform: [{ translateY }],
        },
      ]}
    >
      <View style={styles.card} accessibilityLiveRegion="polite">
        <View style={styles.disc}>
          <CheckmarkIcon width={26} height={26} color={colors.successMark} />
        </View>
        <View style={styles.text}>
          <Text style={styles.headline}>You&rsquo;re going!</Text>
          <Text numberOfLines={1} style={styles.body}>
            RSVP&rsquo;d to &ldquo;{eventTitle}&rdquo;
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={styles.closeButton}
        >
          <XCloseIcon width={14} height={15} color={colors.inkSecondary} />
        </Pressable>
      </View>
    </Animated.View>
  );
}

const makeStyles = (c: ThemeColors, elevation: Elevation) => ({
  // The 61pt banner is nearly the full width of the 402pt frame: 6 a side.
  // `top` is set at render time, from the safe area.
  wrapper: {
    position: 'absolute' as const,
    left: 6,
    right: 6,
    zIndex: 100,
  },
  card: {
    minHeight: 61,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 16,
    backgroundColor: c.successFill,
    borderRadius: 16,
    paddingLeft: 12,
    paddingRight: 2,
    paddingVertical: 8,
    // floating: a toast over whatever is scrolling underneath.
    ...elevation.floating,
  },
  disc: {
    width: 35,
    height: 35,
    borderRadius: 17.5,
    backgroundColor: c.successDisc,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  text: { flex: 1 },
  // A 44 box (app/lib/sizing.ts) around the 14pt cross.
  closeButton: {
    width: MIN_TAP_TARGET,
    height: MIN_TAP_TARGET,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  headline: {
    // A family, not fontWeight: a bare weight renders in the system font
    // (see typography.ts).
    fontFamily: FONT.semibold,
    fontSize: 16,
    lineHeight: 19,
    color: c.ink,
  },
  body: {
    fontFamily: FONT.regular,
    fontSize: 14,
    lineHeight: 19,
    color: c.inkSecondary,
  },
});
