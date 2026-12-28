// The two-line header every Home section shares: a small orange eyebrow that
// says WHY the row is there ("Because You Picked", "You Might Like") over the
// section name in caps, with "See all ›" on the right.
//
// The eyebrow is the point of the redesign's personalisation: a bare "Career"
// reads as generic, while "Because You Picked CAREER" tells the user the feed is
// answering something they chose. It is optional because not every section has a
// reason to give.
//
// Under the title, a short burnt-orange accent line marks where each section
// starts. That and whitespace do the separating; the header itself has no box,
// border or shadow -- the cards below carry the depth. 2pt, not the 1pt first
// proposed: a hairline all but vanished on a phone at arm's length. 32 wide on
// every section, at 75% so it reads as a mark rather than a rule. The Figma has
// no line here; it was taken out to match, missed, and put back on purpose.
//
// One component for all of them so the sections can't drift apart again — Upcoming
// used to carry a different header from the bucket carousels, with no arrow at all
// (LOOP-283). Pass `onViewAll` and the arrow appears; leave it off and the section
// simply has none, rather than a dead control.

import ChevronIcon from '@/assets/images/dropdown-arrow.svg';
import { useThemeColors } from '@/app/lib/themeColors';
import SeeAllLink from '@/app/components/SeeAllLink';
import { TYPE } from '@/app/lib/typography';
import React from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

interface SectionHeaderProps {
  /** Small orange line above the title. */
  eyebrow?: string;
  title: string;
  /** Shows "See all ›" when provided. */
  onViewAll?: () => void;
  /** Outer container, e.g. the horizontal inset a carousel needs. */
  style?: StyleProp<ViewStyle>;
}

const ACCENT_WIDTH = 32;
const ACCENT_HEIGHT = 2;

export default function SectionHeader({ eyebrow, title, onViewAll, style }: SectionHeaderProps) {
  const colors = useThemeColors();

  return (
    <View style={style}>
      <View
        style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}
      >
        <View style={{ flex: 1, paddingRight: 12 }}>
          {eyebrow ? (
            <Text
              // Sizes live in app/lib/typography.ts (TYPE.section*) so Explore and
              // Orgs headers match this one; the reasoning for 15 / 22 is there.
              style={[TYPE.sectionEyebrow, { color: colors.accent, marginBottom: 2 }]}
            >
              {eyebrow}
            </Text>
          ) : null}
          {/* Caps come from here, not from the server's labels ("Career"), so the
            treatment is the same however a section is named. */}
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            // A long name (TECHNOLOGY & INNOVATION) shrinks to fit beside "See all"
            // instead of being cut off. 0.7 takes 22 down to about 15.
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={[TYPE.sectionTitle, { color: colors.ink }]}
          >
            {title.toUpperCase()}
          </Text>
        </View>

        {onViewAll ? (
          <SeeAllLink
            accessibilityLabel={`See all ${title}`}
            onPress={onViewAll}
            // The glyph and label stay small; the TOUCHABLE area is what grows. The
            // control is 20pt tall by its own layout, and 12pt of slop above and
            // below brings it to 44pt (LOOP-283: "too small to hit"). hitSlop
            // extends the touch area without moving anything on screen, so the
            // header's spacing is exactly what it was. Horizontally the label is
            // already wider than 44pt; the slop there is for forgiveness.
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            style={{ minHeight: 20, paddingBottom: 2 }}
          >
            <Text style={[TYPE.sectionLink, { color: colors.accent }]}>See all</Text>
            {/* One chevron asset, turned a quarter turn — same approach as
              ExpandableText. */}
            <ChevronIcon
              width={16}
              height={16}
              color={colors.accent}
              style={{ transform: [{ rotate: '-90deg' }] }}
            />
          </SeeAllLink>
        ) : null}
      </View>
      {/* The accent, 6 under the title. Decorative, so hidden from screen readers. */}
      <View
        accessible={false}
        importantForAccessibility="no"
        style={{
          width: ACCENT_WIDTH,
          height: ACCENT_HEIGHT,
          borderRadius: ACCENT_HEIGHT / 2,
          marginTop: 6,
          backgroundColor: colors.brand,
          opacity: 0.75,
        }}
      />
    </View>
  );
}
