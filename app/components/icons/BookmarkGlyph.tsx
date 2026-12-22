// The save glyph, in both of its states.
//
// Outline when the event isn't saved, solid accent when it is. The pair
// matters more than the colour does: at 13px a hollow orange bookmark and a
// hollow grey one are the same shape, and on a dark card the difference is
// easy to miss entirely. Filling it changes the silhouette, which reads at a
// glance and still works for anyone who can't separate the two hues.
//
// bookmark-filled.svg is the same path as bookmark.svg with the inner counter
// removed, so the two are guaranteed to sit on the same outline.

import BookmarkFilledIcon from '@/assets/images/bookmark-filled.svg';
import BookmarkIcon from '@/assets/images/bookmark.svg';
import { useThemeColors } from '@/app/lib/themeColors';
import React, { useEffect, useRef } from 'react';
import { MOTION } from '@/app/lib/motion';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

interface BookmarkGlyphProps {
  saved: boolean;
  width: number;
  height: number;
  /** Colour for the unsaved state. Defaults to secondary text. */
  idleColor?: string;
}

export default function BookmarkGlyph({ saved, width, height, idleColor }: BookmarkGlyphProps) {
  const colors = useThemeColors();
  const Icon = saved ? BookmarkFilledIcon : BookmarkIcon;

  // A small pop when the saved state CHANGES: up for a save, a dip for an
  // unsave, then a spring back to rest. Skipped on first render — a feed full of
  // bookmarks must not all bounce as they appear, only the one that was tapped.
  // Every bookmark in the app is this component, so this is the one place the
  // gesture lives. Reanimated drops animations to their end value under the OS
  // Reduce Motion setting, so the pop quietly becomes no pop at all.
  const scale = useSharedValue(1);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    scale.value = withSequence(
      withTiming(saved ? 1.3 : 0.85, { duration: MOTION.fast / 2 }),
      withSpring(1, { damping: 8, stiffness: 240 }),
    );
  }, [saved, scale]);
  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <Animated.View style={popStyle}>
      <Icon
        width={width}
        height={height}
        color={saved ? colors.accent : (idleColor ?? colors.inkSecondary)}
      />
    </Animated.View>
  );
}
