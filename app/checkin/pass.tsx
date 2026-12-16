// "My check-in pass" — the member half of "Scan a member" (LOOP-363/366).
//
// The reverse of the door QR: instead of the member scanning the officer's
// code, the member shows this one and an officer scans it from Live Check-in
// (POST /events/:id/checkin/scan-member). Useful when the member's camera is
// broken, the door code is across a crowded room, or the officer simply
// prefers to run the line.
//
// Reached from the member scanner (app/checkin/scan.tsx, "Show my pass
// instead"), which is where someone who can't scan the door already is.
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
// 3. ALWAYS BLACK ON WHITE, like the door QR (CheckinQrOverlay note 2):
//    phone scanners read inverted codes poorly, so the tile is theme-exempt.

import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { user as userKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useQuery } from '@tanstack/react-query';
import { useIsFocused, useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { SafeAreaView } from 'react-native-safe-area-context';

const QR_SIZE = 220;

/** GET /users/me/checkin-pass. */
interface CheckinPassResponse {
  pass: string;
  expires_at: string;
  refresh_in_ms: number;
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
          <Text className="font-roboto-semibold text-[19px] leading-[28.5px] text-lhlInk">
            My check-in pass
          </Text>
        </Pressable>
      </View>

      <View className="flex-1 items-center gap-[16px] px-[20px] pt-[24px]">
        {/* Note 3: theme-exempt white tile so the code always scans. */}
        <View
          className="items-center justify-center rounded-[15px] border-2 border-lhlBorderSoft p-[23px]"
          style={{ backgroundColor: '#FFFFFF' }}
        >
          <View style={{ width: QR_SIZE, height: QR_SIZE }} className="items-center justify-center">
            {!token ? (
              <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                Sign in to get your pass.
              </Text>
            ) : pass.data ? (
              <QRCode
                value={pass.data.pass}
                size={QR_SIZE}
                // theme-exempt: see note 3.
                color="#000000"
                backgroundColor="#FFFFFF"
                ecl="M"
              />
            ) : pass.isError ? (
              <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
                Couldn’t load your pass. Go back and try again.
              </Text>
            ) : (
              <ActivityIndicator color={colors.brand} />
            )}
          </View>
        </View>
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
