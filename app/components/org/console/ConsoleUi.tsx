// Shared building blocks for the org console redesign (LOOP-359).
//
// Figma: section 10463:35447, the 402x874 "Console · …" frames. Every tab of
// the console draws the same handful of shapes — a white card with a beige
// hairline, a light-orange 40pt icon tile, a 52x56 date tile, a pill, a 36pt
// button and a two-pixel-padded segmented control — and the px values below
// are read off get_design_context for those frames, not eyeballed:
//
//   card            radius 16 (event / tonight / quick action), 8 (officer)
//   card border     LHL Beige Border #E8E3DC   -> lhlBorderSoft
//   button border   LHL Grey #D2DEE0           -> lhlDivider (same hex)
//   icon tile fill  LHL Light Orange #F6E9DB   -> lhlBrandTint
//   segment groove  LHL Fill Color 2 #EFE9DF   -> lhlFillWarm (new, LOOP-359)
//   sage pair       #E4EBDD / #3E5B3B          -> lhlSageFill / lhlSageText (new)
//   LHL Black       #020B12                    -> lhlInk (#09090B, nearest)
//   light grey fill #F8F7F5                    -> lhlSurfaceGrey (#F8F5F2, nearest)
//   light red fill  #FCE9EC                    -> lhlDestructiveSoft (#FCE4E4, nearest)
//
// They live here rather than in each tab because the Overview, Events and
// People tabs all draw them, and three copies of "a 36pt button" drift the
// first time someone nudges one.
//
// HEIGHTS ARE NOT THE FRAME'S. Colours, radii and spacing above are read off
// the frames; control HEIGHTS and label sizes come from app/lib/sizing.ts
// instead (Dec 2026). The frames drew 22pt section pills, 26pt chips, 35pt
// segments and 12pt labels, and on a phone those were the controls testers
// missed. Where a control below differs from its Figma node, that is why.

import { useElevation } from '@/app/lib/elevation';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import CheckmarkIcon from '@/assets/images/checkmark.svg';
import { useRouter } from 'expo-router';
import React, { useEffect, useRef } from 'react';
import { Pressable, ScrollView, Text, View, type ScrollViewInstance } from 'react-native';

/**
 * A compact (36pt) console button (Figma "Button", 4853:1192 / 4853:1198),
 * padded to 44 with hitSlop, or the 52pt / 16pt "large" variant the Live
 * Check-in screen and its QR overlay use for their full-width actions
 * (4840:15583 / 4840:15587, LOOP-366; the frame's 45 is CONTROL_HEIGHT.large
 * now, so it matches PrimaryButton).
 */
export function ConsoleButton({
  label,
  onPress,
  variant = 'outline',
  icon,
  disabled,
  grow = true,
  widthClass,
  accessibilityLabel,
  size = 'default',
}: {
  label: string;
  onPress: () => void;
  size?: 'default' | 'large';
  /**
   * primary = burnt orange fill; outline = white on grey edge; destructive =
   * red tint; tint = light orange fill with orange text (the org page status
   * card's "Request points", 10463:39688).
   */
  variant?: 'primary' | 'outline' | 'destructive' | 'tint';
  icon?: React.ReactNode;
  disabled?: boolean;
  /** flex-1 inside a button row. False for the fixed-width Delete (70) / Message going (125). */
  grow?: boolean;
  widthClass?: string;
  accessibilityLabel?: string;
}) {
  const container =
    variant === 'primary'
      ? 'bg-lhlBurntOrange'
      : variant === 'destructive'
        ? 'border border-lhlDestructiveRed bg-lhlDestructiveSoft'
        : variant === 'tint'
          ? 'bg-lhlBrandTint'
          : 'border border-lhlDivider bg-lhlSurface';
  const text =
    variant === 'primary'
      ? 'text-white'
      : variant === 'destructive'
        ? 'text-lhlDestructiveRed'
        : variant === 'tint'
          ? 'text-lhlAccent'
          : 'text-lhlSecondaryTextGrey';
  return (
    <Pressable
      hitSlop={hitSlopFor(size === 'large' ? CONTROL_HEIGHT.large : CONTROL_HEIGHT.compact)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`${size === 'large' ? 'min-h-control-lg' : 'min-h-control-sm'} flex-row items-center justify-center gap-[8px] rounded-[8px] ${container} ${
        grow ? 'flex-1' : ''
      } ${widthClass ?? ''} ${disabled ? 'opacity-50' : ''}`}
    >
      {icon}
      <Text
        className={`font-roboto-semibold ${size === 'large' ? 'text-control-lg' : 'text-control'} ${text}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * `warm` is the neutral groove fill with INK text — the Live Check-in card's
 * "+4 walk-ins" chip (10463:41644), where `neutral`'s grey text would read as
 * disabled next to the orange "not yet" chip.
 *
 * `danger` is the light-red fill with red text — the Members roster's
 * "Inactive" badge (10463:40413, fill LHL Light Red #FCE9EC).
 */
export type PillTone = 'brand' | 'tint' | 'sage' | 'neutral' | 'warm' | 'danger';

/**
 * The rounded-full label used for countdowns, statuses and role badges:
 * px 8, py 4, 12pt. `semibold` because the frames use both weights — the
 * event-card pills and the Editor badge are SemiBold, the "Starts in" pill,
 * the Admin badge and the count pills are Regular.
 */
export function Pill({
  label,
  tone,
  semibold = false,
}: {
  label: string;
  tone: PillTone;
  semibold?: boolean;
}) {
  const fill =
    tone === 'brand'
      ? 'bg-lhlBurntOrange'
      : tone === 'tint'
        ? 'bg-lhlBrandTint'
        : tone === 'sage'
          ? 'bg-lhlSageFill'
          : tone === 'danger'
            ? 'bg-lhlDestructiveSoft'
            : 'bg-lhlFillWarm';
  const text =
    tone === 'brand'
      ? 'text-white'
      : tone === 'tint'
        ? 'text-lhlAccent'
        : tone === 'sage'
          ? 'text-lhlSageText'
          : tone === 'warm'
            ? 'text-lhlInk'
            : tone === 'danger'
              ? 'text-lhlDestructiveRed'
              : 'text-lhlSecondaryTextGrey';
  return (
    <View className={`self-start rounded-full px-[8px] py-[4px] ${fill}`}>
      <Text className={`${semibold ? 'font-roboto-semibold' : 'font-roboto'} text-[12px] ${text}`}>
        {label}
      </Text>
    </View>
  );
}

export type DateTileTone = 'tint' | 'sage' | 'muted' | 'mutedInk';

/**
 * The 52x56 date block at the left of an event card.
 *
 * tint     tonight / today — light orange, orange weekday over an ink number
 * sage     later this week or beyond — sage fill, sage text
 * muted    a draft — grey fill, grey "TBD" over a dash
 * mutedInk a past event — grey fill, ink month over an ink day
 */
export function DateTile({
  top,
  bottom,
  tone,
}: {
  top: string;
  bottom: string;
  tone: DateTileTone;
}) {
  const fill =
    tone === 'tint' ? 'bg-lhlBrandTint' : tone === 'sage' ? 'bg-lhlSageFill' : 'bg-lhlSurfaceGrey';
  const topText =
    tone === 'tint'
      ? 'text-lhlAccent'
      : tone === 'sage'
        ? 'text-lhlSageText'
        : tone === 'muted'
          ? 'text-lhlSecondaryTextGrey'
          : 'text-lhlInk';
  const bottomText =
    tone === 'sage'
      ? 'text-lhlSageText'
      : tone === 'muted'
        ? 'text-lhlSecondaryTextGrey'
        : 'text-lhlInk';
  return (
    <View
      className={`h-[56px] w-[52px] items-center justify-center rounded-[8px] py-[8px] ${fill}`}
    >
      <Text className={`font-roboto-semibold text-[12px] ${topText}`}>{top}</Text>
      <Text className={`font-roboto-semibold text-[20px] ${bottomText}`}>{bottom}</Text>
    </View>
  );
}

/** The 40pt light-orange square behind a quick-action / needs-attention glyph. */
export function IconTile({ children }: { children: React.ReactNode }) {
  return (
    <View className="h-[40px] w-[40px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
      {children}
    </View>
  );
}

/** Initials on a light-orange disc (officer cards 44, member rows 40, check-in roster 36). */
export function InitialsAvatar({
  first,
  last,
  size,
  large = false,
}: {
  first: string;
  last: string;
  size: 36 | 40 | 44;
  /** 16pt initials — the Join Requests card (10463:40712); the officer card uses 12. */
  large?: boolean;
}) {
  const initials = `${first.trim().charAt(0)}${last.trim().charAt(0)}`.toUpperCase();
  return (
    <View
      className={`items-center justify-center rounded-full bg-lhlBrandTint ${
        size === 44 ? 'h-[44px] w-[44px]' : size === 40 ? 'h-[40px] w-[40px]' : 'h-[36px] w-[36px]'
      }`}
    >
      <Text
        className={`font-roboto-semibold ${large ? 'text-[16px]' : 'text-[12px]'} text-lhlAccent`}
      >
        {initials || '?'}
      </Text>
    </View>
  );
}

export interface Segment<K extends string> {
  key: K;
  label: string;
}

/**
 * The console's segmented control (Figma "Segmented control", e.g.
 * 10463:41371): a 2pt-padded warm groove, the selected segment a white card
 * with a beige edge and Medium ink text, the rest Regular secondary grey.
 *
 * 44 tall overall (40pt segments in the 2pt groove) with 15pt labels, per
 * app/lib/sizing.ts. The frame's segments were 8pt-padded 14pt text, ~35
 * overall, with no hitSlop -- and hitSlop could not fix it anyway, since the
 * segments touch and a slop would overlap the neighbour.
 *
 * Not the app's existing segment pattern (lhlSegmentTrack with a page-coloured
 * hole): these frames draw the selected segment as a raised white card, which
 * is why the groove is its own token — see lhlFillWarm in globals.css.
 */
export function SegmentedControl<K extends string>({
  segments,
  value,
  onChange,
}: {
  segments: Segment<K>[];
  value: K;
  onChange: (key: K) => void;
}) {
  const elevation = useElevation();
  return (
    <View accessibilityRole="tablist" className="flex-row rounded-[8px] bg-lhlFillWarm p-[2px]">
      {segments.map((segment) => {
        const selected = segment.key === value;
        return (
          <Pressable
            key={segment.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(segment.key)}
            // The unselected segments carry a transparent 1pt border so the
            // selected one's edge does not make it 2pt taller than its
            // neighbours and jolt the row on every tap.
            className={`min-h-[40px] flex-1 items-center justify-center rounded-[8px] border px-[4px] ${
              selected ? 'border-lhlBorderSoft bg-lhlSurface' : 'border-transparent'
            }`}
            // Only the selected segment is raised; the rest sit flat in the groove.
            style={selected ? elevation.control : undefined}
          >
            <Text
              numberOfLines={1}
              className={`text-tab ${
                selected
                  ? 'font-roboto-medium text-lhlInk'
                  : 'font-roboto text-lhlSecondaryTextGrey'
              }`}
            >
              {segment.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The console's underline tab row: the six section tabs under "Manage <org>"
 * (Figma 10463:35460) and Point Requests' Pending / Approved / Denied
 * (10463:42653). Accent label over a 2pt brand underline, the row over a 1pt
 * beige rule, tabs packed from the left -- unlike ProfileTabRow, whose tabs
 * split the width equally.
 *
 * Each tab is TAB_ROW.height (44) tall with a 15pt label (app/lib/sizing.ts).
 * The frame drew ~25pt of 14pt Regular text and the old row padded it with
 * negative margins; it was still the control the user called out as "pretty
 * small". 15pt Medium is also wider, and six of them (Overview ... Files) no
 * longer fit across a 335pt content width on an iPhone SE / mini -- they were
 * already within a few points at 14. So the row SCROLLS when it doesn't fit,
 * and fills the width with even spacing when it does (flexGrow + space-between
 * on the content), so on most phones it looks exactly like a fixed row.
 *
 * The active tab is scrolled into view whenever it changes, because the pager
 * under the console can change it by swipe: swipe to Files on a narrow phone
 * and the underline would otherwise be off-screen.
 *
 * `spread` (default) spaces the tabs across the row, which six tabs need;
 * false packs them from the left 20 apart, Point Requests' three-tab look.
 *
 * `bleed` is the screen's horizontal padding. The scroller extends into it so
 * a clipped tab is cut at the screen edge rather than 20pt in from it, which
 * is what tells the user the row scrolls.
 */
export function ConsoleTabRow<K extends string>({
  tabs,
  value,
  onChange,
  spread = true,
  bleed = 0,
}: {
  tabs: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  spread?: boolean;
  bleed?: number;
}) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  // x / width of each tab, from onLayout, for scrolling the active one in.
  const layouts = useRef<Partial<Record<K, { x: number; width: number }>>>({});
  const viewportWidth = useRef(0);

  const revealActive = React.useCallback(() => {
    const box = layouts.current[value];
    if (!box || viewportWidth.current === 0) return;
    // Centre the tab, clamped by ScrollView itself at the far end. box.x is
    // relative to the tab list, which starts `bleed` into the content.
    scrollRef.current?.scrollTo({
      x: Math.max(0, bleed + box.x + box.width / 2 - viewportWidth.current / 2),
      animated: true,
    });
  }, [value, bleed]);

  useEffect(revealActive, [revealActive]);

  return (
    <View style={{ marginHorizontal: -bleed }}>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        onLayout={(e) => {
          viewportWidth.current = e.nativeEvent.layout.width;
        }}
        // flexGrow lets the tab list stretch to the viewport when it fits, so
        // its justify-between spreads the tabs; when it doesn't, the list is
        // its natural width and the row scrolls.
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: bleed }}
      >
        {/* grow, not flex-1: flex-1's zero basis would squeeze the tabs
            into the viewport instead of letting the row scroll. */}
        <View
          accessibilityRole="tablist"
          className={`grow flex-row ${spread ? 'justify-between gap-[12px]' : 'gap-[20px]'}`}
        >
          {tabs.map(({ key, label }) => {
            const active = key === value;
            return (
              <Pressable
                key={key}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => onChange(key)}
                onLayout={(e) => {
                  layouts.current[key] = {
                    x: e.nativeEvent.layout.x,
                    width: e.nativeEvent.layout.width,
                  };
                  if (key === value) revealActive();
                }}
                // 8pt of side padding, cancelled by an equal negative margin,
                // widens the touch box past the word (taps just beside
                // "Events" used to miss) without spreading the labels apart --
                // six 15pt labels 12 apart only just fit a 362pt row. Padding,
                // not hitSlop, because Android ignores slop outside the parent.
                className="-mx-[8px] h-tap justify-end px-[8px]"
              >
                <View className="flex-1 justify-center">
                  <Text
                    numberOfLines={1}
                    className={`font-roboto-medium text-tab ${
                      active ? 'text-lhlAccent' : 'text-lhlSecondaryTextGrey'
                    }`}
                  >
                    {label}
                  </Text>
                </View>
                <View className={`h-[2px] ${active ? 'bg-lhlBurntOrange' : 'bg-transparent'}`} />
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
      {/* The rule stays the content width, as in the frame; only the tabs bleed. */}
      <View className="h-px bg-lhlBorderSoft" style={{ marginHorizontal: bleed }} />
    </View>
  );
}

/** An empty tab / segment: one centred line on the page, no card. */
export function ConsoleEmptyState({ title, body }: { title: string; body?: string }) {
  const elevation = useElevation();
  return (
    <View
      className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
      style={elevation.card}
    >
      <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">{title}</Text>
      {body ? (
        <Text className="font-roboto mt-[4px] text-center text-[14px] text-lhlSecondaryTextGrey">
          {body}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The 48x28 switch from the Join Method frames (10463:40855): a burnt-orange
 * pill with a 24pt white knob, or the light-grey pill when off. Drawn rather
 * than RN's Switch because the platform switches differ in size and colour
 * from the frame on both OSes.
 */
export function ConsoleToggle({
  value,
  onChange,
  accessibilityLabel,
  disabled,
  size = 'default',
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  accessibilityLabel: string;
  disabled?: boolean;
  /** 'small' is the 44x26 / 22pt-knob switch on the Points program card (10463:42513). */
  size?: 'default' | 'small';
}) {
  const small = size === 'small';
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      disabled={disabled}
      // The switch is drawn at the frame's size (it reads as a switch at any
      // size; growing it looks wrong next to iOS's own), so the slop is
      // computed to bring the touch box to 44 both ways. A flat 8 left the
      // small 26pt variant at 42.
      hitSlop={small ? hitSlopFor(26, 44) : hitSlopFor(28, 48)}
      onPress={() => onChange(!value)}
      className={`${small ? 'min-h-[26px] w-[44px]' : 'min-h-[28px] w-[48px]'} justify-center rounded-full px-[2px] ${
        value ? 'items-end bg-lhlBurntOrange' : 'items-start bg-lhlPlaceholderGrey'
      } ${disabled ? 'opacity-50' : ''}`}
    >
      {/* theme-exempt: the knob is white on both the orange and grey track. */}
      <View
        className={`${small ? 'min-h-[22px] w-[22px]' : 'min-h-[24px] w-[24px]'} rounded-full`}
        style={{ backgroundColor: '#FFFFFF' }}
      />
    </Pressable>
  );
}

/**
 * The 22pt radio (10463:40825): selected is a 2pt burnt-orange ring around a
 * 10pt dot; unselected a 1.5pt light-grey ring (LHL Light Grey #D9D9D9 ->
 * lhlPlaceholderGrey). Presentational — the row it sits in is the control.
 */
export function ConsoleRadio({ selected }: { selected: boolean }) {
  return selected ? (
    <View className="h-[22px] w-[22px] items-center justify-center rounded-full border-2 border-lhlBurntOrange">
      <View className="h-[10px] w-[10px] rounded-full bg-lhlBurntOrange" />
    </View>
  ) : (
    <View
      className="h-[22px] w-[22px] rounded-full border-lhlPlaceholderGrey"
      style={{ borderWidth: 1.5 }}
    />
  );
}

/**
 * The back arrow + 19pt title row every pushed console screen opens with
 * (Feedback Form 10463:41853, Point Requests 10463:42654, Your points
 * 10463:39794): a 15pt arrow, 14 to the title. `right` is the optional disc at
 * the far end.
 *
 * The frame's row is 29pt (the title's line height); the back button is drawn
 * 44 tall now (min-h-tap, app/lib/sizing.ts) so the arrow -- the one thing on
 * the row you actually aim for -- has a real box rather than a 15pt glyph and
 * a hitSlop.
 */
export function ConsoleScreenHeader({
  title,
  right,
  onBack,
}: {
  title: string;
  right?: React.ReactNode;
  onBack?: () => void;
}) {
  const colors = useThemeColors();
  const router = useRouter();
  return (
    <View className="flex-row items-center justify-between">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={{ left: 12, right: 12 }}
        onPress={onBack ?? (() => router.back())}
        className="min-h-tap shrink flex-row items-center gap-[14px]"
      >
        <ArrowLeftIcon width={15} height={15} color={colors.ink} />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className="font-roboto-semibold shrink text-[19px] leading-[28.5px] text-lhlInk"
        >
          {title}
        </Text>
      </Pressable>
      {right}
    </View>
  );
}

/**
 * A section head: 16pt SemiBold title on the left and, optionally, a tint pill
 * button ("+ Add question", "Edit", "Category +") or a 14pt grey caption
 * ("11 of 27", "60 pts") on the right.
 *
 * The pill is a compact control (36pt, 14pt label, hitSlop to 44) rather than
 * the frame's 22pt / 12pt: it is the only way to add a question or tier, and at
 * 22pt it read as a badge, not a button.
 */
export function ConsoleSectionHead({
  title,
  action,
  caption,
}: {
  title: string;
  action?: { label: string; onPress: () => void; accessibilityLabel?: string };
  caption?: string;
}) {
  return (
    <View className="flex-row items-center justify-between gap-[8px]">
      <Text numberOfLines={1} className="font-roboto-semibold shrink text-[16px] text-lhlInk">
        {title}
      </Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
          onPress={action.onPress}
          className="min-h-control-sm justify-center rounded-full bg-lhlBrandTint px-[14px]"
        >
          <Text className="font-roboto-medium text-control text-lhlAccent">{action.label}</Text>
        </Pressable>
      ) : caption ? (
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">{caption}</Text>
      ) : null}
    </View>
  );
}

/**
 * A grouped white card of rows split by 1pt beige hairlines (16 radius, 1pt
 * beige edge): the Feedback Form's question list, Your points' history, the
 * Select a point lists. Falsy children are dropped so a conditional row
 * does not leave a doubled divider.
 */
export function ConsoleGroup({ children }: { children: React.ReactNode }) {
  const elevation = useElevation();
  const rows = React.Children.toArray(children).filter(Boolean);
  return (
    <View
      className="overflow-hidden rounded-[16px] border border-lhlBorderSoft bg-lhlSurface"
      style={elevation.card}
    >
      {rows.map((row, i) => (
        <View key={i}>
          {i > 0 ? <View className="h-px bg-lhlBorderSoft" /> : null}
          {row}
        </View>
      ))}
    </View>
  );
}

/**
 * The 22pt checkbox (10463:41868): checked is a burnt-orange square with a
 * white 12x9 tick; unchecked a white square with a 1.5pt light-grey edge.
 * Presentational -- the row it sits in is the control.
 */
export function ConsoleCheckbox({ checked }: { checked: boolean }) {
  return checked ? (
    <View className="h-[22px] w-[22px] items-center justify-center rounded-[6px] bg-lhlBurntOrange">
      {/* theme-exempt: the tick is white on the orange square in both themes. */}
      <CheckmarkIcon width={14} height={14} color="#FFFFFF" />
    </View>
  ) : (
    <View
      className="h-[22px] w-[22px] rounded-[6px] border-lhlPlaceholderGrey bg-lhlSurface"
      style={{ borderWidth: 1.5 }}
    />
  );
}

/**
 * An 8pt progress / distribution bar: a warm track with a burnt-orange fill
 * (the Responses distribution 10463:41906, the status card 10463:39684).
 * `ratio` is clamped to 0..1.
 */
export function ConsoleBar({ ratio, trackClass }: { ratio: number; trackClass?: string }) {
  const pct = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)) * 100;
  return (
    <View
      className={`h-[8px] flex-1 overflow-hidden rounded-full ${trackClass ?? 'bg-lhlFillWarm'}`}
    >
      <View className="h-[8px] rounded-full bg-lhlBurntOrange" style={{ width: `${pct}%` }} />
    </View>
  );
}

/**
 * The modal-style header of the Request points flow (Select a point
 * 10463:39929, Request Points 10463:40042): a 14pt orange "Cancel" on the
 * left and the 19pt title centred on the full 362 width. The frame repeats
 * "Cancel" at the right edge as an invisible balancing spacer, which is what
 * the right-hand View stands in for.
 *
 * The row and the Cancel box are 44 tall (h-tap) rather than the frame's 29,
 * and both sides 56 wide, so Cancel is a real 44x56 target instead of a 14pt
 * word with a hitSlop.
 */
export function ConsoleCancelHeader({ title, onCancel }: { title: string; onCancel: () => void }) {
  return (
    <View className="h-tap flex-row items-center justify-between">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        onPress={onCancel}
        className="h-tap w-[56px] justify-center"
      >
        <Text className="font-roboto text-control text-lhlAccent">Cancel</Text>
      </Pressable>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="font-roboto-semibold shrink text-[19px] leading-[28.5px] text-lhlInk"
      >
        {title}
      </Text>
      <View className="w-[56px]" />
    </View>
  );
}

/**
 * The filter / option chip of the Files and Post Update frames (10463:42356,
 * 10463:42211, 10463:42243): selected is a burnt-orange pill, the rest white
 * pills with a 1pt beige edge.
 *
 * Compact control size (36pt, 14pt label, hitSlop to 44; app/lib/sizing.ts).
 * The frames drew 26/28pt pills with 12pt text -- smaller than the People
 * roster's chips for no reason a user could see -- and nothing padded them,
 * so they were 26pt targets. Selected now carries a same-colour border so it
 * is exactly as tall as its neighbours.
 */
export function ConsoleChip({
  label,
  selected,
  onPress,
  disabled,
  accessibilityRole = 'button',
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
  accessibilityRole?: 'button' | 'tab' | 'radio';
}) {
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityState={{ selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
      className={`min-h-control-sm justify-center rounded-full border px-[14px] ${
        selected ? 'border-lhlBurntOrange bg-lhlBurntOrange' : 'border-lhlBorderSoft bg-lhlSurface'
      } ${disabled ? 'opacity-50' : ''}`}
    >
      <Text
        className={`text-control ${
          selected ? 'font-roboto-medium text-white' : 'font-roboto text-lhlInk'
        }`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
