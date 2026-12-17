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

import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import CheckmarkIcon from '@/assets/images/checkmark.svg';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { hitSlopFor } from '@/app/lib/tapTarget';

/**
 * A 36pt-tall console button (Figma "Button", 4853:1192 / 4853:1198), or the
 * 45pt / 16pt "large" variant the Live Check-in screen and its QR overlay use
 * for their full-width actions (4840:15583 / 4840:15587, LOOP-366).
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
      hitSlop={hitSlopFor(size === 'large' ? 45 : 36)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`${size === 'large' ? 'min-h-[45px]' : 'min-h-[36px]'} flex-row items-center justify-center gap-[8px] rounded-[8px] ${container} ${
        grow ? 'flex-1' : ''
      } ${widthClass ?? ''} ${disabled ? 'opacity-50' : ''}`}
    >
      {icon}
      <Text
        className={`font-roboto-semibold ${size === 'large' ? 'text-[16px]' : 'text-[14px]'} ${text}`}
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
 * 10463:41371): a 2pt-padded warm groove, segments 8pt tall-padded, the
 * selected one a white card with a beige edge and Medium ink text, the rest
 * Regular secondary grey.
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
            className={`flex-1 items-center justify-center rounded-[8px] border py-[8px] ${
              selected ? 'border-lhlBorderSoft bg-lhlSurface' : 'border-transparent'
            }`}
            // Only the selected segment is raised; the rest sit flat in the groove.
            style={selected ? elevation.control : undefined}
          >
            <Text
              numberOfLines={1}
              className={`text-[14px] ${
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
      hitSlop={8}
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
 * 10463:39794): a 15pt arrow, 14 to the title, the title's 28.5 line height
 * making the 29pt row. `right` is the optional 38pt disc at the far end.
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
        hitSlop={12}
        onPress={onBack ?? (() => router.back())}
        className="shrink flex-row items-center gap-[14px]"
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
 * A section head: 16pt SemiBold title on the left and, optionally, a 22pt
 * tint pill button ("+ Add question", "Edit", "Category +") or a 14pt grey
 * caption ("11 of 27", "60 pts") on the right.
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
          hitSlop={8}
          onPress={action.onPress}
          className="rounded-full bg-lhlBrandTint px-[8px] py-[4px]"
        >
          <Text className="font-roboto text-[12px] text-lhlAccent">{action.label}</Text>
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
 */
export function ConsoleCancelHeader({ title, onCancel }: { title: string; onCancel: () => void }) {
  return (
    <View className="h-[29px] flex-row items-center justify-between">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        hitSlop={12}
        onPress={onCancel}
        className="w-[43px]"
      >
        <Text className="font-roboto text-[14px] text-lhlAccent">Cancel</Text>
      </Pressable>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="font-roboto-semibold shrink text-[19px] leading-[28.5px] text-lhlInk"
      >
        {title}
      </Text>
      <View className="w-[43px]" />
    </View>
  );
}

/**
 * The 12pt filter / option chip of the Files and Post Update frames
 * (10463:42356, 10463:42211, 10463:42243): selected is a borderless 26pt
 * burnt-orange pill (12 / 6 inset), the rest 28pt white pills with a 1pt
 * beige edge (13 / 7 to the text) -- the selected one is 2pt shorter in the
 * frame, so the row is items-start, not stretched. Smaller than the People
 * roster's 14pt chips (10463:40370) on purpose; the frames differ.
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
      className={`rounded-full px-[12px] py-[6px] ${
        selected ? 'bg-lhlBurntOrange' : 'border border-lhlBorderSoft bg-lhlSurface'
      } ${disabled ? 'opacity-50' : ''}`}
    >
      <Text
        className={`text-[12px] leading-[14px] ${
          selected ? 'font-roboto-medium text-white' : 'font-roboto text-lhlInk'
        }`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
