// The "See all ›" control used by section headers on Home, Explore and Orgs.
//
// Hover (web, iPad pointer) and press both lay a brand-tint pill behind the
// label. In light mode `accent` and `brand` are the same orange, so a colour
// shift on the text alone would be invisible; a tint behind it shows in both
// themes. The pill is drawn with padding cancelled by an equal negative margin,
// so the label sits exactly where it did and the header's spacing is unchanged.
//
// Hover/press are React state set from the Pressable's callbacks, not a
// function-valued `style`: NativeWind drops function styles (see
// ExploreFilterButton.tsx).
import React, { useState } from 'react';
import { Pressable, type Insets, type StyleProp, type ViewStyle } from 'react-native';

import * as haptics from '@/app/lib/haptics';
import { useThemeColors } from '@/app/lib/themeColors';

const PAD_X = 6;
const PAD_Y = 2;
/**
 * Default slop. The link draws ~22pt tall (an 18pt line + PAD_Y), so 12 above
 * and below is what reaches the 44pt floor (app/lib/sizing.ts). Callers used
 * to pick their own, and Explore's 10 left its two "See all"s at 42.
 */
const DEFAULT_HIT_SLOP = 12;

export default function SeeAllLink({
  onPress,
  accessibilityLabel,
  hitSlop,
  style,
  children,
}: {
  onPress: () => void;
  accessibilityLabel: string;
  hitSlop?: number | Insets;
  style?: StyleProp<ViewStyle>;
  /** The label and chevron; each header keeps its own glyph. */
  children: React.ReactNode;
}) {
  const colors = useThemeColors();
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const lit = hovered || pressed;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      hitSlop={hitSlop ?? DEFAULT_HIT_SLOP}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 2,
          paddingHorizontal: PAD_X,
          paddingVertical: PAD_Y,
          marginHorizontal: -PAD_X,
          marginVertical: -PAD_Y,
          borderRadius: 8,
          backgroundColor: lit ? colors.brandTint : 'transparent',
        },
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}
