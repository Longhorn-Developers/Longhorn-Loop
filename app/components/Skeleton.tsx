// Loading placeholders, in the style of the YouTube app: grey blocks the shape
// of the content that's coming, with a soft highlight sweeping across them.
//
// Why blocks rather than a spinner: a spinner says "wait" and nothing else, so
// a 300ms load feels longer than it is and the page jumps when content lands.
// A skeleton lays the page out first, so the eye is already where the title
// will be, and the swap to real content is a fill-in rather than a jump.
//
// The sweep is a translucent white band (expo-linear-gradient) slid across each
// block on the UI thread with reanimated. White at low alpha reads as a sheen
// on the light placeholder grey and on the dark one, so one gradient serves
// both themes. Reduce Motion: no sweep, just the still block.

import { useReduceMotion } from '@/app/lib/motion';
import { useThemeColors } from '@/app/lib/themeColors';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  View,
  type DimensionValue,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

/** One sweep, edge to edge. Slow enough to read as calm, not urgent. */
const SWEEP_MS = 1200;

type SkeletonProps = {
  width?: DimensionValue;
  height?: DimensionValue;
  radius?: number;
  style?: StyleProp<ViewStyle>;
};

/** A single placeholder block. Size it like the thing it stands in for. */
export function Skeleton({ width = '100%', height = 14, radius = 6, style }: SkeletonProps) {
  const colors = useThemeColors();
  const reduceMotion = useReduceMotion();
  const [blockWidth, setBlockWidth] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion || blockWidth === 0) return;
    progress.value = 0;
    progress.value = withRepeat(
      withTiming(1, { duration: SWEEP_MS, easing: Easing.inOut(Easing.ease) }),
      -1,
      false,
    );
    return () => cancelAnimation(progress);
  }, [reduceMotion, blockWidth, progress]);

  const sweepStyle = useAnimatedStyle(() => ({
    // From fully off the left edge to fully off the right; the band is as wide
    // as the block, so it enters and leaves without a visible seam.
    transform: [{ translateX: (progress.value * 2 - 1) * blockWidth }],
  }));

  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      onLayout={(e) => setBlockWidth(e.nativeEvent.layout.width)}
      style={[
        { width, height, borderRadius: radius, backgroundColor: colors.placeholder },
        styles.clip,
        style,
      ]}
    >
      {!reduceMotion && blockWidth > 0 ? (
        <Animated.View style={[StyleSheet.absoluteFill, sweepStyle]}>
          <LinearGradient
            colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.35)', 'rgba(255,255,255,0)']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

/**
 * Explore's feed while the first page loads: two columns of flyer-shaped cards
 * at the same width the real grid uses, so nothing reflows when it arrives.
 */
export function EventGridSkeleton({
  cardWidth,
  columnGap,
  gutter,
  rows = 3,
}: {
  cardWidth: number;
  columnGap: number;
  gutter: number;
  rows?: number;
}) {
  return (
    <View
      accessibilityLabel="Loading events"
      accessibilityRole="progressbar"
      style={{ paddingHorizontal: gutter, gap: 20, paddingTop: 4 }}
    >
      {Array.from({ length: rows }, (_, row) => (
        <View key={row} style={{ flexDirection: 'row', gap: columnGap }}>
          {[0, 1].map((col) => (
            <View key={col} style={{ width: cardWidth, gap: 8 }}>
              <Skeleton height={Math.round(cardWidth * 1.25)} radius={16} />
              <Skeleton width="85%" height={14} />
              <Skeleton width="55%" height={12} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
