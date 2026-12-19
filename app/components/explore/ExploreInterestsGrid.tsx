import * as haptics from '@/app/lib/haptics';
import type { InterestCategory } from '@/app/lib/interestCategories';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import { FONT, TYPE } from '@/app/lib/typography';
import { CaretRightIcon } from 'phosphor-react-native';
import { MOTION } from '@/app/lib/motion';
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

/**
 * "BROWSE BY INTEREST" (LOOP-292): a 2-wide grid of interest tiles, each with
 * an icon, the bucket name and how many events it has.
 *
 * Values are the Figma `categories-pills-section`. The counts are the filter
 * sheet's own facet counts, so a tile can only promise the number its tap then
 * delivers.
 */
export type InterestTile = InterestCategory & { count: number };

const ICON_CIRCLE = 28;
const ICON_SIZE = 16;

type Props = {
  tiles: InterestTile[];
  onSeeAll?: () => void;
  onSelect: (bucketId: string) => void;
};

export default function ExploreInterestGrid({ tiles, onSeeAll, onSelect }: Props) {
  const colors = useThemeColors();
  const elevation = useElevation();

  // Pairs rather than a wrapping row, so a lone last tile stays half width
  // instead of stretching across the page.
  const rows: InterestTile[][] = [];
  for (let i = 0; i < tiles.length; i += 2) rows.push(tiles.slice(i, i + 2));

  return (
    <View style={{ marginBottom: 20 }}>
      {onSeeAll ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
          }}
        >
          {/* Home's section header roles (TYPE.section*), so this reads as the same
              kind of heading as Home's carousels. */}
          <Text accessibilityRole="header" style={[TYPE.sectionTitle, { color: colors.ink }]}>
            BROWSE BY INTEREST
          </Text>
          <Pressable
            onPress={() => {
              haptics.tap();
              onSeeAll?.();
            }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="See all interests"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}
          >
            <Text style={[TYPE.sectionLink, { color: colors.accent }]}>See all</Text>
            <CaretRightIcon size={14} color={colors.accent} weight="bold" />
          </Pressable>
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        {rows.map((row) => (
          <View key={row[0].id} style={{ flexDirection: 'row', gap: 8 }}>
            {row.map((tile) => {
              const Icon = tile.icon;
              return (
                <TileButton
                  key={tile.id}
                  onPress={() => {
                    haptics.tap();
                    onSelect(tile.id);
                  }}
                  accessibilityLabel={`${tile.label}, ${tile.count} active events`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    padding: 10,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: colors.borderSoft,
                    backgroundColor: colors.surface,
                    ...elevation.card,
                  }}
                >
                  <View
                    style={{
                      width: ICON_CIRCLE,
                      height: ICON_CIRCLE,
                      borderRadius: ICON_CIRCLE / 2,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: colors.brandSoft,
                    }}
                  >
                    <Icon width={ICON_SIZE} height={ICON_SIZE} color={colors.accent} />
                  </View>
                  <View style={{ flex: 1, gap: 1 }}>
                    {/* 13, not cardTitle's 16: the tile is half the row wide and
                        a longer bucket name would truncate at 16. */}
                    <Text
                      style={{ fontFamily: FONT.semibold, fontSize: 13, color: colors.ink }}
                      numberOfLines={1}
                    >
                      {tile.label}
                    </Text>
                    <Text style={[TYPE.caption, { color: colors.inkMuted }]}>
                      {tile.count} active {tile.count === 1 ? 'event' : 'events'}
                    </Text>
                  </View>
                </TileButton>
              );
            })}
            {/* Keeps a lone last tile at half width. */}
            {row.length === 1 ? <View style={{ flex: 1 }} /> : null}
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * A tile that sinks a little under the finger and springs back, so the tap
 * reads as a press before the page swaps to that interest's results (which
 * then fade in, see the grid wrapper in explore.tsx). On press-IN, not on
 * press: the dip has to start while the finger is still down, or the results
 * replace the tile before the press is ever seen.
 */
const PRESSED_SCALE = 0.96;

function TileButton({
  children,
  onPress,
  accessibilityLabel,
  style,
}: {
  children: ReactNode;
  onPress: () => void;
  accessibilityLabel: string;
  style: object;
}) {
  const scale = useSharedValue(1);
  // .set(), not `.value =`: the React Compiler lint treats a hook result as
  // immutable and flags the assignment form.
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: 0.85 + 0.15 * ((scale.value - PRESSED_SCALE) / (1 - PRESSED_SCALE)),
  }));
  return (
    // flex on the animated wrapper, not the Pressable: it is the wrapper that
    // sits in the row and has to take half of it.
    <Animated.View style={[{ flex: 1 }, animated]}>
      <Pressable
        onPress={onPress}
        onPressIn={() => {
          scale.set(withTiming(PRESSED_SCALE, { duration: MOTION.fast }));
        }}
        onPressOut={() => {
          scale.set(withTiming(1, { duration: MOTION.fast }));
        }}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={style}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}
