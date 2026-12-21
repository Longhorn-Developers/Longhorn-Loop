// Small pieces the "When is it?" step and its two sheets share (LOOP-398).
//
// Each one is drawn identically in all four step-5 frames of the Figma
// (section 7: "5 When (single event)", "5 When (weekly series)", "5a Pick
// multiple dates", "5b Repeat"), so they live once here rather than three
// times in three files that would each be free to drift by a point.
// Dimensions are the frames'; each comment names the node it came from.

import * as haptics from '@/app/lib/haptics';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

/**
 * Figma "Pill": 32 tall, the label 12 in from each side on a 16pt line.
 * Hugs its label. Drawn at the compact chip size (36, 14 in) with the slop
 * that takes it to 44 (app/lib/sizing.ts), like every other tappable chip.
 */
export function Pill({
  label,
  onPress,
  accessibilityLabel,
  children,
}: {
  label?: string;
  onPress?: () => void;
  accessibilityLabel: string;
  /** Replaces the label, for the "After [12] events" pill's inline input. */
  children?: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        haptics.select();
        onPress?.();
      }}
      disabled={!onPress}
      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
      className="h-control-sm flex-row items-center rounded-lg bg-lhlSurfaceGrey px-[14px] active:opacity-70"
    >
      {children ?? (
        <Text className="font-roboto text-[14px] leading-[16px] text-lhlInk">{label}</Text>
      )}
    </Pressable>
  );
}

/** A section label: 16pt semibold on a 19pt line ("Duration", "Repeat", "On", "Ends"). */
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">{children}</Text>
  );
}

/**
 * Figma "Sheet header": 23 tall, the 20pt title on the left and a 16pt Done
 * (39 wide, y=2) on the right. Done is the same commit as the button at the
 * bottom of the sheet -- the header one is there for a thumb already at the
 * top after picking dates. Done's Pressable is a 44-tall box (app/lib/sizing.ts)
 * pulled back into the 23pt row with a negative margin, rather than a 19pt
 * line padded with slop.
 */
export function SheetHeader({ title, onDone }: { title: string; onDone: () => void }) {
  return (
    <View className="h-[23px] flex-row items-center justify-between">
      <Text
        accessibilityRole="header"
        className="font-roboto-semibold text-[20px] leading-[23px] text-lhlInk"
      >
        {title}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          haptics.tap();
          onDone();
        }}
        className="-my-[10.5px] min-h-tap min-w-tap items-end justify-center"
      >
        <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlAccent">Done</Text>
      </Pressable>
    </View>
  );
}

/**
 * Figma "Summary": 59 tall -- 12 top, a 19pt line, 2, a 14pt line, 12 bottom
 * -- with the text 16 in. Tinted rather than outlined: it is a read-out of
 * the choices above it, not another control.
 */
export function SheetSummary({ title, detail }: { title: string; detail: string }) {
  return (
    <View
      accessibilityLiveRegion="polite"
      className="rounded-[10px] bg-lhlSurfaceGrey px-[16px] py-[12px]"
    >
      <Text numberOfLines={1} className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk">
        {title}
      </Text>
      <Text
        numberOfLines={1}
        className="mt-[2px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey"
      >
        {detail}
      </Text>
    </View>
  );
}

/** Figma "Button": 362 x 45, the wizard's brand fill. */
export function PrimaryButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      className={`h-[45px] items-center justify-center rounded-lg bg-lhlBurntOrange active:opacity-80 ${
        disabled ? 'opacity-65' : ''
      }`}
    >
      {/* text-white on the brand fill, as everywhere else in the wizard:
          white sits on lhlBurntOrange in both themes. */}
      <Text className="font-roboto-semibold text-[16px] text-white">{label}</Text>
    </Pressable>
  );
}

/**
 * The outlined second button under a PrimaryButton: same 362 x 45, 8 below it
 * in every frame that stacks two ("6 Review & post", "7 Posted").
 */
export function SecondaryButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      className={`h-[45px] items-center justify-center rounded-lg border border-lhlMutedBorder bg-lhlSurface active:opacity-80 ${
        disabled ? 'opacity-65' : ''
      }`}
    >
      <Text className="font-roboto-semibold text-[16px] text-lhlInk">{label}</Text>
    </Pressable>
  );
}

/**
 * Figma "Date block": 44 x 48, the weekday at 12pt (14 box, y=7.5) over the
 * day number at 16pt (19 box, y=21.5). The tile on "Dates in this series"
 * (step 5) and on the Posted screen's event rows (LOOP-399) -- one component
 * so the two cannot disagree about what a date looks like.
 */
export function DateBlock({ weekday, day }: { weekday: string; day: number }) {
  return (
    <View className="h-[48px] w-[44px] items-center justify-center rounded-[8px] bg-lhlSurfaceGrey">
      <Text className="font-roboto-semibold text-[12px] leading-[14px] text-lhlSecondaryTextGrey">
        {weekday.toUpperCase()}
      </Text>
      <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">{day}</Text>
    </View>
  );
}

/**
 * Figma "Toggle": 44 x 26, a 22pt knob inset 2. Hand-drawn rather than RN's
 * Switch, whose native size (51 x 31 on iOS) cannot be set and would push the
 * All day row past the frame's 58.
 *
 * The knob is lhlSurface, not white: CLAUDE.md bans hardcoded white fills,
 * and the surface token reads as a knob on both the brand track and the
 * muted-border one in either theme.
 */
export function Toggle({
  value,
  onChange,
  accessibilityLabel,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  accessibilityLabel: string;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      onPress={() => {
        haptics.select();
        onChange(!value);
      }}
      hitSlop={9}
      className={`h-[26px] w-[44px] justify-center rounded-full px-[2px] ${
        value ? 'items-end bg-lhlBurntOrange' : 'items-start bg-lhlMutedBorder'
      }`}
    >
      <View className="h-[22px] w-[22px] rounded-full bg-lhlSurface" />
    </Pressable>
  );
}

/** Figma "Radio": 20 x 20, a 10pt dot (x=5) when chosen. */
export function RadioDot({ selected }: { selected: boolean }) {
  return (
    <View
      className={`h-[20px] w-[20px] items-center justify-center rounded-full border-[1.5px] ${
        selected ? 'border-lhlBurntOrange' : 'border-lhlMutedBorder'
      }`}
    >
      {selected ? <View className="h-[10px] w-[10px] rounded-full bg-lhlBurntOrange" /> : null}
    </View>
  );
}

/**
 * A round cell: the calendar's days and the Repeat sheet's weekday chips.
 * Seven spread across the sheet with justify-between, so no column maths here.
 * The frames drew 40 x 40; it is 44 (app/lib/sizing.ts) so a day is a full
 * target -- seven 44s are 308, inside the 335 a 375pt phone leaves the sheet.
 */
export function DayCell({
  label,
  selected,
  disabled = false,
  emphasis = false,
  large = false,
  onPress,
  accessibilityLabel,
  role = 'checkbox',
}: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  /** Today, on the calendar. */
  emphasis?: boolean;
  /** The weekday chips' letters are 16pt (19 box); calendar numbers 14pt (16). */
  large?: boolean;
  onPress?: () => void;
  accessibilityLabel: string;
  role?: 'checkbox' | 'radio';
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={
        role === 'radio' ? { selected, disabled } : { checked: selected, disabled }
      }
      disabled={disabled || !onPress}
      onPress={() => {
        haptics.select();
        onPress?.();
      }}
      className={`h-tap w-tap items-center justify-center rounded-full ${
        selected
          ? 'bg-lhlBurntOrange'
          : large
            ? 'border border-lhlMutedBorder bg-lhlSurface'
            : 'bg-transparent'
      }`}
    >
      <Text
        className={`${large ? 'text-[16px] leading-[19px]' : 'text-[14px] leading-[16px]'} ${
          selected
            ? 'font-roboto-semibold text-white'
            : disabled
              ? 'font-roboto text-lhlMutedText'
              : emphasis
                ? 'font-roboto-semibold text-lhlAccent'
                : 'font-roboto text-lhlInk'
        }`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
