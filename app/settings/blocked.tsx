// Settings > Blocked accounts.
//
// The people you've blocked, each with an Unblock button. Until this screen a
// block was permanent in practice: the server has always had
// DELETE /users/:id/block, but nothing in the client called it, and the
// blocked person's profile -- the only place a Block button lives -- 404s once
// they're blocked, so there was nowhere to press Unblock. App Store Guideline
// 1.2 expects blocking to be something a user can manage, not a one-way door.
//
// Only the people YOU blocked are listed. Who blocked you is never shown
// anywhere (GET /users/me/blocks is one-directional on the server, see
// users.worker.ts), and you couldn't lift those blocks anyway.
//
// Rows are not tappable through to the profile. The profile would be the
// "You blocked …" state with the same Unblock button this row already has, and
// the profile lives inside a tab's stack while Settings is on the root stack,
// so the push would land the user in a different navigator just to see less.

import Spinner from '@/app/components/Spinner';
import { Skeleton } from '@/app/components/Skeleton';
import { AvatarDisplay, hasAvatar } from '@/app/components/profile/AvatarDisplay';
import UnblockConfirmModal from '@/app/components/profile/UnblockConfirmModal';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { announce, useAnnounceAlert } from '@/app/lib/a11y';
import { ApiError } from '@/app/lib/api';
import {
  blockedDisplayName,
  fetchBlockedAccounts,
  invalidateAfterBlockChange,
  unblockUser,
  type BlockedAccount,
  type BlockedAccountsResponse,
} from '@/app/lib/blocks';
import { useElevation } from '@/app/lib/elevation';
import * as haptics from '@/app/lib/haptics';
import { user as userKeys } from '@/app/lib/queryKeys';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import IconButton from '@/app/components/buttons/IconButton';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

/** Avatar diameter, the same 40 the follower/following sheet uses for a person. */
const AVATAR = 40;
/**
 * The Unblock pill's height: the compact in-row size (app/lib/sizing.ts), up
 * from 32; hitSlopFor tops it up to the 44pt floor.
 */
const BUTTON_HEIGHT = CONTROL_HEIGHT.compact;

export default function BlockedAccountsScreen() {
  const colors = useThemeColors();
  const elevation = useElevation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  // The row whose confirm dialog is open. Kept as the whole row (not the id)
  // so the dialog can still name the person after the list refetches.
  const [confirming, setConfirming] = useState<BlockedAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Visible to everyone, and spoken via announce() in onSuccess: the row
  // vanishing is the only other sign the tap worked, and a screen-reader user
  // whose focus was ON that row's button hears nothing when it unmounts.
  // Not a live region as well -- announce() already covers Android, and the
  // two together would read it twice (see app/lib/a11y.ts).
  const [status, setStatus] = useState<string | null>(null);
  // The error line is role="alert", which VoiceOver ignores for a view that
  // mounts while focus is on the button that caused it; this speaks it.
  useAnnounceAlert(error);

  const blocked = useQuery({
    queryKey: userKeys.blocked(),
    queryFn: () => fetchBlockedAccounts(token),
    enabled: !!token,
  });

  const unblock = useMutation({
    mutationFn: (row: BlockedAccount) => unblockUser(row.id, token),
    onSuccess: (_data, row) => {
      setError(null);
      const done = `Unblocked ${blockedDisplayName(row)}.`;
      setStatus(done);
      announce(done);
      // Drop the row now rather than waiting on the refetch below, so the list
      // doesn't show a person you've just unblocked for a round trip.
      queryClient.setQueryData<BlockedAccountsResponse>(userKeys.blocked(), (old) =>
        old ? { ...old, users: old.users.filter((u) => u.id !== row.id) } : old,
      );
      // Their profile and events grid were cached as 404s; refetch them so the
      // profile is back the next time it's opened.
      queryClient.invalidateQueries({ queryKey: userKeys.publicProfile(row.id) });
      queryClient.invalidateQueries({ queryKey: userKeys.publicEventsAll(row.id) });
      // Feed, events, Saved, profile collections, follow lists: everything the
      // server was filtering this person out of.
      invalidateAfterBlockChange(queryClient);
    },
    onError: (err, row) => {
      setStatus(null);
      const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
      setError(
        (body?.message as string) ?? `Couldn’t unblock ${blockedDisplayName(row)}. Try again.`,
      );
    },
  });

  const rows = blocked.data?.users ?? [];

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <View className="flex-row items-center px-[20px] py-[12px]">
        {/* A 44 box (app/lib/sizing.ts) instead of a 22pt arrow padded with
            slop; the negative margins keep the header and title in place. */}
        <IconButton
          accessibilityLabel="Back"
          onPress={() => router.back()}
          align="start"
          className="-my-[11px] -mr-[22px]"
        >
          <ArrowLeftIcon width={22} height={22} color={colors.ink} />
        </IconButton>
        <Text
          accessibilityRole="header"
          className="font-roboto-semibold ml-[12px] text-[18px] text-lhlInk"
        >
          Blocked accounts
        </Text>
      </View>

      {!token ? (
        <View className="flex-1 items-center justify-center px-[30px]">
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            Sign in to manage blocked accounts.
          </Text>
        </View>
      ) : blocked.isLoading ? (
        // Skeleton rows the shape of the real ones, so the list doesn't jump
        // when it lands. A spinner would say "waiting" without saying "list".
        <View
          className="px-[20px]"
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Loading blocked accounts"
        >
          {[0, 1, 2].map((i) => (
            <View key={i} className="mb-[10px] flex-row items-center gap-[12px] py-[6px]">
              <Skeleton width={AVATAR} height={AVATAR} radius={AVATAR / 2} />
              <View className="flex-1 gap-[6px]">
                <Skeleton width="55%" height={14} />
                <Skeleton width="30%" height={11} />
              </View>
              <Skeleton width={80} height={BUTTON_HEIGHT} radius={8} />
            </View>
          ))}
        </View>
      ) : blocked.isError ? (
        <View className="flex-1 items-center justify-center px-[30px]">
          <Text className="font-roboto-semibold text-center text-[15px] text-lhlInk">
            Couldn’t load blocked accounts
          </Text>
          <Text className="font-roboto mt-[6px] text-center text-[12px] text-lhlSecondaryTextGrey">
            {blocked.error instanceof ApiError && blocked.error.isNetworkError
              ? 'Check your connection and try again.'
              : 'Something went wrong. Try again.'}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Try loading blocked accounts again"
            onPress={() => blocked.refetch()}
            disabled={blocked.isFetching}
            accessibilityState={{ disabled: blocked.isFetching, busy: blocked.isFetching }}
            // Dimmed rather than swapped for <Spinner>: its arc is the accent
            // colour, which all but vanishes on this burnt-orange fill (dark
            // mode's #F27D24 accent on the brand fill especially). Standalone,
            // so the full 44 control height (app/lib/sizing.ts), not 36 + slop.
            className={`mt-[18px] h-control min-w-[120px] items-center justify-center rounded-full bg-lhlBurntOrange px-[22px] ${
              blocked.isFetching ? 'opacity-60' : ''
            }`}
          >
            <Text className="font-roboto-semibold text-control text-white">
              {blocked.isFetching ? 'Trying…' : 'Try again'}
            </Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          className="flex-1 bg-lhlBackgroundColor px-[20px]"
          contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
        >
          <Text className="font-roboto mb-[14px] text-[12px] text-lhlSecondaryTextGrey">
            People you block can’t see your profile or events, and you won’t see theirs. They aren’t
            told you blocked them.
          </Text>

          {error ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              className="font-roboto mb-[12px] text-[12px] text-lhlDestructiveRed"
            >
              {error}
            </Text>
          ) : null}

          {status ? (
            <Text className="font-roboto mb-[12px] text-[12px] text-lhlSecondaryTextGrey">
              {status}
            </Text>
          ) : null}

          {rows.length === 0 ? (
            <View
              className="items-center rounded-[10px] border border-lhlMutedBorder bg-lhlSurface px-[20px] py-[28px]"
              style={elevation.card}
            >
              <Text className="font-roboto-semibold text-center text-[14px] text-lhlInk">
                You haven’t blocked anyone
              </Text>
              <Text className="font-roboto mt-[4px] text-center text-[12px] text-lhlSecondaryTextGrey">
                To block someone, open their profile and tap Block.
              </Text>
            </View>
          ) : (
            <View
              className="rounded-[10px] border border-lhlMutedBorder bg-lhlSurface"
              style={elevation.card}
            >
              {rows.map((row, i) => {
                const name = blockedDisplayName(row);
                const initials =
                  `${row.first_name?.[0] ?? ''}${row.last_name?.[0] ?? ''}`.toUpperCase() || '?';
                const busy = unblock.isPending && unblock.variables?.id === row.id;
                return (
                  <View
                    key={row.id}
                    className={`flex-row items-center gap-[12px] px-[14px] py-[12px] ${
                      i > 0 ? 'border-t border-lhlMutedBorder' : ''
                    }`}
                  >
                    <View
                      accessible={false}
                      importantForAccessibility="no-hide-descendants"
                      className="items-center justify-center overflow-hidden rounded-full bg-lhlPlaceholderGrey"
                      style={{ width: AVATAR, height: AVATAR }}
                    >
                      {hasAvatar(row) ? (
                        <AvatarDisplay user={row} size={AVATAR} />
                      ) : (
                        <Text className="font-roboto-bold text-[15px] text-lhlSecondaryTextGrey">
                          {initials}
                        </Text>
                      )}
                    </View>

                    <View className="flex-1">
                      <Text
                        numberOfLines={1}
                        className="font-roboto-medium text-[14px] text-lhlInk"
                      >
                        {name}
                      </Text>
                      {row.year_classification ? (
                        <Text
                          numberOfLines={1}
                          className="font-roboto mt-[2px] text-[12px] text-lhlSecondaryTextGrey"
                        >
                          {row.year_classification}
                        </Text>
                      ) : null}
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Unblock ${name}`}
                      accessibilityState={{ disabled: busy, busy }}
                      disabled={busy}
                      onPress={() => {
                        haptics.tap();
                        setError(null);
                        setStatus(null);
                        setConfirming(row);
                      }}
                      hitSlop={hitSlopFor(BUTTON_HEIGHT)}
                      className={`min-w-[80px] items-center justify-center rounded-[8px] border border-lhlMutedBorder bg-lhlSurface px-[14px] ${
                        busy ? 'opacity-60' : ''
                      }`}
                      style={{ height: BUTTON_HEIGHT }}
                    >
                      {busy ? (
                        <Spinner size={16} strokeWidth={2} />
                      ) : (
                        <Text className="font-roboto-medium text-control text-lhlInk">Unblock</Text>
                      )}
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      )}

      <UnblockConfirmModal
        visible={confirming !== null}
        displayName={confirming ? blockedDisplayName(confirming) : undefined}
        onDismiss={() => setConfirming(null)}
        onConfirm={() => {
          const row = confirming;
          setConfirming(null);
          if (row) unblock.mutate(row);
        }}
      />
    </SafeAreaView>
  );
}
