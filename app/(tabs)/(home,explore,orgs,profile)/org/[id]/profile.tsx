// An org's landing page -- what EVERYONE sees, member or not (LOOP-180,
// LOOP-312, made the one page per org in LOOP-319, redesigned in LOOP-333 –
// LOOP-335).
//
// Figma: "Org Page", "Org Page (Upcoming Events Selected)", "Org Page (Past
// Events)", "Org Page (People Selected)" and its sticky-header / action-sheet
// variants, in "LOOP Design (Lasya's Copy)". Top to bottom:
//
//   salmon cover with •••  →  88pt square org picture overlapping it  →
//   name + verified  →  tag row  →  Members | Followers | Events card  →
//   primary + outline actions  →  weekly meeting cards (members only)  →
//   bio  →  Events | People tabs.
//
// Once the actions row scrolls off, a compact header pins to the top (back,
// avatar, name, primary action, •••) so Follow and the menu stay in reach on a
// long events list.
//
// Every entry point lands here: the Orgs tab, Explore's org card, Home's "Orgs
// for you", an event's "Posted by". NOT app/(tabs)/(home,explore,orgs,profile)/org/[id]/index.tsx, which is the
// members-only management console; members reach it from the Manage button.
//
// THE PRIMARY BUTTON (LOOP-367) follows the viewer's regular membership
// (`membership`, LOOP-336) and the org's join method (`join`), both on the
// profile response:
//   team                 Manage (is_member still means the officer team)
//   member               Member -> confirm -> DELETE /membership (leave)
//   pending              Pending -> confirm -> DELETE /membership (withdraw)
//   open                 Join -> POST /join
//   request              Request to join -> the question sheet when the org
//                        asks one (its Required rule enforced here and by the
//                        route) -> POST /join { answer }
//   external             the org's button label, opening the link in the
//                        browser; with 'user_confirms' an "I applied" line
//                        under the row POSTs /join { confirm_external },
//                        which files a PENDING request an admin confirms
//                        (request_source 'external'), not a membership
//   not accepting / an   Follow, as before LOOP-336
//   older Worker
// Whenever the primary is a membership action, the secondary is Follow /
// Following (Figma 10463:39650) and Share moves to the ••• sheet.
//
// WHAT THE FRAMES DRAW THAT IS NOT BUILT -- each needs a backend that doesn't
// exist, and an empty or fake control is worse than none (the LOOP-312 rule):
//   * "Ask a question" on the People tab: a relay that keeps the asker's email
//     private needs abuse limits and an officer delivery path decided first
//     (LOOP-337). The social squares, "Email the org" and officer titles from
//     the same ticket ARE built -- see SocialSquares and OrgPeopleTab.
//   * Hide / Block in the ••• sheet (LOOP-339; Mute and Report are built, see
//     OrgActionSheet).
//
// The Updates tab (LOOP-338) is built: OrgUpdatesTab. It shows only once
// GET /orgs/:id/posts answers, so against an older Worker without the route
// (or a database without migration 0023) the tab is absent, not broken.
//
// Meeting times stay MEMBERS-ONLY even though the frame shows the card to a
// visitor: GET /orgs/:id/meetings 403s non-members on purpose (LOOP-319 --
// where a student org meets isn't public the way its events are). Opening it
// up is a policy change for that ticket's owners, not a styling one.

import type { ApiEvent } from '@/app/components/EventCard';
import { PreviewableAvatar } from '@/app/components/PhotoPreview';
import SettingsDrawer from '@/app/components/SettingsDrawer';
import ClaimOrgCard from '@/app/components/org/ClaimOrgCard';
import OfficerSummaryCard from '@/app/components/org/OfficerSummaryCard';
import { useOpenRegisterOrg } from '@/app/lib/registerOrg';
import OrgActionSheet from '@/app/components/org/OrgActionSheet';
import MemberQuickActions from '@/app/components/org/MemberQuickActions';
import PointsStatusCard from '@/app/components/org/points/PointsStatusCard';
import type { MyPointsResponse } from '@/app/components/org/points/pointsTypes';
import AnalyticsIcon from '@/assets/images/analytics.svg';
import OrgMeetingsSection from '@/app/components/org/OrgMeetingsSection';
import { OrgFilesSection } from '@/app/components/org/console/OrgFilesTab';
import OrgPeopleTab, { type OrgLeader } from '@/app/components/org/OrgPeopleTab';
import OrgUpdatesTab, { useOrgPosts } from '@/app/components/org/OrgUpdatesTab';
import {
  Chip,
  OrgLogo,
  PastEventRow,
  SegmentedToggle,
  UpcomingEventRow,
} from '@/app/components/orgs/OrgsUi';
import FollowListSheet from '@/app/components/profile/FollowListSheet';
import ProfileEmptyState from '@/app/components/profile/ProfileEmptyState';
import ProfileTabRow from '@/app/components/profile/ProfileTabRow';
import PublicProfileTopBar from '@/app/components/profile/PublicProfileTopBar';
import FollowedOrgNotificationsScreen from '@/app/settings/followed-orgs';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { shareOrg } from '@/app/lib/shareOrg';
import { CONTROL_HEIGHT, hitSlopFor, MIN_TAP_TARGET } from '@/app/lib/sizing';
import { useGoingEventIds } from '@/app/lib/useGoingEventIds';
import { useOrgFollow } from '@/app/lib/useOrgFollow';
import { useThemeColors } from '@/app/lib/themeColors';
import { DotsIcon } from '@/assets/icons/LhlOrgsIcons';
import { MailIcon, PeopleIcon } from '@/assets/icons/LhlOrgIcons';
import OpenLinkModal, { useOpenLinkGuard } from '@/app/components/modals/OpenLinkModal';
import { getSocialPlatformUI, type LinkedSocial } from '@/app/lib/socialPlatforms';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import CheckmarkIcon from '@/assets/images/checkmark.svg';
import ClockIcon from '@/assets/images/clock.svg';
import FollowCheckIcon from '@/assets/images/check-selected.svg';
import VerifiedIcon from '@/assets/images/verified.svg';
import {
  type JoinExternalConfirm,
  type JoinMethod,
  type JoinUrlType,
  MAX_JOIN_ANSWER,
  type MembershipState,
} from '@/shared/orgMembership';
import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import TextInputField from '@/app/components/inputs/TextInputField';
import ExternalLinkIcon from '@/assets/images/external-link.svg';
import type { PublicProfileTab } from '@/shared/profileEventFilters';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as haptics from '@/app/lib/haptics';

/** Cover band height, from the frame. */
const COVER_HEIGHT = 165;
/** The org picture: 88pt square, 16 radius, 4pt page-colour ring. */
const AVATAR_SIZE = 88;
/** How far the picture rides up into the cover (frame: top 102 of 165). */
const AVATAR_OVERLAP = COVER_HEIGHT - 102;
/** Minimum space between the cover's Back / ••• row and the top of the avatar. */
const COVER_ROW_GAP = 4;

type PageTab = 'events' | 'updates' | 'people';

interface OrgProfileResponse {
  org: {
    id: number;
    name: string;
    slug: string | null;
    profile_picture: string | null;
    verified: boolean;
    category: string | null;
    bio: string | null;
    follower_count: number;
    following_count: number;
    /** New with LOOP-333; absent from an older deployed Worker. */
    member_count?: number;
    /** The org's PUBLIC address (LOOP-337), never the private president email. */
    contact_email?: string | null;
  };
  /** New with LOOP-334; absent from an older deployed Worker. */
  leadership?: OrgLeader[];
  /** New with LOOP-337; absent from an older deployed Worker. */
  socials?: LinkedSocial[];
  is_following: boolean;
  /** "Mute updates" (LOOP-339); absent from an older deployed Worker. */
  is_muted?: boolean;
  is_member: boolean;
  role: 'admin' | 'editor' | null;
  /**
   * The viewer's REGULAR membership (LOOP-336). Distinct from is_member,
   * which still means "on the officer team". Absent from an older Worker.
   */
  /** How this org takes members (LOOP-336). Absent from an older Worker. */
  join?: {
    method: JoinMethod;
    accepting_members: boolean;
    question: string | null;
    question_required: boolean;
    url: string | null;
    url_type: JoinUrlType | null;
    button_label: string | null;
    external_confirm: JoinExternalConfirm;
  };
  membership?: {
    state: MembershipState;
    source: string | null;
    joined_at: string | null;
    request_id: number | null;
    /** Where a pending request came from: the in-app sheet or "I applied". */
    request_source?: 'in_app' | 'external' | null;
  };
}

interface OrgEventsResponse {
  tab: PublicProfileTab;
  events: (ApiEvent & { org_verified?: boolean })[];
  counts: Record<PublicProfileTab, number>;
}

/** "3.4k" past 10,000-ish, the full number below -- the stats card is narrow. */
function compactCount(n: number | undefined): string {
  if (n === undefined) return '—';
  if (n >= 10_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return n.toLocaleString();
}

function Stat({ value, label, onPress }: { value: string; label: string; onPress?: () => void }) {
  const body = (
    <View className="items-center gap-[4px]">
      <Text className="font-roboto-semibold text-[16px] leading-[19px] text-lhlInk">{value}</Text>
      <Text className="font-roboto text-control text-lhlSecondaryTextGrey">{label}</Text>
    </View>
  );
  return (
    <View className="flex-1 items-center">
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${value} ${label}`}
          onPress={onPress}
          // A 44 box (app/lib/sizing.ts); the number + label alone was 37.
          className="min-h-tap min-w-tap justify-center"
        >
          {body}
        </Pressable>
      ) : (
        body
      )}
    </View>
  );
}

/**
 * The 33pt surface disc the cover and sticky header put their buttons in,
 * inside a 44pt touch box -- same construction as ProfileCover's
 * CoverIconButton, with an optional hairline for the sticky header, where the
 * disc sits on the page colour instead of the cover.
 */
function RoundButton({
  label,
  onPress,
  outlined = false,
  children,
}: {
  label: string;
  onPress: () => void;
  outlined?: boolean;
  children: React.ReactNode;
}) {
  const elevation = useElevation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="items-center justify-center"
      style={{ width: MIN_TAP_TARGET, height: MIN_TAP_TARGET }}
    >
      <View
        className={`h-[33px] w-[33px] items-center justify-center rounded-full bg-lhlSurface ${
          outlined ? 'border border-lhlInk' : ''
        }`}
        // Unoutlined, the button sits over the cover photo and needs the
        // floating shadow to read against it; outlined (the sticky header)
        // has its own edge on a bar that already floats.
        style={outlined ? undefined : elevation.floating}
      >
        {children}
      </View>
    </Pressable>
  );
}

/**
 * The social squares under the bio (LOOP-337; Figma "Org Page"): one filled
 * brand square per linked app, then an envelope when the org published a
 * contact email. Links go through the Open Link warning like a person's
 * socials do; the envelope opens the mail app directly, since it leaves for
 * the user's own mail client rather than an outside website.
 */
function SocialSquares({
  socials,
  email,
  onOpenLink,
  onEmail,
}: {
  socials: LinkedSocial[];
  email: string | null;
  onOpenLink: (url: string) => void;
  onEmail: () => void;
}) {
  if (socials.length === 0 && !email) return null;
  return (
    <View className="mt-[12px] flex-row flex-wrap gap-[8px]">
      {socials.map((social) => {
        const meta = getSocialPlatformUI(social.platform);
        if (!meta) return null;
        const Icon = meta.icon;
        return (
          <Pressable
            key={social.platform}
            accessibilityRole="link"
            accessibilityLabel={`Open ${meta.label}`}
            onPress={() => onOpenLink(social.url)}
            className="items-center justify-center"
            style={{ width: MIN_TAP_TARGET, height: MIN_TAP_TARGET }}
          >
            <View className="h-[36px] w-[36px] items-center justify-center rounded-[8px] bg-lhlBurntOrange">
              {/* theme-exempt: white glyph on the filled brand square */}
              <Icon size={18} color="#FFFFFF" />
            </View>
          </Pressable>
        );
      })}
      {email ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Email ${email}`}
          onPress={onEmail}
          className="items-center justify-center"
          style={{ width: MIN_TAP_TARGET, height: MIN_TAP_TARGET }}
        >
          <View className="h-[36px] w-[36px] items-center justify-center rounded-[8px] bg-lhlBurntOrange">
            {/* theme-exempt: white glyph on the filled brand square */}
            <MailIcon size={18} color="#FFFFFF" />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

export default function PublicOrgProfileScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // The cover runs under the status bar and the Back / ••• row sits just below
  // it, so a fixed 165pt cover isn't always tall enough. The frame's 165 assumes
  // a ~44pt status bar. On a notch or Dynamic Island iPhone (insets.top ~59) the
  // row reached down past the avatar's top edge, and the avatar, drawn later,
  // covered the bottom of the Back disc: the arrow looked clipped. So the cover
  // grows to keep the row a few points clear of the avatar. The avatar's
  // overlap into the cover stays the frame's 63pt either way.
  const coverHeight = Math.max(
    COVER_HEIGHT,
    insets.top + 4 + MIN_TAP_TARGET + COVER_ROW_GAP + AVATAR_OVERLAP,
  );
  const { id, tab: tabParam } = useLocalSearchParams<{ id: string; tab?: string }>();
  const orgId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  // `?tab=updates` is how a new-post notification lands on Updates (LOOP-346).
  const [pageTab, setPageTab] = useState<PageTab>(tabParam === 'updates' ? 'updates' : 'events');
  // The same page can already be on the stack when such a link arrives.
  // Adjusted during render rather than in an effect, so no frame shows the old tab.
  const [seenTabParam, setSeenTabParam] = useState(tabParam);
  if (tabParam !== seenTabParam) {
    setSeenTabParam(tabParam);
    if (tabParam === 'updates') setPageTab('updates');
  }
  const [eventTab, setEventTab] = useState<PublicProfileTab>('upcoming');
  const [actionError, setActionError] = useState<string | null>(null);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [followersOpen, setFollowersOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [howPointsOpen, setHowPointsOpen] = useState(false);
  /** Scroll offset past which the sticky header shows: the actions row's bottom. */
  const [stickyAfter, setStickyAfter] = useState<number | null>(null);
  const [stuck, setStuck] = useState(false);

  const enabled = !!token && Number.isFinite(orgId);

  const profileQuery = useQuery({
    queryKey: orgKeys.publicProfile(orgId),
    queryFn: () => api.get<OrgProfileResponse>(`/orgs/${orgId}/profile`, { token }),
    enabled,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });

  const eventsQuery = useQuery({
    queryKey: orgKeys.publicEvents(orgId, eventTab),
    queryFn: () =>
      api.get<OrgEventsResponse>(`/orgs/${orgId}/profile/events?tab=${eventTab}`, { token }),
    enabled: enabled && !!profileQuery.data,
  });

  // Fetched with the page, not when the tab opens: the tab label carries the
  // "Updates N" count, and whether the tab shows at all depends on the answer.
  const postsQuery = useOrgPosts(orgId, token, enabled && !!profileQuery.data);
  const postsTotal = postsQuery.data?.pages[0]?.total;
  const showUpdates = postsQuery.isSuccess;

  const going = useGoingEventIds(token);

  // Last counts seen, so switching Upcoming <-> Past doesn't blank the numbers
  // while the other list loads. Adjusted during render (React's documented
  // pattern for state that follows a prop) to skip a render with stale values.
  const latestCounts = eventsQuery.data?.counts;
  const [counts, setCounts] = useState<Record<PublicProfileTab, number> | undefined>(latestCounts);
  if (latestCounts && latestCounts !== counts) setCounts(latestCounts);

  const follow = useOrgFollow(orgId, token, {
    onSuccess: () => setActionError(null),
    onError: () => setActionError('Could not update follow. Try again.'),
  });

  const data = profileQuery.data;
  const org = data?.org;
  const isFollowing = data?.is_following ?? false;
  const openRegister = useOpenRegisterOrg();
  // Unclaimed: the same test the server's claim check makes. `leadership` is absent
  // from an older Worker, which reads as "unknown" and keeps the card hidden.
  const isUnclaimed = !!token && !!org && !org.verified && data?.leadership?.length === 0;
  const isTeam = !!data?.is_member;
  const isMemberOrTeam = isTeam || data?.membership?.state === 'member';
  // The member's points (LOOP-380). Only asked of members and officers --
  // anyone else gets 403 NOT_A_MEMBER -- and `enabled:false` when the org
  // runs no program, which hides the status card and the two points tiles.
  const myPoints = useQuery({
    queryKey: orgKeys.myPoints(orgId),
    queryFn: () => api.get<MyPointsResponse>(`/orgs/${orgId}/me/points`, { token }),
    enabled: enabled && isMemberOrTeam,
    retry: false,
  }).data;
  const events = eventsQuery.data?.events ?? [];
  const totalEvents = counts ? counts.upcoming + counts.past : undefined;

  const toggleFollow = () => {
    setActionError(null);
    haptics.tap();
    follow.mutate(!isFollowing);
  };

  const openLink = useOpenLinkGuard();
  const contactEmail = org?.contact_email?.trim() || null;
  // No warning dialog: mailto: hands off to the user's own mail app, not an
  // outside site. If there is no mail app (common on web and simulators),
  // say the address instead of failing silently.
  const emailOrg = () => {
    if (!contactEmail) return;
    Linking.openURL(`mailto:${contactEmail}`).catch(() =>
      setActionError(`Couldn’t open a mail app. The org’s address is ${contactEmail}.`),
    );
  };

  // "Mute updates" (LOOP-339). Refetches the profile rather than patching the
  // cache, so the sheet's label only flips once the server agrees.
  const queryClient = useQueryClient();
  const mute = useMutation({
    mutationFn: (next: boolean) => api.put(`/orgs/${orgId}/mute`, { token, body: { muted: next } }),
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: orgKeys.publicProfile(orgId) });
    },
    onError: () => {
      setMenuOpen(false);
      setActionError('Could not update mute. Try again.');
    },
  });
  // Offered only to followers, and only when the Worker reports the field --
  // an older one without PUT /mute would 404 every tap.
  // --- Membership (LOOP-367, see the header) ---
  const [requestOpen, setRequestOpen] = useState(false);
  const [answer, setAnswer] = useState('');
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'leave' | 'withdraw' | 'applied' | null>(null);

  const refreshMembership = () => {
    // The page's button, the Members stat, and My Orgs' joined / pending lists.
    queryClient.invalidateQueries({ queryKey: orgKeys.publicProfile(orgId) });
    queryClient.invalidateQueries({ queryKey: orgKeys.joined() });
  };

  const joinMutation = useMutation({
    mutationFn: (body: { answer?: string; confirm_external?: boolean }) =>
      api.post<{ state: MembershipState }>(`/orgs/${orgId}/join`, { token, body }),
    onMutate: () => {
      setActionError(null);
      setAnswerError(null);
    },
    onSuccess: () => {
      setRequestOpen(false);
      setConfirm(null);
      refreshMembership();
    },
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      const fieldAnswer = (body?.fields as Record<string, string> | undefined)?.answer;
      if (fieldAnswer) {
        setAnswerError(fieldAnswer === 'Required' ? 'An answer is required.' : fieldAnswer);
        return;
      }
      setRequestOpen(false);
      setConfirm(null);
      if (body?.error === 'NOT_ACCEPTING_MEMBERS') {
        setActionError('This organization isn’t taking new members right now.');
      } else if (body?.error === 'JOIN_VIA_EXTERNAL_LINK') {
        setActionError('This organization takes members through its own link.');
      } else {
        setActionError('Could not send that. Try again.');
      }
      // Whatever changed server-side (settings, an earlier request), show it.
      refreshMembership();
    },
  });

  const leaveMutation = useMutation({
    mutationFn: () => api.delete(`/orgs/${orgId}/membership`, { token }),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      setConfirm(null);
      refreshMembership();
    },
    onError: (err) => {
      setConfirm(null);
      const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null;
      setActionError(
        code === 'OFFICER_LEAVE_TEAM_FIRST'
          ? 'Leave the officer team first, from the console’s People tab.'
          : 'Could not update your membership. Try again.',
      );
    },
  });

  const muteControl =
    isFollowing && data?.is_muted !== undefined
      ? { muted: data.is_muted, pending: mute.isPending, onChange: mute.mutate }
      : undefined;

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (stickyAfter === null) return;
    const next = e.nativeEvent.contentOffset.y > stickyAfter;
    if (next !== stuck) setStuck(next);
  };

  if (!token) {
    return (
      <SafeAreaView className="flex-1 items-center justify-center bg-lhlBackgroundColor">
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          Sign in to view organizations.
        </Text>
      </SafeAreaView>
    );
  }

  if (profileQuery.isError) {
    const status = profileQuery.error instanceof ApiError ? profileQuery.error.status : null;
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        <PublicProfileTopBar bellHref="/settings/followed-orgs" bellLabel="Org notifications" />
        <View className="flex-1 items-center justify-center px-[30px]">
          <Text className="font-roboto-semibold text-center text-[15px] text-lhlInk">
            {status === 404 ? 'This organization isn’t available' : 'Couldn’t load this page'}
          </Text>
          <Text className="font-roboto mt-[6px] text-center text-[12px] text-lhlSecondaryTextGrey">
            {status === 404
              ? 'It may have been removed.'
              : `Something went wrong${status ? ` (HTTP ${status})` : ''}.`}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (profileQuery.isLoading) {
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        <PublicProfileTopBar bellHref="/settings/followed-orgs" bellLabel="Org notifications" />
        <View className="flex-1 items-center justify-center bg-lhlBackgroundColor">
          <ActivityIndicator color={colors.brand} />
        </View>
      </SafeAreaView>
    );
  }

  // The primary action (header: THE PRIMARY BUTTON). Following and the
  // membership states drop to the outline style so "you already did this"
  // reads at a glance.
  const orgLabel = org?.name ?? 'organization';
  const join = data?.join;
  const membershipState: MembershipState = data?.membership?.state ?? 'none';
  const followPrimary = {
    label: isFollowing ? 'Following' : 'Follow',
    a11y: isFollowing ? `Unfollow ${orgLabel}` : `Follow ${orgLabel}`,
    filled: !isFollowing,
    icon: null as React.ReactNode,
    busy: follow.isPending,
    onPress: toggleFollow,
  };
  const membershipPrimary = (() => {
    if (isTeam) return null;
    if (membershipState === 'member') {
      return {
        label: 'Member',
        a11y: `Member of ${orgLabel}. Leave`,
        filled: false,
        icon: null as React.ReactNode,
        busy: leaveMutation.isPending,
        onPress: () => setConfirm('leave'),
      };
    }
    if (membershipState === 'pending') {
      return {
        label: 'Pending',
        a11y: `Request to join ${orgLabel} pending. Withdraw`,
        filled: false,
        icon: null as React.ReactNode,
        busy: leaveMutation.isPending,
        onPress: () => setConfirm('withdraw'),
      };
    }
    if (!join || !join.accepting_members) return null;
    if (join.method === 'open') {
      return {
        label: 'Join',
        a11y: `Join ${orgLabel}`,
        filled: true,
        icon: null as React.ReactNode,
        busy: joinMutation.isPending,
        onPress: () => joinMutation.mutate({}),
      };
    }
    if (join.method === 'external') {
      if (!join.url) return null;
      const url = join.url;
      return {
        label:
          join.button_label?.trim() || (join.url_type === 'website' ? 'Visit website' : 'Apply'),
        a11y: `${join.button_label?.trim() || 'Apply'}, opens in your browser`,
        filled: true,
        icon: (<ExternalLinkIcon width={16} height={16} />) as React.ReactNode,
        busy: false,
        onPress: () => openLink.request(url),
      };
    }
    return {
      label: 'Request to join',
      a11y: `Request to join ${orgLabel}`,
      filled: true,
      icon: null as React.ReactNode,
      busy: joinMutation.isPending,
      onPress: () => {
        if (join.question) {
          setAnswer('');
          setAnswerError(null);
          setRequestOpen(true);
        } else {
          joinMutation.mutate({});
        }
      },
    };
  })();
  const primary = isTeam
    ? {
        label: 'Manage',
        a11y: 'Manage this organization',
        filled: true,
        icon: null as React.ReactNode,
        busy: false,
        onPress: () => router.push(`/org/${orgId}?tab=events`),
      }
    : (membershipPrimary ?? followPrimary);
  // Follow sits in the secondary slot whenever it isn't the primary.
  const secondaryIsFollow = isTeam || membershipPrimary !== null;
  // "Following" gets its own look: brand tint, orange border, accent text and
  // a check, the same treatment as GoingPill's "✓ Going". It used to drop to
  // the grey outline every other secondary button uses, so a followed org's
  // button looked exactly like Share, and in the secondary slot Follow and
  // Following were identical apart from one word. Users couldn't tell
  // whether they were following.
  const primaryIsFollowing = !isTeam && membershipPrimary === null && isFollowing;
  const followCheck = <FollowCheckIcon width={12} height={9} color={colors.accent} />;
  // "Pending" (a join request waiting on an admin) gets the same brand tint
  // and accent text, so it reads as "you did this" rather than as a dead grey
  // button — on dark mode the grey outline was close to invisible and testers
  // couldn't tell their request had gone through. It stops short of
  // Following's look on purpose: no orange border, and a clock instead of the
  // check, because nothing has been confirmed yet. The border stays (in the
  // tint colour) so the button keeps the same box as every other state.
  const primaryIsPending = !isTeam && membershipState === 'pending' && membershipPrimary !== null;
  const pendingClock = <ClockIcon width={14} height={14} color={colors.accent} />;
  const primaryBox = primaryIsFollowing
    ? 'border border-lhlBurntOrange bg-lhlBrandTint'
    : primaryIsPending
      ? 'border border-lhlBrandTint bg-lhlBrandTint'
      : primary.filled
        ? 'bg-lhlBurntOrange'
        : 'border border-lhlDivider bg-lhlSurface';
  const primaryText =
    primaryIsFollowing || primaryIsPending
      ? 'text-lhlAccent'
      : primary.filled
        ? 'text-white'
        : 'text-lhlSecondaryTextGrey';
  const primaryIcon = primaryIsFollowing
    ? followCheck
    : primaryIsPending
      ? pendingClock
      : primary.icon;
  // Secondary Follow: orange outline while unfollowed, so it reads as an
  // action next to a grey Share/Member button; tinted with a check once
  // followed.
  const secondaryBox = !secondaryIsFollow
    ? 'border border-lhlDivider bg-lhlSurface'
    : isFollowing
      ? 'border border-lhlBurntOrange bg-lhlBrandTint'
      : 'border border-lhlBurntOrange bg-lhlSurface';
  const secondaryText = secondaryIsFollow ? 'text-lhlAccent' : 'text-lhlSecondaryTextGrey';
  const showIApplied =
    !isTeam &&
    membershipState === 'none' &&
    join?.accepting_members &&
    join.method === 'external' &&
    !!join.url &&
    join.external_confirm === 'user_confirms';
  const showOfficerAddsHint =
    !isTeam &&
    membershipState === 'none' &&
    join?.accepting_members &&
    join.method === 'external' &&
    !!join.url &&
    join.external_confirm === 'officer_adds';

  return (
    <SettingsDrawer
      open={notificationsOpen}
      onOpenChange={setNotificationsOpen}
      renderPanel={(close) => <FollowedOrgNotificationsScreen onBack={close} />}
    >
      {/* No top SafeAreaView edge: the cover runs under the status bar. */}
      <View className="flex-1 bg-lhlBackgroundColor">
        <ScrollView
          className="flex-1 bg-lhlBackgroundColor"
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          contentContainerStyle={{ paddingBottom: 64 + tabBarOverlap }}
          onScroll={onScroll}
          scrollEventThrottle={16}
        >
          {/* --- Cover --- */}
          <View className="bg-lhlOrgCover" style={{ height: coverHeight }}>
            <View
              className="flex-row items-center justify-between px-[8px]"
              style={{ marginTop: insets.top + 4 }}
            >
              <RoundButton label="Back" onPress={() => router.back()}>
                <ArrowLeftIcon width={18} height={18} color={colors.ink} />
              </RoundButton>
              <RoundButton label="More options" onPress={() => setMenuOpen(true)}>
                <DotsIcon size={16} color={colors.ink} />
              </RoundButton>
            </View>
          </View>

          {/* --- Identity --- */}
          <View className="px-[20px]" style={{ marginTop: -AVATAR_OVERLAP }}>
            {/* Tap or hold the logo to see it big (app/components/PhotoPreview), the
                same gesture as a person's avatar. Only a real picture is
                previewable; the monogram fallback stays hidden from screen
                readers as before, since the name is the heading right below
                it. A real logo is a button, so the preview can be reached. */}
            <PreviewableAvatar
              preview={
                org?.profile_picture
                  ? { kind: 'image', uri: org.profile_picture, shape: 'rounded' }
                  : null
              }
              accessibilityLabel={org?.name ? `${org.name} logo` : 'Organization logo'}
              className="self-start overflow-hidden rounded-[20px] border-4 border-lhlBackgroundColor bg-lhlBackgroundColor"
            >
              <View
                accessibilityElementsHidden={!org?.profile_picture}
                importantForAccessibility={org?.profile_picture ? 'auto' : 'no-hide-descendants'}
              >
                <OrgLogo
                  name={org?.name}
                  uri={org?.profile_picture}
                  size={AVATAR_SIZE - 8}
                  radius={16}
                />
              </View>
            </PreviewableAvatar>

            <View className="mt-[8px] flex-row items-center gap-[4px]">
              <Text
                accessibilityRole="header"
                numberOfLines={3}
                className="font-roboto-semibold shrink text-[20px] leading-[24px] text-lhlInk"
              >
                {org?.name ?? 'Organization'}
              </Text>
              {org?.verified ? (
                <VerifiedIcon width={20} height={20} accessibilityLabel="Verified organization" />
              ) : null}
            </View>

            {/* Tag row: the category, then "Open to new members" (10463:39632)
                whenever the org's join settings say it is accepting -- the
                same flag that decides whether the primary button offers a
                way in, so the chip never promises a door that isn't there. */}
            {org?.category || data?.join?.accepting_members ? (
              <View className="mt-[6px] flex-row flex-wrap gap-[8px]">
                {org?.category ? <Chip label={org.category} /> : null}
                {data?.join?.accepting_members ? (
                  <Chip
                    label="Open to new members"
                    icon={<PeopleIcon size={12} color={colors.accent} />}
                  />
                ) : null}
              </View>
            ) : null}

            {/* --- Stats --- */}
            <View
              className="mt-[16px] h-[55px] flex-row items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[12px]"
              style={elevation.card}
            >
              <Stat value={compactCount(org?.member_count)} label="Members" />
              <View className="h-[35px] w-px bg-lhlBorderSoft" />
              <Stat
                value={compactCount(org?.follower_count)}
                label="Followers"
                // Followers open the list sheet (LOOP-307).
                onPress={() => setFollowersOpen(true)}
              />
              <View className="h-[35px] w-px bg-lhlBorderSoft" />
              <Stat value={compactCount(totalEvents)} label="Events" />
            </View>

            {/* --- Actions --- */}
            <View
              className="mt-[8px] flex-row gap-[16px]"
              onLayout={(e) => {
                const { y, height } = e.nativeEvent.layout;
                // y is relative to the identity block, which starts at
                // coverHeight - AVATAR_OVERLAP in scroll coordinates.
                setStickyAfter(coverHeight - AVATAR_OVERLAP + y + height);
              }}
            >
              {/* 222 : 124 is Figma 10463:39650's split of the row. */}
              <Pressable
                hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                accessibilityRole="button"
                accessibilityLabel={primary.a11y}
                accessibilityState={{ busy: primary.busy }}
                disabled={primary.busy}
                onPress={primary.onPress}
                style={{ flex: 222 }}
                className={`min-h-control-sm flex-row items-center justify-center gap-[8px] rounded-[8px] ${primaryBox}`}
              >
                {primaryIcon}
                <Text className={`font-roboto-semibold text-control ${primaryText}`}>
                  {primary.label}
                </Text>
              </Pressable>

              {/* Secondary: Follow whenever the primary is Manage or a
                  membership action (the team can follow their own org too),
                  Share when Follow is the primary. */}
              <Pressable
                hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                accessibilityRole="button"
                accessibilityLabel={
                  secondaryIsFollow ? (isFollowing ? 'Unfollow' : 'Follow') : 'Share organization'
                }
                disabled={secondaryIsFollow && follow.isPending}
                onPress={
                  secondaryIsFollow
                    ? toggleFollow
                    : () => {
                        if (org) void shareOrg({ id: org.id, name: org.name });
                      }
                }
                style={{ flex: 124 }}
                className={`min-h-control-sm flex-row items-center justify-center gap-[6px] rounded-[8px] ${secondaryBox}`}
              >
                {secondaryIsFollow && isFollowing ? followCheck : null}
                <Text className={`font-roboto-semibold text-control ${secondaryText}`}>
                  {secondaryIsFollow ? (isFollowing ? 'Following' : 'Follow') : 'Share'}
                </Text>
              </Pressable>
            </View>

            {showIApplied ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="I applied — confirm my membership"
                onPress={() => setConfirm('applied')}
                // Text-link floor (app/lib/sizing.ts): 44 tall, 14 label.
                className="mt-[8px] min-h-tap justify-center self-start"
              >
                <Text className="font-roboto text-control text-lhlSecondaryTextGrey">
                  Already applied?{' '}
                  <Text className="font-roboto-semibold text-lhlAccent">I applied</Text>
                </Text>
              </Pressable>
            ) : membershipState === 'pending' && data?.membership?.request_source === 'external' ? (
              <Text className="font-roboto mt-[8px] text-[12px] text-lhlSecondaryTextGrey">
                Waiting for an officer to confirm your application.
              </Text>
            ) : showOfficerAddsHint ? (
              <Text className="font-roboto mt-[8px] text-[12px] text-lhlSecondaryTextGrey">
                An officer adds you once your application is accepted.
              </Text>
            ) : null}

            {actionError ? (
              <Text className="font-roboto mt-[8px] text-[12px] text-lhlDestructiveRed">
                {actionError}
              </Text>
            ) : null}

            {isUnclaimed && org ? (
              <View className="mt-[16px]">
                <ClaimOrgCard onPress={() => openRegister({ org })} />
              </View>
            ) : null}

            {/* --- Officer summary (10463:39258): the viewer's role and what is
                waiting on them, opening the console. See OfficerSummaryCard. */}
            {isTeam && data?.role ? (
              <View className="mt-[16px]">
                <OfficerSummaryCard orgId={orgId} role={data.role} token={token} />
              </View>
            ) : null}

            {/* --- Weekly meetings (members only; see the file header) --- */}
            {isTeam && data?.role ? (
              <View className="mt-[16px]">
                <OrgMeetingsSection
                  orgId={orgId}
                  role={data.role}
                  token={token}
                  orgName={org?.name}
                />
              </View>
            ) : null}

            {/* --- Member quick actions (10463:39661) --- Check in (LOOP-366)
                opens the door-QR scanner. Members and officers only: the
                check-in itself is open to anyone with the code, but the
                frame puts the shortcut on the member view, and a visitor
                with the code can still use the OS camera's deep link.
                My points / Request points (LOOP-380) join it only while the
                org's points program is on.

                Each tile is gated on what its target screen's routes
                actually need, so nothing here leads to an error screen:
                  - My points -> GET /orgs/:id/me/points answers 403
                    NOT_A_MEMBER to anyone without an active membership.
                  - Request points -> POST .../point-requests is refused 409
                    POINTS_DISABLED while the program is off, and the same
                    membership check applies.
                So both ride on `myPoints?.enabled`: that query only runs
                for members/officers and only comes back enabled when the
                program is on -- the same condition as YOUR STATUS below.
                (An officer without an org_memberships row also gets the
                403, so myPoints stays undefined and the tiles stay hidden
                rather than opening a dead screen.)
                These tiles used to show for every viewer behind a
                temporary SHOW_QUICK_ACTIONS_TO_ALL flag while the gating
                was undecided; non-members tapped straight into 403s, so
                the flag is gone. Non-members get no row at all -- the
                Join / Follow buttons above are their way in, and there is
                no designed "join to earn points" prompt to put here. */}
            {isMemberOrTeam ? (
              <View className="mt-[16px]">
                <MemberQuickActions
                  actions={[
                    ...(myPoints?.enabled
                      ? [
                          {
                            key: 'points',
                            label: 'My points',
                            icon: <AnalyticsIcon width={20} height={20} color={colors.accent} />,
                            onPress: () => router.push(`/org/${orgId}/points`),
                          },
                          {
                            key: 'request',
                            label: 'Request points',
                            icon: (
                              <Text className="font-roboto text-[20px] leading-[22px] text-lhlAccent">
                                +
                              </Text>
                            ),
                            onPress: () => router.push(`/org/${orgId}/points/select`),
                          },
                        ]
                      : []),
                    {
                      key: 'checkin',
                      label: 'Check in',
                      accessibilityLabel: 'Check in to an event',
                      icon: <CheckmarkIcon width={20} height={20} color={colors.accent} />,
                      onPress: () => router.push('/checkin/scan'),
                    },
                  ]}
                />
              </View>
            ) : null}

            {/* --- YOUR STATUS (10463:39675, LOOP-380), 16 below the actions --- */}
            {isMemberOrTeam && myPoints?.enabled ? (
              <View className="mt-[16px]">
                <PointsStatusCard
                  me={myPoints}
                  variant="page"
                  onRequest={() => router.push(`/org/${orgId}/points/select`)}
                  onHowItWorks={() => setHowPointsOpen(true)}
                />
              </View>
            ) : null}

            {org?.bio?.trim() ? (
              <Text className="font-roboto mt-[16px] text-[16px] leading-[20px] text-lhlInk">
                {org.bio.trim()}
              </Text>
            ) : null}

            <SocialSquares
              socials={data?.socials ?? []}
              email={contactEmail}
              onOpenLink={openLink.request}
              onEmail={emailOrg}
            />

            {/* Files (LOOP-371): the org's library, filtered by the viewer's
                audience server-side -- public files for anyone, members'
                files for members, everything for the team. */}
            <OrgFilesSection orgId={orgId} token={token} className="mt-[16px]" />

            {/* --- Tabs --- */}
            <View className="mt-[16px]">
              <ProfileTabRow<PageTab>
                tabs={[
                  { key: 'events', label: 'Events', count: totalEvents },
                  ...(showUpdates
                    ? [{ key: 'updates' as const, label: 'Updates', count: postsTotal }]
                    : []),
                  { key: 'people', label: 'People' },
                ]}
                value={pageTab}
                onChange={setPageTab}
              />
            </View>

            {pageTab === 'events' ? (
              <View className="mt-[12px] gap-[12px]">
                <SegmentedToggle<PublicProfileTab>
                  options={[
                    {
                      key: 'upcoming',
                      label: counts ? `Upcoming (${counts.upcoming})` : 'Upcoming',
                    },
                    { key: 'past', label: counts ? `Past (${counts.past})` : 'Past' },
                  ]}
                  value={eventTab}
                  onChange={setEventTab}
                />
                {eventsQuery.isLoading ? (
                  <ActivityIndicator className="mt-[12px]" color={colors.brand} />
                ) : events.length === 0 ? (
                  <ProfileEmptyState
                    title={eventTab === 'upcoming' ? 'No upcoming events' : 'No past events'}
                    body={
                      eventTab === 'upcoming' && !isFollowing && !isTeam
                        ? 'Follow to hear when this organization posts one.'
                        : undefined
                    }
                  />
                ) : (
                  events.map((event) =>
                    eventTab === 'upcoming' ? (
                      <UpcomingEventRow
                        key={event.id}
                        event={event}
                        going={going.has(event.id)}
                        viewSource="org_page"
                      />
                    ) : (
                      <PastEventRow key={event.id} event={event} viewSource="org_page" />
                    ),
                  )
                )}
              </View>
            ) : pageTab === 'updates' && showUpdates && org ? (
              <OrgUpdatesTab
                orgId={orgId}
                orgName={org.name}
                orgPicture={org.profile_picture}
                canPost={isTeam}
                token={token}
                query={postsQuery}
              />
            ) : (
              <OrgPeopleTab
                leadership={data?.leadership}
                memberCount={org?.member_count}
                onEmailOrg={contactEmail ? emailOrg : undefined}
              />
            )}
          </View>
        </ScrollView>

        {/* --- Sticky header (LOOP-335) --- */}
        {stuck ? (
          <View
            className="absolute left-0 right-0 top-0 flex-row items-center gap-[8px] border-b border-lhlBorderSoft bg-lhlBackgroundColor px-[12px] pb-[8px]"
            style={[elevation.floating, { paddingTop: insets.top + 4 }]}
          >
            <RoundButton label="Back" outlined onPress={() => router.back()}>
              <ArrowLeftIcon width={16} height={16} color={colors.ink} />
            </RoundButton>
            <View
              className="overflow-hidden rounded-full"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <OrgLogo name={org?.name} uri={org?.profile_picture} size={24} radius={12} />
            </View>
            <Text numberOfLines={1} className="font-roboto-semibold flex-1 text-[16px] text-lhlInk">
              {org?.name}
            </Text>
            <Pressable
              hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
              accessibilityRole="button"
              accessibilityLabel={primary.a11y}
              disabled={primary.busy}
              onPress={primary.onPress}
              className={`min-h-control-sm flex-row items-center justify-center gap-[6px] rounded-[8px] px-[14px] ${primaryBox}`}
            >
              {primaryIcon}
              <Text className={`font-roboto-semibold text-control ${primaryText}`}>
                {primary.label}
              </Text>
            </Pressable>
            <RoundButton label="More options" outlined onPress={() => setMenuOpen(true)}>
              <DotsIcon size={14} color={colors.ink} />
            </RoundButton>
          </View>
        ) : null}

        <OrgActionSheet
          visible={menuOpen}
          onClose={() => setMenuOpen(false)}
          org={org ? { id: org.id, name: org.name } : undefined}
          onOpenNotifications={() => setNotificationsOpen(true)}
          mute={muteControl}
          onReport={token && !isTeam ? () => router.push(`/report/org/${orgId}`) : undefined}
        />

        <OpenLinkModal {...openLink.modalProps} />

        {/* "How it works" on the status card (LOOP-380): the tiers, from
            /me/points, and how points are earned. All-time, no reset. */}
        <ProfileModal
          visible={howPointsOpen}
          onDismiss={() => setHowPointsOpen(false)}
          title="How points work"
          body={`Check in at ${org?.name ?? 'this org'}’s events to earn points automatically. For service and other photo-proof events, request points with a photo and an officer approves them. Points never reset.`}
          actions={
            <ModalAction label="Got it" variant="brand" onPress={() => setHowPointsOpen(false)} />
          }
        >
          {myPoints?.tiers.length ? (
            <View className="w-full gap-[4px]">
              {[...myPoints.tiers]
                .sort((a, b) => a.min_points - b.min_points)
                .map((t) => (
                  <Text key={t.id} className="font-roboto text-center text-[14px] text-lhlInk">
                    {t.name} · {t.min_points}+ pts
                  </Text>
                ))}
            </View>
          ) : null}
        </ProfileModal>

        {/* Request to join + the screening question (LOOP-367). */}
        <ProfileModal
          visible={requestOpen}
          onDismiss={() => setRequestOpen(false)}
          // Outside taps close it only until something is typed.
          dismissOnBackdropPress={!answer.trim() && !joinMutation.isPending}
          wide
          title={`Request to join ${orgLabel}`}
          body={join?.question ?? undefined}
          actions={
            <>
              <ModalAction label="Cancel" variant="outline" onPress={() => setRequestOpen(false)} />
              <ModalAction
                label={joinMutation.isPending ? 'Sending…' : 'Send request'}
                variant="brand"
                disabled={joinMutation.isPending || (!!join?.question_required && !answer.trim())}
                onPress={() => {
                  const trimmed = answer.trim();
                  if (join?.question_required && !trimmed) {
                    setAnswerError('An answer is required.');
                    return;
                  }
                  joinMutation.mutate(trimmed ? { answer: trimmed } : {});
                }}
              />
            </>
          }
        >
          <TextInputField
            value={answer}
            onChangeText={(v) => {
              setAnswer(v);
              setAnswerError(null);
            }}
            placeholder={join?.question_required ? 'Your answer' : 'Your answer (optional)'}
            maxLength={MAX_JOIN_ANSWER}
            multiline
            height={88}
            borderRadius={8}
            accessibilityLabel="Your answer"
          />
          {answerError ? (
            <Text className="font-roboto mt-[6px] text-[12px] text-lhlDestructiveRed">
              {answerError}
            </Text>
          ) : null}
        </ProfileModal>

        <ProfileModal
          visible={confirm !== null}
          onDismiss={() => setConfirm(null)}
          title={
            confirm === 'leave'
              ? `Leave ${orgLabel}?`
              : confirm === 'withdraw'
                ? 'Withdraw your request?'
                : 'Did you apply?'
          }
          body={
            confirm === 'leave'
              ? 'You’ll stop being a member and lose any member-only info. You can join again later.'
              : confirm === 'withdraw'
                ? 'The officers won’t see it anymore. You can request again later.'
                : `Tell ${orgLabel} you finished its application. An officer confirms you in Loop.`
          }
          actions={
            <>
              <ModalAction label="Cancel" variant="outline" onPress={() => setConfirm(null)} />
              <ModalAction
                label={
                  confirm === 'applied'
                    ? joinMutation.isPending
                      ? 'Sending…'
                      : 'I applied'
                    : leaveMutation.isPending
                      ? 'Saving…'
                      : confirm === 'leave'
                        ? 'Leave'
                        : 'Withdraw'
                }
                variant={confirm === 'applied' ? 'brand' : 'ink'}
                disabled={joinMutation.isPending || leaveMutation.isPending}
                onPress={() => {
                  if (confirm === 'applied') joinMutation.mutate({ confirm_external: true });
                  else leaveMutation.mutate();
                }}
              />
            </>
          }
        />

        {org ? (
          <FollowListSheet
            visible={followersOpen}
            onClose={() => setFollowersOpen(false)}
            subject={{ type: 'org', id: org.id }}
            initialKind="followers"
            followerCount={org.follower_count}
            token={token}
          />
        ) : null}
      </View>
    </SettingsDrawer>
  );
}
