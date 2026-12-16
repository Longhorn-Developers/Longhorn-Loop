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
// DEEP LINKS. `?tab=` seeds the opening tab and does not pin it. The old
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
// Permissions are mirrored from the server, never invented here: each tab's
// endpoint returns its own role / can_manage, and the server re-checks every
// mutation, so hiding a button is presentation only.

import EditOrgProfileModal from '@/app/components/org/EditOrgProfileModal';
import OrgEventsTab from '@/app/components/org/OrgEventsTab';
import { isOrgEventTab, type OrgEventTab } from '@/shared/eventStatus';
import OrgLinksEditor from '@/app/components/org/OrgLinksEditor';
import OrgConsolePeopleTab, {
  isPeopleSegment,
  type PeopleSegment,
} from '@/app/components/org/console/OrgConsolePeopleTab';
import OrgFilesTab from '@/app/components/org/console/OrgFilesTab';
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
import { useThemeColors } from '@/app/lib/themeColors';
import { PeopleIcon } from '@/assets/icons/LhlOrgIcons';
import ArrowBackIcon from '@/assets/images/arrow-back.svg';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import BookmarkIcon from '@/assets/images/bookmark.svg';
import EyeIcon from '@/assets/images/eye.svg';
import MegaphoneLineIcon from '@/assets/images/megaphone-line.svg';
import PencilIcon from '@/assets/images/pencil.svg';
import VerifiedIcon from '@/assets/images/verified.svg';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, View } from 'react-native';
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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
        >
          <ArrowLeftIcon width={22} height={22} color={colors.ink} />
        </Pressable>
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
    }
    // "Insights ready" opens Insights on that event (LOOP-381).
    if (destination.tab === 'insights' && destination.eventId) {
      setInsightsFilter(destination.eventId);
    }
    setTab(destination.tab);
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
            hitSlop={12}
            onPress={() => router.back()}
            className="flex-1 flex-row items-center gap-[14px]"
          >
            {/* maki:arrow, drawn pointing right in the file and flipped in
                the frame (rotate-180). */}
            <View style={{ transform: [{ rotate: '180deg' }] }}>
              <ArrowBackIcon width={15} height={15} color={colors.ink} />
            </View>
            <View className="flex-1 flex-row items-center gap-[6px]">
              <Text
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
            hitSlop={6}
            onPress={() => router.push(`/org/${orgId}/notifications`)}
            className="ml-[12px] h-[38px] w-[38px] items-center justify-center rounded-full border border-lhlBorderSoft bg-lhlSurface"
          >
            <MegaphoneLineIcon width={23} height={23} color={colors.ink} />
          </Pressable>
        </View>

        {/* --- Section tabs (10463:35460): 14pt labels, 8pt over a 2pt
            underline, the row over a 1pt beige rule. --- */}
        <View>
          <View accessibilityRole="tablist" className="flex-row justify-between gap-[12px]">
            {TABS.map((key) => {
              const active = tab === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => setTab(key)}
                  hitSlop={{ top: 8, bottom: 4 }}
                  className="gap-[8px]"
                >
                  <Text
                    className={`font-roboto text-[14px] ${
                      active ? 'text-lhlAccent' : 'text-lhlSecondaryTextGrey'
                    }`}
                  >
                    {TAB_LABELS[key]}
                  </Text>
                  <View className={`h-[2px] ${active ? 'bg-lhlBurntOrange' : 'bg-transparent'}`} />
                </Pressable>
              );
            })}
          </View>
          <View className="h-px bg-lhlBorderSoft" />
        </View>
      </View>

      {header.isLoading ? (
        <View className="flex-1 items-center justify-center bg-lhlBackgroundColor">
          <ActivityIndicator color={colors.brand} />
        </View>
      ) : (
        <ScrollView
          className="flex-1 bg-lhlBackgroundColor"
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: 24,
            paddingBottom: 24 + tabBarOverlap,
          }}
          keyboardShouldPersistTaps="handled"
        >
          {tab === 'overview' ? (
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
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Edit organization picture and description"
                        hitSlop={8}
                        onPress={() => setEditingProfile(true)}
                        className="absolute bottom-0 right-0 h-[22px] w-[22px] items-center justify-center rounded-full border-2 border-lhlBackgroundColor bg-lhlBurntOrange"
                      >
                        <PencilIcon width={11} height={11} color="#FFFFFF" />
                      </Pressable>
                    ) : null}
                  </View>
                  <View className="ml-[12px] flex-1">
                    <Text
                      numberOfLines={1}
                      className="font-roboto-semibold text-[17px] text-lhlInk"
                    >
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
                      hitSlop={8}
                      className="mt-[8px] self-start rounded-full border border-lhlMutedBorder bg-lhlSurface px-[14px] py-[6px]"
                    >
                      <Text className="font-roboto-medium text-[12px] text-lhlInk">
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
          ) : null}

          {tab === 'events' ? (
            <OrgEventsTab
              orgId={orgId}
              token={token}
              segment={eventSegment}
              onSegmentChange={setEventSegment}
              onOpenInsights={(eventId) => {
                setInsightsFilter(eventId);
                setTab('insights');
              }}
            />
          ) : null}

          {tab === 'people' ? (
            <OrgConsolePeopleTab
              orgId={orgId}
              orgName={org?.name ?? ''}
              token={token}
              segment={peopleSegment}
              onSegmentChange={setPeopleSegment}
              onLeft={() => router.back()}
            />
          ) : null}

          {tab === 'insights' ? (
            <OrgInsightsTab
              orgId={orgId}
              token={token}
              eventFilter={insightsFilter}
              onEventFilterChange={setInsightsFilter}
            />
          ) : null}

          {/* Points & Status (10463:42475, LOOP-379); Files (10463:42321, LOOP-371). */}
          {tab === 'points' ? <OrgPointsTab orgId={orgId} token={token} /> : null}
          {tab === 'files' ? <OrgFilesTab orgId={orgId} token={token} /> : null}
        </ScrollView>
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
