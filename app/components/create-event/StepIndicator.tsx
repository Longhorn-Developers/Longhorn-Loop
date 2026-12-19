// The create wizard's progress bar: one bare segment per step, the completed
// ones tappable (LOOP-397).
//
// Sized straight off the refreshed Figma (section 7, every "Create · N" frame):
// five 66 x 5 segments, 8pt apart, across the 362pt content width -- exactly
// 5 * 66 + 4 * 8 = 362. The segments flex rather than hard-coding 66 so the bar
// still spans the column on a 375pt or 430pt phone; on the 402pt frame the
// design was drawn at they come out at precisely 66.
//
// The previous indicator labelled every segment and put a tick over the done
// ones. The refreshed design drops both: the step's full title now sits right
// under the bar ("STEP 4 OF 5" / "Event details"), so a one-word label per
// column was saying the same thing a second time in 10pt type. What survives
// is tap-to-go-back on a completed segment -- invisible in the drawing, but it
// costs nothing and the header arrow is otherwise the only way back more than
// one step.

import * as haptics from '@/app/lib/haptics';
import {
  CREATE_EVENT_STEPS,
  CREATE_EVENT_STEP_LABELS,
  useCreateEvent,
} from '@/app/context/CreateEventContext';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { MIN_TAP_TARGET } from '@/app/lib/tapTarget';
import React, { useEffect } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

/** Figma "Progress": every segment is 5pt tall... */
// 3, down from the Figma's 5: at 5 the bar was the heaviest thing on screen,
// heavier than the title it sits above.
const BAR_HEIGHT = 3;
/** ...and 8pt from its neighbour (Seg 2 starts at x=74 after a 66pt Seg 1). */
const SEGMENT_GAP = 8;
/**
 * The bar is drawn 5pt tall, far under the 44pt floor, so a completed segment
 * grows its touch area vertically without growing the drawing. Horizontally it
 * reaches half the gap each side, so neighbouring targets meet but never
 * overlap.
 */
const HIT_SLOP = {
  top: Math.ceil((MIN_TAP_TARGET - BAR_HEIGHT) / 2),
  bottom: Math.ceil((MIN_TAP_TARGET - BAR_HEIGHT) / 2),
  left: SEGMENT_GAP / 2,
  right: SEGMENT_GAP / 2,
};

/**
 * One segment.
 *
 * Its own component so each can own its animation hooks -- a `map` in the
 * parent would put hooks in a loop, which React only tolerates while the count
 * never changes.
 *
 * ONLY THE BAR YOU ARE ADVANCING ONTO ANIMATES IN. Every step is a separate
 * mount, so a segment cannot see its own past -- it can only be told which way
 * the flow just moved. Starting the current bar at 0 unconditionally made
 * tapping a completed step jitter: the bar under it was full a frame ago, is
 * full again a moment later, and emptied and refilled in between. Forward is
 * the one case where an entrance is honest, because that bar really was empty
 * before you pressed Continue.
 */
function Segment({
  index,
  stepIndex,
  direction,
  label,
  onPress,
  colors,
}: {
  index: number;
  stepIndex: number;
  direction: 'forward' | 'backward' | 'none';
  label: string;
  onPress?: () => void;
  colors: ThemeColors;
}) {
  const completed = index < stepIndex;
  const current = index === stepIndex;
  const filled = index <= stepIndex;

  const animatesIn = direction === 'forward' && current;
  const fill = useSharedValue(animatesIn ? 0 : filled ? 1 : 0);
  const [pressed, setPressed] = React.useState(false);

  useEffect(() => {
    fill.value = withTiming(filled ? 1 : 0, {
      duration: 450,
      easing: Easing.out(Easing.cubic),
    });
  }, [filled, fill]);

  const barStyle = useAnimatedStyle(() => ({ width: `${fill.value * 100}%` }));

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      hitSlop={HIT_SLOP}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={
        completed
          ? `${label}, completed. Go back to this step`
          : current
            ? `${label}, current step`
            : `${label}, not reached yet`
      }
      // Plain object, never a `({ pressed }) => ...` callback: every element
      // here goes through NativeWind's jsx runtime and a function-valued style
      // is dropped by it.
      style={{
        flex: 1,
        height: BAR_HEIGHT,
        borderRadius: 999,
        backgroundColor: colors.placeholder,
        overflow: 'hidden',
        opacity: pressed ? 0.55 : 1,
      }}
    >
      <Animated.View
        style={[{ height: '100%', borderRadius: 999, backgroundColor: colors.brand }, barStyle]}
      />
    </Pressable>
  );
}

export interface StepIndicatorProps {
  style?: StyleProp<ViewStyle>;
}

export default function StepIndicator({ style }: StepIndicatorProps) {
  const { stepIndex, goToStep, stepDirection } = useCreateEvent();
  const colors = useThemeColors();
  const steps = CREATE_EVENT_STEPS;

  return (
    <View
      style={[styles.row, style]}
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${stepIndex + 1} of ${steps.length}`}
      accessibilityValue={{ min: 0, max: steps.length, now: stepIndex + 1 }}
    >
      {steps.map((key, i) => (
        <Segment
          key={key}
          index={i}
          stepIndex={stepIndex}
          direction={stepDirection}
          label={CREATE_EVENT_STEP_LABELS[key]}
          // Only completed steps are pressable. The current one has nowhere to
          // go, and an upcoming one would skip the validation that Continue
          // runs on the step you are standing on.
          onPress={
            i < stepIndex
              ? () => {
                  haptics.tap();
                  goToStep(i);
                }
              : undefined
          }
          colors={colors}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    width: '100%',
    height: BAR_HEIGHT,
    flexDirection: 'row',
    gap: SEGMENT_GAP,
  },
});
