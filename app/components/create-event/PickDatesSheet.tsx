// "Pick dates" -- the sheet behind "Select multiple dates" (LOOP-398, Figma
// "Create · 5a Pick multiple dates (sheet)").
//
// For the event that happens on several days with no pattern to them: a
// workshop series on the 12th, 20th and 28th, a booth on whichever days the
// tables were free. Every picked date gets the same time of day as the Starts
// row, which the summary card says in so many words, because "same details
// on different days" is the whole contract of this mode.
//
// Edits are a draft until Done (the header link or the button): dragging the
// sheet away or tapping the scrim discards them, like any other sheet that
// has an explicit commit.
//
// Layout, from the frame (sheet-relative): handle 8, header 28, segmented
// control 67 (43 tall), month row 126 (20), weekday letters 162 (40), grid
// 218 (40pt rows 2 apart), summary 16 under the grid, button 16 under that,
// 32 to the bottom edge. 20pt gutters.

import * as haptics from '@/app/lib/haptics';
import DragDismissSheet from '@/app/components/modals/DragDismissSheet';
import {
  DayCell,
  PrimaryButton,
  SheetHeader,
  SheetSummary,
} from '@/app/components/create-event/WhenParts';
import { useThemeColors } from '@/app/lib/themeColors';
import IconButton from '@/app/components/buttons/IconButton';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import {
  MAX_SERIES_OCCURRENCES,
  WEEKDAY_LETTERS,
  WEEKDAY_LONG,
  dateKeyFromIso,
  daysInMonth,
  formatAustinTimeRange,
  formatDateRange,
  formatDayDate,
  formatMonthYear,
  parseDateKey,
  toDateKey,
  weekdayOf,
  type DateKey,
} from '@/shared/eventRecurrence';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

type Mode = 'one' | 'multiple';

export interface PickDatesSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The current start: its date seeds "One date", its time is every date's. */
  startIso: string;
  endIso: string;
  allDay: boolean;
  /** Dates already picked, or [] when the event is not in this mode yet. */
  pickedDates: DateKey[];
  /**
   * Commit. One date (in either mode) comes back as a one-element list: the
   * caller moves the start there and leaves multiple-dates mode, because a
   * "series" of one is just an event.
   */
  onDone: (dates: DateKey[]) => void;
}

export default function PickDatesSheet(props: PickDatesSheetProps) {
  // Mounted only while open, so every open starts from the event's current
  // answer instead of whatever an abandoned previous visit left behind.
  if (!props.visible) return null;
  return <PickDatesBody {...props} />;
}

function PickDatesBody({
  visible,
  onClose,
  startIso,
  endIso,
  allDay,
  pickedDates,
  onDone,
}: PickDatesSheetProps) {
  const colors = useThemeColors();
  const startKey = dateKeyFromIso(startIso) ?? dateKeyFromIso(new Date().toISOString())!;
  const today = dateKeyFromIso(new Date().toISOString())!;

  // Opened from the "Select multiple dates" row, so it opens in Multiple
  // dates -- that is the question the row asked -- seeded with the start date
  // so the first tap adds a second day instead of replacing the only one.
  const [mode, setMode] = useState<Mode>('multiple');
  const [selected, setSelected] = useState<DateKey[]>(
    pickedDates.length > 0 ? [...pickedDates].sort() : [startKey],
  );
  const first = parseDateKey(selected[0] ?? startKey)!;
  const [month, setMonth] = useState({ year: first.year, month: first.month });

  const toggle = (key: DateKey) => {
    if (mode === 'one') {
      setSelected([key]);
      return;
    }
    setSelected((prev) => {
      if (prev.includes(key)) return prev.filter((d) => d !== key);
      // The series cap (shared/eventRecurrence.ts). Refusing the 53rd tap is
      // kinder than accepting it and silently dropping a date at post time.
      if (prev.length >= MAX_SERIES_OCCURRENCES) return prev;
      return [...prev, key].sort();
    });
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    // Down to one keeps the earliest, which is the start the event already
    // has more often than not.
    if (next === 'one' && selected.length > 1) setSelected([selected[0]]);
  };

  const commit = () => {
    if (selected.length === 0) {
      onClose();
      return;
    }
    onDone(selected);
  };

  const shiftMonth = (delta: number) => {
    setMonth(({ year, month: m }) => {
      const index = year * 12 + (m - 1) + delta;
      return { year: Math.floor(index / 12), month: (index % 12) + 1 };
    });
  };

  // Can't page back past the month that holds today: every day there would
  // be greyed out anyway.
  const todayDate = parseDateKey(today)!;
  const canGoBack = month.year * 12 + month.month > todayDate.year * 12 + todayDate.month;

  const weeks = monthGrid(month.year, month.month);

  const summaryTitle =
    selected.length === 0
      ? 'No dates selected'
      : `${selected.length} ${selected.length === 1 ? 'date' : 'dates'} selected · ${formatDateRange(
          selected[0],
          selected[selected.length - 1],
        )}`;
  const summaryDetail = allDay
    ? 'All day on every date'
    : `Same time on every date: ${formatAustinTimeRange(startIso, endIso)}`;

  return (
    <DragDismissSheet
      visible={visible}
      onClose={onClose}
      grabber="compact"
      sheetStyle={{ paddingHorizontal: 20, paddingBottom: 32 }}
    >
      <SheetHeader title="Pick dates" onDone={commit} />

      {/* Segmented: 16 under the header, two segments 4 apart. The frame's
          43pt groove with a 4pt inset left 35pt segments; now 44 with a 2pt
          inset like the shared SegmentedToggle (app/lib/sizing.ts), and the
          segments' 2pt slop reaches the groove's edge so the whole 44 taps. */}
      <View
        accessibilityRole="radiogroup"
        className="mt-[16px] h-control flex-row gap-[4px] rounded-[10px] bg-lhlSegmentTrack p-[2px]"
      >
        {(['one', 'multiple'] as const).map((m) => {
          const active = m === mode;
          return (
            <Pressable
              key={m}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              onPress={() => {
                haptics.select();
                switchMode(m);
              }}
              hitSlop={{ top: 2, bottom: 2 }}
              className={`flex-1 items-center justify-center rounded-[8px] ${
                active ? 'bg-lhlSurface' : ''
              }`}
            >
              {/* The frame sets the chosen segment at 16pt and the other at
                  14pt -- weight AND size carry the state. The other is the
                  15pt tab floor now, still a step under the chosen one. */}
              <Text
                className={
                  active
                    ? 'font-roboto-semibold text-[16px] leading-[19px] text-lhlInk'
                    : 'font-roboto text-tab text-lhlSecondaryTextGrey'
                }
              >
                {m === 'one' ? 'One date' : 'Multiple dates'}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Month: 20 tall at y=126, 16 under the control; 20pt chevrons in
          44 boxes (app/lib/sizing.ts) pulled back to the 20pt row. */}
      <View className="mt-[16px] h-[20px] flex-row items-center">
        <IconButton
          accessibilityLabel="Previous month"
          disabled={!canGoBack}
          onPress={() => {
            haptics.tap();
            shiftMonth(-1);
          }}
          align="start"
          className="-my-[12px]"
        >
          <View style={{ transform: [{ rotate: '180deg' }] }}>
            <ChevronRightIcon width={20} height={20} color={colors.ink} />
          </View>
        </IconButton>
        <Text
          accessibilityRole="header"
          className="flex-1 text-center font-roboto-semibold text-[16px] leading-[19px] text-lhlInk"
        >
          {formatMonthYear(month.year, month.month)}
        </Text>
        <IconButton
          accessibilityLabel="Next month"
          onPress={() => {
            haptics.tap();
            shiftMonth(1);
          }}
          align="end"
          className="-my-[12px]"
        >
          <ChevronRightIcon width={20} height={20} color={colors.ink} />
        </IconButton>
      </View>

      {/* Weekdays: 40pt-tall cells 16 under the month row; 12pt letters. As
          wide as a DayCell (44) so the letters sit over their columns. */}
      <View className="mt-[16px] h-[40px] flex-row justify-between">
        {WEEKDAY_LETTERS.map((letter, i) => (
          <View
            key={i}
            accessible
            accessibilityLabel={WEEKDAY_LONG[i]}
            className="h-[40px] w-tap items-center justify-center"
          >
            <Text className="font-roboto-medium text-[12px] leading-[14px] text-lhlSecondaryTextGrey">
              {letter}
            </Text>
          </View>
        ))}
      </View>

      {/* Grid 16 under the letters; weeks 2 apart. */}
      <View className="mt-[16px] gap-[2px]">
        {weeks.map((week, w) => (
          <View key={w} className="flex-row justify-between">
            {week.map((key, i) =>
              key ? (
                <DayCell
                  key={key}
                  label={String(parseDateKey(key)!.day)}
                  selected={selected.includes(key)}
                  disabled={key < today}
                  emphasis={key === today}
                  role={mode === 'one' ? 'radio' : 'checkbox'}
                  accessibilityLabel={formatDayDate(key)}
                  onPress={() => {
                    haptics.select();
                    toggle(key);
                  }}
                />
              ) : (
                <View key={`blank-${i}`} className="h-tap w-tap" />
              ),
            )}
          </View>
        ))}
      </View>

      <View className="mt-[16px]">
        <SheetSummary title={summaryTitle} detail={summaryDetail} />
      </View>

      <View className="mt-[16px]">
        <PrimaryButton label="Done" onPress={commit} />
      </View>
    </DragDismissSheet>
  );
}

/** The month as weeks of seven, Sunday first, null for the padding days. */
function monthGrid(year: number, month: number): (DateKey | null)[][] {
  const firstWeekday = weekdayOf(toDateKey({ year, month, day: 1 }));
  const cells: (DateKey | null)[] = Array.from({ length: firstWeekday }, () => null);
  for (let day = 1; day <= daysInMonth(year, month); day++) {
    cells.push(toDateKey({ year, month, day }));
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (DateKey | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
