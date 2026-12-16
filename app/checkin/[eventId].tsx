// Check-in result (LOOP-366): what a member sees after scanning the door QR.
//
// Two ways in, one screen:
//   * the in-app scanner (app/checkin/scan.tsx) replaces itself with this
//     route once it reads a code;
//   * the OS camera opens the code's deep link directly —
//     longhornloop://checkin/{eventId}?t=TOKEN, built by shared/checkin.ts —
//     which Expo Router resolves to this file with `t` as a search param.
//
// It POSTs the token to /events/:id/checkin once and shows the outcome:
//
//   checked in       "You're checked in" (+ points when an auto-checkin
//                    category awarded them on this scan, LOOP-369)
//   already in       same screen, worded as a repeat — the server keeps the
//                    first record, including an officer's manual check-in
//   CHECKIN_NOT_OPEN "Check-in opens at 5:30 PM" (the 409 carries the window)
//   CHECKIN_PAUSED   an officer paused the door: scan again shortly
//   CHECKIN_CLOSED   closed — find an officer, who can still add you by hand
//   INVALID_TOKEN    the code rotated or is for another event: scan again
//   EVENT_NOT_FOUND  a draft, a deleted event, a mistyped link
//
// Calls that are not obvious:
//
// 1. FIRE ONCE PER (event, token). The effect is keyed on both and latched by
//    a ref, so a re-render (theme change, focus) never re-POSTs. A repeat
//    POST would be harmless — the route is idempotent — but would flip the
//    screen to "already checked in" under the member's thumb.
//
// 2. NO SIGNED-IN USER: the deep link can arrive on a phone that is signed
//    out. The POST would 401; saying "sign in, then scan again" is clearer
//    than an error code, and the token will have rotated by the time they
//    finish signing in anyway.
//
// No Figma frame covers these states; the layout reuses the console's 40pt
// tile language at the scale of an empty state.

import { ConsoleButton } from '@/app/components/org/console/ConsoleUi';
import { formatClock, parseServerDate } from '@/app/components/org/console/eventTiming';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useOpenInTabs } from '@/app/lib/openInTabs';
import { events as eventKeys, org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import CheckmarkIcon from '@/assets/images/checkmark.svg';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

interface CheckinResponse {
  checked_in: boolean;
  already_checked_in: boolean;
  event: { id: number; title: string };
  attendance: { method: string; checked_in_at: string } | null;
  points_awarded?: number;
}

type Outcome =
  | { kind: 'pending' }
  | { kind: 'success'; data: CheckinResponse }
  | { kind: 'error'; title: string; body: string; retry: boolean };

function errorOutcome(err: unknown): Outcome {
  const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
  const code = typeof body?.error === 'string' ? body.error : null;
  if (err instanceof ApiError && err.status === 401) {
    return {
      kind: 'error',
      title: 'Sign in to check in',
      body: 'Sign in to Longhorn Loop, then scan the code at the door again.',
      retry: false,
    };
  }
  switch (code) {
    case 'CHECKIN_NOT_OPEN': {
      const opens = parseServerDate(
        (body?.window as { opens_at?: string | null } | undefined)?.opens_at ?? null,
      );
      return {
        kind: 'error',
        title: 'Check-in isn’t open yet',
        body: opens
          ? `It opens at ${formatClock(opens)}. Scan again then.`
          : 'Scan again once the event is about to start.',
        retry: true,
      };
    }
    case 'CHECKIN_PAUSED':
      return {
        kind: 'error',
        title: 'Check-in is paused',
        body: 'The officers paused the door for a moment. Scan again shortly.',
        retry: true,
      };
    case 'CHECKIN_CLOSED':
      return {
        kind: 'error',
        title: 'Check-in has closed',
        body: 'Find an officer — they can still check you in by hand.',
        retry: false,
      };
    case 'INVALID_TOKEN':
    case 'MISSING_TOKEN':
      return {
        kind: 'error',
        title: 'That code has expired',
        body: 'The door code changes every minute. Scan the one on screen now.',
        retry: true,
      };
    case 'EVENT_NOT_FOUND':
    case 'INVALID_EVENT_ID':
      return {
        kind: 'error',
        title: 'Event not found',
        body: 'This check-in code doesn’t match an event on Loop.',
        retry: false,
      };
    case 'EVENT_CANCELLED':
      return {
        kind: 'error',
        title: 'This event was cancelled',
        body: 'There’s nothing to check in to.',
        retry: false,
      };
    default:
      return {
        kind: 'error',
        title: 'Couldn’t check you in',
        body:
          err instanceof ApiError && err.isNetworkError
            ? 'Check your connection, then scan again.'
            : 'Something went wrong. Scan again, or ask an officer to add you.',
        retry: true,
      };
  }
}

export default function CheckinResultScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  // Root-stack screen: tab routes open via useOpenInTabs, not router.push.
  // See app/lib/openInTabs.ts for why a push would duplicate the tabs.
  const openInTabs = useOpenInTabs();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ eventId: string; t?: string }>();
  const eventId = Number(params.eventId);
  const checkinToken = typeof params.t === 'string' ? params.t : '';
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;

  const checkIn = useMutation({
    mutationFn: () =>
      api.post<CheckinResponse>(`/events/${eventId}/checkin`, {
        token,
        body: { token: checkinToken },
      }),
    onSuccess: () => {
      // The event page's state and the member's points read off these.
      queryClient.invalidateQueries({ queryKey: eventKeys.detail(eventId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.all });
    },
  });

  // Note 1.
  const firedFor = useRef<string | null>(null);
  const key = `${eventId}:${checkinToken}`;
  useEffect(() => {
    if (!token || firedFor.current === key) return;
    firedFor.current = key;
    checkIn.mutate();
  }, [key, token, checkIn]);

  const outcome: Outcome = !token
    ? errorOutcome(new ApiError(401, null, 'UNAUTHORIZED'))
    : checkIn.isSuccess
      ? { kind: 'success', data: checkIn.data }
      : checkIn.isError
        ? errorOutcome(checkIn.error)
        : { kind: 'pending' };

  // '/(tabs)/home', not '/(tabs)': a bare group resolves to the alphabetically
  // first tab group, which is (explore) since the tabs became one Stack each.
  const done = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/home'));

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor">
      <View className="flex-1 items-center justify-center gap-[16px] px-[30px]">
        {outcome.kind === 'pending' ? (
          <>
            <ActivityIndicator color={colors.brand} />
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              Checking you in…
            </Text>
          </>
        ) : outcome.kind === 'success' ? (
          <>
            <View className="h-[64px] w-[64px] items-center justify-center rounded-full bg-lhlSageFill">
              <CheckmarkIcon width={32} height={32} color={colors.sageText} />
            </View>
            <View className="items-center gap-[4px]">
              <Text className="font-roboto-semibold text-center text-[12px] text-lhlAccent">
                {outcome.data.already_checked_in ? 'ALREADY CHECKED IN' : 'CHECKED IN'}
              </Text>
              <Text className="font-roboto-bold text-center text-[20px] text-lhlInk">
                {outcome.data.event.title}
              </Text>
              <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                {outcome.data.already_checked_in
                  ? 'You were already on the list — nothing else to do.'
                  : 'You’re on the list. Enjoy the event!'}
              </Text>
            </View>
            {outcome.data.points_awarded ? (
              <View className="rounded-full bg-lhlBrandTint px-[8px] py-[4px]">
                <Text className="font-roboto-semibold text-[12px] text-lhlAccent">
                  +{outcome.data.points_awarded} pts
                </Text>
              </View>
            ) : null}
            <View className="w-full flex-row gap-[12px]">
              <ConsoleButton
                label="View event"
                size="large"
                onPress={() =>
                  // Replaces this screen as before (dismissTo pops it), and
                  // opens the event in the tab underneath, so Back lands on
                  // the org page the scan started from.
                  openInTabs(`/event/${outcome.data.event.id}`)
                }
              />
              <ConsoleButton label="Done" variant="primary" size="large" onPress={done} />
            </View>
          </>
        ) : (
          <>
            <View className="items-center gap-[4px]">
              <Text className="font-roboto-semibold text-center text-[20px] text-lhlInk">
                {outcome.title}
              </Text>
              <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                {outcome.body}
              </Text>
            </View>
            <View className="w-full flex-row gap-[12px]">
              <ConsoleButton label="Done" size="large" onPress={done} />
              {outcome.retry && token ? (
                <ConsoleButton
                  label="Scan again"
                  variant="primary"
                  size="large"
                  onPress={() => router.replace('/checkin/scan')}
                />
              ) : null}
            </View>
          </>
        )}
      </View>
    </SafeAreaView>
  );
}
