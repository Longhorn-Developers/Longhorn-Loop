// Your points, the member side (LOOP-380; server LOOP-369 / LOOP-373).
//
// Figma: "Member · Your Points" 10463:39792. Back + "Your points" with a
// 38pt "+" disc (request points), 24, the status card (PointsStatusCard
// 'screen'), then one group per category 24 apart: a 16pt name with its
// total, 12, a card of 61pt rows -- event, "Earned via check-in · Dec 4" /
// "Approved by officer · Oct 25", and "+10" -- split by hairlines.
//
// Calls that are not obvious from the markup:
//
// 1. IN-REVIEW ROWS are not ledger rows. A pending request has earned
//    nothing yet, so GET /me/points does not list it; it comes from
//    /me/point-requestable's `requests` and is slotted into its category's
//    group with the frame's "In review" pill instead of a +N. Declined
//    requests are not listed: they never earned anything either, and the
//    member has the decision notification.
//
// 2. GROUP TOTALS are the server's by_category, not a sum of the rows shown,
//    so an in-review row never inflates them.
//
// 3. Program off (or turned off later) shows a single line: points are
//    hidden, not deleted, and come back with the program.
//
// 4. MANUAL ENTRIES (LOOP-383) have no event, so the officer's reason is the
//    row's title -- it is the only thing that says why the total moved -- and
//    may wrap to two lines rather than truncate at one. A deduction reads
//    "Deducted by an officer" and shows its minus sign.

import {
  ConsoleGroup,
  ConsoleScreenHeader,
  ConsoleSectionHead,
  Pill,
} from '@/app/components/org/console/ConsoleUi';
import { monthDay, parseServerDate } from '@/app/components/org/console/eventTiming';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import IconButton from '@/app/components/buttons/IconButton';
import PointsStatusCard from '@/app/components/org/points/PointsStatusCard';
import type {
  MyPointsResponse,
  PointRequestableResponse,
} from '@/app/components/org/points/pointsTypes';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import type { PointSource } from '@/shared/orgPoints';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const SOURCE_LABEL: Record<PointSource, string> = {
  checkin: 'Earned via check-in',
  request: 'Approved by officer',
  manual: 'Added by an officer',
};

interface Row {
  key: string;
  title: string;
  subtitle: string;
  points: number | null;
  /** Note 4: a manual entry's reason may wrap. */
  titleLines?: number;
}

const dateOf = (iso: string | null | undefined) => {
  const d = parseServerDate(iso);
  return d ? monthDay(d) : '';
};

export default function YourPointsScreen() {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const orgId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const enabled = !!token && Number.isFinite(orgId);

  const me = useQuery({
    queryKey: orgKeys.myPoints(orgId),
    queryFn: () => api.get<MyPointsResponse>(`/orgs/${orgId}/me/points`, { token }),
    enabled,
  });
  const requestable = useQuery({
    queryKey: orgKeys.pointRequestable(orgId),
    queryFn: () =>
      api.get<PointRequestableResponse>(`/orgs/${orgId}/me/point-requestable`, { token }),
    enabled: enabled && !!me.data?.enabled,
  });
  const orgName = useQuery({
    queryKey: orgKeys.publicProfile(orgId),
    queryFn: () => api.get<{ org: { name: string } }>(`/orgs/${orgId}/profile`, { token }),
    enabled,
  }).data?.org.name;

  const openRequest = () => router.push(`/org/${orgId}/points/select`);
  const data = me.data;

  // Group ledger rows (and note 1's in-review rows) by category name.
  const groups = new Map<string, { total: number; rows: Row[] }>();
  const group = (name: string) => {
    let g = groups.get(name);
    if (!g) {
      g = { total: 0, rows: [] };
      groups.set(name, g);
    }
    return g;
  };
  for (const c of data?.by_category ?? []) group(c.name).total = c.points;
  for (const h of data?.history ?? []) {
    const label =
      h.source === 'manual' && h.points < 0 ? 'Deducted by an officer' : SOURCE_LABEL[h.source];
    group(h.category?.name ?? 'Other').rows.push({
      key: `l${h.id}`,
      // Note 4.
      title: h.event?.title ?? h.reason ?? 'Points',
      subtitle: [label, dateOf(h.created_at)].filter(Boolean).join(' · '),
      points: h.points,
      titleLines: h.event ? 1 : 2,
    });
  }
  for (const r of requestable.data?.requests ?? []) {
    if (r.status !== 'pending') continue;
    group(r.category?.name ?? 'Other').rows.unshift({
      key: `r${r.id}`,
      title: r.event.title,
      subtitle: `Requested ${dateOf(r.created_at)}${r.has_photo ? ' · photo attached' : ''}`,
      points: null,
    });
  }
  const sections = [...groups.entries()].filter(([, g]) => g.rows.length > 0);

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
        <ConsoleScreenHeader
          title="Your points"
          right={
            data?.enabled ? (
              // The 38pt disc in a 44 box (IconButton, app/lib/sizing.ts), on the
              // header's right edge where it was drawn.
              <IconButton accessibilityLabel="Request points" onPress={openRequest} align="end">
                <View className="h-[38px] w-[38px] items-center justify-center rounded-full border border-lhlBorderSoft bg-lhlSurface">
                  <Text className="font-roboto text-[24px] leading-[28px] text-lhlAccent">+</Text>
                </View>
              </IconButton>
            ) : undefined
          }
        />

        {me.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : !data ? (
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            {describeError(me.error, 'Couldn’t load your points.')}
          </Text>
        ) : !data.enabled ? (
          // Note 3.
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            This org isn’t running a points program right now.
          </Text>
        ) : (
          <>
            <PointsStatusCard
              me={data}
              variant="screen"
              orgName={orgName}
              onRequest={openRequest}
            />
            {sections.length === 0 ? (
              <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
                No points yet. Check in at events to start earning.
              </Text>
            ) : (
              sections.map(([name, g]) => (
                <View key={name} className="gap-[12px]">
                  <ConsoleSectionHead title={name} caption={`${g.total} pts`} />
                  <ConsoleGroup>
                    {g.rows.map((row) => (
                      <View
                        key={row.key}
                        className="flex-row items-center gap-[12px] px-[16px] py-[12px]"
                      >
                        <View className="flex-1 gap-[2px]">
                          <Text
                            numberOfLines={row.titleLines ?? 1}
                            className="font-roboto-semibold text-[16px] text-lhlInk"
                          >
                            {row.title}
                          </Text>
                          <Text
                            numberOfLines={1}
                            className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                          >
                            {row.subtitle}
                          </Text>
                        </View>
                        {row.points === null ? (
                          <Pill label="In review" tone="tint" />
                        ) : (
                          <Text className="font-roboto-semibold text-[16px] text-lhlAccent">
                            {row.points >= 0 ? `+${row.points}` : String(row.points)}
                          </Text>
                        )}
                      </View>
                    ))}
                  </ConsoleGroup>
                </View>
              ))
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
