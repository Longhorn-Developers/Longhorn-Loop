// Point Requests review (LOOP-379; server LOOP-373).
//
// Figma: "Org Console · Point Requests (Review)" 10463:42651. Reached from
// the Points tab's "Point requests" row and the Overview's Needs attention.
//
// Layout, from the frame: back + "Point Requests", 12, a Pending / Approved /
// Declined underline row (16pt labels 20 apart, a 2pt underline 8 below, over
// a 1pt rule), 24, then one 16-radius card per request, 12 apart. A card is
// p16 with 12 between: avatar + name / event + "2h ago"; the category pill
// and "Requesting 30 pts"; "Reason" and the member's text; the 140pt photo;
// Decline | Approve N pts (36pt, 8 apart).
//
// Calls that are not obvious from the markup:
//
// 1. THE WHOLE TEAM REVIEWS (admins and editors; the route says so), except
//    their own request: the server answers 403 CANNOT_REVIEW_OWN_REQUEST, and
//    the card drops its buttons for it up front using viewer_user_id.
//
// 2. THE PHOTO IS NOT PUBLIC. photo_url is an API path that only the
//    requester and the team may load, so it is fetched with the session's
//    Authorization header (expo-image passes `headers` through), never handed
//    out as a bare link.
//
// 3. A DECISION MOVES THE CARD between tabs and changes the member's total,
//    so it drops the whole points tree (counts, the tab badges, the Points
//    tab row) plus the Overview, whose attention row counts pending requests.

import {
  ConsoleButton,
  ConsoleScreenHeader,
  InitialsAvatar,
  Pill,
} from '@/app/components/org/console/ConsoleUi';
import { editedAgo, parseServerDate } from '@/app/components/org/console/eventTiming';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import type {
  PointRequestsResponse,
  ReviewPointRequest,
} from '@/app/components/org/points/pointsTypes';
import { API_BASE_URL } from '@/app/config/api';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { ApiError, api } from '@/app/lib/api';
import { useElevation } from '@/app/lib/elevation';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import type { PointRequestStatus } from '@/shared/orgPoints';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type Tab = Exclude<PointRequestStatus, 'all'>;
const TABS: { key: Tab; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'declined', label: 'Declined' },
];

const REVIEW_ERRORS: Record<string, string> = {
  CANNOT_REVIEW_OWN_REQUEST: 'Another officer has to review your own request.',
  ALREADY_REVIEWED: 'Someone already reviewed this request.',
  POINTS_DISABLED: 'The points program is off. Turn it on to review requests.',
  REQUEST_NOT_FOUND: 'This request no longer exists.',
};

/** "2h ago", "Yesterday", "3 days ago", "Nov 21": the frame capitalises the word forms. */
function when(iso: string, now: Date): string {
  const date = parseServerDate(iso);
  if (!date) return '';
  const ago = editedAgo(date, now);
  return ago.charAt(0).toUpperCase() + ago.slice(1);
}

function RequestCard({
  request,
  token,
  canReview,
  busy,
  now,
  onDecide,
}: {
  request: ReviewPointRequest;
  token: string | null;
  canReview: boolean;
  busy: boolean;
  now: Date;
  onDecide: (status: 'approved' | 'declined') => void;
}) {
  const elevation = useElevation();
  return (
    <View
      className="gap-[12px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface p-[16px]"
      style={elevation.card}
    >
      <View className="flex-row items-center gap-[12px]">
        <InitialsAvatar first={request.user.first_name} last={request.user.last_name} size={40} />
        <View className="flex-1 gap-[2px]">
          <Text numberOfLines={1} className="font-roboto-semibold text-[16px] text-lhlInk">
            {request.user.first_name} {request.user.last_name}
          </Text>
          <Text numberOfLines={1} className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
            {request.event.title}
          </Text>
        </View>
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          {when(request.created_at, now)}
        </Text>
      </View>

      <View className="flex-row flex-wrap gap-[8px]">
        {request.category ? <Pill label={request.category.name} tone="neutral" /> : null}
        <Pill
          label={
            request.status === 'pending'
              ? `Requesting ${request.points} pts`
              : request.status === 'approved'
                ? `Approved ${request.points} pts`
                : `Declined · ${request.points} pts`
          }
          tone={request.status === 'declined' ? 'danger' : 'tint'}
        />
        {request.kind === 'missed_checkin' ? <Pill label="Missed check-in" tone="warm" /> : null}
      </View>

      {request.reason ? (
        <View className="gap-[12px]">
          <Text className="font-roboto-semibold text-[16px] text-lhlSecondaryTextGrey">Reason</Text>
          <Text className="font-roboto text-[14px] leading-[16px] text-lhlInk">
            {request.reason}
          </Text>
        </View>
      ) : null}

      {/* Note 2. */}
      {request.has_photo && request.photo_url ? (
        <Image
          source={{
            uri: `${API_BASE_URL}${request.photo_url}`,
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          }}
          contentFit="cover"
          accessibilityLabel={`Photo from ${request.user.first_name}`}
          style={{ height: 140, borderRadius: 8 }}
          className="bg-lhlFillWarm"
        />
      ) : null}

      {request.status === 'pending' && canReview ? (
        <View className="flex-row gap-[8px]">
          <ConsoleButton label="Decline" disabled={busy} onPress={() => onDecide('declined')} />
          <ConsoleButton
            label={`Approve ${request.points} pts`}
            variant="primary"
            disabled={busy}
            onPress={() => onDecide('approved')}
          />
        </View>
      ) : null}
    </View>
  );
}

export default function PointRequestsScreen() {
  const elevation = useElevation();
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const orgId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const [tab, setTab] = useState<Tab>('pending');
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());

  const query = useQuery({
    queryKey: orgKeys.pointRequests(orgId, tab),
    queryFn: () =>
      api.get<PointRequestsResponse>(`/orgs/${orgId}/point-requests?status=${tab}`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  const decide = useMutation({
    mutationFn: ({ requestId, status }: { requestId: number; status: 'approved' | 'declined' }) =>
      api.patch(`/orgs/${orgId}/point-requests/${requestId}`, { token, body: { status } }),
    onMutate: () => setError(null),
    onSettled: () => {
      // Note 3.
      queryClient.invalidateQueries({ queryKey: orgKeys.pointsAll(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.membershipsAll(orgId) });
      queryClient.invalidateQueries({ queryKey: orgKeys.overview(orgId) });
    },
    onError: (err) => {
      const code = err instanceof ApiError ? (err.body as { error?: string } | null)?.error : null;
      setError(
        (code && REVIEW_ERRORS[code]) ?? describeError(err, 'Could not save that decision.'),
      );
    },
  });

  const counts = query.data?.counts;
  const viewer = query.data?.viewer_user_id;
  const list = query.data?.requests ?? [];

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        {/* Top bar 10463:42653 */}
        <View className="gap-[12px]">
          <ConsoleScreenHeader title="Point Requests" />
          <View>
            <View accessibilityRole="tablist" className="flex-row gap-[20px]">
              {TABS.map(({ key, label }) => {
                const active = tab === key;
                const count = key === 'pending' ? counts?.pending : undefined;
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
                      className={`font-roboto-medium text-[16px] ${
                        active ? 'text-lhlAccent' : 'text-lhlSecondaryTextGrey'
                      }`}
                    >
                      {count ? `${label} ${count}` : label}
                    </Text>
                    <View
                      className={`h-[2px] ${active ? 'bg-lhlBurntOrange' : 'bg-transparent'}`}
                    />
                  </Pressable>
                );
              })}
            </View>
            <View className="h-px bg-lhlBorderSoft" />
          </View>
        </View>

        {error ? (
          <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
            {error}
          </Text>
        ) : null}

        {query.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : query.isError ? (
          <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
            {describeError(query.error, 'Could not load requests.')}
          </Text>
        ) : list.length === 0 ? (
          <View
            className="items-center rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[16px] py-[24px]"
            style={elevation.card}
          >
            <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
              {tab === 'pending'
                ? 'Nothing waiting. Members’ point requests show up here.'
                : `No ${tab} requests yet.`}
            </Text>
          </View>
        ) : (
          <View className="gap-[12px]">
            {list.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                token={token}
                // Note 1.
                canReview={request.user.id !== viewer}
                busy={decide.isPending}
                now={now}
                onDecide={(status) => decide.mutate({ requestId: request.id, status })}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
