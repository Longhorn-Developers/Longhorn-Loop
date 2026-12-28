// "Review & post" (LOOP-399): the screen after step 5, and the one that posts.
//
// Built to the refreshed Figma (section 7), frame "Create · 6 Review & post
// (12 events)". Every number below is that frame's; the comments name the
// node. Content x=20 of a 402 frame (20pt gutters), blocks 24 apart.
//
// What is on it, top to bottom:
//   - the header with an "ALMOST DONE" eyebrow instead of a step number --
//     this is not a sixth step (see CREATE_EVENT_SCREENS);
//   - a hero card shaped like the event's own page: cover, type chip, title,
//     who is hosting;
//   - Posting as / When / Where / Bucket & tags, each with an Edit link that
//     jumps back to the step that answers it (editFromReview, so Continue
//     there comes straight back here);
//   - for a series, the "Posting N events" note, because N rows going live is
//     the one thing on this screen an officer could not undo with one tap.
//
// NOT IN THE FRAME, AND HERE ANYWAY: capacity and the org points category.
// They lived on step 5 only because Post did (LOOP-397 parked them there), and
// the frames give them no other home; they are settings of the post, so they
// sit with the post button, between the summary and it. Save as draft likewise
// follows Post here from step 5 -- for a single event only, since the server
// refuses a series draft and a draft of just the first date would quietly drop
// the rest.

import * as haptics from '@/app/lib/haptics';
import CreateStepHeader from '@/app/components/create-event/CreateStepHeader';
import SaveDraftButton from '@/app/components/create-event/SaveDraftButton';
import { usePostEvent } from '@/app/components/create-event/usePostEvent';
import {
  PrimaryButton,
  SecondaryButton,
  SectionLabel,
} from '@/app/components/create-event/WhenParts';
import { parseCapacityInput } from '@/app/components/org/EditEventOverlay';
import PointCategoryPicker from '@/app/components/org/points/PointCategoryPicker';
import {
  CREATE_EVENT_STEPS,
  useCreateEvent,
  type CreateEventStep,
} from '@/app/context/CreateEventContext';
import { INTEREST_CATEGORIES } from '@/app/lib/interestCategories';
import { useThemeColors } from '@/app/lib/themeColors';
import ImageIcon from '@/assets/images/image.svg';
import RepeatIcon from '@/assets/images/repeat.svg';
import { describeOccurrences, formatEventCount } from '@/shared/eventRecurrence';
import { MAX_EVENT_CAPACITY } from '@/shared/eventStatus';
import { EVENT_TYPES } from '@/shared/eventTypes';
import React from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

const stepIndexOf = (step: CreateEventStep) => CREATE_EVENT_STEPS.indexOf(step);

export default function ReviewPost() {
  const colors = useThemeColors();
  const { data, update, occurrences, setPreviewing, editFromReview } = useCreateEvent();
  const { post, isPending, token } = usePostEvent();

  const count = occurrences.length;
  const series = count > 1;
  const typeLabel = EVENT_TYPES.find((t) => t.id === data.eventType)?.label ?? null;
  const host = data.poster?.name ?? '';
  const bucket = INTEREST_CATEGORIES.find((c) => c.id === data.discoveryBucket)?.label ?? null;
  const location = data.locationFull.trim();
  const where =
    data.venueType === 'online'
      ? location
        ? `Online · ${location}`
        : 'Online'
      : location || 'Location to be added';
  const bucketAndTags = [bucket, data.interestTags.join(', ')].filter(Boolean).join(' · ');

  const edit = (step: CreateEventStep) => () => editFromReview(stepIndexOf(step));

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
          <CreateStepHeader
            busy={isPending}
            variant="review"
            eyebrow="ALMOST DONE"
            title="Review & post"
            subtitle="Check the details. You can edit any event after it is live."
          />

          {/* Event preview: y=208, 24 under the title block; 362 x 221 inside
              a 1pt border. Cover 110 tall; the body below is 16 in, the 22pt
              type pill at the top, the 23pt title 8 under it, the 16pt host
              line 8 under that, 16 to the bottom edge. */}
          <View className="mt-[24px] overflow-hidden rounded-[10px] border border-lhlMutedBorder bg-lhlSurface">
            <View className="h-[110px] items-center justify-center bg-lhlCover">
              {data.imageUrl ? (
                <Image
                  source={{ uri: data.imageUrl }}
                  accessibilityIgnoresInvertColors
                  style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
                  resizeMode="cover"
                />
              ) : (
                // No flyer: the frame's 28pt image glyph, centred.
                <ImageIcon width={28} height={28} color={colors.inkMuted} />
              )}
            </View>
            <View className="p-[16px]">
              {typeLabel ? (
                // Figma "Pill": 22 tall, the 12pt label 8 in (x=8, y=4).
                <View className="mb-[8px] h-[22px] justify-center self-start rounded-full bg-lhlBrandSoft px-[8px]">
                  <Text className="font-roboto-medium text-[12px] leading-[14px] text-lhlAccent">
                    {typeLabel}
                  </Text>
                </View>
              ) : null}
              <Text
                numberOfLines={2}
                className="font-roboto-semibold text-[20px] leading-[23px] text-lhlInk"
              >
                {data.title.trim()}
              </Text>
              {host ? (
                <Text
                  numberOfLines={1}
                  className="mt-[8px] font-roboto text-[14px] leading-[16px] text-lhlSecondaryTextGrey"
                >
                  {host}
                </Text>
              ) : null}
            </View>
          </View>

          {/* Details: y=453, 24 under the card; 362 wide inside a 1pt border,
              four rows split by 1pt dividers. */}
          <View className="mt-[24px] overflow-hidden rounded-[10px] border border-lhlMutedBorder bg-lhlSurface">
            <DetailRow label="Posting as" value={host} onEdit={edit('whosPosting')} />
            <View className="h-px bg-lhlDivider" />
            <DetailRow
              label="When"
              value={describeOccurrences(occurrences, data.allDay)}
              onEdit={edit('whenIsIt')}
            />
            <View className="h-px bg-lhlDivider" />
            <DetailRow label="Where" value={where} onEdit={edit('eventDetails')} />
            <View className="h-px bg-lhlDivider" />
            {/* Tags, not the bucket: step 3 is where tags are picked, and it
                carries its own Change link back to the bucket (LOOP-397). */}
            <DetailRow label="Bucket & tags" value={bucketAndTags} onEdit={edit('interestTags')} />
          </View>

          {series ? (
            // Series banner: y=756, 24 under Details, 362 x 73. A 20pt repeat
            // glyph 16 in, vertically centred; the copy at x=48 (12 after it),
            // 12 from the top -- a 19pt line, 2, then two 14pt lines.
            //
            // The Figma's second sentence ends "Edit one or the whole series
            // later". Editing a whole series does not exist yet (series_id is
            // stored so it can), so the line promises only what is true today.
            <View
              accessibilityRole="summary"
              className="mt-[24px] flex-row items-center rounded-[10px] bg-lhlBrandSoft px-[16px] py-[12px]"
            >
              <RepeatIcon width={20} height={20} color={colors.accent} />
              <View className="ml-[12px] flex-1">
                <Text className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk">
                  Posting {formatEventCount(count)}
                </Text>
                <Text className="mt-[2px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey">
                  Each gets its own event page. You can edit any one of them later.
                </Text>
              </View>
            </View>
          ) : null}

          {/* Capacity and points: see the header comment. Same 24pt rhythm as
              the frame's blocks; the input is the wizard's 45pt field. */}
          <View className="mt-[24px]">
            <SectionLabel>Capacity</SectionLabel>
            <TextInput
              value={data.capacity}
              onChangeText={(text) => update({ capacity: text })}
              placeholder="No limit"
              placeholderTextColor={colors.inkMuted}
              keyboardType="number-pad"
              accessibilityLabel="Capacity"
              className="mt-[8px] h-[45px] rounded-lg border border-lhlMutedBorder bg-lhlSurface px-[13px] font-roboto text-[16px] text-lhlInk"
              style={{ paddingVertical: 0, includeFontPadding: false, textAlignVertical: 'center' }}
            />
            {parseCapacityInput(data.capacity) === 'invalid' ? (
              <Text className="mt-[6px] font-roboto text-[12px] text-lhlDestructiveRed">
                Use a whole number from 1 to {MAX_EVENT_CAPACITY.toLocaleString()}.
              </Text>
            ) : series ? (
              // A limit per event, not across the series: each date is its own
              // events row with its own RSVP count.
              <Text className="mt-[6px] font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey">
                Applies to each event in the series.
              </Text>
            ) : null}
          </View>

          {/* Points category (LOOP-379): only when posting as an org whose
              points program is on; the picker renders nothing otherwise. */}
          {data.poster?.kind === 'org' ? (
            <View className="mt-[24px]">
              <PointCategoryPicker
                orgId={Number(data.poster.id)}
                token={token}
                value={data.pointCategoryId}
                onChange={(pointCategoryId) => update({ pointCategoryId })}
                label={<SectionLabel>Points category</SectionLabel>}
              />
            </View>
          ) : null}

          {/* Buttons: y=853, 24 under the banner; two 362 x 45, 8 apart. Post
              is disabled only while a post is in flight. */}
          <View className="mt-[24px] gap-[8px]">
            <PrimaryButton
              label={
                isPending ? 'Posting...' : series ? `Post ${formatEventCount(count)}` : 'Post event'
              }
              onPress={post}
              disabled={isPending}
            />
            <SecondaryButton
              label="Preview event"
              onPress={() => setPreviewing(true)}
              disabled={isPending}
            />
          </View>
          {series ? null : <SaveDraftButton disabled={isPending} />}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/**
 * Figma "Posting as" / "When" / "Where" / "Bucket & tags": 12 top and bottom,
 * the copy 16 in and 294 wide -- a 12pt label (14 box), 2, then the value at
 * 16pt on a 19pt line, wrapping (the frame's When and Bucket rows are two
 * lines, 78 tall; the others one, 59). Edit sits 16 from the right edge,
 * vertically centred, 12 after the copy. The frame's 12pt Edit is the 14pt
 * control floor in a 44 box (app/lib/sizing.ts), which the 59pt row absorbs.
 */
function DetailRow({ label, value, onEdit }: { label: string; value: string; onEdit: () => void }) {
  return (
    <View className="flex-row items-center px-[16px] py-[12px]">
      <View className="flex-1">
        <Text className="font-roboto text-[12px] leading-[14px] text-lhlSecondaryTextGrey">
          {label}
        </Text>
        <Text className="mt-[2px] font-roboto-medium text-[16px] leading-[19px] text-lhlInk">
          {value || 'Not set'}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Edit ${label.toLowerCase()}`}
        onPress={() => {
          haptics.tap();
          onEdit();
        }}
        className="ml-[12px] min-h-tap min-w-tap items-end justify-center"
      >
        <Text className="font-roboto-semibold text-control text-lhlAccent">Edit</Text>
      </Pressable>
    </View>
  );
}
