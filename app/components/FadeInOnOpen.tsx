// A soft fade for a whole list as its screen opens.
//
// An EXPERIMENT, on purpose easy to take back out. Scrolling lists can't give
// each item its own entrance — a virtualized list builds items as they scroll
// into view, so every card would re-animate each time it came back on screen.
// Fading the list as ONE block when it first appears avoids that: it happens
// once, when this wrapper mounts, and never on scroll.
//
// To switch it off everywhere: set LIST_FADE_IN to false. To remove it: delete
// this file and the <FadeInOnOpen> wrappers around the lists (home carousels,
// See all, notifications). Under the OS Reduce Motion setting reanimated skips
// the fade on its own.

import { MOTION } from '@/app/lib/motion';
import React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

/** Master switch for the list fade. */
export const LIST_FADE_IN = true;

export default function FadeInOnOpen({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Animated.View style={style} entering={LIST_FADE_IN ? FadeIn.duration(MOTION.slow) : undefined}>
      {children}
    </Animated.View>
  );
}
