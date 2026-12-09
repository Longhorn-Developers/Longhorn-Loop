// Post Update composer (LOOP-377, parent LOOP-359; server LOOP-372).
//
// Figma: "Org Console · Post Update" 10463:42203. Cancel + "New Update", 12,
// the type chips; 24, Title (16pt label, 6, a 42pt input); 24, Message (a
// 74pt input); 24, the photo tiles (72pt); 24, the 63pt "Attach event or
// file" row; 24, "Send to" and, 24 under it, the audience chips; 24, the
// 63pt push toggle row; 24, Schedule / Post now (45pt, 8 apart).
//
// Entry points: the Overview's "Post update" quick action, "Message going" on
// the console's event cards (`?event=<id>&audience=going`, see
// useMessageGoing), and the org page's Updates tab for the team.
//
// Calls that are not obvious from the markup:
//
// 1. NO POLL. The frame's fourth type chip is out of scope (LOOP-359 brief),
//    and the server has no poll type, so the chip is left off rather than
//    drawn disabled.
//
// 2. ONE PHOTO. The frame draws two tiles and "+ Add"; org_posts stores one
//    image (image_key), so picking again replaces it.
//
// 3. TWO TOGGLES. The frame's single row reads "Send push notification" over
//    "Pin to top of the org page for 48 hours" -- two different settings
//    (`push`, `pin_48h`) under one switch. They are separate rows here, the
//    same 63pt shape, so neither is changed by accident.
//
// 4. "GOING TONIGHT" needs an attached event (the server answers 400
//    `event_id` otherwise), so the chip is disabled until one is attached and
//    reads "Going" when the event is not today. Detaching the event while
//    Going is picked falls back to All members.
//
// 5. A FILE on an All / Going post must be Public -- the download re-checks
//    the file's own audience, so a Members file would be a dead link for most
//    readers. The picker says so per file, and Post is blocked with the
//    reason, mirroring the server's `file_id` error.
//
// 6. SCHEDULE opens a date + time sheet (the create-event DateTimeField),
//    up to 60 days ahead (MAX_ORG_POST_SCHEDULE_DAYS). A scheduled post can
//    still pin for 48 h from when it goes live.
//
// 7. MULTIPART only when there is a photo; otherwise JSON. Both shapes are
//    the same fields to the route.

import DateTimeField from '@/app/components/create-event/DateTimeField';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import {
  ConsoleButton,
  ConsoleCancelHeader,
  ConsoleChip,
  ConsoleToggle,
} from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import {
  fileBadgeLabel,
  type OrgFile,
  type OrgFilesResponse,
} from '@/app/components/org/console/OrgFilesTab';
import type { OrgEvent, OrgEventsResponse } from '@/app/components/org/console/consoleTypes';
import {
  calendarDaysUntil,
  formatClock,
  monthDay,
  parseServerDate,
} from '@/app/components/org/console/eventTiming';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { appendImageFile } from '@/app/lib/imageForm';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import ChipCloseIcon from '@/assets/images/chip-close.svg';
import ImagePlusIcon from '@/assets/images/image-plus.svg';
import UploadIcon from '@/assets/images/upload.svg';
import {
  MAX_ORG_POST_LENGTH,
  MAX_ORG_POST_SCHEDULE_DAYS,
  MAX_ORG_POST_TITLE,
  type OrgPostAudience,
  type OrgPostType,
} from '@/shared/orgPosts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const TYPES: { key: OrgPostType; label: string }[] = [
  { key: 'announcement', label: 'Announcement' },
  { key: 'reminder', label: 'Reminder' },
  { key: 'recap', label: 'Recap' },
];

type Attachment =
  | { kind: 'event'; event: Pick<OrgEvent, 'id' | 'title' | 'start_datetime'> }
  | { kind: 'file'; file: OrgFile };

/**
 * Same calendar day. Not eventTiming's isToday, which also says yes for
 * anything already past (it drives "happening now" styling) -- a Past event
 * attached to a recap is not "tonight".
 */
function sameDay(iso: string | null, now: Date): boolean {
  const start = parseServerDate(iso);
  return !!start && calendarDaysUntil(start, now) === 0;
}

/** "Tonight · 6:00 PM", "Nov 20 · 6:30 PM", or "No date" for a dateless row. */
function eventWhen(iso: string | null, now: Date): string {
  const start = parseServerDate(iso);
  if (!start) return 'No date';
  if (sameDay(iso, now)) {
    return `${start.getHours() >= 17 ? 'Tonight' : 'Today'} · ${formatClock(start)}`;
  }
  return `${monthDay(start)} · ${formatClock(start)}`;
}

/** A 16pt label 6 over its control (the frame's "Field" groups). */
function FieldLabel({ children }: { children: string }) {
  return (
    <Text className="font-roboto-medium text-[16px] leading-[19px] text-lhlSecondaryTextGrey">
      {children}
    </Text>
  );
}

/**
 * The 63pt white row with a 32pt tile (Attach 10463:42235) or a switch (Push
 * 10463:42250): 12pt inset, 16pt Medium title over a 13pt caption.
 */
function RowCard({
  title,
  caption,
  left,
  right,
  onPress,
  accessibilityLabel,
}: {
  title: string;
  caption: string;
  left?: React.ReactNode;
  right: React.ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const body = (
    <>
      {left}
      <View className="flex-1 gap-[2px]">
        <Text
          numberOfLines={1}
          className="font-roboto-medium text-[16px] leading-[19px] text-lhlInk"
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          className="font-roboto text-[13px] leading-[16px] text-lhlSecondaryTextGrey"
        >
          {caption}
        </Text>
      </View>
      {right}
    </>
  );
  const className =
    'min-h-[63px] flex-row items-center gap-[12px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface px-[12px] py-[12px]';
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      onPress={onPress}
      className={className}
    >
      {body}
    </Pressable>
  ) : (
    <View className={className}>{body}</View>
  );
}

export default function PostUpdateScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ id: string; event?: string; audience?: string }>();
  const orgId = Number(params.id);
  const presetEventId = params.event ? Number(params.event) : null;
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(orgId);
  const [now] = useState(() => new Date());

  const [type, setType] = useState<OrgPostType>('announcement');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [photo, setPhoto] = useState<{
    uri: string;
    name: string | null;
    mimeType: string | null;
  } | null>(null);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [audience, setAudience] = useState<OrgPostAudience>(
    params.audience === 'going' && presetEventId ? 'going' : 'all',
  );
  const [push, setPush] = useState(true);
  const [pin48h, setPin48h] = useState(false);
  const [picking, setPicking] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [publishAt, setPublishAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The attach picker's lists. Upcoming is the cache entry the Overview and
  // Events tab already hold; Past is there for recaps.
  const upcoming = useQuery({
    queryKey: orgKeys.events(orgId, { tab: 'upcoming' }),
    queryFn: () => api.get<OrgEventsResponse>(`/orgs/${orgId}/events?tab=upcoming`, { token }),
    enabled,
  });
  const past = useQuery({
    queryKey: orgKeys.events(orgId, { tab: 'past' }),
    queryFn: () => api.get<OrgEventsResponse>(`/orgs/${orgId}/events?tab=past`, { token }),
    enabled: enabled && (picking || !!presetEventId),
  });
  const library = useQuery({
    queryKey: orgKeys.files(orgId, {}),
    queryFn: () => api.get<OrgFilesResponse>(`/orgs/${orgId}/files`, { token }),
    enabled: enabled && picking,
  });

  // "Message going" arrives with ?event=: attach it once the lists know its
  // title. Derived, not an effect, so there is no frame without it.
  const presetEvent =
    presetEventId && attachment === null
      ? ([...(upcoming.data?.events ?? []), ...(past.data?.events ?? [])].find(
          (e) => e.id === presetEventId,
        ) ?? null)
      : null;
  const [presetDismissed, setPresetDismissed] = useState(false);
  const effective: Attachment | null =
    attachment ?? (presetEvent && !presetDismissed ? { kind: 'event', event: presetEvent } : null);

  const attachedEvent = effective?.kind === 'event' ? effective.event : null;
  const attachedFile = effective?.kind === 'file' ? effective.file : null;
  const goingLabel =
    attachedEvent && sameDay(attachedEvent.start_datetime, now) ? 'Going tonight' : 'Going';
  // Note 4: Going without an event falls back to everyone.
  const effectiveAudience: OrgPostAudience =
    audience === 'going' && !attachedEvent ? 'all' : audience;
  // Note 5.
  const fileProblem =
    attachedFile && effectiveAudience !== 'officers' && attachedFile.audience !== 'public'
      ? 'Only Public files can go to everyone. Send to Officers, or make the file Public in Files.'
      : null;

  const pickPhoto = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Photo access needed', 'Enable photo library access in Settings to add a photo.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.85,
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset?.uri) {
      setPhoto({ uri: asset.uri, name: asset.fileName ?? null, mimeType: asset.mimeType ?? null });
    }
  };

  const submit = useMutation({
    mutationFn: async (when: string | null) => {
      const fields: Record<string, string | number | boolean> = {
        body: body.trim(),
        type,
        audience: effectiveAudience,
        push,
        pin_48h: pin48h,
      };
      if (title.trim()) fields.title = title.trim();
      if (attachedEvent) fields.event_id = attachedEvent.id;
      if (attachedFile) fields.file_id = attachedFile.id;
      if (when) fields.publish_at = when;
      // Note 7.
      if (!photo) return api.post(`/orgs/${orgId}/posts`, { token, body: fields });
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
      await appendImageFile(form, 'image', photo);
      return api.postForm(`/orgs/${orgId}/posts`, form, { token });
    },
    onMutate: () => setError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orgKeys.posts(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.overview(orgId) });
      router.back();
    },
    onError: (err) => {
      setScheduling(false);
      const errors =
        err instanceof ApiError
          ? ((err.body as { errors?: Record<string, string> } | null)?.errors ?? null)
          : null;
      setError(
        errors ? Object.values(errors)[0] : describeError(err, 'Couldn’t post that. Try again.'),
      );
    },
  });

  const canPost = body.trim().length > 0 && !fileProblem && !submit.isPending;
  const scheduleMax = new Date(now.getTime() + MAX_ORG_POST_SCHEDULE_DAYS * 86_400_000);
  const publishDate = publishAt ? new Date(publishAt) : null;
  const scheduleProblem = !publishDate
    ? 'Pick a date and time.'
    : // Against the screen's open time, not a live clock (render must be pure);
      // a time that has since passed is published at once by the server.
      publishDate.getTime() <= now.getTime()
      ? 'Pick a time in the future.'
      : publishDate > scheduleMax
        ? `Posts can be scheduled up to ${MAX_ORG_POST_SCHEDULE_DAYS} days ahead.`
        : null;

  const attachCaption = attachedEvent
    ? eventWhen(attachedEvent.start_datetime, now)
    : attachedFile
      ? `File · ${attachedFile.audience === 'public' ? 'Public' : attachedFile.audience === 'members' ? 'Members' : 'Officers'}`
      : 'Link an event or a file from your library';

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 40,
        }}
      >
        <View className="gap-[12px]">
          <ConsoleCancelHeader title="New Update" onCancel={() => router.back()} />
          {/* Note 1. */}
          <View accessibilityRole="radiogroup" className="flex-row flex-wrap items-start gap-[8px]">
            {TYPES.map(({ key, label }) => (
              <ConsoleChip
                key={key}
                label={label}
                accessibilityRole="radio"
                selected={type === key}
                onPress={() => setType(key)}
              />
            ))}
          </View>
        </View>

        <View className="gap-[6px]">
          <FieldLabel>Title</FieldLabel>
          <View className="h-[42px] justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[12px]">
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder="Optional"
              placeholderTextColor={colors.inkSecondary}
              maxLength={MAX_ORG_POST_TITLE}
              accessibilityLabel="Title"
              className="font-roboto p-0 text-[13px] text-lhlInk"
            />
          </View>
        </View>

        <View className="gap-[6px]">
          <FieldLabel>Message</FieldLabel>
          <TextInput
            value={body}
            onChangeText={setBody}
            placeholder="What do your members need to know?"
            placeholderTextColor={colors.inkSecondary}
            multiline
            maxLength={MAX_ORG_POST_LENGTH}
            textAlignVertical="top"
            accessibilityLabel="Message"
            className="font-roboto min-h-[74px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[12px] text-[13px] leading-[16px] text-lhlInk"
          />
        </View>

        {/* Photos 10463:42228 (note 2). */}
        <View className="flex-row gap-[8px]">
          {photo ? (
            <View>
              <Image
                source={{ uri: photo.uri }}
                contentFit="cover"
                accessibilityLabel="Selected photo"
                style={{ width: 72, height: 72, borderRadius: 8 }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                hitSlop={8}
                onPress={() => setPhoto(null)}
                className="absolute right-[4px] top-[4px] h-[20px] w-[20px] items-center justify-center rounded-full bg-lhlSurface"
              >
                <ChipCloseIcon width={8} height={8} color={colors.ink} />
              </Pressable>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={photo ? 'Replace photo' : 'Add a photo'}
            onPress={() => void pickPhoto()}
            className="h-[72px] w-[72px] items-center justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface"
          >
            {photo ? (
              <ImagePlusIcon width={17} height={17} color={colors.accent} />
            ) : (
              <Text className="font-roboto-semibold text-[13px] leading-[16px] text-lhlAccent">
                + Add
              </Text>
            )}
          </Pressable>
        </View>

        <RowCard
          title={attachedEvent?.title ?? attachedFile?.name ?? 'Attach event or file'}
          caption={attachCaption}
          accessibilityLabel={
            effective
              ? `Attached: ${attachedEvent?.title ?? attachedFile?.name}. Change`
              : 'Attach event or file'
          }
          onPress={() => setPicking(true)}
          left={
            <View className="h-[32px] w-[32px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
              {attachedFile ? (
                <Text className="font-roboto-semibold text-[9px] text-lhlAccent">
                  {fileBadgeLabel(attachedFile)}
                </Text>
              ) : (
                <UploadIcon width={19} height={19} color={colors.accent} />
              )}
            </View>
          }
          right={
            effective ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove attachment"
                hitSlop={10}
                onPress={() => {
                  setAttachment(null);
                  setPresetDismissed(true);
                }}
              >
                <ChipCloseIcon width={10} height={10} color={colors.inkSecondary} />
              </Pressable>
            ) : (
              <ChevronRightIcon width={18} height={19} color={colors.inkSecondary} />
            )
          }
        />

        <View className="gap-[24px]">
          <FieldLabel>Send to</FieldLabel>
          <View accessibilityRole="radiogroup" className="flex-row flex-wrap items-start gap-[8px]">
            <ConsoleChip
              label="All members"
              accessibilityRole="radio"
              selected={effectiveAudience === 'all'}
              onPress={() => setAudience('all')}
            />
            {/* Note 4. */}
            <ConsoleChip
              label={goingLabel}
              accessibilityRole="radio"
              selected={effectiveAudience === 'going'}
              disabled={!attachedEvent}
              onPress={() => setAudience('going')}
            />
            <ConsoleChip
              label="Officers"
              accessibilityRole="radio"
              selected={effectiveAudience === 'officers'}
              onPress={() => setAudience('officers')}
            />
          </View>
        </View>

        {/* Note 3. */}
        <View className="gap-[12px]">
          <RowCard
            title="Send push notification"
            caption={
              effectiveAudience === 'going'
                ? 'Notify everyone going'
                : effectiveAudience === 'officers'
                  ? 'Notify the officer team'
                  : 'Notify members and followers'
            }
            right={
              <ConsoleToggle
                size="small"
                value={push}
                onChange={setPush}
                accessibilityLabel="Send push notification"
              />
            }
          />
          <RowCard
            title="Pin for 48 hours"
            caption="Pin to top of the org page for 48 hours"
            right={
              <ConsoleToggle
                size="small"
                value={pin48h}
                onChange={setPin48h}
                accessibilityLabel="Pin to top of the org page for 48 hours"
              />
            }
          />
        </View>

        <View className="gap-[8px]">
          {fileProblem || error ? (
            <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
              {fileProblem ?? error}
            </Text>
          ) : null}
          <View className="flex-row gap-[8px]">
            <ConsoleButton
              label="Schedule"
              size="large"
              disabled={!canPost}
              onPress={() => {
                setError(null);
                setScheduling(true);
              }}
            />
            <ConsoleButton
              label={submit.isPending && !scheduling ? 'Posting…' : 'Post now'}
              variant="primary"
              size="large"
              disabled={!canPost}
              onPress={() => submit.mutate(null)}
            />
          </View>
        </View>
      </ScrollView>

      {/* Attach picker. */}
      <ProfileModal
        visible={picking}
        wide
        title="Attach event or file"
        onDismiss={() => setPicking(false)}
        actions={<ModalAction label="Done" variant="outline" onPress={() => setPicking(false)} />}
      >
        <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ gap: 8 }}>
          <Text className="font-roboto-semibold text-[13px] text-lhlSecondaryTextGrey">Events</Text>
          {upcoming.isLoading ? <ActivityIndicator color={colors.brand} /> : null}
          {[...(upcoming.data?.events ?? []), ...(past.data?.events ?? []).slice(0, 10)]
            .filter((e) => !e.is_draft && e.status !== 'cancelled')
            .map((event) => (
              <PickerRow
                key={`e${event.id}`}
                title={event.title}
                caption={eventWhen(event.start_datetime, now)}
                selected={attachedEvent?.id === event.id}
                onPress={() => {
                  setAttachment({ kind: 'event', event });
                  setPicking(false);
                }}
              />
            ))}
          <Text className="font-roboto-semibold mt-[8px] text-[13px] text-lhlSecondaryTextGrey">
            Files
          </Text>
          {library.isLoading ? <ActivityIndicator color={colors.brand} /> : null}
          {(library.data?.files ?? []).map((file) => (
            <PickerRow
              key={`f${file.id}`}
              title={file.name}
              caption={
                file.audience === 'public'
                  ? 'Public'
                  : `${file.audience === 'members' ? 'Members' : 'Officers'} · Officers-only posts`
              }
              selected={attachedFile?.id === file.id}
              onPress={() => {
                // Note 5: a non-public file steers the post to Officers.
                if (file.audience !== 'public') setAudience('officers');
                setAttachment({ kind: 'file', file });
                setPicking(false);
              }}
            />
          ))}
          {library.data && library.data.files.length === 0 ? (
            <Text className="font-roboto text-[13px] text-lhlSecondaryTextGrey">
              No files yet. Upload them from the console’s Files tab.
            </Text>
          ) : null}
        </ScrollView>
      </ProfileModal>

      {/* Schedule sheet (note 6). */}
      <ProfileModal
        visible={scheduling}
        wide
        title="Schedule update"
        body={`Up to ${MAX_ORG_POST_SCHEDULE_DAYS} days ahead. It posts, and notifies, at that time.`}
        onDismiss={() => !submit.isPending && setScheduling(false)}
        actions={
          <>
            <ModalAction
              label="Cancel"
              variant="outline"
              disabled={submit.isPending}
              onPress={() => setScheduling(false)}
            />
            <ModalAction
              label={submit.isPending ? 'Scheduling…' : 'Schedule'}
              variant="brand"
              disabled={!!scheduleProblem || submit.isPending}
              onPress={() => publishAt && submit.mutate(publishAt)}
            />
          </>
        }
      >
        <DateTimeField
          label="Post at"
          iso={publishAt}
          onChange={setPublishAt}
          fallbackIso={new Date(now.getTime() + 3_600_000).toISOString()}
        />
        {publishAt && scheduleProblem ? (
          <Text className="font-roboto mt-[8px] text-center text-[12px] text-lhlDestructiveRed">
            {scheduleProblem}
          </Text>
        ) : null}
      </ProfileModal>
    </SafeAreaView>
  );
}

function PickerRow({
  title,
  caption,
  selected,
  onPress,
}: {
  title: string;
  caption: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className={`gap-[2px] rounded-[8px] border px-[12px] py-[8px] ${
        selected ? 'border-lhlBurntOrange bg-lhlBrandTint' : 'border-lhlBorderSoft bg-lhlSurface'
      }`}
    >
      <Text numberOfLines={1} className="font-roboto-medium text-[14px] text-lhlInk">
        {title}
      </Text>
      <Text numberOfLines={1} className="font-roboto text-[12px] text-lhlSecondaryTextGrey">
        {caption}
      </Text>
    </Pressable>
  );
}
