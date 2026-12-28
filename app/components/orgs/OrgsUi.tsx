// Building blocks shared by the Orgs tab and the redesigned org page
// (LOOP-330 – LOOP-335).
//
// Figma: "Orgs - My Orgs Toggle", "Orgs - Discover Toggle", "Org Page (…)".
// The two screens are drawn from the same parts -- the date-tile event row
// appears on My Orgs' Upcoming list AND the org page's Events tab, the section
// heading on every section of both -- so they live here once rather than as
// near-copies in each screen.
//
// Colours are lhl* tokens only. The frames' "LHL Light Orange Fill" (#F6E9DB)
// is lhlBrandTint and "LHL Beige Border" (#E8E3DC) is lhlBorderSoft; see
// app/globals.css for why the tint is its own token and not lhlBrandSoft.

import * as haptics from '@/app/lib/haptics';
import type { ApiEvent } from '@/app/components/EventCard';
import { dateTileTop } from '@/app/components/org/console/eventTiming';
import { useElevation } from '@/app/lib/elevation';
import { eventHref } from '@/app/lib/signals';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import SeeAllLink from '@/app/components/SeeAllLink';
import { TYPE } from '@/app/lib/typography';
import { ChevronRightIcon } from '@/assets/icons/LhlOrgsIcons';
import CheckIcon from '@/assets/images/check-selected.svg';
import type { ViewSource } from '@/shared/orgInsights';
import { useRouter } from 'expo-router';
import React from 'react';
import { Image, Pressable, Text, View } from 'react-native';

const WEEKDAY_TITLE = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "AIAA" → "AIAA", "Longhorn Gaming" → "LG", "x" → "X". */
export function orgMonogram(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  // A single short all-caps word is already an acronym; the frame keeps
  // "AIAA" whole rather than cutting it to "A".
  if (words.length === 1) {
    const w = words[0];
    return w.length <= 4 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase();
  }
  return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
}

/**
 * An org's picture in a rounded square, or its monogram on burnt orange.
 *
 * Square, not round: the redesign draws orgs as tiles and people as discs, so
 * the shape alone tells you which kind of account a row is. Most orgs have no
 * picture (HornsLink-scraped rows carry a name and little else), so the
 * monogram is the common case.
 */
export function OrgLogo({
  name,
  uri,
  size,
  radius = 8,
}: {
  name: string | null | undefined;
  uri: string | null | undefined;
  size: number;
  radius?: number;
}) {
  if (uri) {
    return (
      <Image
        accessible={false}
        importantForAccessibility="no"
        source={{ uri }}
        accessibilityIgnoresInvertColors
        style={{ width: size, height: size, borderRadius: radius }}
        resizeMode="cover"
      />
    );
  }
  const label = orgMonogram(name);
  return (
    <View
      className="items-center justify-center bg-lhlBurntOrange"
      style={{ width: size, height: size, borderRadius: radius }}
    >
      {/* theme-exempt: white on the filled brand colour, as on every button. */}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        className="font-roboto-bold text-white"
        style={{ fontSize: Math.round(size * (label.length > 2 ? 0.3 : 0.36)) }}
      >
        {label}
      </Text>
    </View>
  );
}

/**
 * Section heading: optional burnt-orange eyebrow ("Right Now on Campus"), the
 * uppercase title, an optional count badge (NEEDS YOU ②) and "See all ›".
 */
export function SectionHeading({
  eyebrow,
  title,
  count,
  onSeeAll,
  right,
}: {
  eyebrow?: string;
  title: string;
  count?: number;
  onSeeAll?: () => void;
  right?: React.ReactNode;
}) {
  const colors = useThemeColors();
  return (
    // With `right` (Your Orgs' filter chips) the row may wrap: on a narrow phone,
    // or with three-digit counts, the chips drop below the title instead of
    // running into it.
    <View
      className={
        right
          ? 'flex-row flex-wrap items-center justify-between gap-x-[12px] gap-y-[8px]'
          : 'flex-row items-end justify-between'
      }
    >
      <View className={right ? '' : 'shrink'}>
        {eyebrow ? (
          // Home's SectionHeader roles (app/lib/typography.ts). Brand rather than
          // accent for the eyebrow and "See all", as on Home; accent stays on the
          // chevron and on text that sits on the brand-tint fill, where it was
          // chosen for contrast.
          <Text style={TYPE.sectionEyebrow} className="text-lhlAccent">
            {eyebrow}
          </Text>
        ) : null}
        <View className="flex-row items-center gap-[6px]">
          {/* One line, shrinking rather than wrapping: a title broken over two
              lines pushes the whole header out of alignment. */}
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
            style={TYPE.sectionTitle}
            className="uppercase text-lhlInk"
          >
            {title}
          </Text>
          {count ? (
            <View className="h-[16px] min-w-[16px] items-center justify-center rounded-[8px] bg-lhlBurntOrange px-[4px]">
              <Text className="font-roboto-bold text-[10px] text-white">{count}</Text>
            </View>
          ) : null}
        </View>
      </View>
      {right}
      {onSeeAll ? (
        <SeeAllLink
          accessibilityLabel={`See all ${title.toLowerCase()}`}
          onPress={onSeeAll}
          hitSlop={hitSlopFor(18)}
        >
          <Text style={TYPE.sectionLink} className="text-lhlAccent">
            See all
          </Text>
          <ChevronRightIcon size={14} color={colors.accent} />
        </SeeAllLink>
      ) : null}
    </View>
  );
}

/** A pill chip: filter rows on Your Orgs, the category row on Discover, tags. */
export function Chip({
  label,
  selected = false,
  onPress,
  tone = 'neutral',
  icon,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  /**
   * A 12-14pt glyph 4 before the label: the org page's status chips ("Open to
   * new members"). Purely decorative -- the label says it all to VoiceOver.
   */
  icon?: React.ReactNode;
  /**
   * 'neutral' — selected is the beige groove fill (Your Orgs' "All 5").
   * 'brand'   — selected is solid burnt orange (Discover's "All Orgs").
   */
  tone?: 'neutral' | 'brand';
}) {
  const selectedBox =
    tone === 'brand'
      ? 'border-lhlBurntOrange bg-lhlBurntOrange'
      : 'border-lhlSegmentTrack bg-lhlSegmentTrack';
  const selectedText = tone === 'brand' ? 'text-white' : 'text-lhlInk';
  // A chip you can press is a compact control (36pt, 14pt label, hitSlop to
  // 44; app/lib/sizing.ts) -- the frame's 28pt / 12pt filter chips were among
  // the most-missed targets on Your Orgs. A chip that is only a label (the org
  // page's status tags) keeps the small size: it is information, not a target,
  // and at 36 a row of tags would outweigh the buttons beside it.
  const pressable = !!onPress;
  const body = (
    <View
      className={`flex-row items-center justify-center gap-[4px] rounded-full border ${
        pressable ? 'min-h-control-sm px-[14px]' : 'px-[10px] py-[6px]'
      } ${selected ? selectedBox : 'border-lhlBorderSoft bg-lhlSurface'}`}
    >
      {icon ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {icon}
        </View>
      ) : null}
      <Text
        className={`font-roboto-medium ${pressable ? 'text-control' : 'text-[12px] leading-[14px]'} ${
          selected ? selectedText : 'text-lhlInk'
        }`}
      >
        {label}
      </Text>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => {
        haptics.select();
        onPress();
      }}
      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
    >
      {body}
    </Pressable>
  );
}

/**
 * Two-option segmented control — "Upcoming (3) | Past (2)".
 *
 * The groove is lhlSegmentTrack and the chosen segment is white (surface), the
 * frame's fill-2 + white pairing. Selected text is semibold, the other regular.
 *
 * 44 tall with 15pt labels (app/lib/sizing.ts), the same as the console's
 * SegmentedControl, so the org page and its console switch lists the same way.
 * The frame's 31pt groove with a 4pt inset left 23pt segments and 12pt text.
 */
export function SegmentedToggle<K extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  const elevation = useElevation();
  return (
    <View
      accessibilityRole="tablist"
      className="h-control flex-row rounded-[8px] bg-lhlSegmentTrack p-[2px]"
    >
      {options.map((o) => {
        const active = o.key === value;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => {
              haptics.select();
              onChange(o.key);
            }}
            className={`flex-1 items-center justify-center rounded-[8px] ${
              active ? 'bg-lhlSurface' : ''
            }`}
            // Only the chosen segment is lifted; the others sit flat in the groove.
            style={active ? elevation.control : undefined}
          >
            <Text
              numberOfLines={1}
              className={`text-tab text-lhlInk ${active ? 'font-roboto-semibold' : 'font-roboto'}`}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The 40x42 "THU / 26" tile at the left of an event row. "JAN / 14" once the
 * event is a week or more out; see dateTileTop.
 */
export function EventDateTile({ iso }: { iso: string }) {
  const d = new Date(iso);
  const valid = !Number.isNaN(d.getTime());
  return (
    <View className="h-[42px] w-[40px] items-center justify-center rounded-[8px] border border-lhlBurntOrange bg-lhlBrandTint">
      <Text className="font-roboto-semibold text-[12px] leading-[14px] text-lhlAccent">
        {valid ? dateTileTop(d, new Date()) : '—'}
      </Text>
      <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">
        {valid ? d.getDate() : ''}
      </Text>
    </View>
  );
}

/**
 * The right-hand pill on an event row: "✓ Going" (tinted) or "RSVP" (outline).
 *
 * RSVP opens the event rather than RSVPing in place. The event page is where
 * the RSVP flow, its external-link variant (rsvp_url) and its confirmation
 * live; a one-tap RSVP from a list row would skip all three.
 */
export function GoingPill({ going }: { going: boolean }) {
  const colors = useThemeColors();
  if (going) {
    return (
      <View className="h-[30px] flex-row items-center gap-[6px] rounded-[8px] bg-lhlBrandTint px-[8px]">
        <CheckIcon width={12} height={9} color={colors.accent} />
        <Text style={TYPE.button} className="text-lhlAccent">
          Going
        </Text>
      </View>
    );
  }
  return (
    <View className="h-[30px] items-center justify-center rounded-[8px] border border-lhlDivider bg-lhlBackgroundColor px-[8px]">
      <Text style={TYPE.button} className="text-lhlSecondaryTextGrey">
        RSVP
      </Text>
    </View>
  );
}

/** The white rounded card every list row on these screens sits in. */
export function RowCard({
  children,
  onPress,
  accessibilityLabel,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const elevation = useElevation();
  const className =
    'min-h-[64px] flex-row items-center gap-[16px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[12px] py-[10px]';
  if (!onPress)
    return (
      <View className={className} style={elevation.card}>
        {children}
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      className={className}
      style={elevation.card}
    >
      {children}
    </Pressable>
  );
}

/**
 * An upcoming event: date tile, title, "ORG · Location", Going/RSVP.
 *
 * `showOrg` is on for My Orgs (rows mix several orgs) and on the org page too,
 * where the frame still writes "TCBC · BLT 2.503" -- it reads as a byline.
 */
export function UpcomingEventRow({
  event,
  going,
  viewSource,
}: {
  event: ApiEvent;
  going: boolean;
  /** 'org_page' on the org page, for its Insights' "Where they found you" (LOOP-376). */
  viewSource?: ViewSource;
}) {
  const router = useRouter();
  const where = event.location_short || event.location_full;
  const subtitle = [event.host_organization_name, where].filter(Boolean).join(' · ');
  return (
    <RowCard
      accessibilityLabel={`${event.title}${going ? ', going' : ''}`}
      onPress={() => router.push(eventHref(event.id, viewSource))}
    >
      <EventDateTile iso={event.start_datetime} />
      <View className="flex-1 gap-[2px]">
        <Text numberOfLines={1} style={TYPE.cardTitle} className="text-lhlInk">
          {event.title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
            {subtitle}
          </Text>
        ) : null}
      </View>
      <GoingPill going={going} />
    </RowCard>
  );
}

/** "Wed 12/3" -- the past-event row's date, in the device's local time. */
function shortWeekdayDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${WEEKDAY_TITLE[d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * A past event: flyer thumbnail, title, "Wed 12/3 • Location", "N went", ›.
 *
 * "N went" is rsvp_count -- the people who said they were going. There is no
 * attendance record (LOOP-340), so it is the closest honest number. The
 * frame's "· 12 photos" has no source at all and is left off.
 */
export function PastEventRow({ event, viewSource }: { event: ApiEvent; viewSource?: ViewSource }) {
  const router = useRouter();
  const colors = useThemeColors();
  const where = event.location_short || event.location_full;
  const meta = [shortWeekdayDate(event.start_datetime), where].filter(Boolean).join(' • ');
  const went = event.rsvp_count ?? 0;
  return (
    <RowCard
      accessibilityLabel={event.title}
      onPress={() => router.push(eventHref(event.id, viewSource))}
    >
      {event.image_url ? (
        <Image
          accessible={false}
          importantForAccessibility="no"
          source={{ uri: event.image_url }}
          accessibilityIgnoresInvertColors
          style={{ width: 64, height: 64, borderRadius: 8 }}
          resizeMode="cover"
        />
      ) : (
        <OrgLogo name={event.host_organization_name} uri={event.org_profile_picture} size={64} />
      )}
      <View className="flex-1 gap-[3px]">
        <Text numberOfLines={2} style={TYPE.cardTitle} className="text-lhlInk">
          {event.title}
        </Text>
        {meta ? (
          <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
            {meta}
          </Text>
        ) : null}
        {went > 0 ? (
          <Text style={TYPE.caption} className="text-lhlMutedText">
            {went.toLocaleString()} went
          </Text>
        ) : null}
      </View>
      <ChevronRightIcon size={16} color={colors.ink} />
    </RowCard>
  );
}
