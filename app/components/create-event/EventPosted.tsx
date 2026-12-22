// "Posted" (LOOP-399): what the create tab shows once Review & post succeeds.
//
// Built to the refreshed Figma (section 7), frame "Create · 7 Posted (12
// events)". Every number below is that frame's; the comments name the node.
//
// It replaces the old hop to Home with an "Event posted" modal. That modal
// could only say "posted"; for a series the useful answer is WHICH dates went
// live, so the first three are listed with a "+ N more" for the rest. A
// single event gets the same screen in the singular: one row, "Event posted".
//
// Reads CreateEventContext's `posted` snapshot, never the draft -- the draft
// was reset the moment the post succeeded (usePostEvent).

import { DateBlock, PrimaryButton, SecondaryButton } from '@/app/components/create-event/WhenParts';
import { type PostedSummary, useCreateEvent } from '@/app/context/CreateEventContext';
import { useGoToTab } from '@/app/lib/openInTabs';
import { useThemeColors } from '@/app/lib/themeColors';
import CheckIcon from '@/assets/images/checkmark.svg';
import {
  WEEKDAY_LONG,
  WEEKDAY_SHORT,
  formatAustinTime,
  formatAustinTimeRange,
  formatDateRange,
  formatDayDate,
  formatEventCount,
  joinWords,
  parseDateKey,
  weekdayOf,
  weekdaysOf,
  type Occurrence,
} from '@/shared/eventRecurrence';
import { moderationNotice } from '@/shared/moderation';
import { type Href, useRouter } from 'expo-router';
import React from 'react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';

/** "Dates" lists this many rows, then "+ N more events". */
const LISTED_ROWS = 3;

/**
 * The line under the title. "Weekly Build Night is live for every Tuesday and
 * Thursday, Jan 12 – Feb 18." -- the frame's words -- for a plain weekly rule,
 * where "every" is true. Hand-picked dates and other rules get the count
 * instead, rather than an "every" the list does not bear out (usePostEvent
 * drops `repeat` from the snapshot when dates were removed or added, for the
 * same reason).
 */
function summaryLine(p: PostedSummary): string {
  const first = p.occurrences[0];
  const last = p.occurrences[p.occurrences.length - 1];
  if (!first) return `${p.title} is live.`;
  if (p.occurrences.length === 1) {
    return p.allDay
      ? `${p.title} is live for ${formatDayDate(first.date)}.`
      : `${p.title} is live for ${formatDayDate(first.date)} at ${formatAustinTime(first.startIso)}.`;
  }
  const range = formatDateRange(first.date, last.date);
  if (p.repeat?.frequency === 'weekly' && p.repeat.interval === 1) {
    const days = weekdaysOf(p.occurrences.map((o) => o.date)).map((d) => WEEKDAY_LONG[d]);
    return `${p.title} is live for every ${joinWords(days)}, ${range}.`;
  }
  return `${p.title} is live on ${p.occurrences.length} dates, ${range}.`;
}

export default function EventPosted() {
  const colors = useThemeColors();
  const router = useRouter();
  const goToTab = useGoToTab();
  const { posted, setPosted } = useCreateEvent();
  if (!posted) return null;

  const count = posted.eventIds.length || posted.occurrences.length;
  const listed = posted.occurrences.slice(0, LISTED_ROWS);
  const more = count - listed.length;
  const firstId = posted.eventIds[0];
  // LOOP-402: held back by the automatic check. "Posted" and a tick would be a
  // lie, so the same layout says what happened and what to do about it.
  const held = moderationNotice(posted.moderation);

  const viewEvent = () => {
    setPosted(null);
    // Opened in the HOME tab, by naming the group: Create has no stack of its
    // own, and a bare /event/5 from here matches all four tabs' copies equally
    // (SaveDraftButton has the same problem with the org console). Home is
    // where posting used to land, and Back from the event returns there.
    // Cast for the same reason as there: the generated route types only spell
    // group-qualified paths as `.../event/[id]/index`.
    router.navigate(`/(tabs)/(home)/event/${firstId}` as Href);
  };

  const done = () => {
    setPosted(null);
    // goToTab, not replace: Home has its own stack, and a replace aimed at it
    // would stack a second Home over whatever is open there.
    goToTab('home');
  };

  return (
    // style, not className: this is React Native's SafeAreaView, which
    // NativeWind does not map (it only maps react-native-safe-area-context's).
    // As className="flex-1 ..." the flex was dropped, the screen collapsed to
    // zero height, and the step showed as a blank background. Steps 1-3 pass a
    // style for the same reason.
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Top: y=70 (where every other screen's header row starts). A 72pt
            disc centred (x=145 of 362) holding a 32pt check; the 23pt title
            16 under it; the 16pt-line summary 16 under that. */}
        {held ? null : (
          <View className="h-[72px] w-[72px] items-center justify-center self-center rounded-full bg-lhlBrandSoft">
            <CheckIcon width={32} height={32} color={colors.accent} />
          </View>
        )}
        <Text
          accessibilityRole="header"
          className="mt-[16px] text-center font-roboto-semibold text-[20px] leading-[23px] text-lhlInk"
        >
          {held?.title ?? (count > 1 ? `${formatEventCount(count)} posted` : 'Event posted')}
        </Text>
        <Text className="mt-[16px] text-center font-roboto text-[14px] leading-[16px] text-lhlSecondaryTextGrey">
          {held?.body ?? summaryLine(posted)}
        </Text>

        {/* Dates: y=253, 24 under Top; 74pt rows 12 apart, then "+ N more
            events" 12 under the last row. */}
        <View className="mt-[24px] gap-[12px]">
          {listed.map((o) => (
            <PostedRow key={o.date} title={posted.title} occurrence={o} allDay={posted.allDay} />
          ))}
          {more > 0 ? (
            <Text className="text-center font-roboto text-[14px] leading-[16px] text-lhlSecondaryTextGrey">
              + {more} more {more === 1 ? 'event' : 'events'}
            </Text>
          ) : null}
        </View>

        {/* Buttons: y=551, 24 under Dates; two 362 x 45, 8 apart. */}
        <View className="mt-[24px] gap-[8px]">
          {firstId !== undefined ? (
            <PrimaryButton
              label={count > 1 ? 'View first event' : 'View event'}
              onPress={viewEvent}
            />
          ) : null}
          <SecondaryButton label="Done" onPress={done} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Figma "Event row": 74 tall, the 44 x 48 date block 17 in (16 + the 1pt
 * border), the copy at x=73 -- the title (19pt line) over "Tue, Jan 12 ·
 * 6:00 – 7:00 PM" (14pt line), 2 apart, 17 from the right. Step 5's date row
 * without the remove X: these are live now.
 */
function PostedRow({
  title,
  occurrence,
  allDay,
}: {
  title: string;
  occurrence: Occurrence;
  allDay: boolean;
}) {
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
          {title}
        </Text>
        <Text
          numberOfLines={1}
          className="mt-[2px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey"
        >
          {formatDayDate(occurrence.date)} · {when}
        </Text>
      </View>
    </View>
  );
}
