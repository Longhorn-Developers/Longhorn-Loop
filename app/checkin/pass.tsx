// "My check-in pass" — the member half of "Scan a member" (LOOP-363/366).
//
// The reverse of the door QR: instead of the member scanning the officer's
// code, the member shows this one and an officer scans it from Live Check-in
// (POST /events/:id/checkin/scan-member). Useful when the member's camera is
// broken, the door code is across a crowded room, or the officer simply
// prefers to run the line.
//
// Reached from everywhere a member looks when an officer says "show me your
// code": the member scanner ("Can't scan? Show my pass instead"), the event
// page while its check-in is open, the My Orgs "Up next" card, and the
// profile (passes aren't bound to an event, so that one works any time). It
// lives on the root stack, so every entry point pushes '/checkin/pass'.
//
// Calls that are not obvious:
//
// 1. THE CODE IS SIGNED BY THE SERVER. GET /users/me/checkin-pass returns an
//    opaque `loop-pass:...` string carrying an HMAC the app cannot produce,
//    so a pass can't be forged for someone else. The app only displays it.
//
// 2. IT EXPIRES. Each pass lives two minutes (MEMBER_PASS_TTL_MS), so a
//    screenshot can't be passed around. The query refetches on the server's
//    refresh_in_ms (the halfway mark), never caches one across visits
//    (staleTime / gcTime 0), and stops while the screen is unfocused.
//
// 3. NEVER SHOW AN EXPIRED CODE. TanStack keeps the last good data when a
//    background refetch fails (no signal in a basement line), and keeps it
//    while the screen is unfocused, so `pass.data` alone can be minutes dead.
//    The screen tracks the pass's own expiry with a one-second tick and hides
//    the QR the moment it passes, refetching once right then; if that fails
//    it says so with a Retry instead of showing a code the officer's scan
//    will refuse as PASS_EXPIRED. A refetch that fails while the current code
//    is still valid keeps the code up (it still works) with a warning.
//
//    Expiry is measured on THIS device's clock: received-at (dataUpdatedAt)
//    plus the remaining life the server implied (refresh_in_ms is half of
//    it). Comparing Date.now() to the server's expires_at would mean a phone
//    whose clock runs a few minutes fast never shows a code at all, and one
//    running slow shows dead ones. Network latency only makes this earlier,
//    which is the safe direction.
//
// 4. ALWAYS BLACK ON WHITE, like the door QR (CheckinQrOverlay note 2):
//    phone scanners read inverted codes poorly, so the tile is theme-exempt.
//    Everything around it uses tokens and follows dark mode.
//
// 5. THE MEMBER'S NAME AND PHOTO UNDER THE CODE, from the same /users/me
//    query the profile uses. The officer's result shows the account's photo
//    for a face check (ScanMemberModal note 4); showing it here too lets the
//    member confirm it's their own pass before handing the phone over.
//
// Brightness: expo-brightness isn't installed, and adding it means a native
// rebuild, so the screen doesn't raise the backlight. Officers' scanners
// read a white tile at normal brightness fine indoors.

import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import {
  AvatarDisplay,
  type AvatarFields,
  hasAvatar,
} from '@/app/components/profile/AvatarDisplay';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { user as userKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useQuery } from '@tanstack/react-query';
import { useIsFocused, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { SafeAreaView } from 'react-native-safe-area-context';

const QR_SIZE = 220;
const AVATAR_SIZE = 40;

/** GET /users/me/checkin-pass. */
interface CheckinPassResponse {
  pass: string;
  expires_at: string;
  refresh_in_ms: number;
}

/** The slice of GET /users/me this screen reads (note 5). */
interface MeResponse {
  user: AvatarFields & { first_name: string; last_name: string };
}

/** 0:42 */
function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export default function CheckinPassScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const focused = useIsFocused();
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  // Note 2.
  const pass = useQuery({
    queryKey: userKeys.checkinPass(),
    queryFn: () => api.get<CheckinPassResponse>('/users/me/checkin-pass', { token }),
    enabled: !!token && focused,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (query) => (focused ? (query.state.data?.refresh_in_ms ?? 60_000) : false),
    refetchIntervalInBackground: false,
  });

  // Note 5.
  const me = useQuery({
    queryKey: userKeys.me(),
    queryFn: () => api.get<MeResponse>('/users/me', { token }),
    enabled: !!token,
  });

  // Note 3: a one-second clock while focused, for expiry and the countdown.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!focused) return;
    // An immediate first tick: coming back after minutes away, `now` is stale
    // and would otherwise show the dead code for up to a second.
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [focused]);

  const receivedAt = pass.dataUpdatedAt;
  const refreshAt = pass.data ? receivedAt + pass.data.refresh_in_ms : 0;
  const expiresAt = pass.data ? receivedAt + 2 * pass.data.refresh_in_ms : 0;
  const live = !!pass.data && now < expiresAt;
  const expired = !!pass.data && !live;

  // Note 3: refetch once the moment a code dies, not on the next interval.
  // Keyed by the pass it fired for, so an offline phone doesn't spin.
  const refetchedFor = useRef<number | null>(null);
  const { refetch } = pass;
  useEffect(() => {
    if (!expired || !focused || refetchedFor.current === receivedAt) return;
    refetchedFor.current = receivedAt;
    void refetch();
  }, [expired, focused, receivedAt, refetch]);

  const fullName = me.data ? `${me.data.user.first_name} ${me.data.user.last_name}`.trim() : '';

  // The line under the tile: countdown, refreshing, or what went wrong.
  let status: { text: string; tone: 'muted' | 'error' } | null = null;
  if (token && live) {
    if (pass.isRefetchError) {
      status = {
        text: `Couldn’t refresh. This code still works for ${formatCountdown(expiresAt - now)}.`,
        tone: 'error',
      };
    } else if (now < refreshAt) {
      status = { text: `New code in ${formatCountdown(refreshAt - now)}`, tone: 'muted' };
    } else {
      status = { text: 'Refreshing…', tone: 'muted' };
    }
  }

  const failed = !!token && !live && pass.isError && !pass.isFetching;

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top', 'bottom']}>
      <View className="flex-row items-center gap-[14px] px-[20px] py-[12px]">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={12}
          onPress={() => router.back()}
          className="flex-row items-center gap-[14px]"
        >
          <ArrowLeftIcon width={15} height={15} color={colors.ink} />
          <Text
            accessibilityRole="header"
            className="font-roboto-semibold text-[19px] leading-[28.5px] text-lhlInk"
          >
            My check-in pass
          </Text>
        </Pressable>
      </View>

      <View className="flex-1 items-center gap-[16px] px-[20px] pt-[24px]">
        {/* Note 4: theme-exempt white tile so the code always scans. */}
        <View
          className="items-center justify-center rounded-[15px] border-2 border-lhlBorderSoft p-[23px]"
          style={{ backgroundColor: '#FFFFFF' }}
        >
          <View style={{ width: QR_SIZE, height: QR_SIZE }} className="items-center justify-center">
            {!token ? (
              <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                Sign in to get your pass.
              </Text>
            ) : live && pass.data ? (
              <View
                accessible
                accessibilityRole="image"
                accessibilityLabel="Your check-in pass QR code. Show this to an officer."
              >
                <QRCode
                  value={pass.data.pass}
                  size={QR_SIZE}
                  // theme-exempt: see note 4.
                  color="#000000"
                  backgroundColor="#FFFFFF"
                  ecl="M"
                />
              </View>
            ) : failed ? (
              // Note 3. The tile is always white, so this copy can't use the
              // theme's ink (white in dark mode); the red token reads on both.
              <Text
                accessibilityLiveRegion="polite"
                className="font-roboto text-center text-[14px] text-lhlDestructiveRed"
              >
                {expired
                  ? 'Pass expired. Reconnect to refresh it.'
                  : 'Couldn’t load your pass. Check your connection.'}
              </Text>
            ) : (
              <ActivityIndicator
                color={colors.brand}
                accessibilityLabel={expired ? 'Refreshing your pass' : 'Loading your pass'}
              />
            )}
          </View>
        </View>

        {status ? (
          <Text
            accessibilityLiveRegion="polite"
            className={`font-roboto text-center text-[12px] ${
              status.tone === 'error' ? 'text-lhlDestructiveRed' : 'text-lhlSecondaryTextGrey'
            }`}
          >
            {status.text}
          </Text>
        ) : null}

        {failed ? (
          <View className="w-full flex-row">
            <ConsoleButton
              label="Retry"
              variant="primary"
              size="large"
              onPress={() => void refetch()}
            />
          </View>
        ) : null}

        {/* Note 5. */}
        {me.data ? (
          <View className="flex-row items-center gap-[10px]">
            {hasAvatar(me.data.user) ? (
              <View
                className="overflow-hidden rounded-full border border-lhlBorderSoft"
                style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
              >
                <AvatarDisplay user={me.data.user} size={AVATAR_SIZE} />
              </View>
            ) : null}
            {fullName ? (
              <Text className="font-roboto-semibold text-[16px] text-lhlInk">{fullName}</Text>
            ) : null}
          </View>
        ) : null}

        <Text className="font-roboto-semibold text-center text-[16px] text-lhlInk">
          Show this to an officer
        </Text>
        <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
          They’ll scan it from Live Check-in to check you in. The code refreshes on its own, so a
          screenshot won’t work.
        </Text>
      </View>
    </SafeAreaView>
  );
}
