// The heading over every major section on Home, Explore and Orgs: the name in
// title case, a short burnt-orange accent under it, and optionally "See all ›"
// or one small control on the right.
//
// There used to be four of these (Home's, Orgs', and two written inline on
// Explore), in caps under an orange line saying why the row was there ("Because
// You Picked"). Repeated down a feed those lines were noise: Home now says
// "Picked for You" once, and every section is just its name.
//
// The accent is deliberately the only decoration: a 1pt hairline in the brand
// orange at 70%. It is for major sections; a label inside a card or a sheet
// ("College" in the filters) doesn't get one.
//
// A long name WRAPS. It used to be held to one line and shrunk, and still came
// out as "TECHNOLOGY & INNOVA…" beside "See all", worse with larger text.
//
// Pass `onViewAll` and the link appears; leave it off and the section simply
// has none, rather than a dead control (LOOP-283).

import SeeAllLink from '@/app/components/SeeAllLink';
import { useThemeColors } from '@/app/lib/themeColors';
import { TYPE } from '@/app/lib/typography';
import { ChevronRightIcon } from '@/assets/icons/LhlOrgsIcons';
import React from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

interface SectionHeaderProps {
  title: string;
  /** Small count after the title ("Needs You 2"). Hidden at 0. */
  count?: number;
  /** Shows "See all ›" when provided. */
  onViewAll?: () => void;
  /** Screen-reader name for the link, when "See all <title>" isn't clear enough. */
  viewAllLabel?: string;
  /** One small control instead of "See all": a sort menu, a pill. */
  right?: React.ReactNode;
  /** Outer container, e.g. the horizontal inset a carousel needs. */
  style?: StyleProp<ViewStyle>;
}

const ACCENT_WIDTH = 32;
const ACCENT_HEIGHT = 1;
const ACCENT_GAP = 6;
/** What the accent takes up below the title. */
const ACCENT_SPACE = ACCENT_GAP + ACCENT_HEIGHT;

export default function SectionHeader({
  title,
  count,
  onViewAll,
  viewAllLabel,
  right,
  style,
}: SectionHeaderProps) {
  const colors = useThemeColors();

  return (
    <View style={style}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          // Takes back the title block's top padding (below).
          marginTop: -ACCENT_SPACE,
        }}
      >
        {/* The accent's space is matched above the title, so the row centres
            "See all" on the words themselves and not on words plus accent. */}
        <View style={{ flex: 1, paddingVertical: ACCENT_SPACE }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text
              accessibilityRole="header"
              style={[TYPE.sectionTitle, { color: colors.ink, flexShrink: 1 }]}
            >
              {title}
            </Text>
            {count ? (
              // Tint, not solid orange: solid is for the main action and the
              // selected tab, and this is only a number.
              <View
                style={{
                  minWidth: 20,
                  minHeight: 20,
                  paddingHorizontal: 6,
                  borderRadius: 10,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: colors.brandTint,
                }}
              >
                <Text style={[TYPE.sectionCount, { color: colors.accent }]}>{count}</Text>
              </View>
            ) : null}
          </View>
          {/* Decorative, so hidden from screen readers. */}
          <View
            accessible={false}
            importantForAccessibility="no"
            style={{
              position: 'absolute',
              left: 0,
              bottom: 0,
              width: ACCENT_WIDTH,
              height: ACCENT_HEIGHT,
              backgroundColor: colors.brand,
              opacity: 0.7,
            }}
          />
        </View>

        {right}
        {onViewAll ? (
          <SeeAllLink accessibilityLabel={viewAllLabel ?? `See all ${title}`} onPress={onViewAll}>
            <Text style={[TYPE.sectionLink, { color: colors.accent }]}>See all</Text>
            <ChevronRightIcon size={14} color={colors.accent} />
          </SeeAllLink>
        ) : null}
      </View>
    </View>
  );
}
