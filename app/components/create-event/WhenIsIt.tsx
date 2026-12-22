// Step 5 of 5: "When is it?" (LOOP-398).
//
// Built to the refreshed Figma (section 7): "Create · 5 When (single event)"
// and "Create · 5 When (weekly series)", plus the two sheets it opens --
// RepeatSheet ("5b Repeat") and PickDatesSheet ("5a Pick multiple dates").
//
// One screen, three shapes of answer:
//   - a single event: All day, Starts, Ends, a Duration shortcut;
//   - a repeating series: the same, plus a RepeatRule from the Repeat sheet;
//   - hand-picked dates: the same, plus a list of days from Pick dates.
// The last two grow a "Dates in this series" list underneath, which is the
// expansion of the answer (shared/eventRecurrence.ts) and exactly what
// CreateEventContext hands LOOP-399 to post. Removing a row there or adding a
// date edits the series, not the rule, so an officer can drop Thanksgiving
// week without rebuilding the pattern.
//
// Every time is Austin time, and says so: the pickers are pinned to
// America/Chicago (AustinPicker) and the footer repeats it, because a student
// can create an event from anywhere but the event happens on campus.
//
// Continue goes to "Review & post" (LOOP-399), which now owns everything this
// step used to carry for posting -- capacity, the points category, Preview,
// Post and Save as draft -- and posts the whole list of occurrences at once.
// This screen is back to the frames' single button.
//
// Dimensions are the frames'; the comments name the node. Content x=20 of a
// 402 frame (20pt gutters); blocks 24 apart throughout.

import * as haptics from '@/app/lib/haptics';
import AustinPicker from '@/app/components/create-event/AustinPicker';
import Chip from '@/app/components/create-event/Chip';
import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import PickDatesSheet from '@/app/components/create-event/PickDatesSheet';
import RepeatSheet from '@/app/components/create-event/RepeatSheet';
import { FieldError } from '@/app/components/create-event/RequiredField';
import {
  DateBlock,
  Pill,
  PrimaryButton,
  SectionLabel,
  Toggle,
} from '@/app/components/create-event/WhenParts';
import { type CreateEventData, useCreateEvent } from '@/app/context/CreateEventContext';
import { useThemeColors } from '@/app/lib/themeColors';
import IconButton from '@/app/components/buttons/IconButton';
import CalendarIcon from '@/assets/images/calendar.svg';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import ClockIcon from '@/assets/images/clock.svg';
import PlusIcon from '@/assets/images/plus.svg';
import RepeatIcon from '@/assets/images/repeat.svg';
import XIcon from '@/assets/images/x-close.svg';
import {
  MAX_SERIES_OCCURRENCES,
  WEEKDAY_SHORT,
  addDays,
  dateKeyFromIso,
  describeRuleSentence,
  describeRuleShort,
  formatAustinTime,
  formatAustinTimeRange,
  formatDateRange,
  formatDayDate,
  formatEventCount,
  formatMonthDay,
  isSeries,
  isoFromWall,
  parseDateKey,
  ruleDates,
  wallFromIso,
  wallFromMs,
  weekdayOf,
  withAustinDate,
  withAustinTime,
  type DateKey,
  type Occurrence,
} from '@/shared/eventRecurrence';
import React, { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Text,
  View,
} from 'react-native';
import type { SvgProps } from 'react-native-svg';

const HOUR_MS = 3_600_000;

/** Figma "Duration" chips, in minutes. */
const DURATIONS: { minutes: number; label: string }[] = [
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hr' },
  { minutes: 90, label: '1.5 hr' },
  { minutes: 120, label: '2 hr' },
  { minutes: 180, label: '3 hr' },
];

/** "Dates in this series" shows this many rows before "Show N more". */
const COLLAPSED_ROWS = 4;

/**
 * Where an untouched Starts row lands on first tap: 6:00 PM today in Austin,
 * or tomorrow once that has passed. The old step seeded 9:00 AM, but the
 * frames (and most student-org events) are evening ones, and the value has to
 * be SOMETHING -- an empty picker whose Done saves nothing is the bug
 * DateTimeField's pre-seed exists to avoid.
 */
function defaultStartIso(): string {
  const today = defaultDateKey();
  const day = wallFromMs(Date.now()).hour >= 17 ? addDays(today, 1) : today;
  return isoFromWall({ ...parseDateKey(day)!, hour: 18, minute: 0, second: 0 });
}

const plusMs = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

export default function WhenIsIt() {
  const colors = useThemeColors();
  const { data, update, goNext, occurrences } = useCreateEvent();

  const start = data.startDatetime;
  const end = data.endDatetime ?? (start ? plusMs(start, HOUR_MS) : null);
  const durationMs = start && end ? Date.parse(end) - Date.parse(start) : HOUR_MS;
  const series = isSeries(data);
  const anchor = start ? dateKeyFromIso(start) : null;

  const [picker, setPicker] = useState<{
    field: 'start' | 'end' | 'add';
    mode: 'date' | 'time';
  } | null>(null);
  const [sheet, setSheet] = useState<'repeat' | 'dates' | null>(null);
  const [showAll, setShowAll] = useState(false);
  /** Set by a Continue press, never on arrival: see EventDetails for why. */
  const [attempted, setAttempted] = useState(false);

  /**
   * "Select multiple dates" as one patch: the dates, and a start on the
   * earliest of them at `timeIso`'s Austin time (end carried along).
   *
   * expandSchedule posts pickedDates and never reads the start's DATE, so the
   * Starts row is only honest if it is kept on the first picked date. Every
   * pickedDates edit goes through here -- the sheet's Done, a row's X, "Add a
   * date", and a Starts date change -- so the row cannot drift to a date that
   * is not in the series (LOOP-398 review). One date left is not a series, as
   * PickDatesSheet's Done already treats it: it just becomes the event's date.
   */
  const pickedDatesPatch = (dates: DateKey[], timeIso: string): Partial<CreateEventData> => {
    const sorted = [...new Set(dates)].filter((d) => parseDateKey(d) !== null).sort();
    const wall = wallFromIso(timeIso);
    if (sorted.length === 0 || !wall) return {};
    const nextStart = isoFromWall({ ...wall, ...parseDateKey(sorted[0])!, second: 0 });
    return {
      startDatetime: nextStart,
      endDatetime: plusMs(nextStart, Math.max(0, durationMs)),
      pickedDates: sorted.length > 1 ? sorted : [],
    };
  };

  /**
   * Moving the start carries the end with it, so the duration survives -- and
   * carries the series with it when the start changes DATE (LOOP-398 review):
   *
   *  - Picked dates: the old first date is swapped for the new one (see
   *    pickedDatesPatch), rather than the Starts row showing a day the list
   *    and the post leave out.
   *  - A weekly rule stores explicit weekdays, seeded from the start's weekday
   *    when the sheet was opened. Left alone, "Weekly on Tuesday" with the
   *    start moved to a Wednesday silently starts the series on the NEXT
   *    Tuesday and never creates the Wednesday the Starts row shows. So the
   *    old start's weekday is swapped for the new one. If the old weekday was
   *    not in the rule (deliberately unticked), the rule is left as chosen.
   *  - Removed and added dates were made against the old series and are
   *    cleared, as RepeatSheet's Done clears them for a new rule.
   *
   * A time-only change keeps the date, so none of this fires for it.
   */
  const setStart = (iso: string) => {
    const nextAnchor = dateKeyFromIso(iso);
    const moved = anchor !== null && nextAnchor !== null && nextAnchor !== anchor;
    if (moved && data.pickedDates.length > 0) {
      update(pickedDatesPatch([...data.pickedDates.filter((d) => d !== anchor), nextAnchor], iso));
      return;
    }
    const patch: Partial<CreateEventData> = {
      startDatetime: iso,
      endDatetime: plusMs(iso, Math.max(0, durationMs)),
    };
    if (moved && data.repeat) {
      patch.excludedDates = [];
      patch.addedDates = [];
      const was = weekdayOf(anchor);
      const now = weekdayOf(nextAnchor);
      if (data.repeat.frequency === 'weekly' && was !== now && data.repeat.weekdays.includes(was)) {
        patch.repeat = {
          ...data.repeat,
          weekdays: [...new Set([...data.repeat.weekdays.filter((d) => d !== was), now])].sort(
            (a, b) => a - b,
          ),
        };
      }
    }
    update(patch);
  };

  /**
   * An end before the start drags the start back by the current duration,
   * the way calendar apps resolve it, instead of storing an event the server
   * would refuse (end_datetime must be on or after start_datetime). The drag
   * goes through setStart so a series follows the new start date.
   *
   * Not for an all-day event (LOOP-398 review): its times are hidden, so the
   * comparison is by date only. A picked Ends date on or before the Starts
   * date makes it a one-day event; the start never moves. Comparing instants
   * there used to drag a 10 PM start back a day because the hidden end time
   * (1 AM, from an earlier duration chip) was "before" it, and the event
   * posted on a day nobody picked.
   */
  const setEnd = (iso: string) => {
    if (start && data.allDay) {
      const endKey = dateKeyFromIso(iso);
      const startKey = dateKeyFromIso(start);
      if (endKey && startKey && endKey <= startKey) {
        // The hidden end time on the start's day if that is still after the
        // start (so switching All day back off keeps a sensible length),
        // otherwise the start itself.
        const sameDay = withAustinDate(iso, new Date(start));
        update({ endDatetime: Date.parse(sameDay) >= Date.parse(start) ? sameDay : start });
        return;
      }
      update({ endDatetime: iso });
      return;
    }
    if (start && Date.parse(iso) < Date.parse(start)) {
      setStart(plusMs(iso, -Math.max(0, durationMs)));
      return;
    }
    update({ endDatetime: iso });
  };

  /**
   * The pre-seed: an empty Starts row gets a real value BEFORE its picker
   * opens, so accepting the wheel as shown still saves it. Ends is seeded an
   * hour on, which is also the "1 hr" chip lighting up on arrival.
   */
  const openPicker = (field: 'start' | 'end', mode: 'date' | 'time') => {
    if (!start) {
      const seeded = defaultStartIso();
      update({ startDatetime: seeded, endDatetime: plusMs(seeded, HOUR_MS) });
    }
    setPicker({ field, mode });
  };

  const onPick = (picked: Date) => {
    if (!picker) return;
    const base = picker.field === 'end' ? end : start;
    if (picker.field === 'add') {
      addDate(dateKeyFromIso(picked.toISOString()));
      return;
    }
    if (!base) return;
    const next =
      picker.mode === 'date' ? withAustinDate(base, picked) : withAustinTime(base, picked);
    if (picker.field === 'start') setStart(next);
    else setEnd(next);
  };

  const ensureStart = (): string => {
    if (start) return start;
    const seeded = defaultStartIso();
    update({ startDatetime: seeded, endDatetime: plusMs(seeded, HOUR_MS) });
    return seeded;
  };

  // --- Series edits -------------------------------------------------------

  /** The rule's own dates, before exclusions and additions. */
  const ruleDateSet = new Set(data.repeat && anchor ? ruleDates(anchor, data.repeat) : []);

  const addDate = (key: DateKey | null) => {
    if (!key) return;
    // Already in the list: nothing to add, and not a reason for the limit alert.
    if (occurrences.some((o) => o.date === key)) return;
    if (occurrences.length >= MAX_SERIES_OCCURRENCES) {
      Alert.alert(
        'That is the limit',
        `One series can have up to ${MAX_SERIES_OCCURRENCES} events. Remove a date to add another.`,
      );
      return;
    }
    if (data.repeat) {
      // A rule date someone removed earlier comes back by un-excluding it, not
      // as an added date. Otherwise the row would be backed twice, and its X
      // would only drop the added copy -- a tap that seems to do nothing.
      update({
        addedDates: ruleDateSet.has(key) ? data.addedDates : [...data.addedDates, key],
        excludedDates: data.excludedDates.filter((d) => d !== key),
      });
    } else if (start) {
      update(pickedDatesPatch([...data.pickedDates, key], start));
    }
  };

  /**
   * Removes the row whatever backs it: an added copy AND the rule's own date,
   * so one tap always takes the row out of the list (LOOP-398 review).
   */
  const removeDate = (key: DateKey) => {
    if (data.repeat) {
      update({
        addedDates: data.addedDates.filter((d) => d !== key),
        excludedDates:
          ruleDateSet.has(key) && !data.excludedDates.includes(key)
            ? [...data.excludedDates, key]
            : data.excludedDates,
      });
    } else if (start) {
      update(
        pickedDatesPatch(
          data.pickedDates.filter((d) => d !== key),
          start,
        ),
      );
    }
  };

  // --- Continue -----------------------------------------------------------

  const onContinue = () => {
    if (!start || occurrences.length === 0) {
      setAttempted(true);
      return;
    }
    goNext();
  };

  // --- Words --------------------------------------------------------------

  const subtitle =
    data.repeat && anchor
      ? describeRuleSentence(data.repeat, anchor)
      : data.pickedDates.length > 0
        ? `${data.pickedDates.length} dates, same time on each.`
        : 'Set the time, then repeat it if it happens more than once.';

  const last = occurrences[occurrences.length - 1];
  const repeatTitle =
    data.repeat && anchor ? describeRuleShort(data.repeat, anchor) : 'Does not repeat';
  const repeatHint =
    data.repeat && last
      ? `${formatEventCount(occurrences.length)} · ends ${formatMonthDay(last.date)}`
      : 'Make this a weekly or custom series';
  const datesTitle =
    data.pickedDates.length > 0
      ? `${formatEventCount(occurrences.length)} on chosen dates`
      : 'Select multiple dates';
  const datesHint =
    data.pickedDates.length > 0 && occurrences.length > 0
      ? formatDateRange(occurrences[0].date, last.date)
      : 'Same details on different days';

  const place =
    data.venueType === 'online' ? 'Online' : data.locationFull.trim() || 'Location to be added';

  const visible = showAll ? occurrences : occurrences.slice(0, COLLAPSED_ROWS);
  const hidden = occurrences.length - visible.length;

  const pickerBase = picker?.field === 'end' ? end : start;

  return (
    // style, not className: this is React Native's SafeAreaView, which
    // NativeWind does not map (it only maps react-native-safe-area-context's).
    // As className="flex-1 ..." the flex was dropped, the screen collapsed to
    // zero height, and the step showed as a blank background. Steps 1-3 pass a
    // style for the same reason.
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <CreateStepHeader variant="refreshed" title="When is it?" subtitle={subtitle} />

          {/* Date & time: y=225, 24 under the title block; 362 x 190 card,
              rows 58 / 64 / 64 with 1pt dividers inside a 1pt border. */}
          <View className="mt-[24px] overflow-hidden rounded-[10px] border border-lhlMutedBorder bg-lhlSurface">
            {/* All day: 20pt clock 16 in, the label at x=48, the 44pt toggle 16
                from the right. */}
            <View className="h-[58px] flex-row items-center px-[16px]">
              <ClockIcon width={20} height={20} color={colors.ink} />
              <Text className="ml-[12px] flex-1 font-roboto text-[16px] leading-[19px] text-lhlInk">
                All day
              </Text>
              <Toggle
                value={data.allDay}
                onChange={(allDay) => {
                  ensureStart();
                  update({ allDay });
                }}
                accessibilityLabel="All day"
              />
            </View>
            <View className="h-px bg-lhlDivider" />
            <TimeRow
              label="Starts"
              iso={start}
              allDay={data.allDay}
              onDate={() => openPicker('start', 'date')}
              onTime={() => openPicker('start', 'time')}
            />
            <View className="h-px bg-lhlDivider" />
            <TimeRow
              label="Ends"
              iso={start ? end : null}
              allDay={data.allDay}
              onDate={() => openPicker('end', 'date')}
              onTime={() => openPicker('end', 'time')}
            />
          </View>
          <FieldError show={attempted && !start} message="Set when your event starts." />

          {/* Duration: y=439, 24 under the card; chips 8 under the label. Not
              shown for an all-day event, which has no length to pick. */}
          {!data.allDay ? (
            <View className="mt-[24px]">
              <SectionLabel>Duration</SectionLabel>
              <View
                accessibilityRole="radiogroup"
                className="mt-[8px] flex-row flex-wrap gap-[8px]"
              >
                {DURATIONS.map((d) => (
                  <Chip
                    key={d.minutes}
                    role="radio"
                    label={d.label}
                    // Lit only on an exact match, so a 6:00-7:20 event shows no
                    // chip rather than claiming to be "1 hr".
                    selected={start !== null && durationMs === d.minutes * 60_000}
                    onPress={() => {
                      const s = ensureStart();
                      update({ endDatetime: plusMs(s, d.minutes * 60_000) });
                    }}
                  />
                ))}
              </View>
            </View>
          ) : null}

          {/* Repeat: 24 under Duration; rows 12 under the label, 12 apart. A
              series shows only the row that made it -- the other kind of
              series is reached by setting this one back to none. */}
          <View className="mt-[24px]">
            <SectionLabel>Repeat</SectionLabel>
            <View className="mt-[12px] gap-[12px]">
              {data.pickedDates.length === 0 ? (
                <NavRow
                  Icon={RepeatIcon}
                  title={repeatTitle}
                  hint={repeatHint}
                  onPress={() => {
                    ensureStart();
                    setSheet('repeat');
                  }}
                />
              ) : null}
              {data.repeat === null ? (
                <NavRow
                  Icon={CalendarIcon}
                  title={datesTitle}
                  hint={datesHint}
                  onPress={() => {
                    ensureStart();
                    setSheet('dates');
                  }}
                />
              ) : null}
            </View>
          </View>

          {series && occurrences.length > 0 ? (
            <>
              {/* Series header: 24 under Repeat, 22 tall; the count pill is 22
                  tall with its 12pt label 8 in. */}
              <View className="mt-[24px] h-[22px] flex-row items-center justify-between">
                <SectionLabel>Dates in this series</SectionLabel>
                <View className="h-[22px] justify-center rounded-full bg-lhlSurfaceGrey px-[8px]">
                  <Text className="font-roboto-medium text-[12px] leading-[14px] text-lhlInk">
                    {formatEventCount(occurrences.length)}
                  </Text>
                </View>
              </View>

              {/* Dates: 24 under the header; 74pt rows 12 apart. */}
              <View className="mt-[24px] gap-[12px]">
                {visible.map((o) => (
                  <DateRow
                    key={o.date}
                    occurrence={o}
                    allDay={data.allDay}
                    place={place}
                    // The last event cannot be removed: a series of none is
                    // not an answer to "When is it?".
                    onRemove={occurrences.length > 1 ? () => removeDate(o.date) : undefined}
                  />
                ))}

                {occurrences.length > COLLAPSED_ROWS ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      haptics.tap();
                      setShowAll((v) => !v);
                    }}
                    className="h-[45px] items-center justify-center rounded-lg border border-lhlMutedBorder bg-lhlSurface active:opacity-80"
                  >
                    <Text className="font-roboto-medium text-[16px] leading-[19px] text-lhlAccent">
                      {showAll ? 'Show fewer' : `Show ${hidden} more`}
                    </Text>
                  </Pressable>
                ) : null}

                {/* Add a date: 45 tall, a 16pt plus 8 left of the label. */}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    haptics.tap();
                    setPicker({ field: 'add', mode: 'date' });
                  }}
                  className="h-[45px] flex-row items-center justify-center rounded-lg border border-lhlMutedBorder bg-lhlSurface active:opacity-80"
                >
                  <PlusIcon width={16} height={16} color={colors.accent} />
                  <Text className="ml-[8px] font-roboto-medium text-[16px] leading-[19px] text-lhlAccent">
                    Add a date
                  </Text>
                </Pressable>
              </View>
            </>
          ) : null}

          {/* Footer: 24 above the button; 12pt on a 14pt line. */}
          <Text className="mt-[24px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey">
            Times are shown in Central Time (Austin, TX).
          </Text>

          {/* Button: y=1187, 24 under the footer, 362 x 45. Never disabled --
              a disabled button cannot say what it is waiting for; a press
              without a start names the missing field instead. */}
          <View className="mt-[24px]">
            <PrimaryButton label="Continue" onPress={onContinue} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <AustinPicker
        mode={picker?.mode ?? null}
        value={
          picker?.field === 'add'
            ? new Date(
                isoFromWall({
                  ...parseDateKey(addDays(last?.date ?? anchor ?? defaultDateKey(), 7))!,
                  hour: 12,
                  minute: 0,
                }),
              )
            : new Date(pickerBase ?? defaultStartIso())
        }
        // Dates before today are never selectable; Ends also never before the
        // start's day (an earlier TIME that day is handled by setEnd).
        minimumDate={
          new Date(
            isoFromWall({
              ...parseDateKey(picker?.field === 'end' && anchor ? anchor : defaultDateKey())!,
              hour: 0,
              minute: 0,
            }),
          )
        }
        onChange={onPick}
        onClose={() => setPicker(null)}
      />

      {start ? (
        <>
          <RepeatSheet
            visible={sheet === 'repeat'}
            onClose={() => setSheet(null)}
            startIso={start}
            rule={data.repeat}
            onDone={(repeat) => {
              // A new rule starts a new series: per-date edits made against
              // the old one would otherwise resurface as stray exclusions.
              update({ repeat, pickedDates: [], excludedDates: [], addedDates: [] });
              setShowAll(false);
              setSheet(null);
            }}
          />
          <PickDatesSheet
            visible={sheet === 'dates'}
            onClose={() => setSheet(null)}
            startIso={start}
            endIso={end ?? plusMs(start, HOUR_MS)}
            allDay={data.allDay}
            pickedDates={data.pickedDates}
            onDone={(dates) => {
              // The earliest date becomes the start (keeping its time), so the
              // Starts row always shows the first event. One date is not a
              // series: it just moves the event. See pickedDatesPatch.
              update({
                ...pickedDatesPatch(dates, start),
                repeat: null,
                excludedDates: [],
                addedDates: [],
              });
              setShowAll(false);
              setSheet(null);
            }}
          />
        </>
      ) : null}
    </SafeAreaView>
  );
}

/** Today's Austin date. */
function defaultDateKey(): DateKey {
  return dateKeyFromIso(new Date().toISOString())!;
}

/**
 * Figma "Starts" / "Ends": 64 tall, the 16pt label 16 in, then the date pill
 * and the time pill 8 apart, 16 from the right edge. An all-day event drops
 * the time pill; an empty row shows what it is waiting for.
 */
function TimeRow({
  label,
  iso,
  allDay,
  onDate,
  onTime,
}: {
  label: string;
  iso: string | null;
  allDay: boolean;
  onDate: () => void;
  onTime: () => void;
}) {
  const key = iso ? dateKeyFromIso(iso) : null;
  return (
    <View className="h-[64px] flex-row items-center px-[16px]">
      <Text className="flex-1 font-roboto text-[16px] leading-[19px] text-lhlInk">{label}</Text>
      <View className="flex-row gap-[8px]">
        <Pill
          label={key ? formatDayDate(key) : 'Add date'}
          accessibilityLabel={`${label} date${key ? `, ${formatDayDate(key)}` : ''}`}
          onPress={onDate}
        />
        {!allDay ? (
          <Pill
            label={iso ? formatAustinTime(iso) : 'Time'}
            accessibilityLabel={`${label} time${iso ? `, ${formatAustinTime(iso)}` : ''}`}
            onPress={onTime}
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * Figma "Row" under Repeat: 62 tall; a 36pt tile 17 in holding an 18pt glyph;
 * the copy at x=65 as a 19pt title over a 14pt hint, 2 apart; the 18 x 19
 * chevron 17 from the right. Step 4's "More options" rows, but these open a
 * sheet, so the chevron keeps pointing right.
 */
function NavRow({
  Icon,
  title,
  hint,
  onPress,
}: {
  Icon: React.FC<SvgProps>;
  title: string;
  hint: string;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${hint}`}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      // 60 + the 1pt border top and bottom = the frame's 62; 16 + 1 = its 17.
      className="h-[62px] flex-row items-center rounded-[10px] border border-lhlMutedBorder bg-lhlSurface px-[16px] active:opacity-80"
    >
      <View className="h-[36px] w-[36px] items-center justify-center rounded-[8px] bg-lhlSurfaceGrey">
        <Icon width={18} height={18} color={colors.ink} />
      </View>
      <View className="ml-[12px] flex-1">
        <Text
          numberOfLines={1}
          className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk"
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          className="mt-[2px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey"
        >
          {hint}
        </Text>
      </View>
      <View className="ml-[12px]">
        <ChevronRightIcon width={18} height={19} color={colors.inkMuted} />
      </View>
    </Pressable>
  );
}

/**
 * Figma "Date row": 74 tall. A 44 x 48 date block 17 in (the weekday at 12pt
 * over the day number at 16pt), the copy at x=73 -- "Tue, Jan 12" over
 * "6:00 – 7:00 PM · BLT 3.100" -- and an 18pt X 17 from the right.
 */
function DateRow({
  occurrence,
  allDay,
  place,
  onRemove,
}: {
  occurrence: Occurrence;
  allDay: boolean;
  place: string;
  onRemove?: () => void;
}) {
  const colors = useThemeColors();
  const day = parseDateKey(occurrence.date)!;
  const when = allDay ? 'All day' : formatAustinTimeRange(occurrence.startIso, occurrence.endIso);
  return (
    <View className="h-[74px] flex-row items-center rounded-[10px] border border-lhlMutedBorder bg-lhlSurface px-[16px]">
      <DateBlock weekday={WEEKDAY_SHORT[weekdayOf(occurrence.date)]} day={day.day} />
      <View className="ml-[12px] flex-1">
        <Text
          numberOfLines={1}
          className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk"
        >
          {formatDayDate(occurrence.date)}
        </Text>
        <Text
          numberOfLines={1}
          className="mt-[2px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey"
        >
          {when} · {place}
        </Text>
      </View>
      {onRemove ? (
        // A 44 box (app/lib/sizing.ts) centred where the old 18pt slot was:
        // the -13 right margin keeps the cross 25 in from the card's edge.
        <IconButton
          accessibilityLabel={`Remove ${formatDayDate(occurrence.date)}`}
          onPress={() => {
            haptics.tap();
            onRemove();
          }}
          className="-mr-[13px]"
        >
          <XIcon width={12} height={13} color={colors.inkMuted} />
        </IconButton>
      ) : null}
    </View>
  );
}
