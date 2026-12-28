// Public user profile -- somebody else's (LOOP-180, redesigned in LOOP-312).
//
// Figma: "Profile - Public User View" V4. The same shell as your own profile
// (app/(tabs)/(profile)/profile.tsx) so the two read as one screen in two states:
//   cover band with Back, avatar across its bottom edge
//   name, year · majors, Events / Followers / Following counts
//   Follow + linked-social squares + Block
//   bio, read-only
//   interest chips, no "+"
//   Upcoming / Past tab row over a read-only grid
//
// SCOPE -- what makes this the read-only variant, and why each piece differs:
//
//   * Edit Profile becomes Follow, and Block gets its own pill at the end of
//     the row. components/profile/FollowControl explains why Block left the
//     "..." menu and how it stays two deliberate taps away.
//   * No settings gear. The frame draws one, but LOOP-312 says outright that
//     the public view has none: there is nothing of yours to configure here.
//   * Going / Saved / Posted becomes Upcoming / Past. The first two of those
//     tabs are private -- showing a visitor what you saved turns a bookmark
//     into a public statement -- so a visitor gets the one collection that was
//     already public, split by time. See shared/profileEventFilters.ts.
//   * Followers / Following open the same list sheet as your own profile
//     (LOOP-307). Any signed-in user may see anyone's lists, the Instagram
//     rule for a public account; the server drops blocked people from them.
//   * The bio's "+ Add a bio" prompt and the interests "+" are gone, not
//     disabled. An affordance that appears and then refuses is worse than no
//     affordance.
//   * The event cards carry no bookmark button, and there is no search field,
//     no category chips and no date sort: the frame shows none of them on a
//     public profile, and the endpoint behind this screen doesn't implement
//     them.
//
// This screen lives at /user/[id] rather than /profile/[id] because
// app/profile/ already holds `edit` and `past`. Expo Router matches a literal
// segment before a dynamic one so /profile/edit would still work, but a
// directory where two of three routes are the owner's own and one is a
// stranger's is a trap for the next person adding a screen there.
//
// A BLOCK IN EITHER DIRECTION 404s BOTH QUERIES (the server decides this, not
// this file). The screen therefore treats 404 as "unavailable" and says
// nothing about why: distinguishing "blocked" from "deleted" in the copy would
// hand the blocked party the exact confirmation the block exists to withhold.
//
// The one exception is the BLOCKER. When you are the one who placed the block,
// the server's 404 also carries `blocked_by_you` and a name/avatar stub, and
// this screen shows "You blocked …" with an Unblock button instead of the
// dead end. Without it a block could never be undone from where it was made:
// Block lives only on this screen, and this screen 404s once you've used it.
// The blocked party never receives the flag, so their view is unchanged. See
// GET /users/:userId/profile in server/src/routes/users.worker.ts.

import type { ApiEvent } from '@/app/components/EventCard';
import OpenLinkModal, { useOpenLinkGuard } from '@/app/components/modals/OpenLinkModal';
import { AvatarDisplay, hasAvatar } from '@/app/components/profile/AvatarDisplay';
import { BlockButton, FollowButton } from '@/app/components/profile/FollowControl';
import FollowListSheet from '@/app/components/profile/FollowListSheet';
import InterestChips from '@/app/components/profile/InterestChips';
import OutlinedButton from '@/app/components/profile/OutlinedButton';
import ProfileBio from '@/app/components/profile/ProfileBio';
import ProfileCounts from '@/app/components/profile/ProfileCounts';
import ProfileCover, {
  CoverIconButton,
  PROFILE_AVATAR_SIZE,
} from '@/app/components/profile/ProfileCover';
import ProfileEmptyState from '@/app/components/profile/ProfileEmptyState';
import ProfileEventCard from '@/app/components/profile/ProfileEventCard';
import ProfileTabRow from '@/app/components/profile/ProfileTabRow';
import PublicProfileTopBar from '@/app/components/profile/PublicProfileTopBar';
import UnblockConfirmModal from '@/app/components/profile/UnblockConfirmModal';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { useAnnounceAlert } from '@/app/lib/a11y';
import { ApiError, api } from '@/app/lib/api';
import {
  blockedDisplayName,
  blockedStubFromError,
  invalidateAfterBlockChange,
  unblockUser,
} from '@/app/lib/blocks';
import type { FollowListKind } from '@/app/lib/followList';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { useGoToTab } from '@/app/lib/openInTabs';
import { user as userKeys } from '@/app/lib/queryKeys';
import { getSocialPlatformUI, type LinkedSocial } from '@/app/lib/socialPlatforms';
import { hitSlopFor } from '@/app/lib/tapTarget';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import FlagIcon from '@/assets/images/flag.svg';
import type { AvatarConfig } from '@/shared/avatar';
import {
  PUBLIC_PROFILE_TABS,
  PUBLIC_PROFILE_TAB_LABELS,
  type PublicProfileTab,
} from '@/shared/profileEventFilters';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as haptics from '@/app/lib/haptics';

/** The avatar on the "You blocked …" state: a stub, so smaller than the cover's. */
const BLOCKED_AVATAR = 72;

interface PublicProfileResponse {
  user: {
    id: number;
    first_name: string;
    last_name: string;
    avatar: number | null;
    avatar_config: AvatarConfig | null;
    profile_photo_url: string | null;
    cover_photo_url?: string | null;
    bio: string | null;
    year_classification: string | null;
    unique_classification: string[];
    majors: string[];
    tags: string[];
    socials: LinkedSocial[];
    follower_count: number;
    following_count: number;
  };
  is_following: boolean;
  is_self: boolean;
  blocked: boolean;
}

interface PublicEventsResponse {
  tab: PublicProfileTab;
  events: (ApiEvent & { org_verified?: boolean })[];
  counts: Record<PublicProfileTab, number>;
}

export default function PublicUserProfileScreen() {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const goToTab = useGoToTab();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const userId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const openLink = useOpenLinkGuard();

  const [tab, setTab] = useState<PublicProfileTab>('upcoming');
  const [actionError, setActionError] = useState<string | null>(null);
  // Follow / Block / Unblock failures appear while VoiceOver focus is still on
  // the button pressed, and iOS ignores role="alert" on a newly mounted view,
  // so without this a failed Unblock is silent (see app/lib/a11y.ts).
  useAnnounceAlert(actionError);
  const [followSheet, setFollowSheet] = useState<FollowListKind | null>(null);

  const enabled = !!token && Number.isFinite(userId);

  const profileQuery = useQuery({
    queryKey: userKeys.publicProfile(userId),
    queryFn: () => api.get<PublicProfileResponse>(`/users/${userId}/profile`, { token }),
    enabled,
    // A 404 here is a real answer — blocked, or gone — not a blip, so don't
    // spend a retry and a second round trip confirming it.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });

  const profile = profileQuery.data?.user;
  const isSelf = profileQuery.data?.is_self ?? false;

  const eventsQuery = useQuery({
    queryKey: userKeys.publicEvents(userId, tab),
    queryFn: () =>
      api.get<PublicEventsResponse>(`/users/${userId}/profile/events?tab=${tab}`, { token }),
    // Gated on the profile having loaded: if the profile 404s, the grid is
    // going to 404 too, and firing it anyway just doubles the failed requests.
    enabled: enabled && !!profile && !isSelf,
  });

  // Last counts seen, so switching Upcoming <-> Past doesn't blank the tab
  // numbers and the Events count while the other tab loads. Same reasoning as
  // the owner's profile.
  // Adjusted during render rather than in an effect: React's documented
  // pattern for state that follows a prop, and it avoids a second render with
  // the stale value.
  const latestCounts = eventsQuery.data?.counts;
  const [counts, setCounts] = useState<Record<PublicProfileTab, number> | undefined>(latestCounts);
  if (latestCounts && latestCounts !== counts) setCounts(latestCounts);

  const follow = useMutation({
    mutationFn: (next: boolean) =>
      next
        ? api.post<{ following: boolean }>(`/users/${userId}/follow`, { token })
        : api.delete<{ following: boolean }>(`/users/${userId}/follow`, { token }),
    onSuccess: () => {
      setActionError(null);
      // Refetch rather than patching the cache: following changes the follower
      // COUNT as well as the button, and the count is the server's to compute
      // (it excludes blocked relationships).
      queryClient.invalidateQueries({ queryKey: userKeys.publicProfile(userId) });
    },
    onError: (err) => {
      // 409 BLOCKED is the one failure with a user-actionable cause, and the
      // server sends copy for it. Everything else gets a generic line.
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      setActionError((body?.message as string) ?? 'Could not update follow. Try again.');
    },
  });

  const block = useMutation({
    mutationFn: () => api.post<{ blocked: boolean }>(`/users/${userId}/block`, { token }),
    onSuccess: () => {
      // The profile behind this screen is now a 404 for both parties, so
      // there is nothing to return to. Drop the cached copies first —
      // otherwise going Back lands on a stale render of a profile the API
      // will no longer serve — then leave.
      queryClient.removeQueries({ queryKey: userKeys.publicProfile(userId) });
      queryClient.removeQueries({ queryKey: userKeys.publicEventsAll(userId) });
      // A block also removes their events from the feed, Saved and every list,
      // drops follows both ways, and adds a row to Settings > Blocked accounts
      // -- all of which are now stale. Was two inline keys (feed, events),
      // which missed Saved, your own profile's collections and counts, and the
      // follow lists.
      invalidateAfterBlockChange(queryClient);
      router.back();
    },
    onError: () => setActionError('Could not block this person. Try again.'),
  });

  // The "You blocked …" state's Unblock (see the header). Confirmed first via
  // UnblockConfirmModal, the same dialog Settings > Blocked accounts uses.
  const [confirmUnblock, setConfirmUnblock] = useState(false);
  const unblock = useMutation({
    mutationFn: () => unblockUser(userId, token),
    onSuccess: () => {
      setActionError(null);
      haptics.success();
      // Refetch rather than remove: the profile is servable again, and the
      // refetch is what swaps this screen from the blocked state back to the
      // full profile in place, with no navigation.
      queryClient.invalidateQueries({ queryKey: userKeys.publicProfile(userId) });
      queryClient.invalidateQueries({ queryKey: userKeys.publicEventsAll(userId) });
      invalidateAfterBlockChange(queryClient);
    },
    onError: () => setActionError('Could not unblock this person. Try again.'),
  });

  // Your own id resolves to your own profile, which has the editing
  // affordances this screen deliberately lacks — rendering a Follow button
  // pointed at yourself is the alternative. This screen is dropped rather
  // than kept under the profile, so Back doesn't bounce between the two.
  //
  // That used to be a replace on the root stack. Inside a tab's stack a
  // replace would leave a second Profile in THIS tab (or, from another tab,
  // a blank page here that renders null). So: pop this screen, then go to the
  // Profile tab's existing root (useGoToTab). Both are queued, and the second
  // only switches tabs / pops Profile's stack, so the order is safe.
  //
  // In an effect rather than inline in the render body: navigating during
  // render mutates the router while React is still committing this tree, and
  // the redirect would fire again on every re-render until it landed.
  useEffect(() => {
    if (!isSelf) return;
    if (router.canGoBack()) router.back();
    goToTab('profile');
  }, [isSelf, router, goToTab]);

  if (isSelf) return null;

  if (!token) {
    return (
      <SafeAreaView className="flex-1 items-center justify-center bg-lhlBackgroundColor">
        <Text className="font-['Roboto-Flex'] text-[14px] text-lhlSecondaryTextGrey">
          Sign in to view profiles.
        </Text>
      </SafeAreaView>
    );
  }

  // Only ever non-null for the person who placed the block; see the header.
  const blockedStub = profileQuery.isError ? blockedStubFromError(profileQuery.error) : null;

  if (blockedStub) {
    const blockedName = blockedDisplayName(blockedStub);
    const firstName = blockedStub.first_name.trim() || blockedName;
    // A refetch after a successful unblock is the moment this state hands
    // back to the full profile; keep the button busy across it so it can't be
    // pressed twice while the profile loads.
    const unblocking = unblock.isPending || (unblock.isSuccess && profileQuery.isFetching);
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        <PublicProfileTopBar />
        <View className="flex-1 items-center justify-center px-[30px]">
          <View
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            className="items-center justify-center overflow-hidden rounded-full bg-lhlPlaceholderGrey"
            style={{ width: BLOCKED_AVATAR, height: BLOCKED_AVATAR }}
          >
            {hasAvatar(blockedStub) ? (
              <AvatarDisplay user={blockedStub} size={BLOCKED_AVATAR} />
            ) : (
              <Text className="font-roboto-bold text-[24px] text-lhlSecondaryTextGrey">
                {(blockedStub.first_name[0] ?? '?').toUpperCase()}
              </Text>
            )}
          </View>
          <Text
            accessibilityRole="header"
            className="font-roboto-semibold mt-[14px] text-center text-[16px] text-lhlInk"
          >
            You blocked {blockedName}
          </Text>
          <Text className="font-roboto mt-[6px] text-center text-[12px] text-lhlSecondaryTextGrey">
            You can’t see each other’s profiles or events. Unblock {firstName} to see their profile
            again.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Unblock ${blockedName}`}
            accessibilityState={{ disabled: unblocking, busy: unblocking }}
            disabled={unblocking}
            onPress={() => {
              haptics.tap();
              setActionError(null);
              setConfirmUnblock(true);
            }}
            hitSlop={hitSlopFor(36)}
            className={`mt-[18px] h-[36px] min-w-[120px] items-center justify-center rounded-[8px] border border-lhlMutedBorder bg-lhlSurface px-[22px] ${
              unblocking ? 'opacity-60' : ''
            }`}
          >
            {unblocking ? (
              <ActivityIndicator color={colors.brand} />
            ) : (
              <Text className="font-roboto-medium text-[14px] text-lhlInk">Unblock</Text>
            )}
          </Pressable>
          {actionError ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              className="font-roboto mt-[10px] text-center text-[12px] text-lhlDestructiveRed"
            >
              {actionError}
            </Text>
          ) : null}
        </View>
        <UnblockConfirmModal
          visible={confirmUnblock}
          displayName={blockedName}
          onDismiss={() => setConfirmUnblock(false)}
          onConfirm={() => {
            setConfirmUnblock(false);
            unblock.mutate();
          }}
        />
      </SafeAreaView>
    );
  }

  if (profileQuery.isError) {
    const status = profileQuery.error instanceof ApiError ? profileQuery.error.status : null;
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        <PublicProfileTopBar />
        <View className="flex-1 items-center justify-center px-[30px]">
          <Text className="font-['Roboto-Flex'] text-center text-[15px] font-semibold text-lhlInk">
            {status === 404 ? 'This profile isn’t available' : 'Couldn’t load this profile'}
          </Text>
          <Text className="font-['Roboto-Flex'] mt-[6px] text-center text-[12px] text-lhlSecondaryTextGrey">
            {status === 404
              ? // Says nothing about blocking. See the header.
                'It may have been removed, or it isn’t visible to you.'
              : `Something went wrong${status ? ` (HTTP ${status})` : ''}.`}
          </Text>
          {status !== 404 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => profileQuery.refetch()}
              // Standalone button height and label floor (app/lib/sizing.ts).
              className="mt-[18px] min-h-control justify-center rounded-full bg-lhlBurntOrange px-[22px]"
            >
              <Text className="font-['Roboto-Flex'] text-control font-semibold text-white">
                Try again
              </Text>
            </Pressable>
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  const fullName = profile ? `${profile.first_name} ${profile.last_name}`.trim() : '';
  const academicLine = profile
    ? [profile.year_classification, ...(profile.majors ?? [])].filter(Boolean).join(' · ')
    : '';
  const events = eventsQuery.data?.events ?? [];
  const pending = follow.isPending || block.isPending;

  if (profileQuery.isLoading) {
    // The plain top bar while loading, so Back works before there is a cover
    // to put it on.
    return (
      <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
        <PublicProfileTopBar />
        <View className="flex-1 items-center justify-center bg-lhlBackgroundColor">
          <ActivityIndicator color={colors.brand} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    // No top SafeAreaView edge: the cover runs under the status bar and
    // ProfileCover does its own inset maths.
    <View className="flex-1 bg-lhlBackgroundColor">
      <ScrollView
        className="flex-1 bg-lhlBackgroundColor"
        // The frame adds 32 under the content stack on public and org views.
        // Clear of the floating tab bar: this screen is pushed inside a tab now.
        contentContainerStyle={{ paddingBottom: 64 + tabBarOverlap }}
      >
        <ProfileCover
          photoUrl={profile?.cover_photo_url}
          avatar={profile ? <AvatarDisplay user={profile} size={PROFILE_AVATAR_SIZE} /> : null}
          preview={profile ? { kind: 'user', user: profile } : null}
          left={
            <CoverIconButton accessibilityLabel="Back" onPress={() => router.back()}>
              <ArrowLeftIcon width={18} height={18} color={colors.ink} />
            </CoverIconButton>
          }
          // Up here rather than beside Block: with three socials linked that
          // row is already full on a small phone.
          right={
            profile ? (
              <CoverIconButton
                accessibilityLabel={`Report ${profile.first_name}`}
                onPress={() => router.push(`/report/user/${profile.id}`)}
              >
                <FlagIcon width={12} height={14} />
              </CoverIconButton>
            ) : null
          }
        />

        {/* --- Identity block (297 tall in the frame; width 289) --- */}
        <View className="w-[289px] max-w-full items-center self-center">
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            className="font-roboto-bold mt-[8px] text-[20px] leading-[23px] text-lhlInk"
          >
            {fullName || 'Profile'}
          </Text>

          {academicLine ? (
            <Text
              numberOfLines={1}
              className="font-roboto-medium mt-[8px] text-[12px] leading-[14px] text-lhlSecondaryTextGrey"
            >
              {academicLine}
            </Text>
          ) : null}

          <ProfileCounts
            events={counts ? counts.upcoming + counts.past : undefined}
            followers={profile?.follower_count ?? 0}
            following={profile?.following_count ?? 0}
            onPressFollowers={() => setFollowSheet('followers')}
            onPressFollowing={() => setFollowSheet('following')}
          />

          {/* Follow, then the linked-social squares, then Block -- the row the
              owner's profile puts Edit Profile in. */}
          <View className="mt-[10px] flex-row items-center gap-[8px]">
            <FollowButton
              isFollowing={profileQuery.data?.is_following ?? false}
              pending={pending}
              displayName={profile?.first_name}
              onToggleFollow={() => {
                setActionError(null);
                haptics.tap();
                follow.mutate(!(profileQuery.data?.is_following ?? false));
              }}
            />

            {profile?.socials?.map((social) => {
              const meta = getSocialPlatformUI(social.platform);
              if (!meta) return null;
              const Icon = meta.icon;
              return (
                <OutlinedButton
                  key={social.platform}
                  accessibilityRole="link"
                  accessibilityLabel={`Open ${meta.label}`}
                  // Same Open Link warning the owner's profile uses
                  // (LOOP-182) -- more relevant here, since these are a
                  // stranger's links.
                  onPress={() => openLink.request(social.url)}
                  borderRadius={8}
                >
                  <Icon size={20} color={colors.ink} />
                </OutlinedButton>
              );
            })}

            <BlockButton
              pending={pending}
              displayName={profile?.first_name}
              onBlock={() => block.mutate()}
            />
          </View>

          {actionError ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              className="font-roboto mt-[8px] text-center text-[12px] text-lhlDestructiveRed"
            >
              {actionError}
            </Text>
          ) : null}

          {/* editable defaults false: no "+ Add a bio" prompt, and the block
              collapses entirely when they haven't written one. */}
          <ProfileBio bio={profile?.bio} />
        </View>

        {/* --- Interests, read-only --- */}
        {(profile?.tags ?? []).length > 0 ? (
          <View className="mt-[24px] px-[20px]">
            <InterestChips tags={profile?.tags ?? []} />
          </View>
        ) : null}

        {/* --- Upcoming / Past --- */}
        <View className="mt-[24px] px-[20px]">
          <ProfileTabRow<PublicProfileTab>
            tabs={PUBLIC_PROFILE_TABS.map((key) => ({
              key,
              label: PUBLIC_PROFILE_TAB_LABELS[key],
              count: counts?.[key],
            }))}
            value={tab}
            onChange={setTab}
          />

          {eventsQuery.isLoading ? (
            <ActivityIndicator className="mt-[24px]" color={colors.brand} />
          ) : (
            <View className="mt-[12px] flex-row flex-wrap justify-between">
              {events.length === 0 ? (
                <ProfileEmptyState
                  title={tab === 'upcoming' ? 'No upcoming events' : 'No past events'}
                  body={
                    tab === 'upcoming'
                      ? `${profile?.first_name ?? 'This person'} hasn’t posted anything coming up.`
                      : undefined
                  }
                />
              ) : (
                // No onToggleSave: the grid is read-only, so the card draws
                // no bookmark overlay.
                events.map((event) => <ProfileEventCard key={event.id} event={event} />)
              )}
            </View>
          )}
        </View>
      </ScrollView>

      {profile ? (
        <FollowListSheet
          visible={followSheet !== null}
          onClose={() => setFollowSheet(null)}
          subject={{ type: 'user', id: profile.id }}
          initialKind={followSheet ?? 'followers'}
          followerCount={profile.follower_count}
          followingCount={profile.following_count}
          token={token}
        />
      ) : null}

      <OpenLinkModal {...openLink.modalProps} />
    </View>
  );
}
