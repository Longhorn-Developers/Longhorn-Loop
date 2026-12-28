import EventFeedbackPrompt from '@/app/components/event/EventFeedbackPrompt';
import EventFlyerPlaceholder from '@/app/components/EventFlyerPlaceholder';
import EventRouteCard from '@/app/components/event/EventRouteCard';
import FlyerFullscreenModal from '@/app/components/event/FlyerFullscreenModal';
import InfoRow, { RowAvatar, RowBadge, RowButton } from '@/app/components/event/InfoRow';
import ExpandableText from '@/app/components/ExpandableText';
import FadingNotice from '@/app/components/FadingNotice';
// Event detail screen at /event/[id]. RSVP button prefers `rsvp_url`,
// falls back to `event_url`. Attendees come from GET /events/:id/attendees;
// the share button opens the platform share sheet (app/lib/shareEvent.ts).
//
// CHECK-IN STRIP (LOOP-366). While a host-org event's door is open and the
// caller is going (or maybe) and not yet checked in, a row above the action
// bar offers "Check in" (the door-QR scanner) and "Show my check-in pass"
// (app/checkin/pass.tsx, for an officer to scan). The event page is where a
// member lands from a notification or their saved list, and "show me your
// code" at the door shouldn't mean hunting for the Orgs tab. GET /events/:id
// carries `checkin` and `viewer_checked_in` for this, the same pair My Orgs'
// Up next card reads, and the open/closed rule is shared (app/lib/checkinOpen).
// Both routes live on the root stack, so a plain push works from every tab.

import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import BookmarkGlyph from '@/app/components/icons/BookmarkGlyph';
import CalendarAddIcon from '@/assets/images/calendar-add.svg';
import CalendarIcon from '@/assets/images/calendar.svg';
import ExpandIcon from '@/assets/images/expand.svg';
import ExternalLinkIcon from '@/assets/images/external-link.svg';
import FlagIcon from '@/assets/images/flag.svg';
import MapIcon from '@/assets/images/map.svg';
import PencilIcon from '@/assets/images/pencil.svg';
import EditEventOverlay from '@/app/components/org/EditEventOverlay';
import ShareIcon from '@/assets/images/share.svg';
import VerifiedIcon from '@/assets/images/verified.svg';
import { ApiEvent } from '@/app/components/EventCard';
import EventLocationMapModal from '@/app/components/modals/EventLocationMapModal';
import ConfirmModal from '@/app/components/rsvp/ConfirmModal';
import { PreviewableAvatar } from '@/app/components/PhotoPreview';
import { AvatarDisplay, hasAvatar } from '@/app/components/profile/AvatarDisplay';
import RsvpSuccessToast from '@/app/components/rsvp/RsvpSuccessToast';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api, ApiError } from '@/app/lib/api';
import { googleCalendarUrl } from '@/app/lib/addToCalendar';
import { checkinOpenNow, type MemberCheckinWindow, useTickingNow } from '@/app/lib/checkinOpen';
import { formatTimeRange, formatWeekdayDate } from '@/app/lib/eventDateTime';
import { findCachedEventPreview } from '@/app/lib/eventPreview';
import { Skeleton } from '@/app/components/Skeleton';
import { success, tap } from '@/app/lib/haptics';
import { openExternalUrl, toExternalHttpUrl, useExternalLinkHandoff } from '@/app/lib/externalLink';
import { pruneEventFromLists } from '@/app/lib/invalidateEvent';
import { events as eventsKeys, user as userKeys } from '@/app/lib/queryKeys';
import { addRsvp, removeRsvp } from '@/app/lib/rsvpStore';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import { shareEvent } from '@/app/lib/shareEvent';
import { recordView, viewSourceParam } from '@/app/lib/signals';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import { useEventLocation, type EventLocation } from '@/app/lib/useEventLocation';
import { useOrgFollow } from '@/app/lib/useOrgFollow';
import { useSavedEvents } from '@/app/lib/useSavedEvents';
import { USER_VIEW_ENABLED, USER_VIEW_UNAVAILABLE_MESSAGE } from '@/app/lib/userView';
import type { AvatarConfig } from '@/shared/avatar';
import { moderationNotice, type ModerationResult } from '@/shared/moderation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { MIN_TAP_TARGET, hitSlopFor } from '@/app/lib/sizing';
import { MOTION } from '@/app/lib/motion';
import Animated, {
  FadeIn,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

// Container aspect ratio for the poster. Defaults to portrait since most
// flyers are vertical.
// Width of the flyer in the hero, by shape. The redesign shows a portrait flyer
// at under half the screen; a square or landscape one is wider so all three end
// up a similar height instead of the landscape one shrinking to a postage stamp.
function posterWidth(kind: string | null): `${number}%` {
  switch (kind) {
    case 'horizontal':
      return '80%';
    case 'square':
      return '60%';
    default:
      return '46%';
  }
}

function posterAspectRatio(kind: string | null): number {
  switch (kind) {
    case 'horizontal':
      return 1.4;
    case 'square':
      return 1;
    case 'vertical':
    case 'none':
    default:
      return 0.72;
  }
}

// The RSVP button's body. Its fill eases between "RSVP" (brand) and "I'm Going"
// (info blue) instead of snapping, and the label cross-fades with it. Under the
// OS Reduce Motion setting reanimated skips straight to the end values, so it
// reverts to the old instant swap on its own.
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

function RsvpPressable({
  isRsvped,
  fromColor,
  toColor,
  style,
  ...props
}: Omit<React.ComponentProps<typeof Pressable>, 'style'> & {
  isRsvped: boolean;
  fromColor: string;
  toColor: string;
  style?: StyleProp<ViewStyle>;
}) {
  const progress = useSharedValue(isRsvped ? 1 : 0);
  useEffect(() => {
    progress.value = withTiming(isRsvped ? 1 : 0, { duration: MOTION.base });
  }, [isRsvped, progress]);
  const fill = useAnimatedStyle(
    () => ({ backgroundColor: interpolateColor(progress.value, [0, 1], [fromColor, toColor]) }),
    [fromColor, toColor],
  );
  return <AnimatedPressable {...props} style={[style, fill]} />;
}

function InfoCard({
  event,
  location,
  onAddToCalendar,
}: {
  event: ApiEvent;
  location: EventLocation;
  onAddToCalendar: () => void;
}) {
  const walkMinutes = location.walkMinutes;
  const colors = useThemeColors();
  const elevation = useElevation();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const [mapOpen, setMapOpen] = useState(false);

  return (
    <View style={styles.card}>
      <InfoRow
        inset
        leading={
          <RowBadge>
            <CalendarIcon width={16} height={16} color={colors.ink} />
          </RowBadge>
        }
        title={formatWeekdayDate(event.start_datetime)}
        subtitle={formatTimeRange(event.start_datetime, event.end_datetime)}
        trailing={
          <RowButton
            label="Add to GCal"
            accessibilityLabel="Add to Google Calendar"
            // theme-exempt: the glyph sits on the filled blue button, white in both themes
            icon={<CalendarAddIcon width={16} height={16} color="#FFFFFF" />}
            iconPosition="end"
            tone="info"
            onPress={onAddToCalendar}
          />
        }
      />

      {/* An online event has no place: its "location" is a meeting link, so
          there is no address row, no divider above it and no map behind it. */}
      {location.online ? null : (
        <>
          <View style={styles.cardDivider} />

          {/* The whole row opens the map, not just the badge: with a chevron on the
          right it reads as one tappable row. The subtitle is the city, which is
          constant for a campus-only event set; the walk time joins it once the
          viewer's position is known (see useEventLocation). */}
          <InfoRow
            inset
            chevron
            leading={
              <RowBadge>
                <MapIcon width={16} height={16} color={colors.ink} />
              </RowBadge>
            }
            title={event.location_full || event.location_short || 'Location TBD'}
            titleLines={2}
            subtitle={walkMinutes != null ? `Austin TX · ${walkMinutes} min walk` : 'Austin TX'}
            accessibilityLabel="Show location on map"
            onPress={() => setMapOpen(true)}
          />

          <EventLocationMapModal
            visible={mapOpen}
            onClose={() => setMapOpen(false)}
            event={event}
            location={location}
          />
        </>
      )}
    </View>
  );
}

interface Attendee {
  id: number;
  first_name: string;
  last_name: string;
  avatar: number | null;
  avatar_config: AvatarConfig | null;
  profile_photo_url: string | null;
}

interface AttendeesResponse {
  attendees: Attendee[];
  count: number;
}

// Faces + count for everyone who has RSVP'd, from GET /events/:id/attendees.
// The endpoint is auth-gated, so signed-out viewers get the section without a
// count rather than a failed request.
function AttendeesRow({
  eventId,
  token,
  onShare,
  onNotice,
}: {
  eventId: string;
  token: string | null;
  onShare: () => void;
  /** Shows a message in the screen's FadingNotice. */
  onNotice: (message: string) => void;
}) {
  const colors = useThemeColors();
  // Each face opens that person's public profile (LOOP-180). The attendee list
  // is where you actually encounter a stranger in this app, so it is the entry
  // point the profile screen was built for.
  const router = useRouter();

  const { data, isLoading } = useQuery({
    queryKey: eventsKeys.attendees(eventId),
    queryFn: () => api.get<AttendeesResponse>(`/events/${eventId}/attendees`, { token }),
    enabled: !!token,
  });

  const attendees = data?.attendees ?? [];
  const count = data?.count ?? 0;

  // Nobody has RSVP'd yet — say so rather than showing an empty face stack.
  const label = isLoading
    ? '—'
    : count === 0
      ? 'Be the first to RSVP'
      : `${count} ${count === 1 ? 'student' : 'students'}`;

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 18,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flexDirection: 'row' }}>
          {attendees.map((attendee, i) => (
            // Hold to enlarge the picture (app/components/PhotoPreview); a tap
            // still opens the profile. Pressable rather than the old
            // TouchableOpacity, with pressedOpacity standing in for its dim.
            <PreviewableAvatar
              key={attendee.id}
              preview={{ kind: 'user', user: attendee }}
              pressedOpacity={0.7}
              accessibilityLabel={`View ${attendee.first_name}’s profile`}
              // Profiles are switched off until their endpoint exists (see
              // app/lib/userView.ts); opening one crashed the app.
              onPress={() =>
                USER_VIEW_ENABLED
                  ? router.push(`/user/${attendee.id}`)
                  : onNotice(USER_VIEW_UNAVAILABLE_MESSAGE)
              }
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                overflow: 'hidden',
                backgroundColor: colors.brand,
                borderWidth: 2,
                borderColor: colors.surface,
                marginLeft: i === 0 ? 0 : -8,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {hasAvatar(attendee) ? (
                <AvatarDisplay user={attendee} size={28} />
              ) : (
                // theme-exempt: initial sits on the brand-coloured fill above
                <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>
                  {attendee.first_name?.[0]?.toUpperCase() ?? '?'}
                </Text>
              )}
            </PreviewableAvatar>
          ))}
        </View>
        <Text
          style={{
            marginLeft: attendees.length > 0 ? 10 : 0,
            fontSize: 14,
            color: colors.ink,
          }}
        >
          {label}
        </Text>
      </View>

      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Share this event"
        onPress={onShare}
        hitSlop={8}
        style={{
          width: 36,
          height: 36,
          borderRadius: 8,
          // Soft fill + brand glyph, as in the redesign (was a solid brand
          // button). share.svg now paints from currentColor so the glyph can
          // follow the theme; it was only ever used here, on a brand fill.
          backgroundColor: colors.brandSoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ShareIcon width={16} height={18} color={colors.brand} />
      </TouchableOpacity>
    </View>
  );
}

/** GET /events/:id: the list shape plus the detail-only fields this screen reads. */
type EventDetail = ApiEvent & {
  rsvp_status?: 'going' | 'maybe' | null;
  /** Door window; null for events with no host org (no door). See file header. */
  checkin?: MemberCheckinWindow | null;
  viewer_checked_in?: boolean;
  /** events.status: 'active' | 'draft' | 'cancelled'. DELETE sets 'cancelled' (LOOP-277). */
  status?: string;
  /** Editors only (LOOP-402): set while the event is limited or hidden. */
  moderation?: ModerationResult | null;
};

export default function EventDetailScreen() {
  const colors = useThemeColors();
  const elevation = useElevation();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const insets = useSafeAreaInsets();
  // Space under the Save / RSVP buttons. When the floating glass tab bar covers
  // the screen, insets.bottom ends exactly at the bar's top edge, so without the
  // extra 12 the buttons sat right on it. Elsewhere the inset is only the home
  // indicator, which already leaves room.
  const tabBarOverlap = useTabBarOverlap();
  const barInset = tabBarOverlap > 0 ? tabBarOverlap + 12 : Math.max(insets.bottom, 12);
  // `src` is the view-source hint (LOOP-376): which entry point opened this
  // screen, for the host org's "Where they found you". See eventHref.
  const { id, src } = useLocalSearchParams<{ id: string; src?: string }>();
  const viewSource = viewSourceParam(src);
  const router = useRouter();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const queryClient = useQueryClient();

  // RSVP UI state stays local — initialised from the event query (is_rsvped field).
  const [isRsvped, setIsRsvped] = useState(false);
  const [showOpenLinkModal, setShowOpenLinkModal] = useState(false);
  const [showDidYouRsvpModal, setShowDidYouRsvpModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showToast, setShowToast] = useState(false);
  const [flyerOpen, setFlyerOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // A write is in flight. The RSVP button used to give no sign of this at all,
  // which on a slow connection was indistinguishable from the tap having been
  // ignored -- half of what "the app freezes when you try to RSVP" (LOOP-278)
  // described. It also gates re-entry, so a second tap can't double-post.
  const [rsvpPending, setRsvpPending] = useState(false);
  // Transient pill, shared by the share fallbacks, the RSVP error paths and the
  // attendee faces. Native share sheets report their own result, so the share
  // side only ever fires on web (clipboard copy or failure). FadingNotice clears
  // it through onHide once it has faded out.
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const clearShareNotice = useCallback(() => setShareNotice(null), []);

  // Fetch the event.
  const eventQuery = useQuery({
    queryKey: eventsKeys.detail(id!),
    queryFn: () => api.get<EventDetail>(`/events/${id}`, { token }),
    enabled: !!id,
    // A 404 is an answer, not a blip: the event doesn't exist, is someone
    // else's draft, was reported by this user, crossed the report threshold or
    // its host blocked/was blocked by the viewer. The app-wide retry: 1 made
    // the user sit through a second request (and its backoff) on the skeleton
    // before seeing that. Anything else keeps the default single retry.
    retry: (failureCount, err) =>
      !(err instanceof ApiError && err.status === 404) && failureCount < 1,
  });

  // Already cached by the tab bar; only the moderator link reads it (LOOP-402).
  const me = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<{ user: { is_moderator?: boolean } }>('/users/me', { token }),
    enabled: !!token,
  });

  // Bookmark state and the toggle, from the hook every other bookmark uses.
  // This screen used to carry its own copy of the mutation, which only
  // invalidated the saved id set -- so saving here never reached Profile >
  // Saved (user.myEventsAll) until a cold reload. See useSavedEvents.ts.
  const { isSaved: isEventSaved, toggleSave } = useSavedEvents(token);

  const event = eventQuery.data ?? null;
  // Check-in strip (file header).
  const nowMs = useTickingNow();
  const showCheckinStrip =
    !!token &&
    !!event &&
    (isRsvped || event.rsvp_status === 'maybe') &&
    !event.viewer_checked_in &&
    checkinOpenNow(event.checkin, nowMs);
  const isSaved = isEventSaved(Number(id));

  // Follow the host org from the header row. Called up here with the other
  // hooks, before the loading / error early returns, so the id is read off the
  // possibly-undefined event; the button is only rendered for a real org id.
  // Writing the server's answer into the cached detail row keeps the button
  // right when the user leaves and comes back inside the 30s staleTime, the
  // same reason patchCachedRsvpState exists for RSVPs.
  const follow = useOrgFollow(Number(event?.host_organization_id), token, {
    onSuccess: ({ following }) => {
      queryClient.setQueryData<ApiEvent>(eventsKeys.detail(String(id)), (old) =>
        old ? { ...old, is_following_org: following } : old,
      );
    },
    onError: () => setShareNotice('Couldn’t update follow. Try again.'),
  });

  // Venue coordinate + the viewer's walk time, shared by the info card's
  // subtitle and the route card. autoLocate only reads an already-granted
  // permission, so opening an event never raises the OS prompt.
  const location = useEventLocation(event, token, { autoLocate: true });

  const handleToggleSave = () => {
    if (!token || !event) return;
    // toggleSave fires the press haptic itself.
    toggleSave(event.id, isSaved);
  };

  // Sharing is deliberately not auth-gated: a signed-out viewer can still pass
  // an event along, which is the cheapest way we get new users.
  const handleShare = async () => {
    if (!event) return;
    const outcome = await shareEvent(event);
    if (outcome === 'copied') setShareNotice('Link copied');
    else if (outcome === 'failed') setShareNotice('Couldn\u2019t share this event');
  };

  // Seed isRsvped from the event response once it resolves.
  useEffect(() => {
    if (event?.is_rsvped !== undefined) {
      setIsRsvped(event.is_rsvped);
    }
  }, [event?.is_rsvped]);

  // Record a view once the event resolves. Deduped per user server-side
  useEffect(() => {
    if (event?.id) {
      recordView(event.id, token, viewSource);
    }
  }, [event?.id, token, viewSource]);

  // Map the query state to the existing loading / error / event UI.
  const loading = eventQuery.isPending;
  // While the detail request is in flight, whatever the card you tapped
  // already knew (title, flyer, time) — see app/lib/eventPreview.ts.
  const preview = useMemo(
    () => (loading ? findCachedEventPreview(queryClient, id) : null),
    [loading, queryClient, id],
  );
  // "Gone" is a 404 OR a cancelled event seen by someone who can't edit it.
  // The second half is needed because GET /events/:id does NOT filter on
  // status -- despite the DELETE handler's comment saying the detail read path
  // does -- so a deleted event opened from a stale card, a share link or the
  // event_cancelled notification (deliberately still linked) came back 200 and
  // rendered as a live event with a working RSVP button. The host and the
  // org's editors (can_edit) still see the page: the delete handler promises
  // the event stays visible to its creator, and PATCH can restore it.
  const is404 = eventQuery.error instanceof ApiError && eventQuery.error.status === 404;
  const isGone = is404 || (event?.status === 'cancelled' && !event.can_edit);
  const error = isGone
    ? 'This event is no longer available.'
    : eventQuery.isError
      ? 'Something went wrong loading this event.'
      : null;

  // Gone here usually means the card that was tapped is stale -- the host
  // cancelled the event, or it was hidden by reports, after the list was
  // fetched. Take it out of every cached list so the user doesn't land back on
  // the same ghost card, and tap it again, after going back. The detail entry
  // itself stays: this screen is subscribed to it and removing it would only
  // trigger a refetch of the same 404.
  useEffect(() => {
    if (isGone && id) pruneEventFromLists(queryClient, id);
  }, [isGone, id, queryClient]);

  // The RSVP link as something we can actually hand a browser, or null.
  //
  // `rsvp_url` is validated on POST /events/create but NOT in
  // server/src/events/ingest.ts, so a scraped row can hold a scheme-less host,
  // a non-http scheme, or a scrap of prose a link regex mistook for a URL.
  // Deciding here means every branch below works from one answer instead of
  // testing truthiness and discovering the problem at presentation time, which
  // is how LOOP-278 crashed.
  const externalRsvpUrl = useMemo(() => toExternalHttpUrl(event?.rsvp_url), [event?.rsvp_url]);

  const externalLink = useExternalLinkHandoff({
    // Asked when they come back from the browser, never while it is opening --
    // this is another modal, and stacking one onto a presentation in flight is
    // the failure LOOP-278 was. The hook owns that timing.
    onReturn: () => setShowDidYouRsvpModal(true),
    onFailure: () => setShareNotice('Couldn’t open the RSVP link'),
  });

  // Opens a prefilled Google Calendar event. Not routed through
  // externalLink.request(): that hand-off exists to wait out a modal that is
  // still dismissing, and this button is not in one. A failed open surfaces on
  // the same pill the other actions use.
  const handleAddToCalendar = async () => {
    if (!event) return;
    const url = googleCalendarUrl(event);
    if (!url || !(await openExternalUrl(url))) {
      setShareNotice('Couldn’t open Google Calendar');
    }
  };

  // Top-level entry point for the RSVP button. Branches on current state
  // and whether the event has a usable rsvp_url.
  const handleRsvpPress = () => {
    if (!event || rsvpPending) return;
    // A light tick on the press itself, so the button feels alive whichever
    // branch follows (confirm modal, external link, cancel). The success buzz
    // in confirmRsvp is separate and still waits for the server's yes.
    tap();
    if (isRsvped) {
      setShowCancelModal(true);
      return;
    }
    if (externalRsvpUrl) {
      setShowOpenLinkModal(true);
      return;
    }
    // A link is on the row but isn't a web address. Say so rather than
    // recording a local RSVP: on an externally ticketed event that would tell
    // the user they are going when they have not bought a ticket.
    if (event.rsvp_url) {
      setShareNotice('This event’s RSVP link isn’t a valid web address');
      return;
    }
    void confirmRsvp();
  };

  // The cached detail row is what re-seeds isRsvped on the next mount, so it has
  // to move with the RSVP or the button forgets itself. See the comment on
  // confirmRsvp below.
  const patchCachedRsvpState = (next: boolean) => {
    queryClient.setQueryData<ApiEvent>(eventsKeys.detail(String(id)), (old) =>
      old ? { ...old, is_rsvped: next } : old,
    );
  };

  // Both writes below are wrapped. addRsvp/removeRsvp go through api.ts, which
  // throws ApiError on a non-2xx and on an unreachable server (status 0) --
  // and these were called from a modal's onPress with no catch, so a flaky
  // connection produced an unhandled rejection and a button that silently
  // stayed wrong. Failing loudly and leaving the state alone is the point.
  const confirmRsvp = async () => {
    if (!event || rsvpPending) return;
    setRsvpPending(true);
    try {
      await addRsvp(event.id, token);
      // On the server's yes, not the press: RSVP can go through an external
      // link first, and a buzz for an RSVP that then failed would be a lie.
      success();
      setIsRsvped(true);
      setShowToast(true);
      // isRsvped is local state seeded from the event query, and leaving the screen
      // unmounts it. staleTime is 30s (app/_layout.tsx), so coming back inside that
      // window replayed a cached row still saying is_rsvped: false and the button
      // reverted to "RSVP" — the bug bash's "IM GOING doesn't stay". Writing through
      // to the cache fixes it without a second round trip; the server already
      // computes is_rsvped correctly on GET /events/:id.
      patchCachedRsvpState(true);
      // The caller has just joined the list they're looking at.
      queryClient.invalidateQueries({ queryKey: eventsKeys.attendees(String(id)) });
      // ...and Profile's Going tab, plus the "Going" ticks on list rows, which
      // read the same cache entry (useGoingEventIds.ts). Its header already
      // claimed this invalidate happened; it didn't, so a fresh RSVP was
      // missing from Profile > Going until the 30s staleTime ran out.
      queryClient.invalidateQueries({ queryKey: userKeys.myEventsAll() });
    } catch {
      setShareNotice('Couldn’t save your RSVP. Try again.');
    } finally {
      setRsvpPending(false);
    }
  };

  const confirmCancel = async () => {
    if (!event || rsvpPending) return;
    setRsvpPending(true);
    setShowCancelModal(false);
    try {
      await removeRsvp(event.id, token);
      // A plain tap, not success: cancelling is a neutral outcome.
      tap();
      setIsRsvped(false);
      patchCachedRsvpState(false);
      queryClient.invalidateQueries({ queryKey: eventsKeys.attendees(String(id)) });
      queryClient.invalidateQueries({ queryKey: userKeys.myEventsAll() });
    } catch {
      setShareNotice('Couldn’t cancel your RSVP. Try again.');
    } finally {
      setRsvpPending(false);
    }
  };

  // "Yes, Continue" on the external-link dialog.
  //
  // This ONLY closes the dialog and queues the URL. The browser is presented
  // from the dialog's onDismissed below, because presenting it here -- in the
  // same tick as setShowOpenLinkModal(false), while the modal is still a live
  // UIViewController -- is what froze the app on iPhone and crashed it on
  // iPad. app/lib/externalLink.ts has the full account.
  const openExternalRsvp = () => {
    setShowOpenLinkModal(false);
    if (!externalLink.request(externalRsvpUrl)) {
      setShareNotice('This event’s RSVP link isn’t a valid web address');
    }
  };

  // The dialog has left the screen; safe to present the browser now. A no-op
  // if nothing was queued, so "Cancel" and a backdrop tap cost nothing.
  const { flush: flushExternalLink } = externalLink;
  const handleOpenLinkDismissed = useCallback(() => {
    flushExternalLink();
  }, [flushExternalLink]);

  if (loading) {
    // The page's own layout with shimmer blocks where the data goes, instead
    // of a centred spinner: same hero, same poster box, same sheet, so the
    // real page fills in rather than jumping in. The flyer, title and date
    // show immediately when a cached list already had them.
    const aspect = preview?.image_aspect_ratio ?? null;
    return (
      <View
        style={{ flex: 1, backgroundColor: colors.surface }}
        accessibilityLabel="Loading event"
        accessibilityRole="progressbar"
      >
        <SafeAreaView edges={['top']} style={{ backgroundColor: colors.segmentTrack }}>
          <View
            style={{
              paddingTop: HERO_BUTTON_ROW,
              paddingBottom: 40,
              paddingHorizontal: 24,
              alignItems: 'center',
            }}
          >
            <TouchableOpacity
              hitSlop={hitSlopFor(40, 40)}
              accessibilityRole="button"
              accessibilityLabel="Go back"
              onPress={() => router.back()}
              style={styles.backButton}
            >
              <ArrowLeftIcon width={24} height={24} color={colors.ink} />
            </TouchableOpacity>
            <View
              style={[
                styles.poster,
                { aspectRatio: posterAspectRatio(aspect), width: posterWidth(aspect) },
              ]}
            >
              {preview?.image_url ? (
                <Image
                  source={{ uri: preview.image_url }}
                  style={{ width: '100%', height: '100%' }}
                  resizeMode="contain"
                />
              ) : (
                <Skeleton width="100%" height="100%" radius={0} />
              )}
            </View>
          </View>
        </SafeAreaView>

        <View style={[styles.sheet, { flex: 1, gap: 12 }]}>
          <Skeleton width="35%" height={12} />
          {preview ? (
            <Text style={styles.title} numberOfLines={3}>
              {preview.title}
            </Text>
          ) : (
            <View style={{ gap: 8 }}>
              <Skeleton width="90%" height={24} />
              <Skeleton width="60%" height={24} />
            </View>
          )}
          {preview?.start_datetime ? (
            <Text style={{ color: colors.inkSecondary }}>
              {formatWeekdayDate(preview.start_datetime)}
            </Text>
          ) : (
            <Skeleton width="50%" height={14} />
          )}
          <View style={{ gap: 10, marginTop: 12 }}>
            <Skeleton height={44} radius={12} />
            <Skeleton height={44} radius={12} />
            <Skeleton width="80%" height={14} />
            <Skeleton width="95%" height={14} />
            <Skeleton width="70%" height={14} />
          </View>
        </View>
      </View>
    );
  }

  if (error || !event) {
    return (
      <SafeAreaView className="flex-1 bg-lhlSurface">
        {/* pt-1, was pt-4: the Back button's 44pt band (app/lib/sizing.ts)
            adds ~12 above the label, so the label stays where it was. */}
        <View className="px-5 pt-1">
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            className="min-h-tap justify-center self-start"
          >
            <Text style={{ fontSize: 16, color: colors.accent }}>‹ Back</Text>
          </TouchableOpacity>
        </View>
        <View className="flex-1 items-center justify-center px-8">
          <Text
            accessibilityRole="header"
            style={{ fontSize: 16, color: colors.ink, textAlign: 'center' }}
          >
            {error || 'Event not found.'}
          </Text>
          {/* The server's 404 covers missing, reported-by-you and
              report-hidden events alike and deliberately doesn't say which
              (a draft or hidden event must not confirm it exists), so the
              copy stays general -- and the same copy serves a cancelled
              event, so the two cases read identically. */}
          {isGone ? (
            <Text
              className="font-roboto"
              style={{
                marginTop: 8,
                fontSize: 14,
                color: colors.inkSecondary,
                textAlign: 'center',
              }}
            >
              It may have been cancelled or removed by the host.
            </Text>
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  // Only advertise the external-link affordance when the link is one we can
  // actually open -- an icon promising a hand-off that cannot happen is worse
  // than no icon.
  const hasRsvpLink = !!externalRsvpUrl;
  // The header line above the title reads from event_categories, per the
  // redesign. This used to be benefits + classifier tags because raw scraped
  // categories surfaced generic labels like "Social"; the design wants
  // categories, so those generic labels can show up on scraped events. Capped
  // at 3 so the line stays on one row at phone width, de-duped
  // case-insensitively because scrapers sometimes emit the same label twice.
  const categoryLabels = (() => {
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const category of event.categories ?? []) {
      const name = category.name?.trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      labels.push(name);
    }
    return labels.slice(0, 3);
  })();

  // Scraped events carry a host NAME but no host ID -- they are never linked to
  // an `organizations` row. Pushing `/org/${undefined}/profile` produced the
  // literal path "/org/undefined/profile", which Number()s to NaN on the org
  // screen: a blank page, and then POST /orgs/NaN/follow, which the Worker
  // correctly refuses with 400 INVALID_ORG_ID. The user just sees
  // "could not update follow. Try again."
  //
  // There is no page to send them to, so the host stops being a link.
  const hostOrgId = Number(event.host_organization_id);
  const canOpenHostOrg = Number.isInteger(hostOrgId) && hostOrgId > 0;
  // Following needs the same real org row, and the endpoint is auth-gated, so
  // signed-out viewers get the row without the button rather than one that 401s.
  const isFollowingHost = event.is_following_org ?? false;
  const canFollowHost = canOpenHostOrg && !!token;

  const held = moderationNotice(event.moderation);

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        // Clears the action bar, which is pinned to the bottom and grows by
        // insets.bottom. Inside a tab on iOS that inset also contains the
        // floating tab bar (see app/lib/glassTabBar.tsx), so a flat 120 left
        // the Report link behind the buttons. 108 + the bar's 12pt floor is
        // the old 120 on a device without a home indicator.
        // +68 clears the check-in strip when it's showing (file header): its
        // 12pt top pad + 44pt buttons, plus 12 of breathing room (was 52 when
        // the buttons were 28).
        // The padding itself is on the sheet (SHEET_OVERHANG), not here.
      >
        {/* Flat hero, as in the redesign (was a two-layer gradient). segmentTrack is
            the warm grey the design shows behind the flyer in either theme. */}
        <SafeAreaView edges={['top']} style={{ backgroundColor: colors.segmentTrack }}>
          <View
            style={{
              // The back / edit / fullscreen buttons are absolutely positioned
              // at the top of the hero. With 8pt here the poster started
              // underneath them, and a wide (landscape) flyer spans nearly
              // the full width, so the pencil and expand discs sat on top of
              // the image and the back arrow over its corner. Reserve the
              // buttons' row (top 12 + 40 tall + 12 gap) so the poster always
              // starts below them, whatever its aspect ratio.
              paddingTop: HERO_BUTTON_ROW,
              paddingBottom: 40,
              paddingHorizontal: 24,
              alignItems: 'center',
            }}
          >
            <TouchableOpacity
              hitSlop={hitSlopFor(40, 40)}
              accessibilityRole="button"
              accessibilityLabel="Go back"
              onPress={() => router.back()}
              style={styles.backButton}
            >
              <ArrowLeftIcon width={24} height={24} color={colors.ink} />
            </TouchableOpacity>

            {/* Only offered when there is a real image: the placeholder has
                nothing more to show at full size. */}
            {event.image_url ? (
              <TouchableOpacity
                hitSlop={hitSlopFor(40, 40)}
                accessibilityRole="button"
                accessibilityLabel="View flyer fullscreen"
                onPress={() => setFlyerOpen(true)}
                style={[styles.expandButton, { backgroundColor: FULLSCREEN_GREY }]}
              >
                <ExpandIcon width={20} height={20} color="#FFFFFF" />
              </TouchableOpacity>
            ) : null}

            {/* Edit, for whoever the server says may (LOOP-282): the event's
                creator, or an admin/editor of its host org. Before this the
                only way in was the profile's Manage sheet or the org console,
                so a creator looking at their own event with a wrong RSVP link
                had no visible way to fix it. Sits left of expand when both
                show, so neither moves depending on whether there's a flyer. */}
            {event.can_edit ? (
              <TouchableOpacity
                hitSlop={hitSlopFor(40, 40)}
                accessibilityRole="button"
                accessibilityLabel="Edit event"
                onPress={() => setEditing(true)}
                style={[styles.expandButton, event.image_url ? { right: 64 } : null]}
              >
                <PencilIcon width={18} height={18} color={colors.brand} />
              </TouchableOpacity>
            ) : null}

            <View
              style={[
                styles.poster,
                {
                  aspectRatio: posterAspectRatio(event.image_aspect_ratio),
                  width: posterWidth(event.image_aspect_ratio),
                },
              ]}
            >
              {event.image_url ? (
                <Image
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={`Flyer for ${event.title}`}
                  source={{ uri: event.image_url }}
                  style={{ width: '100%', height: '100%' }}
                  resizeMode="contain"
                />
              ) : (
                // Was a grey box reading "No image", which told the user
                // nothing and looked like a failed load.
                <EventFlyerPlaceholder
                  seed={event?.id}
                  tags={event?.tags}
                  bucket={event?.discovery_bucket}
                />
              )}
            </View>
          </View>
        </SafeAreaView>

        <View
          style={[
            styles.sheet,
            {
              paddingBottom: 108 + (showCheckinStrip ? 68 : 0) + barInset + SHEET_OVERHANG,
              marginBottom: -SHEET_OVERHANG,
            },
          ]}
        >
          {held ? (
            <View className="mb-[16px] gap-[4px] rounded-[10px] bg-lhlBrandSoft p-[12px]">
              <Text className="font-roboto-semibold text-[14px] text-lhlInk">{held.title}</Text>
              <Text className="font-roboto text-[14px] leading-[20px] text-lhlInk">
                {held.body}
              </Text>
              {event.moderation?.can_appeal ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => router.push(`/appeal?type=event&id=${event.id}`)}
                  className="min-h-tap justify-center self-start"
                >
                  <Text className="font-roboto-semibold text-control text-lhlAccent">Appeal</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}

          {categoryLabels.length > 0 ? (
            <Text style={styles.categoryLine} numberOfLines={1}>
              {categoryLabels.join(' · ').toUpperCase()}
            </Text>
          ) : null}

          <Text accessibilityRole="header" style={styles.title}>
            {event.title}
          </Text>

          {/* Host row: avatar + name (+ verified check) open the org's PUBLIC
              profile (LOOP-180), never the management console — most people
              tapping this are not members, and the console 403s them. Follow
              sits beside it as its own control. */}
          {event.host_organization_name ? (
            <InfoRow
              style={{ marginBottom: 20 }}
              leading={
                <RowAvatar uri={event.org_profile_picture} name={event.host_organization_name} />
              }
              title={event.host_organization_name}
              titleAccessory={
                event.org_verified ? (
                  <VerifiedIcon width={16} height={16} style={{ flexShrink: 0 }} />
                ) : null
              }
              // No handler when there is nowhere to go: a row that dims on touch
              // and then does nothing reads as a broken link.
              onPress={canOpenHostOrg ? () => router.push(`/org/${hostOrgId}/profile`) : undefined}
              accessibilityLabel={`View ${event.host_organization_name}`}
              trailing={
                canFollowHost ? (
                  <RowButton
                    shape="pill"
                    label={isFollowingHost ? 'Following' : 'Follow'}
                    accessibilityLabel={
                      isFollowingHost
                        ? `Unfollow ${event.host_organization_name}`
                        : `Follow ${event.host_organization_name}`
                    }
                    active={isFollowingHost}
                    pending={follow.isPending}
                    onPress={() => {
                      tap();
                      follow.mutate(!isFollowingHost);
                    }}
                  />
                ) : undefined
              }
            />
          ) : null}

          <InfoCard event={event} location={location} onAddToCalendar={handleAddToCalendar} />

          {/* Post-event feedback (LOOP-375): renders nothing unless the host
              sent this viewer its form and they have not answered yet. */}
          <EventFeedbackPrompt
            eventId={Number(event.id)}
            startDatetime={event.start_datetime}
            hasHostOrg={!!event.host_organization_id}
            token={token}
          />

          {event.description ? (
            <View style={[styles.card, styles.aboutCard]}>
              <Text style={styles.sectionHeader}>About This Event</Text>
              <ExpandableText
                style={styles.bodyText}
                collapsedLines={3}
                moreLabel="Read More"
                inlineToggle
              >
                {event.description}
              </ExpandableText>
            </View>
          ) : null}

          <EventRouteCard event={event} location={location} />

          <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 12 }} />

          <Text style={styles.sectionHeader}>Attendees</Text>
          <AttendeesRow
            eventId={String(id)}
            token={token}
            onShare={handleShare}
            onNotice={setShareNotice}
          />

          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => router.push(`/event/${id}/report`)}
            // A text link drawn at the 44pt floor (app/lib/sizing.ts); it was
            // only as tall as its 14pt label.
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              minHeight: MIN_TAP_TARGET,
              alignSelf: 'flex-start',
            }}
          >
            <FlagIcon width={12} height={14} />
            <Text style={{ color: colors.destructive, fontSize: 14, fontWeight: '600' }}>
              Report this event
            </Text>
          </TouchableOpacity>
          {me.data?.user.is_moderator ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => router.push(`/settings/moderation?type=event&id=${event.id}`)}
              className="min-h-tap justify-center self-start"
            >
              <Text className="font-roboto-semibold text-control text-lhlAccent">
                Moderate this event
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </ScrollView>

      {/*
        Deliberately a View and not SafeAreaView edges={['bottom']}. That added the
        whole bottom inset (~34px on a home-indicator device) and then actionBar's
        own paddingVertical added 12 more underneath the buttons — two paddings
        stacked, which is the bug bash's "too much padding under the save button
        and RSVP button". Now there is one: clear the indicator where there is one,
        fall back to 12 where there isn't.
      */}
      <View style={[styles.actionBarWrapper, { paddingBottom: barInset }]}>
        {showCheckinStrip ? (
          // Buttons at CONTROL_HEIGHT.default (app/lib/sizing.ts). The strip
          // was a fixed 40 with a 12 top pad, which drew them 28 tall.
          <View className="flex-row gap-[12px] px-[20px] pt-[12px]">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Check in to ${event.title}`}
              onPress={() => router.push('/checkin/scan')}
              className="min-h-control flex-1 items-center justify-center rounded-[8px] bg-lhlBurntOrange"
            >
              <Text className="font-roboto-semibold text-[14px] text-white">Check in</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show my check-in pass for an officer to scan"
              onPress={() => router.push('/checkin/pass')}
              className="min-h-control flex-1 items-center justify-center rounded-[8px] bg-lhlBrandTint"
            >
              <Text className="font-roboto-semibold text-[14px] text-lhlAccent">
                Show my check-in pass
              </Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.actionBar}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={isSaved ? 'Remove from saved' : 'Save event'}
            onPress={handleToggleSave}
            style={styles.bookmarkButton}
          >
            <BookmarkGlyph saved={isSaved} width={14} height={18} idleColor={colors.ink} />
          </TouchableOpacity>

          <RsvpPressable
            isRsvped={isRsvped}
            fromColor={colors.brand}
            toColor={colors.info}
            onPress={handleRsvpPress}
            disabled={rsvpPending}
            accessibilityRole="button"
            accessibilityState={{ busy: rsvpPending, disabled: rsvpPending }}
            style={[styles.rsvpButton, rsvpPending ? { opacity: 0.75 } : null]}
          >
            <Animated.Text
              // Re-keyed on the state so the new label mounts and fades in.
              key={isRsvped ? 'going' : 'rsvp'}
              entering={FadeIn.duration(MOTION.fast)}
              style={styles.rsvpButtonText}
            >
              {isRsvped ? "I'm Going" : 'RSVP'}
            </Animated.Text>
            {/*
              A spinner while the write is in flight. Without it the button held
              its resting state through the whole round trip, so a slow network
              looked exactly like a dead button -- the other half of LOOP-278's
              "app freezes when you try to RSVP".
              theme-exempt: sits on the filled button, white in both themes.
            */}
            {rsvpPending ? (
              <View style={{ marginLeft: 8 }}>
                <ActivityIndicator size="small" color="#fff" />
              </View>
            ) : isRsvped ? (
              // theme-exempt: tick sits on the filled "Going" button, white in both themes
              <Text style={{ color: '#fff', fontSize: 16, marginLeft: 6 }}>✓</Text>
            ) : hasRsvpLink ? (
              <View style={{ marginLeft: 8 }}>
                <ExternalLinkIcon width={16} height={16} />
              </View>
            ) : null}
          </RsvpPressable>
        </View>
      </View>

      {/* Confirmation: open external RSVP link */}
      <ConfirmModal
        visible={showOpenLinkModal}
        title="Open external link?"
        body="This RSVP will take you to an external page."
        emphasis="Do you trust this link?"
        primaryLabel="Yes, Continue"
        secondaryLabel="Cancel"
        onPrimary={openExternalRsvp}
        onSecondary={() => setShowOpenLinkModal(false)}
        onDismissed={handleOpenLinkDismissed}
      />

      {/* After returning from the browser: did you actually RSVP? */}
      <ConfirmModal
        visible={showDidYouRsvpModal}
        title="Did you RSVP?"
        body={`You clicked on the external link to RSVP for "${event.title}".`}
        emphasis="Were you able to RSVP through the external link?"
        primaryLabel="Yes"
        secondaryLabel="No"
        primaryDisabled={rsvpPending}
        onPrimary={() => {
          setShowDidYouRsvpModal(false);
          void confirmRsvp();
        }}
        onSecondary={() => setShowDidYouRsvpModal(false)}
      />

      {/* Cancel RSVP confirmation */}
      <ConfirmModal
        visible={showCancelModal}
        title="Cancel RSVP?"
        body={`You're about to cancel your RSVP for "${event.title}."`}
        emphasis="Are you sure you don't want to go?"
        primaryLabel="Yes, cancel RSVP"
        secondaryLabel="Keep my RSVP"
        primaryDestructive
        primaryFirst
        primaryDisabled={rsvpPending}
        onPrimary={() => void confirmCancel()}
        onSecondary={() => setShowCancelModal(false)}
      />

      {/* Sits above the bottom action bar. */}
      <FadingNotice message={shareNotice} onHide={clearShareNotice} bottom={barInset + 84} />

      {event.image_url ? (
        <FlyerFullscreenModal
          visible={flyerOpen}
          uri={event.image_url}
          onClose={() => setFlyerOpen(false)}
        />
      ) : null}

      <RsvpSuccessToast
        visible={showToast}
        eventTitle={event.title}
        onClose={() => setShowToast(false)}
      />

      {/* Saving invalidates eventsKeys.detail(event.id), which is this
          screen's query key, so the new RSVP link is live on close with no
          reload. ApiEvent is a superset of EventEditSource. */}
      {event.can_edit ? (
        <EditEventOverlay
          visible={editing}
          event={editing ? event : null}
          orgId={event.host_organization_id}
          token={token}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </View>
  );
}

/** Space above the poster for the hero's button row: top 12 + 40 tall + 12 gap. */
const HERO_BUTTON_ROW = 12 + 40 + 12;

/**
 * Behind the white fullscreen icon. One grey for both themes: dark enough for the
 * white icon (5.8:1), and it stands out from the hero whether that is light or dark.
 */
const FULLSCREEN_GREY = '#5F6670'; // theme-exempt: same in both, see above

/**
 * How far the sheet is drawn past the end of the scroll content. The sheet used
 * to end above the RSVP bar, and its bottom edge and shadow showed as a line
 * across the page. Now it runs behind the bar, and this much further, so
 * pulling the page up past its end (iOS bounce) doesn't uncover the edge either.
 */
const SHEET_OVERHANG = 400;

const makeStyles = (c: ThemeColors, elevation: Elevation) => ({
  // Bare arrow on the hero, no disc behind it, as in the redesign.
  backButton: {
    position: 'absolute' as const,
    top: 12,
    left: 16,
    width: 40,
    height: 40,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    zIndex: 10,
  },
  expandButton: {
    position: 'absolute' as const,
    top: 12,
    right: 16,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.brandSoft,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    zIndex: 10,
  },
  // The white sheet that rides up over the bottom of the hero.
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    marginTop: -24,
    paddingHorizontal: 20,
    paddingTop: 24,
    // floating, not card: the sheet sits over the hero photo with no scrim
    // between them, so it needs the level meant to separate from busy content.
    ...elevation.floating,
  },
  poster: {
    // Aspect ratio and width come from posterAspectRatio() / posterWidth() at render time.
    borderRadius: 12,
    overflow: 'hidden' as const,
    // The poster is this screen's one hero, so it takes the featured level.
    // overflow-hidden clips the image to the radius, not this outer shadow.
    ...elevation.featured,
    marginTop: 24,
  },
  title: {
    fontSize: 22,
    fontWeight: '700' as const,
    color: c.ink,
    marginBottom: 12,
  },
  // Shared by the date/location card and the About card. These sit on the
  // sheet, which is already the card colour, so they use surfaceRaised: white
  // in light (the card shadow separates them) and a step lighter in dark,
  // where a shadow can't. It used to be surfaceMuted, a cream in light.
  card: {
    backgroundColor: c.surfaceRaised,
    borderRadius: 12,
    marginBottom: 16,
    ...elevation.card,
  },
  aboutCard: {
    padding: 16,
  },
  cardDivider: {
    height: 1,
    backgroundColor: c.borderSoft,
    marginHorizontal: 12,
  },
  sectionHeader: {
    fontSize: 16,
    fontWeight: '700' as const,
    color: c.ink,
    marginBottom: 8,
  },
  bodyText: {
    fontSize: 14,
    color: c.ink,
    lineHeight: 21,
  },
  categoryLine: {
    fontFamily: 'Roboto-Flex-SemiBold',
    fontSize: 12,
    letterSpacing: 0.5,
    color: c.accent,
    marginBottom: 8,
  },
  actionBarWrapper: {
    position: 'absolute' as const,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: c.surface,
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  actionBar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 20,
    // Top only. The space below the buttons is the wrapper's safe-area padding —
    // see the comment where actionBarWrapper is rendered.
    paddingTop: 12,
    gap: 12,
  },
  bookmarkButton: {
    width: 48,
    height: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  rsvpButton: {
    flex: 1,
    height: 48,
    borderRadius: 8,
    backgroundColor: c.brand,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  rsvpButtonText: {
    // theme-exempt: label on the filled RSVP button (brand or info), white in both themes
    color: '#fff',
    fontSize: 16,
    fontWeight: '700' as const,
  },
});
