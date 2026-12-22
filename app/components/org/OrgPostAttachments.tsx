// What an org post carries besides its words: a photo, a linked event, a file
// (Post Update v2, LOOP-372). The composer (org/[id]/post.tsx) has attached
// all three since LOOP-377 and GET /orgs/:id/posts has always returned them
// (`image_url`, `event`, `file` -- see toPost in server/src/lib/orgPosts.ts),
// but the Updates tab only drew title + body + poll, so every attachment an
// officer added was silently dropped on the reader's side.
//
// End to end, a post has AT MOST ONE OF EACH:
//   photo  org_posts.image_key -> `image_url`, an API path
//          (/orgs/:o/posts/:p/image). Migration 0046 added org_post_photos for
//          several photos, but the post routes still read and write the single
//          image_key (photoSets.ts is only wired into point requests), so a
//          `photos` array is not in the response yet. When it is, render it
//          here, not in OrgUpdatesTab.
//   event  org_posts.event_id -> `event` { id, title, start_datetime, image_url }
//          (image_url is the event's absolute public flyer URL, or null)
//   file   org_posts.file_id -> `file` { id, name, mime, kind, download_url }
//
// BOTH THE PHOTO AND THE FILE NEED THE AUTHORIZATION HEADER. The photo route
// applies the post's audience and the download route the file's, so an
// officers-only post's photo is not a public URL. That rules out two things a
// reader might reach for:
//   - PhotoPreview / FlyerFullscreenModal render a bare RN <Image uri>, which
//     sends no header; hence the small viewer below, on expo-image (which
//     sends `headers` on iOS, Android AND web -- on web it fetches the bytes
//     itself and shows a blob).
//   - expo-web-browser / Linking.openURL for the file: the browser opens the
//     URL without the header, so anything but a Public file would be a 404
//     page. lib/fileDownload.ts already solves this for the Files tab
//     (fetch with the header -> share sheet on native, a download on web), so
//     the file row uses it too.

import { fileBadgeLabel } from '@/app/components/org/console/OrgFilesTab';
import { formatClock, monthDay, parseServerDate } from '@/app/components/org/console/eventTiming';
import { API_BASE_URL } from '@/app/config/api';
import { ApiError } from '@/app/lib/api';
import { downloadAndShare } from '@/app/lib/fileDownload';
import { MIN_TAP_TARGET } from '@/app/lib/tapTarget';
import { useThemeColors } from '@/app/lib/themeColors';
import CalendarIcon from '@/assets/images/calendar.svg';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import CloseIcon from '@/assets/images/modal-close.svg';
import type { OrgPostEventCard, OrgPostFileCard } from '@/shared/orgPosts';
import { Image, type ImageLoadEventData } from 'expo-image';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * The feed image's width / height is clamped to this range; the full picture
 * is always one tap away in the viewer.
 *
 * 4:5 tall is where a portrait phone photo stops being "a photo in a post"
 * and becomes "the whole screen" -- in a scrolling feed that buries the next
 * post (Instagram crops portrait to 4:5 for the same reason). 1.91:1 wide is
 * the matching floor for panoramas, which would otherwise shrink to a strip.
 */
const MIN_ASPECT = 4 / 5;
const MAX_ASPECT = 1.91;
/**
 * Until the image reports its size. 4:3 is what most phone cameras shoot, so
 * the most common photo lands without the card jumping when it loads.
 */
const DEFAULT_ASPECT = 4 / 3;

// theme-exempt: a media viewer is black in both themes (same as
// FlyerFullscreenModal), so the photo is never framed by a light surface, and
// the close control on it is white for the same reason.
const VIEWER_BACKDROP = '#000000';
const VIEWER_CONTROL_FILL = 'rgba(255,255,255,0.18)';
const VIEWER_CONTROL_ICON = '#FFFFFF';

/** The photo route's headers: anonymous for a signed-out reader (public posts only). */
function authSource(path: string, token: string | null) {
  return {
    uri: `${API_BASE_URL}${path}`,
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  };
}

/**
 * The post's photo, full card width, tap to see it whole.
 *
 * A URL that fails (the post's photo was removed from R2, the network dropped,
 * a 404 because the audience changed under a cached feed) becomes a short
 * "Photo unavailable" row instead of an empty grey box the size of a photo --
 * tapping it retries, since a dropped connection is the common cause. The
 * retry bumps a key so expo-image starts a fresh request rather than handing
 * back its cached failure.
 */
export function PostPhoto({ path, token }: { path: string; token: string | null }) {
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [viewing, setViewing] = useState(false);
  // Memoized on purpose, not just tidiness: expo-image's web build fetches a
  // headered source itself in a useEffect keyed on the source OBJECT, so a
  // fresh literal every render (this card re-renders on poll votes, pin
  // toggles, the feed's focus refetch, and our own setAspect in onLoad)
  // re-downloaded the photo and minted a new blob URL each time.
  const source = useMemo(() => authSource(path, token), [path, token]);

  const onLoad = (e: ImageLoadEventData) => {
    const { width, height } = e.source;
    if (width > 0 && height > 0) {
      setAspect(Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, width / height)));
    }
  };

  if (failed) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Photo attached to post could not load. Tap to try again"
        onPress={() => {
          setFailed(false);
          setAttempt((n) => n + 1);
        }}
        className="items-center justify-center rounded-[12px] border border-lhlBorderSoft bg-lhlSurfaceGrey px-[12px]"
        style={{ minHeight: MIN_TAP_TARGET + 12 }}
      >
        <Text className="font-roboto text-[13px] text-lhlSecondaryTextGrey">
          Photo unavailable · Tap to retry
        </Text>
      </Pressable>
    );
  }

  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel="Photo attached to post"
        accessibilityHint="Opens the photo full screen"
        onPress={() => setViewing(true)}
        className="overflow-hidden rounded-[12px] bg-lhlSurfaceGrey"
        style={{ width: '100%', aspectRatio: aspect }}
      >
        <Image
          key={attempt}
          source={source}
          contentFit="cover"
          transition={150}
          onLoad={onLoad}
          onError={() => setFailed(true)}
          // The Pressable carries the label; a second "image" stop would make
          // VoiceOver announce the photo twice.
          accessible={false}
          style={StyleSheet.absoluteFill}
        />
      </Pressable>
      <PostPhotoViewer
        visible={viewing}
        source={source}
        imageKey={attempt}
        onClose={() => setViewing(false)}
      />
    </>
  );
}

/**
 * The whole photo on black. Pinch-to-zoom comes from the native ScrollView
 * (maximumZoomScale), which only iOS implements; Android and web show the
 * photo fitted to the screen. Same trade-off, and same reasoning, as
 * FlyerFullscreenModal: no image-zoom dependency for one viewer.
 */
function PostPhotoViewer({
  visible,
  source,
  imageKey,
  onClose,
}: {
  visible: boolean;
  source: ReturnType<typeof authSource>;
  imageKey: number;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  return (
    <Modal
      visible={visible}
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      <View style={viewerStyles.backdrop}>
        <ScrollView
          maximumZoomScale={4}
          minimumZoomScale={1}
          bouncesZoom
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ width, height }}
        >
          <Image
            key={imageKey}
            source={source}
            contentFit="contain"
            accessibilityLabel="Photo attached to post"
            style={{ width, height }}
          />
        </ScrollView>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close photo"
          onPress={onClose}
          hitSlop={8}
          style={[viewerStyles.close, { top: insets.top + 12 }]}
        >
          <CloseIcon width={14} height={14} color={VIEWER_CONTROL_ICON} />
        </Pressable>
      </View>
    </Modal>
  );
}

const viewerStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: VIEWER_BACKDROP },
  close: {
    position: 'absolute',
    right: 16,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: VIEWER_CONTROL_FILL,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/** "Dec 12 · 6:00 PM", or "Date to be announced" when the event has none. */
function eventWhen(iso: string | null): string {
  const start = parseServerDate(iso);
  return start ? `${monthDay(start)} · ${formatClock(start)}` : 'Date to be announced';
}

/**
 * The shared shell for the event and file rows: a 40pt tile, a title over a
 * caption, and a trailing slot. Surface-coloured with a soft border so it
 * reads as a card inside the post on both the plain and the pinned
 * (brand-tint) post card.
 */
function AttachmentRow({
  tile,
  title,
  caption,
  trailing,
  accessibilityLabel,
  accessibilityHint,
  disabled,
  onPress,
}: {
  tile: React.ReactNode;
  title: string;
  caption: string;
  trailing: React.ReactNode;
  accessibilityLabel: string;
  accessibilityHint: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, busy: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      className="flex-row items-center gap-[10px] rounded-[12px] border border-lhlBorderSoft bg-lhlSurface p-[8px] active:opacity-70"
      style={{ minHeight: MIN_TAP_TARGET + 12 }}
    >
      {tile}
      <View className="min-w-0 flex-1">
        <Text numberOfLines={1} className="font-roboto-semibold text-[14px] text-lhlInk">
          {title}
        </Text>
        <Text numberOfLines={1} className="font-roboto text-[12px] text-lhlSecondaryTextGrey">
          {caption}
        </Text>
      </View>
      {trailing}
    </Pressable>
  );
}

/**
 * The linked event, tapping through to its detail screen. The flyer is the
 * tile when it loads; no flyer (or a broken one) falls back to a calendar
 * tile rather than an empty square.
 *
 * The server sends `event: null` once the event row is gone (event_id is ON
 * DELETE SET NULL), so a deleted event simply has no row here.
 */
export function PostEventRow({ event }: { event: OrgPostEventCard }) {
  const router = useRouter();
  const colors = useThemeColors();
  const [flyerFailed, setFlyerFailed] = useState(false);
  const when = eventWhen(event.start_datetime);
  return (
    <AttachmentRow
      title={event.title}
      caption={when}
      accessibilityLabel={`Event: ${event.title}, ${when}`}
      accessibilityHint="Opens the event"
      onPress={() => router.push(`/event/${event.id}`)}
      tile={
        <View className="h-[40px] w-[40px] items-center justify-center overflow-hidden rounded-[8px] bg-lhlBrandTint">
          {event.image_url && !flyerFailed ? (
            <Image
              source={{ uri: event.image_url }}
              contentFit="cover"
              accessible={false}
              onError={() => setFlyerFailed(true)}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <CalendarIcon width={18} height={18} color={colors.accent} />
          )}
        </View>
      }
      trailing={<ChevronRightIcon width={16} height={16} color={colors.inkSecondary} />}
    />
  );
}

/**
 * The attached file: download with the header, then the share sheet (native)
 * or a browser download (web) -- see the header for why not a web browser.
 * The name gets its extension back when the library stored it without one, so
 * the share sheet offers the right apps (same rule as the Files tab).
 */
export function PostFileRow({ file, token }: { file: OrgPostFileCard; token: string | null }) {
  const colors = useThemeColors();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The post's file card types `kind` as a plain string (shared/ can't import
  // the client's OrgFile union), and fileBadgeLabel only asks whether it is
  // 'form', so narrow to exactly that rather than casting.
  const badge = fileBadgeLabel({
    name: file.name,
    mime: file.mime,
    kind: file.kind === 'form' ? 'form' : 'other',
  });

  const open = async () => {
    setError(null);
    setOpening(true);
    try {
      await downloadAndShare({
        path: file.download_url,
        token,
        fileName: file.name.includes('.') ? file.name : `${file.name}.${badge.toLowerCase()}`,
        mimeType: file.mime,
      });
    } catch (err) {
      // 404 is the download route's answer for "you can't see this file any
      // more" (deleted, or its audience was narrowed after the post went out).
      setError(
        err instanceof ApiError && err.status === 404
          ? 'That file is no longer available.'
          : 'Couldn’t open that file. Try again.',
      );
    } finally {
      setOpening(false);
    }
  };

  return (
    <View className="gap-[4px]">
      <AttachmentRow
        title={file.name}
        caption={`${badge} · Tap to open`}
        accessibilityLabel={`File: ${file.name}`}
        accessibilityHint="Downloads and opens the file"
        disabled={opening}
        onPress={() => void open()}
        tile={
          <View className="h-[40px] w-[40px] items-center justify-center rounded-[8px] bg-lhlBrandTint">
            <Text className="font-roboto-semibold text-[10px] text-lhlAccent">{badge}</Text>
          </View>
        }
        trailing={
          opening ? (
            <ActivityIndicator color={colors.brand} />
          ) : (
            <ChevronRightIcon width={16} height={16} color={colors.inkSecondary} />
          )
        }
      />
      {error ? (
        <Text
          accessibilityLiveRegion="polite"
          className="font-roboto text-[12px] text-lhlDestructiveRed"
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}
