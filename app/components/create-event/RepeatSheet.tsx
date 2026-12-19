// "Repeat" -- the sheet behind the Repeat row (LOOP-398, Figma "Create · 5b
// Repeat (sheet)").
//
// Builds a RepeatRule (shared/eventRecurrence.ts): a preset, "every N
// days / weeks / months", which weekdays (weekly only) and when it stops. The
// summary card at the bottom is the rule run through the same expansion the
// series list and LOOP-399's post use, so "12 events · Tuesdays and
// Thursdays, Jan 12 – Feb 18, 2027" is a count of real dates, not arithmetic
// on the inputs that could disagree with the list behind the sheet.
//
// Like Pick dates, edits are a draft until Done.
//
// Layout, from the frame (sheet-relative): handle 8, header 28, presets 67,
// "Repeat every" 109 (35 tall), On 160, Ends 243, summary 398, button 473, 32
// to the bottom. Every block is 16 under the last; inside Ends the options sit
// 12 under the label and 12 apart. The frame is drawn on Weekly; the other
// presets drop the rows that do not apply to them.

import * as haptics from '@/app/lib/haptics';
import Chip, { CHIP_GAP } from '@/app/components/create-event/Chip';
import AustinPicker from '@/app/components/create-event/AustinPicker';
import DragDismissSheet from '@/app/components/modals/DragDismissSheet';
import {
  DayCell,
  Pill,
  PrimaryButton,
  RadioDot,
  SectionLabel,
  SheetHeader,
  SheetSummary,
} from '@/app/components/create-event/WhenParts';
import { useThemeColors } from '@/app/lib/themeColors';
import { hitSlopFor } from '@/app/lib/tapTarget';
import MinusIcon from '@/assets/images/minus.svg';
import PlusIcon from '@/assets/images/plus.svg';
import {
  MAX_REPEAT_INTERVAL,
  MAX_SERIES_OCCURRENCES,
  WEEKDAY_LETTERS,
  WEEKDAY_LONG,
  addDays,
  dateKeyFromIso,
  describeRulePattern,
  formatDateRange,
  formatEventCount,
  formatFullDate,
  isoFromWall,
  parseDateKey,
  repeatUnitLabel,
  ruleDates,
  weekdayOf,
  type DateKey,
  type RepeatEnd,
  type RepeatFrequency,
  type RepeatRule,
} from '@/shared/eventRecurrence';
import React, { useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, TextInput, View } from 'react-native';

type Preset = 'none' | RepeatFrequency;

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'none', label: 'Does not repeat' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
];

/** The unit pill cycles through these, so it doubles as a frequency switch. */
const UNIT_CYCLE: RepeatFrequency[] = ['daily', 'weekly', 'monthly'];

/**
 * "After 12 events" is the frame's default, and a sensible one: a weekly
 * meeting for most of a semester. "Never" would quietly mean the 52-event cap.
 */
const DEFAULT_COUNT = 12;

export interface RepeatSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The current start, which anchors the rule. */
  startIso: string;
  rule: RepeatRule | null;
  /** Commit; null is "Does not repeat". */
  onDone: (rule: RepeatRule | null) => void;
}

export default function RepeatSheet(props: RepeatSheetProps) {
  // Mounted only while open, so a reopened sheet shows the saved rule rather
  // than an abandoned draft from last time.
  if (!props.visible) return null;
  return <RepeatBody {...props} />;
}

function RepeatBody({ visible, onClose, startIso, rule, onDone }: RepeatSheetProps) {
  const colors = useThemeColors();
  const anchor = dateKeyFromIso(startIso)!;

  const [preset, setPreset] = useState<Preset>(rule?.frequency ?? 'none');
  const [every, setEvery] = useState(rule?.interval ?? 1);
  // The start date's own weekday is ticked on the way in, so "Weekly" means
  // "on the day this event is" until someone says otherwise.
  const [weekdays, setWeekdays] = useState<number[]>(
    rule && rule.weekdays.length > 0 ? rule.weekdays : [weekdayOf(anchor)],
  );
  const [endKind, setEndKind] = useState<RepeatEnd['kind']>(rule?.end.kind ?? 'count');
  // Until defaults to eight weeks out: far enough to be a series, and a date
  // already sitting in the pill so tapping "On" alone is a complete answer.
  const [until, setUntil] = useState<DateKey>(
    rule?.end.kind === 'until' ? rule.end.date : addDays(anchor, 56),
  );
  // A string so the field can be emptied mid-edit; parsed in `draft`.
  const [countText, setCountText] = useState(
    String(rule?.end.kind === 'count' ? rule.end.count : DEFAULT_COUNT),
  );
  const [untilPicker, setUntilPicker] = useState(false);
  const keyboardHeight = useIosKeyboardHeight();

  // Only an EMPTY field falls back to the default. `parseInt(...) || 12` used
  // to turn a typed 0 into 12 as well -- the summary jumped to "12 events"
  // and blur rewrote the field (LOOP-398 review). 0 clamps to 1 instead.
  const parsedCount = Number.parseInt(countText, 10);
  const count = Number.isNaN(parsedCount)
    ? DEFAULT_COUNT
    : Math.min(MAX_SERIES_OCCURRENCES, Math.max(1, parsedCount));

  const draft: RepeatRule | null =
    preset === 'none'
      ? null
      : {
          frequency: preset,
          interval: every,
          weekdays: preset === 'weekly' ? weekdays : [],
          end:
            endKind === 'never'
              ? { kind: 'never' }
              : endKind === 'until'
                ? { kind: 'until', date: until }
                : { kind: 'count', count },
        };

  const dates = draft ? ruleDates(anchor, draft) : [];

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) => {
      // Never down to zero days: the rule would fall back to the start's
      // weekday anyway, and a row of seven unticked circles would say "never".
      if (prev.includes(day)) return prev.length > 1 ? prev.filter((d) => d !== day) : prev;
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const cycleUnit = () => {
    const current = preset === 'none' ? 'weekly' : preset;
    setPreset(UNIT_CYCLE[(UNIT_CYCLE.indexOf(current) + 1) % UNIT_CYCLE.length]);
  };

  const summaryTitle =
    draft && dates.length > 0
      ? `${formatEventCount(dates.length)} · ${describeRulePattern(draft, anchor)}`
      : '';
  const summaryDetail =
    dates.length > 0
      ? `${formatDateRange(dates[0], dates[dates.length - 1], true)}${
          endKind === 'never' && dates.length >= MAX_SERIES_OCCURRENCES
            ? ` · stops at ${MAX_SERIES_OCCURRENCES}, the most one series can have`
            : ''
        }`
      : '';

  const untilDate = parseDateKey(until)!;

  const done = () => {
    Keyboard.dismiss();
    onDone(draft);
  };

  return (
    <DragDismissSheet
      visible={visible}
      onClose={onClose}
      grabber="compact"
      sheetStyle={{ paddingHorizontal: 20, paddingBottom: 32 }}
    >
      {/* A tap on the sheet's empty space puts the number pad away: iOS's
          has no return key, so otherwise only Done could. Not claiming the
          responder (false) lets the tap carry on, and the chips and the
          TextInput claim their own taps before this is asked. */}
      <View
        onStartShouldSetResponder={() => {
          Keyboard.dismiss();
          return false;
        }}
      >
        <SheetHeader title="Repeat" onDone={done} />

        {/* Presets at y=67, 16 under the header; 26pt chips 8 apart. */}
        <View accessibilityRole="radiogroup" className="mt-[16px] flex-row flex-wrap gap-[8px]">
          {PRESETS.map((p) => (
            <Chip
              key={p.id}
              role="radio"
              label={p.label}
              selected={preset === p.id}
              onPress={() => setPreset(p.id)}
            />
          ))}
        </View>

        {draft ? (
          <>
            {/* Every: 35 tall at y=109. Stepper 89 x 35 at x=208 (16pt glyphs
              12 in, the number between), then the unit pill 8 to its right. */}
            <View className="mt-[16px] h-[35px] flex-row items-center">
              <Text className="flex-1 font-roboto text-[16px] leading-[19px] text-lhlInk">
                Repeat every
              </Text>
              <View className="h-[35px] w-[89px] flex-row items-center justify-between rounded-lg border border-lhlMutedBorder bg-lhlSurface px-[12px]">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Fewer"
                  accessibilityState={{ disabled: every <= 1 }}
                  disabled={every <= 1}
                  onPress={() => {
                    haptics.tap();
                    setEvery((n) => Math.max(1, n - 1));
                  }}
                  hitSlop={hitSlopFor(16, 16)}
                  className={every <= 1 ? 'opacity-30' : ''}
                >
                  <MinusIcon width={16} height={16} color={colors.ink} />
                </Pressable>
                <Text
                  accessibilityLabel={`Every ${every} ${repeatUnitLabel(draft.frequency, every)}`}
                  className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk"
                >
                  {every}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="More"
                  accessibilityState={{ disabled: every >= MAX_REPEAT_INTERVAL }}
                  disabled={every >= MAX_REPEAT_INTERVAL}
                  onPress={() => {
                    haptics.tap();
                    setEvery((n) => Math.min(MAX_REPEAT_INTERVAL, n + 1));
                  }}
                  hitSlop={hitSlopFor(16, 16)}
                  className={every >= MAX_REPEAT_INTERVAL ? 'opacity-30' : ''}
                >
                  <PlusIcon width={16} height={16} color={colors.ink} />
                </Pressable>
              </View>
              <View className="ml-[8px]">
                <Pill
                  label={repeatUnitLabel(draft.frequency, every)}
                  onPress={cycleUnit}
                  accessibilityLabel={`Unit: ${repeatUnitLabel(draft.frequency, every)}. Tap to change.`}
                />
              </View>
            </View>

            {/* On (weekly only): y=160; the 40pt weekday chips 8 under the label. */}
            {draft.frequency === 'weekly' ? (
              <View className="mt-[16px]">
                <SectionLabel>On</SectionLabel>
                <View className="mt-[8px] flex-row justify-between">
                  {WEEKDAY_LETTERS.map((letter, day) => (
                    <DayCell
                      key={day}
                      large
                      label={letter}
                      selected={weekdays.includes(day)}
                      accessibilityLabel={WEEKDAY_LONG[day]}
                      onPress={() => toggleWeekday(day)}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {/* Ends: y=243. Options 12 under the label and 12 apart; 20pt radio,
              the label at x=32, pills right-aligned. */}
            <View className="mt-[16px]">
              <SectionLabel>Ends</SectionLabel>
              <View accessibilityRole="radiogroup" className="mt-[12px] gap-[12px]">
                <EndOption
                  label="Never"
                  selected={endKind === 'never'}
                  onPress={() => setEndKind('never')}
                />
                <EndOption
                  label="On"
                  selected={endKind === 'until'}
                  onPress={() => setEndKind('until')}
                >
                  <Pill
                    label={formatFullDate(until)}
                    accessibilityLabel={`End date, ${formatFullDate(until)}`}
                    onPress={() => {
                      setEndKind('until');
                      setUntilPicker(true);
                    }}
                  />
                </EndOption>
                <EndOption
                  label="After"
                  selected={endKind === 'count'}
                  onPress={() => setEndKind('count')}
                >
                  <Pill accessibilityLabel="Number of events">
                    <TextInput
                      accessibilityLabel="Number of events"
                      value={countText}
                      onChangeText={(text) => setCountText(text.replace(/[^0-9]/g, '').slice(0, 2))}
                      onFocus={() => setEndKind('count')}
                      onBlur={() => setCountText(String(count))}
                      keyboardType="number-pad"
                      maxLength={2}
                      className="min-w-[16px] p-0 text-right font-roboto text-[14px] leading-[16px] text-lhlInk"
                      style={{ includeFontPadding: false }}
                    />
                    <Text className="font-roboto text-[14px] leading-[16px] text-lhlInk">
                      {' '}
                      {count === 1 ? 'event' : 'events'}
                    </Text>
                  </Pill>
                </EndOption>
              </View>
            </View>

            <View className="mt-[16px]">
              <SheetSummary title={summaryTitle} detail={summaryDetail} />
            </View>
          </>
        ) : null}

        <View className="mt-[16px]">
          <PrimaryButton label="Done" onPress={done} />
        </View>
      </View>

      {/* Room for the number pad. The sheet is pinned to the bottom of its
          Modal, which iOS does not resize for the keyboard, so the "After N
          events" field -- the last thing in the sheet -- and the Done button
          sat under the pad (LOOP-398 review). Growing the sheet by the pad's
          height lifts both above it. */}
      {keyboardHeight > 0 ? <View style={{ height: keyboardHeight }} /> : null}

      <AustinPicker
        mode={untilPicker ? 'date' : null}
        // Noon, so the instant is unambiguously that Austin day whatever the
        // device zone's midnight would have been.
        value={new Date(isoFromWall({ ...untilDate, hour: 12, minute: 0 }))}
        minimumDate={new Date(isoFromWall({ ...parseDateKey(anchor)!, hour: 0, minute: 0 }))}
        onChange={(picked) => {
          const key = dateKeyFromIso(picked.toISOString());
          if (key) setUntil(key < anchor ? anchor : key);
        }}
        onClose={() => setUntilPicker(false)}
      />
    </DragDismissSheet>
  );
}

/**
 * The iOS keyboard's height while it is up, else 0. iOS only: an Android
 * Modal window is resized for the keyboard by the system (adjustResize), so
 * padding there would lift the sheet twice.
 */
function useIosKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardWillShow', (e) =>
      setHeight(e.endCoordinates.height),
    );
    const hide = Keyboard.addListener('keyboardWillHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

/**
 * Figma "End option": a 20pt radio, the label 12 right of it (x=32), and an
 * optional pill at the right edge. 20 tall bare, 32 with a pill.
 */
function EndOption({
  label,
  selected,
  onPress,
  children,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  children?: React.ReactNode;
}) {
  return (
    <View className={`${children ? 'h-[32px]' : 'h-[20px]'} flex-row items-center`}>
      <Pressable
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        accessibilityLabel={label}
        onPress={() => {
          haptics.select();
          onPress();
        }}
        hitSlop={{ top: CHIP_GAP, bottom: CHIP_GAP }}
        className="flex-1 flex-row items-center"
      >
        <RadioDot selected={selected} />
        <Text className="ml-[12px] font-roboto text-[16px] leading-[19px] text-lhlInk">
          {label}
        </Text>
      </Pressable>
      {children}
    </View>
  );
}
