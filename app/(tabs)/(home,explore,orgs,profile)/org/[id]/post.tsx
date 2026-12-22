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
// 1. POLL (LOOP-385) is the frame's fourth type chip. Picking it renames
//    Message to Question (a poll's body is its question) and adds the poll
//    builder under it: 2-6 options, a multi-select toggle and an optional
//    close time (PollBuilder in components/org/OrgPostPoll.tsx). Post is held
//    while pollOptionsProblem -- the Worker's own check -- has a complaint.
//    Options can change only while a post is scheduled; once live the server
//    refuses them (votes were cast against the old list), so a live poll is
//    never opened here.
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
//
// 8. EDIT MODE (LOOP-386): `?postId=` from the Overview's Scheduled list.
//    The screen splits in two so the form can be prefilled without copying
//    the post into state from an effect: PostUpdateScreen loads the post
//    (from the Scheduled list's own cache entry) and, when it has a file
//    attached, the file library -- the post's file card has no audience, and
//    note 5's check needs one -- then mounts PostComposer keyed on the post
//    with its fields as the initial state. Saves go to PATCH
//    /orgs/:id/posts/scheduled/:postId, which only touches unpublished posts:
//    if the cron publishes it while the officer is editing, the save answers
//    409 and the screen says so instead of rewriting a post people were
//    already notified about. Every field is sent on save, so the server's
//    attachment checks see the post as the form shows it. A post that is no
//    longer in the list (published or cancelled meanwhile) gets a short
//    message instead of an empty form.

import IconButton from '@/app/components/buttons/IconButton';
import DateTimeField from '@/app/components/create-event/DateTimeField';
import { PollBuilder } from '@/app/components/org/OrgPostPoll';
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
import {
  POST_TYPE_LABELS,
  useScheduledPosts,
} from '@/app/components/org/console/OrgScheduledPosts';
import { API_BASE_URL } from '@/app/config/api';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { appendImageFile } from '@/app/lib/imageForm';
import { alertIfHeldBack, type Moderated } from '@/app/lib/moderationAlert';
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
  MIN_POLL_OPTIONS,
  pollOptionsProblem,
  type OrgPost,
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

const TYPES: { key: OrgPostType; label: string }[] = (
  ['announcement', 'reminder', 'recap', 'poll'] as const
).map((key) => ({ key, label: POST_TYPE_LABELS[key] }));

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
  const elevation = useElevation();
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
      style={elevation.card}
    >
      {body}
    </Pressable>
  ) : (
    <View className={className} style={elevation.card}>
      {body}
    </View>
  );
}

/** A scheduled post being edited (note 8), and its attached file if any. */
type EditTarget = { post: OrgPost; file: OrgFile | null };

export default function PostUpdateScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const params = useLocalSearchParams<{
    id: string;
    event?: string;
    audience?: string;
    postId?: string;
  }>();
  const orgId = Number(params.id);
  const editingId = params.postId ? Number(params.postId) : null;
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(orgId);

  // Note 8. Both queries stay idle when this is a new post.
  const scheduled = useScheduledPosts(orgId, token, enabled && editingId !== null);
  const editPost =
    editingId !== null ? (scheduled.data?.posts.find((p) => p.id === editingId) ?? null) : null;
  const library = useQuery({
    queryKey: orgKeys.files(orgId, {}),
    queryFn: () => api.get<OrgFilesResponse>(`/orgs/${orgId}/files`, { token }),
    enabled: enabled && !!editPost?.file,
  });

  if (editingId === null) {
    return (
      <PostComposer
        orgId={orgId}
        token={token}
        enabled={enabled}
        presetEventId={params.event ? Number(params.event) : null}
        presetAudience={params.audience}
        edit={null}
      />
    );
  }
  const loading = scheduled.isLoading || (!!editPost?.file && library.isLoading);
  if (loading || !editPost) {
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        <View className="gap-[24px] px-[20px] pt-[16px]">
          <ConsoleCancelHeader title="Edit Update" onCancel={() => router.back()} />
          {loading ? (
            <ActivityIndicator color={colors.brand} />
          ) : (
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              {scheduled.isError
                ? 'Couldn’t load this update. Go back and try again.'
                : 'This update is no longer scheduled. It has already been posted or was cancelled.'}
            </Text>
          )}
        </View>
      </SafeAreaView>
    );
  }
  return (
    <PostComposer
      key={editPost.id}
      orgId={orgId}
      token={token}
      enabled={enabled}
      presetEventId={null}
      edit={{
        post: editPost,
        file: editPost.file
          ? (library.data?.files.find((f) => f.id === editPost.file?.id) ?? null)
          : null,
      }}
    />
  );
}

function PostComposer({
  orgId,
  token,
  enabled,
  presetEventId,
  presetAudience,
  edit,
}: {
  orgId: number;
  token: string | null;
  enabled: boolean;
  presetEventId: number | null;
  presetAudience?: string;
  edit: EditTarget | null;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [now] = useState(() => new Date());
  const initial = edit?.post ?? null;

  const [type, setType] = useState<OrgPostType>(initial?.type ?? 'announcement');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [photo, setPhoto] = useState<{
    uri: string;
    name: string | null;
    mimeType: string | null;
  } | null>(null);
  // Note 8: the saved photo, shown until replaced or removed.
  const [existingImage, setExistingImage] = useState<string | null>(initial?.image_url ?? null);
  const [attachment, setAttachment] = useState<Attachment | null>(() => {
    if (initial?.event) return { kind: 'event', event: initial.event };
    if (edit?.file) return { kind: 'file', file: edit.file };
    return null;
  });
  const [audience, setAudience] = useState<OrgPostAudience>(
    initial?.audience ?? (presetAudience === 'going' && presetEventId ? 'going' : 'all'),
  );
  const [push, setPush] = useState(initial?.push ?? true);
  // A scheduled post's pending 48 h pin is pinned_until without pinned_at.
  const [pin48h, setPin48h] = useState(!!initial?.pinned_until);
  const [picking, setPicking] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [publishAt, setPublishAt] = useState<string | null>(initial?.publish_at ?? null);
  const [error, setError] = useState<string | null>(null);
  // Note 1.
  const [pollOptions, setPollOptions] = useState<string[]>(
    initial?.poll?.options.map((o) => o.label) ?? Array<string>(MIN_POLL_OPTIONS).fill(''),
  );
  const [pollMulti, setPollMulti] = useState(initial?.poll?.multi ?? false);
  const [pollClosesAt, setPollClosesAt] = useState<string | null>(initial?.poll?.closes_at ?? null);
  const isPoll = type === 'poll';
  const pollProblem = isPoll ? pollOptionsProblem(pollOptions) : null;
  // Not on a blank form: "Options can't be empty" before anything is typed
  // would read as an error the officer made.
  const shownPollProblem = pollProblem && body.trim() ? pollProblem : null;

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
      const fields: Record<string, string | number | boolean | null | string[]> = {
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
      if (isPoll) {
        fields.poll_options = pollOptions;
        fields.poll_multi = pollMulti;
        fields.poll_closes_at = pollClosesAt;
      }
      if (edit) {
        // Note 8: every field, nulls included, so a cleared title or a
        // removed attachment is cleared on the server too. publish_at null
        // is "Post now".
        fields.title = title.trim() || null;
        fields.event_id = attachedEvent?.id ?? null;
        fields.file_id = attachedFile?.id ?? null;
        fields.publish_at = when;
        if (!photo && !existingImage && initial?.image_url) fields.remove_image = true;
      }
      const path = edit ? `/orgs/${orgId}/posts/scheduled/${edit.post.id}` : `/orgs/${orgId}/posts`;
      // Note 7.
      if (!photo) {
        return edit
          ? api.patch<Moderated>(path, { token, body: fields })
          : api.post<Moderated>(path, { token, body: fields });
      }
      const form = new FormData();
      // Multipart has no null: '' is the shared validation's "clear it". The
      // option list travels as JSON text, which the validation also reads.
      for (const [key, value] of Object.entries(fields)) {
        form.append(
          key,
          value === null ? '' : Array.isArray(value) ? JSON.stringify(value) : String(value),
        );
      }
      await appendImageFile(form, 'image', photo);
      return edit
        ? api.patchForm<Moderated>(path, form, { token })
        : api.postForm<Moderated>(path, form, { token });
    },
    onMutate: () => setError(null),
    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: orgKeys.posts(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.overview(orgId) });
      router.back();
      alertIfHeldBack(response, 'update');
    },
    onError: (err) => {
      setScheduling(false);
      const errors =
        err instanceof ApiError
          ? ((err.body as { errors?: Record<string, string> } | null)?.errors ?? null)
          : null;
      setError(
        errors
          ? Object.values(errors)[0]
          : err instanceof ApiError && err.status === 409
            ? 'This update has already been posted, so it can’t be edited here.'
            : describeError(err, 'Couldn’t post that. Try again.'),
      );
    },
  });

  const canPost = body.trim().length > 0 && !fileProblem && !pollProblem && !submit.isPending;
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
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        <View className="gap-[12px]">
          <ConsoleCancelHeader
            title={edit ? 'Edit Update' : 'New Update'}
            onCancel={() => router.back()}
          />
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
          <FieldLabel>{isPoll ? 'Question' : 'Message'}</FieldLabel>
          <TextInput
            value={body}
            onChangeText={setBody}
            placeholder={isPoll ? 'What do you want to ask?' : 'What do your members need to know?'}
            placeholderTextColor={colors.inkSecondary}
            multiline
            maxLength={MAX_ORG_POST_LENGTH}
            textAlignVertical="top"
            accessibilityLabel={isPoll ? 'Question' : 'Message'}
            className="font-roboto min-h-[74px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[12px] text-[13px] leading-[16px] text-lhlInk"
          />
        </View>

        {isPoll ? (
          <PollBuilder
            options={pollOptions}
            onOptionsChange={setPollOptions}
            multi={pollMulti}
            onMultiChange={setPollMulti}
            closesAt={pollClosesAt}
            onClosesAtChange={setPollClosesAt}
            opensAt={publishAt ?? now.toISOString()}
          />
        ) : null}

        {/* Photos 10463:42228 (note 2). */}
        <View className="flex-row gap-[8px]">
          {!photo && existingImage ? (
            <View>
              {/* The image route checks the post's audience, so it needs auth. */}
              <Image
                source={{
                  uri: `${API_BASE_URL}${existingImage}`,
                  headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                }}
                contentFit="cover"
                accessibilityLabel="Current photo"
                style={{ width: 72, height: 72, borderRadius: 8 }}
              />
              {/* The 20pt badge drawn where it was, inside a 44 box pinned to the
                  thumbnail's corner (app/lib/sizing.ts). Kept inside the 72pt
                  thumbnail so Android, which drops slop outside the parent,
                  still gets the whole target. */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                onPress={() => setExistingImage(null)}
                className="absolute right-0 top-0 h-tap w-tap items-end p-[4px]"
              >
                <View
                  className="h-[20px] w-[20px] items-center justify-center rounded-full bg-lhlSurface"
                  style={elevation.control}
                >
                  <ChipCloseIcon width={8} height={8} color={colors.ink} />
                </View>
              </Pressable>
            </View>
          ) : null}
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
                onPress={() => setPhoto(null)}
                className="absolute right-0 top-0 h-tap w-tap items-end p-[4px]"
              >
                <View
                  className="h-[20px] w-[20px] items-center justify-center rounded-full bg-lhlSurface"
                  style={elevation.control}
                >
                  <ChipCloseIcon width={8} height={8} color={colors.ink} />
                </View>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={photo || existingImage ? 'Replace photo' : 'Add a photo'}
            onPress={() => void pickPhoto()}
            className="min-h-[72px] w-[72px] items-center justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface"
          >
            {photo || existingImage ? (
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
              // 44 box with the cross on the right edge (app/lib/sizing.ts);
              // -my keeps the card at its 63pt height.
              <IconButton
                accessibilityLabel="Remove attachment"
                onPress={() => {
                  setAttachment(null);
                  setPresetDismissed(true);
                }}
                align="end"
                className="-my-[3px]"
              >
                <ChipCloseIcon width={10} height={10} color={colors.inkSecondary} />
              </IconButton>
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
            title="Send a notification"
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
                accessibilityLabel="Send a notification"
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
          {fileProblem || error || shownPollProblem ? (
            <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
              {fileProblem ?? error ?? shownPollProblem}
            </Text>
          ) : null}
          <View className="flex-row gap-[8px]">
            <ConsoleButton
              label={edit ? 'Reschedule' : 'Schedule'}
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
        title={edit ? 'Reschedule update' : 'Schedule update'}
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
              label={submit.isPending ? 'Saving…' : edit ? 'Save' : 'Schedule'}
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
