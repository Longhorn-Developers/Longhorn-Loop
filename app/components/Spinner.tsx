// The app's loading spinner: a full faint ring with a brand-coloured arc
// sweeping around it, replacing the platform ActivityIndicator's tick marks
// (iOS) / thin partial arc (Android) wherever a whole screen or section is
// waiting. Same on every platform, and themed: the track is borderSoft and the
// arc accent, so it holds up in dark mode without its own values.
//
// Rotation is one linear withRepeat on the UI thread, so it keeps turning while
// JS is busy building the screen it is waiting for, which is exactly when a
// JS-driven spinner would stall. It keeps turning under Reduce Motion, as the
// system spinners do: a spinner that stops reads as a hang.

import { useThemeColors } from '@/app/lib/themeColors';
import { useEffect } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

/** One full turn. Under a second reads as working; faster reads as frantic. */
const TURN_MS = 850;
/** Share of the ring the arc covers. */
const ARC = 0.28;

export default function Spinner({
  size = 36,
  strokeWidth = 3.5,
  style,
}: {
  size?: number;
  strokeWidth?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useThemeColors();
  const rotation = useSharedValue(0);

  useEffect(() => {
    rotation.set(withRepeat(withTiming(360, { duration: TURN_MS, easing: Easing.linear }), -1));
    return () => cancelAnimation(rotation);
  }, [rotation]);

  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));

  const r = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * r;

  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={[{ width: size, height: size }, spin, style]}
    >
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={colors.borderSoft}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={colors.accent}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${circumference * ARC} ${circumference}`}
          fill="none"
        />
      </Svg>
    </Animated.View>
  );
}
