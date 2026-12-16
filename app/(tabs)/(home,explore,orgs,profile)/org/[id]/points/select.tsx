// Select a point, step 1 of Request points (LOOP-380; server LOOP-373).
//
// Figma: "Member · Select a Point to Request" 10463:39927. Cancel + title,
// 24, a 14pt intro, 24, a 45pt search field, 24, one group per category 24
// apart (16pt name with a "30 pts each" pill, 12, a card of 61pt rows: event,
// "Sat, Nov 15 · Photo proof needed" / "Missed check-in", chevron), then the
// "Can't find an event?" footnote.
//
// The list is the server's (GET /me/point-requestable): events of this org
// in a points category that the member can still ask about -- a photo-proof
// event they have not requested yet, or an auto-checkin event they missed
// checking in to. Search is a client-side title filter; the list is short.

import {
  ConsoleCancelHeader,
  ConsoleGroup,
  ConsoleSectionHead,
} from '@/app/components/org/console/ConsoleUi';
import { describeError } from '@/app/components/org/console/OrgOfficersSection';
import {
  shortEventDate,
  type PointRequestableResponse,
} from '@/app/components/org/points/pointsTypes';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import ChevronRightIcon from '@/assets/images/chevron-right.svg';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function SelectPointScreen() {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const orgId = Number(id);
  const { data: onboarding } = useOnboarding();
  const token = onboarding.token || null;
  const [search, setSearch] = useState('');

  const query = useQuery({
    queryKey: orgKeys.pointRequestable(orgId),
    queryFn: () =>
      api.get<PointRequestableResponse>(`/orgs/${orgId}/me/point-requestable`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  const q = search.trim().toLowerCase();
  const rows = (query.data?.events ?? []).filter(
    (r) => !q || r.event.title.toLowerCase().includes(q),
  );
  const groups = new Map<number, { name: string; points: number; rows: typeof rows }>();
  for (const r of rows) {
    const g = groups.get(r.category.id) ?? {
      name: r.category.name,
      points: r.category.points,
      rows: [],
    };
    g.rows.push(r);
    groups.set(r.category.id, g);
  }

  return (
    <SafeAreaView className="flex-1 bg-lhlBackgroundColor" edges={['top']}>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: 20,
          paddingTop: 16,
          // Clear of the floating tab bar: this screen is pushed inside a tab now.
          paddingBottom: 40 + tabBarOverlap,
        }}
      >
        <ConsoleCancelHeader title="Select a point" onCancel={() => router.back()} />
        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          Pick the event you attended. You’ll add a reason and a photo next.
        </Text>
        <View className="h-[45px] justify-center rounded-[8px] border border-lhlBorderSoft bg-lhlSurface px-[16px]">
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search events"
            placeholderTextColor={colors.inkSecondary}
            accessibilityLabel="Search events"
            className="font-roboto p-0 text-[16px] text-lhlInk"
          />
        </View>

        {query.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : query.isError ? (
          <Text className="font-roboto text-center text-[14px] text-lhlDestructiveRed">
            {describeError(query.error, 'Could not load events.')}
          </Text>
        ) : !query.data?.enabled ? (
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            This org isn’t running a points program right now.
          </Text>
        ) : groups.size === 0 ? (
          <Text className="font-roboto text-center text-[14px] text-lhlSecondaryTextGrey">
            {q ? `No event matches “${search.trim()}”.` : 'Nothing to request right now.'}
          </Text>
        ) : (
          [...groups.entries()].map(([categoryId, g]) => (
            <View key={categoryId} className="gap-[12px]">
              <View className="flex-row items-center justify-between gap-[8px]">
                <View className="shrink">
                  <ConsoleSectionHead title={g.name} />
                </View>
                <View className="rounded-full bg-lhlBrandTint px-[8px] py-[4px]">
                  <Text className="font-roboto text-[12px] text-lhlAccent">
                    {g.points} pts each
                  </Text>
                </View>
              </View>
              <ConsoleGroup>
                {g.rows.map((r) => (
                  <Pressable
                    key={r.event.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${r.event.title}, ${r.photo_required ? 'photo proof needed' : 'missed check-in'}`}
                    onPress={() => router.push(`/org/${orgId}/points/request/${r.event.id}`)}
                    className="flex-row items-center gap-[12px] px-[16px] py-[12px]"
                  >
                    <View className="flex-1 gap-[2px]">
                      <Text
                        numberOfLines={1}
                        className="font-roboto-semibold text-[16px] text-lhlInk"
                      >
                        {r.event.title}
                      </Text>
                      <Text
                        numberOfLines={1}
                        className="font-roboto text-[14px] text-lhlSecondaryTextGrey"
                      >
                        {[
                          shortEventDate(r.event.start_datetime),
                          r.kind === 'photo_proof' ? 'Photo proof needed' : 'Missed check-in',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Text>
                    </View>
                    <ChevronRightIcon width={18} height={18} color={colors.inkSecondary} />
                  </Pressable>
                ))}
              </ConsoleGroup>
            </View>
          ))
        )}

        <Text className="font-roboto text-[14px] text-lhlSecondaryTextGrey">
          Can’t find an event? Ask an officer to add it.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}
