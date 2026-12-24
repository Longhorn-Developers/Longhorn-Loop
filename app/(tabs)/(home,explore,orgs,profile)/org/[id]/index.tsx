// Organization Management console (LOOP-183; six-tab redesign LOOP-361,
// parent LOOP-359).
//
// Figma: section 10463:35447, "Console · Overview" 10463:40135 and the
// sticky prototype 10463:35448. Header = back arrow + "Manage <org>" + the
// megaphone, over a six-tab underline row: Overview · Events · People ·
// Insights · Points · Files. Each tab body is its own component under
// app/components/org/console/ (Events is components/org/OrgEventsTab); this
// file is the shell — header, tab row, deep links, and the org profile block.
//
// DEEP LINKS. `?tab=` seeds the opening tab, and the console writes the
// current tab back into it (router.setParams) so the param always names the
// panel on screen — a re-render, a web reload or a share of the URL lands on
// the same tab. A later push of this screen with a different `?tab=` moves
// the pager too. The old
// three-tab names still resolve — `members` lands on People (the old Members
// tab was the officer team, now People > Officers) and `analytics` on
// Insights — because Settings, the org page and notifications were all built
// against those names. `?segment=` picks the segment inside Events
// (upcoming | drafts | past) or People (members | officers | requests), so
// "Save as draft" can land on Drafts and a join-request notification on
// Requests. Anything unrecognised falls back to Overview, which is where the
// redesign opens.
//
// THE MEGAPHONE is the only entry point to app/(tabs)/(home,explore,orgs,profile)/org/[id]/notifications.tsx —
// what THIS ORG sends, as opposed to the bell elsewhere ("what orgs send
// ME"). Different destination, different glyph. The frame draws it in a 38pt
// white disc with a beige edge (majesticons:megaphone-line, 23pt).
//
// THE ORG PROFILE BLOCK (avatar + pencil, description, links editor, Views /
// Going / Saved tiles) is not in the redesign's header, which is title-only.
// LOOP-361 keeps the bio and links editors, so the block moved to the foot of
// Overview rather than disappearing — the frame's Overview starts with the
// next-event card, and putting the block above it would push the one thing an
// officer opens the console for below the fold.
//
// SWIPING (Figma 10463:35448 → 38328, the sticky prototype pages sideways).
// The body is a horizontal paging ScrollView, one page per tab, each page its
// own vertical ScrollView — perpendicular axes, so UIKit / Android resolve
// the nesting natively and a vertical scroll inside a panel never turns the
// page. No pager library: react-native-pager-view / tab-view aren't installed
// and six static pages don't need virtualisation, so a plain ScrollView with
// pagingEnabled does the job on iOS, Android and web (scroll-snap) alike.
//
// Panels still mount lazily. Before the pager only the active tab was
// rendered; now a panel mounts the first time it is shown or swiped into view
// and then STAYS mounted, so swiping back doesn't refetch or lose a segment /
// filter. A tap that jumps several tabs doesn't mount the ones it flies past.
//
// Like create.tsx's edge swipe, the one real conflict is with iOS's back
// gesture: a horizontal scroll view under the left edge claims the drag
// before the stack's edge-pan can, so Back-by-swipe stops working. A 20pt
// strip over the pager's left edge (exactly the panels' side padding, so it
// covers no tappable content) keeps those touches out of the scroll view and
// leaves them to the navigator.
//
// Permissions are mirrored from the server, never invented here: each tab's
// endpoint returns its own role / can_manage, and the server re-checks every
// mutation, so hiding a button is presentation only.

import IconButton from '@/app/components/buttons/IconButton';
import EditOrgProfileModal from '@/app/components/org/EditOrgProfileModal';
import OrgEventsTab from '@/app/components/org/OrgEventsTab';
import { isOrgEventTab, type OrgEventTab } from '@/shared/eventStatus';
import OrgLinksEditor from '@/app/components/org/OrgLinksEditor';
import OrgConsolePeopleTab, {
  isPeopleSegment,
  type PeopleSegment,
} from '@/app/components/org/console/OrgConsolePeopleTab';
import OrgFilesTab from '@/app/components/org/console/OrgFilesTab';
import { ConsoleTabRow } from '@/app/components/org/console/ConsoleUi';
import OrgInsightsTab from '@/app/components/org/console/OrgInsightsTab';
import OrgPointsTab from '@/app/components/org/console/OrgPointsTab';
import OrgOverviewTab, {
  type OverviewDestination,
} from '@/app/components/org/console/OrgOverviewTab';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import { PeopleIcon } from '@/assets/icons/LhlOrgIcons';
import ArrowBackIcon from '@/assets/images/arrow-back.svg';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import BookmarkIcon from '@/assets/images/bookmark.svg';
import EyeIcon from '@/assets/images/eye.svg';
import MegaphoneLineIcon from '@/assets/images/megaphone-line.svg';
import PencilIcon from '@/assets/images/pencil.svg';
import VerifiedIcon from '@/assets/images/verified.svg';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const TABS = ['overview', 'events', 'people', 'insights', 'points', 'files'] as const;
type Tab = (typeof TABS)[number];

const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview',
  events: 'Events',
  people: 'People',
  insights: 'Insights',
  points: 'Points',
  files: 'Files',
};

/** Pre-redesign tab names, still linked to from Settings and the org page. */
const LEGACY_TABS: Record<string, Tab> = { members: 'people', analytics: 'insights' };

/** Width of the left-edge strip kept clear for iOS's back swipe (see header). */
const BACK_SWIPE_EDGE = 20;

function resolveTab(value: string | undefined): Tab {
  if (!value) return 'overview';
  if ((TABS as readonly string[]).includes(value)) return value as Tab;
  return LEGACY_TABS[value] ?? 'overview';
}

interface OrgHeaderResponse {
  org: {
    id: number;
    name: string;
    profile_picture: string | null;
    verified: boolean;
    bio: string | null;
    follower_count: number;
    following_count: number;
    event_count: number;
  };
  role: 'admin' | 'editor';
  stats: { views: number; going: number; saved: number };
}

/**
 * One of the three engagement tiles in the profile block: glyph over number
 * over label, so three near-identical numbers stay scannable.
 */
function StatTile({ label, value, icon }: { label: string; value: number; icon: React.ReactNode }) {
  const elevation = useElevation();
  return (
    <View
      className="flex-1 items-center rounded-[10px] border border-lhlMutedBorder bg-lhlSurface py-[10px]"
      style={elevation.card}
    >
      <View className="h-[16px] items-center justify-center">{icon}</View>
      <Text className="font-roboto-semibold mt-[4px] text-[18px] text-lhlInk">
        {value.toLocaleString()}
      </Text>
      <Text className="font-roboto mt-[2px] text-[11px] text-lhlSecondaryTextGrey">{label}</Text>
    </View>
  );
}

/**
 * The org's picture, or its initial on a tinted disc. `profile_picture` is
 * null for most orgs — rows from the HornsLink directory scrape carry a name
 * and little else — so the fallback is the common case.
 */
function OrgAvatar({
  name,
  uri,
  size,
}: {
  name: string | undefined;
  uri: string | null | undefined;
  size: number;
}) {
  if (uri) {
    return (
      <Image
        accessible={false}
        importantForAccessibility="no"
        source={{ uri }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        resizeMode="cover"
      />
    );
  }
  return (
    <View
      className="items-center justify-center rounded-full bg-lhlSurfaceGrey"
      style={{ width: size, height: size }}
    >
      <Text
        className="font-roboto-semibold text-lhlAccent"
        style={{ fontSize: Math.round(size * 0.4) }}
      >
        {(name ?? '?').trim().charAt(0).toUpperCase()}
      </Text>
    </View>
  );
}

function BackOnlyScreen({ message }: { message: string }) {
  const colors = useThemeColors();
  const router = useRouter();
  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <View className="px-[20px] py-[12px]">
        {/* 44 box (app/lib/sizing.ts); -my keeps the bar its old height. */}
        <IconButton
          accessibilityLabel="Back"
          onPress={() => router.back()}
          align="start"
          className="-my-[11px]"
        >
          <ArrowLeftIcon width={22} height={22} color={colors.ink} />
        </IconButton>
      </View>
      <View className="flex-1 items-center justify-center px-[30px]">
        <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
          {message}
        </Text>
      </View>
    </SafeAreaView>
  );
}

export default function OrgConsoleScreen() {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const params = useLocalSearchParams<{
    id: string;
    tab?: string;
    segment?: string;
    /** Scopes Insights to one event (My Orgs' "insights ready", LOOP-381). */
    event?: string;
  }>();
  const orgId = Number(params.id);
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  // Read once, as initial values: the params seed where the console opens.
  const [tab, setTab] = useState<Tab>(() => resolveTab(params.tab));
  const [peopleSegment, setPeopleSegment] = useState<PeopleSegment>(() =>
    isPeopleSegment(params.segment) ? params.segment : 'officers',
  );
  const [eventSegment, setEventSegment] = useState<OrgEventTab>(() =>
    isOrgEventTab(params.segment) ? params.segment : 'upcoming',
  );
  const [insightsFilter, setInsightsFilter] = useState<'all' | number>(() => {
    const id = Number(params.event);
    return Number.isInteger(id) && id > 0 ? id : 'all';
  });
  const [editingProfile, setEditingProfile] = useState(false);

  // --- Pager state (see SWIPING in the file header) ---
  const pagerRef = useRef<ScrollViewInstance>(null);
  const [pageWidth, setPageWidth] = useState(0);
  /** Panels that have been shown once; they stay mounted afterwards. */
  const [mounted, setMounted] = useState<ReadonlySet<Tab>>(() => new Set([tab]));
  /**
   * Set while a tab-row tap is animating the pager, so the scroll events it
   * produces neither flicker the underline through the tabs in between nor
   * mount them.
   */
  const programmaticTarget = useRef<Tab | null>(null);
  /** Mirrors `tab` for callbacks that must not re-subscribe on every change. */
  const tabRef = useRef(tab);

  const mount = useCallback((keys: Tab[]) => {
    setMounted((prev) => {
      if (keys.every((k) => prev.has(k))) return prev;
      const next = new Set(prev);
      keys.forEach((k) => next.add(k));
      return next;
    });
  }, []);

  /** Make `key` the active tab: state, `?tab=`, and (optionally) the pager. */
  const commitTab = useCallback(
    (key: Tab, { scroll, writeParam = true }: { scroll: boolean; writeParam?: boolean }) => {
      mount([key]);
      tabRef.current = key;
      setTab(key);
      if (writeParam) router.setParams({ tab: key });
      if (scroll && pageWidth > 0) {
        programmaticTarget.current = key;
        pagerRef.current?.scrollTo({ x: TABS.indexOf(key) * pageWidth, animated: true });
      }
    },
    [mount, pageWidth, router],
  );
  const selectTab = useCallback((key: Tab) => commitTab(key, { scroll: true }), [commitTab]);

  // A push of this screen with a new `?tab=` (a notification, the org page's
  // officer card) moves the pager. Our own setParams round-trips here too and
  // is a no-op because the tab already matches.
  useEffect(() => {
    if (!params.tab) return;
    const next = resolveTab(params.tab);
    if (next !== tabRef.current) commitTab(next, { scroll: true, writeParam: false });
  }, [params.tab, commitTab]);

  // The same for `?segment=`. A join-request notification tapped while this
  // console is already open in the tab's stack REUSES the screen (StackRouter
  // matches it by name) with new params, and the tab effect above stays quiet
  // when the tab is unchanged — so an officer left on People > Officers never
  // saw the request. Segment changes made here are written back to the param
  // (setSegmentParam below), so a later link to the SAME segment still counts
  // as a change. The first run is the mount, which useState already seeded.
  const segmentSynced = useRef(false);
  useEffect(() => {
    if (!segmentSynced.current) {
      segmentSynced.current = true;
      return;
    }
    const segmentTab = resolveTab(params.tab ?? tabRef.current);
    if (segmentTab === 'people' && isPeopleSegment(params.segment)) {
      setPeopleSegment(params.segment);
      // A reused Requests list would otherwise show its cached answer
      // (OrgJoinRequestsSection note 5).
      if (params.segment === 'requests') {
        queryClient.invalidateQueries({ queryKey: orgKeys.joinRequestsAll(orgId) });
      }
    } else if (segmentTab === 'events' && isOrgEventTab(params.segment)) {
      setEventSegment(params.segment);
    }
  }, [params.segment, params.tab, orgId, queryClient]);

  // contentOffset is only the pager's STARTING page. It used to be
  // `TABS.indexOf(tab) * pageWidth`, so every tab change re-sent it, and
  // native applies a changed contentOffset as a scroll of its own. A tap then
  // fired two scrolls at once (that prop jump plus selectTab's animated
  // scrollTo), the likeliest reason a tap on Events once settled on People
  // with paging snap in play. Now it is set only in onLayout, together with
  // pageWidth, where the layout effect below re-scrolls anyway.
  const [pagerOffset, setPagerOffset] = useState({ x: 0, y: 0 });

  const onPagerLayout = (e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    if (w > 0 && w !== pageWidth) {
      setPageWidth(w);
      setPagerOffset({ x: TABS.indexOf(tabRef.current) * w, y: 0 });
    }
  };

  // First layout, rotation or a web resize: put the active page back in view.
  // contentOffset alone isn't honoured on every platform, hence the effect.
  useEffect(() => {
    if (pageWidth <= 0) return;
    pagerRef.current?.scrollTo({ x: TABS.indexOf(tabRef.current) * pageWidth, animated: false });
  }, [pageWidth]);

  /**
   * Drives tab state from the pager. onScroll rather than onMomentumScrollEnd
   * because react-native-web never fires the latter; a page has settled when
   * the offset sits on a page boundary.
   */
  const onPagerScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (pageWidth <= 0) return;
    const position = e.nativeEvent.contentOffset.x / pageWidth;
    const target = programmaticTarget.current;
    if (target) {
      if (Math.abs(position - TABS.indexOf(target)) < 0.01) programmaticTarget.current = null;
      return;
    }
    // Mount whatever is sliding into view so the swipe reveals real content.
    const lo = Math.max(0, Math.floor(position));
    const hi = Math.min(TABS.length - 1, Math.ceil(position));
    mount([TABS[lo], TABS[hi]]);
    const nearest = Math.round(position);
    if (Math.abs(position - nearest) < 0.01) {
      const key = TABS[Math.min(TABS.length - 1, Math.max(0, nearest))];
      if (key !== tabRef.current) commitTab(key, { scroll: false });
    }
  };

  const header = useQuery({
    queryKey: orgKeys.detail(orgId),
    queryFn: () => api.get<OrgHeaderResponse>(`/orgs/${orgId}`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  // Not on the team: show the org's public page instead (LOOP-319). Replace,
  // not push, so Back doesn't return to a screen that would only redirect
  // again; in an effect because navigating during render mutates the router
  // mid-commit.
  const notAMember =
    header.error instanceof ApiError &&
    header.error.status === 403 &&
    (header.error.body as Record<string, unknown> | null)?.error === 'NOT_A_MEMBER';
  useEffect(() => {
    if (notAMember) router.replace(`/org/${orgId}/profile`);
  }, [notAMember, orgId, router]);

  if (!token) return <BackOnlyScreen message="Sign in to manage your organization." />;

  if (header.isError) {
    if (notAMember) return null;
    const body =
      header.error instanceof ApiError
        ? (header.error.body as Record<string, unknown> | null)
        : null;
    // Landing here used to be a dead end with nothing to press but the
    // hardware back gesture; the back arrow is the point of this screen.
    return (
      <BackOnlyScreen message={(body?.message as string) ?? 'Could not load this organization.'} />
    );
  }

  const org = header.data?.org;
  const stats = header.data?.stats;
  const isAdmin = header.data?.role === 'admin';

  const navigate = (destination: OverviewDestination) => {
    if (destination.tab === 'people' && destination.segment) {
      setPeopleSegment(destination.segment);
      router.setParams({ segment: destination.segment });
      // The Overview row counts requests from /overview; the Requests list is
      // its own cache entry. If the Requests segment is already showing,
      // nothing remounts it, so refetch here or the row's "1 join request"
      // lands on a stale "No pending requests" (OrgJoinRequestsSection note 5).
      if (destination.segment === 'requests') {
        queryClient.invalidateQueries({ queryKey: orgKeys.joinRequestsAll(orgId) });
      }
    }
    // "Insights ready" opens Insights on that event (LOOP-381).
    if (destination.tab === 'insights' && destination.eventId) {
      setInsightsFilter(destination.eventId);
    }
    selectTab(destination.tab);
  };

  const renderPanel = (key: Tab) => {
    switch (key) {
      case 'overview':
        return (
          <View className="gap-[24px]">
            <OrgOverviewTab orgId={orgId} token={token} onNavigate={navigate} />

            {/* --- Organization profile (see the file header) --- */}
            <View className="gap-[12px]">
              <Text className="font-roboto-semibold text-[16px] text-lhlInk">
                Organization profile
              </Text>
              <View className="flex-row items-center">
                <View>
                  <OrgAvatar name={org?.name} uri={org?.profile_picture} size={60} />
                  {/* Admin-only, the same modal as the description's pill;
                      PATCH /orgs/:orgId re-checks the role either way. */}
                  {isAdmin ? (
                    // The 22pt badge drawn where it was, inside a 44 box pinned to
                    // the avatar's corner (app/lib/sizing.ts); inside the 60pt
                    // avatar so Android gets the whole target.
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Edit organization picture and description"
                      onPress={() => setEditingProfile(true)}
                      className="absolute bottom-0 right-0 h-tap w-tap items-end justify-end"
                    >
                      <View className="h-[22px] w-[22px] items-center justify-center rounded-full border-2 border-lhlBackgroundColor bg-lhlBurntOrange">
                        <PencilIcon width={11} height={11} color="#FFFFFF" />
                      </View>
                    </Pressable>
                  ) : null}
                </View>
                <View className="ml-[12px] flex-1">
                  <Text numberOfLines={1} className="font-roboto-semibold text-[17px] text-lhlInk">
                    {org?.name}
                  </Text>
                  <Text className="font-roboto mt-[4px] text-[11px] text-lhlSecondaryTextGrey">
                    {org?.follower_count ?? 0} followers · {org?.following_count ?? 0} following
                  </Text>
                </View>
              </View>

              {/* Description (LOOP-261). Admin-only edit, matching PATCH
                  /orgs/:orgId. The empty state is a prompt, because a
                  missing description is the state most orgs are in. */}
              <View>
                {org?.bio ? (
                  <Text className="font-roboto text-[13px] leading-[18px] text-lhlInk">
                    {org.bio}
                  </Text>
                ) : (
                  <Text className="font-roboto text-[13px] italic text-lhlSecondaryTextGrey">
                    No description yet.
                  </Text>
                )}
                {isAdmin ? (
                  <Pressable
                    onPress={() => setEditingProfile(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Edit organization profile"
                    hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
                    className="mt-[8px] min-h-control-sm justify-center self-start rounded-full border border-lhlMutedBorder bg-lhlSurface px-[14px]"
                  >
                    <Text className="font-roboto-medium text-control text-lhlInk">
                      {org?.bio ? 'Edit Profile' : 'Add a description'}
                    </Text>
                  </Pressable>
                ) : null}
                {/* Socials and public contact email (LOOP-337). Admin-only. */}
                {isAdmin ? <OrgLinksEditor orgId={orgId} token={token} /> : null}
              </View>

              <View className="flex-row gap-[8px]">
                <StatTile
                  label="Views"
                  value={stats?.views ?? 0}
                  icon={<EyeIcon width={16} height={16} color={colors.inkSecondary} />}
                />
                <StatTile
                  label="Going"
                  value={stats?.going ?? 0}
                  icon={<PeopleIcon size={16} color={colors.inkSecondary} />}
                />
                <StatTile
                  label="Saved"
                  value={stats?.saved ?? 0}
                  icon={<BookmarkIcon width={11} height={15} color={colors.inkSecondary} />}
                />
              </View>
            </View>
          </View>
        );
      case 'events':
        return (
          <OrgEventsTab
            orgId={orgId}
            token={token}
            segment={eventSegment}
            onSegmentChange={(next) => {
              setEventSegment(next);
              router.setParams({ segment: next });
            }}
            onOpenInsights={(eventId) => {
              setInsightsFilter(eventId);
              selectTab('insights');
            }}
          />
        );
      case 'people':
        return (
          <OrgConsolePeopleTab
            orgId={orgId}
            orgName={org?.name ?? ''}
            token={token}
            segment={peopleSegment}
            onSegmentChange={(next) => {
              setPeopleSegment(next);
              router.setParams({ segment: next });
            }}
            onLeft={() => router.back()}
          />
        );
      case 'insights':
        return (
          <OrgInsightsTab
            orgId={orgId}
            token={token}
            eventFilter={insightsFilter}
            onEventFilterChange={setInsightsFilter}
          />
        );
      // Points & Status (10463:42475, LOOP-379); Files (10463:42321, LOOP-371).
      case 'points':
        return <OrgPointsTab orgId={orgId} token={token} />;
      case 'files':
        return <OrgFilesTab orgId={orgId} token={token} />;
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      {/* --- Header (Figma "Header" 10463:35449) ---
          The frame's 70pt top spacer is the status bar plus 8pt on a 402x874
          device; the safe-area edge supplies the status bar, so 8pt here. */}
      <View className="gap-[12px] px-[20px] pt-[8px]">
        <View className="flex-row items-center justify-between">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={{ left: 12, right: 12 }}
            onPress={() => router.back()}
            className="min-h-tap flex-1 flex-row items-center gap-[14px]"
          >
            {/* maki:arrow, drawn pointing right in the file and flipped in
                the frame (rotate-180). */}
            <View style={{ transform: [{ rotate: '180deg' }] }}>
              <ArrowBackIcon width={15} height={15} color={colors.ink} />
            </View>
            <View className="flex-1 flex-row items-center gap-[6px]">
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                className="font-roboto-semibold shrink text-[19px] leading-[28.5px] tracking-[-0.209px] text-lhlInk"
              >
                Manage {org?.name ?? ''}
              </Text>
              {org?.verified ? (
                <VerifiedIcon
                  width={14}
                  height={14}
                  color={colors.info}
                  accessibilityLabel="Verified"
                />
              ) : null}
            </View>
          </Pressable>

          {/* Shown to editors too: the notifications screen renders read-only
              for them rather than 403ing. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Organization notification settings"
            // 44 drawn (icon-button size, app/lib/sizing.ts), not the frame's
            // 38 + 6 of slop: same target, and it now matches the other discs.
            onPress={() => router.push(`/org/${orgId}/notifications`)}
            className="ml-[12px] h-tap w-tap items-center justify-center rounded-full border border-lhlBorderSoft bg-lhlSurface"
          >
            <MegaphoneLineIcon width={23} height={23} color={colors.ink} />
          </Pressable>
        </View>

        {/* --- Section tabs (10463:35460) ---
            ConsoleTabRow: 44pt tabs with 15pt labels, scrolling when six
            don't fit (see its comment in ConsoleUi). bleed=20 matches this
            header's px-[20px], so a clipped tab is cut at the screen edge. */}
        <ConsoleTabRow
          tabs={TABS.map((key) => ({ key, label: TAB_LABELS[key] }))}
          value={tab}
          onChange={selectTab}
          bleed={20}
        />
      </View>

      {header.isLoading ? (
        <View className="flex-1 items-center justify-center bg-lhlBackgroundColor">
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : (
        // The key keeps React from reusing the spinner's View here. On web, onLayout
        // added to a View that is already mounted never fires, so pageWidth stayed 0
        // and the whole console was blank.
        <View key="pager" className="flex-1" onLayout={onPagerLayout}>
          {pageWidth > 0 ? (
            <ScrollView
              ref={pagerRef}
              horizontal
              pagingEnabled
              directionalLockEnabled
              showsHorizontalScrollIndicator={false}
              scrollEventThrottle={16}
              onScroll={onPagerScroll}
              contentOffset={pagerOffset}
              keyboardShouldPersistTaps="handled"
            >
              {TABS.map((key) => (
                <View key={key} style={{ width: pageWidth }}>
                  {mounted.has(key) ? (
                    <ScrollView
                      className="flex-1 bg-lhlBackgroundColor"
                      // Clear of the floating tab bar: this screen is pushed
                      // inside a tab now.
                      contentContainerStyle={{
                        paddingHorizontal: 20,
                        paddingTop: 24,
                        paddingBottom: 24 + tabBarOverlap,
                      }}
                      keyboardShouldPersistTaps="handled"
                    >
                      {renderPanel(key)}
                    </ScrollView>
                  ) : null}
                </View>
              ))}
            </ScrollView>
          ) : null}
          {Platform.OS === 'ios' ? (
            <View className="absolute bottom-0 left-0 top-0" style={{ width: BACK_SWIPE_EDGE }} />
          ) : null}
        </View>
      )}

      <EditOrgProfileModal
        visible={editingProfile}
        orgId={orgId}
        token={token}
        bio={org?.bio ?? null}
        onClose={() => setEditingProfile(false)}
      />
    </SafeAreaView>
  );
}
