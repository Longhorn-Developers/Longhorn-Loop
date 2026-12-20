import * as haptics from '@/app/lib/haptics';
import { useThemeColors } from '@/app/lib/themeColors';
import { FONT } from '@/app/lib/typography';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

/**
 * The Explore filter button (LOOP-292): a square at the right end of the
 * search bar, with a count badge once filters are applied.
 *
 * 28, up from Figma's 22, and brand-tinted at rest rather than grey, so it
 * reads as a control and not as part of the field. hitSlop makes up the
 * rest of the 44pt floor (28 + 2 x 8). Badge scaled up with it.
 *
 * Pressed, hovered (web / iPad pointer) and sheet-open are React state, not a
 * ({ pressed }) style function: NativeWind's jsx runtime drops function-valued
 * styles. Pressed or open fills the button solid brand so a tap visibly lands
 * (#487); hover deepens the tint one step, so it reads as "you can
 * press this" without looking pressed.
 */
const BUTTON_SIZE = 28;
const GLYPH_SIZE = 17;
const BADGE_SIZE = 12;
const BADGE_DIGIT_SIZE = 8;

function SliderGlyph({ color }: { color: string }) {
  return (
    <Svg width={GLYPH_SIZE} height={GLYPH_SIZE} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 7h10M18 7h2M4 17h4M12 17h8"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
      />
      <Path
        d="M16 4.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4ZM10 14.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z"
        stroke={color}
        strokeWidth={2.2}
      />
    </Svg>
  );
}

type Props = {
  /** Active filter groups for whichever sheet the button opens. */
  activeCount: number;
  /** Whether that sheet is open, so the button stays lit while it is. */
  open: boolean;
  onPress: () => void;
};

export default function ExploreFilterButton({ activeCount, open, onPress }: Props) {
  const colors = useThemeColors();
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const engaged = pressed || open;

  return (
    <Pressable
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={
        activeCount === 0
          ? 'Filters'
          : `Filters, ${activeCount} active filter group${activeCount === 1 ? '' : 's'}`
      }
      style={{
        width: BUTTON_SIZE,
        height: BUTTON_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.brand,
        backgroundColor: engaged ? colors.brand : hovered ? colors.brandTint : colors.brandSoft,
      }}
    >
      {/* theme-exempt: white glyph on the solid brand fill, as on every button. */}
      <SliderGlyph color={engaged ? '#FFFFFF' : colors.accent} />
      {activeCount > 0 ? (
        <View
          style={{
            position: 'absolute',
            top: -4,
            right: -4,
            minWidth: BADGE_SIZE,
            height: BADGE_SIZE,
            paddingHorizontal: 2,
            borderRadius: 999,
            alignItems: 'center',
            justifyContent: 'center',
            // Ringed in the page colour so it stays separate from the button
            // now that the button itself can be solid brand.
            borderWidth: 1.5,
            borderColor: colors.surface,
            backgroundColor: colors.brand,
          }}
        >
          {/* FONT.bold, not fontWeight '700': a bare weight renders in the system
              font. The digit is sized to fit the badge. */}
          <Text
            style={{ fontFamily: FONT.bold, fontSize: BADGE_DIGIT_SIZE, color: colors.surface }}
          >
            {activeCount}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}
