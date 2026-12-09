// Insights tab of the org console (LOOP-361).
//
// This is the console's old Analytics tab, moved here unchanged when the
// console went from three tabs to six: the engagement chart over the per-event
// performance cards, with the local search over the event picker. The Insights
// redesign (Figma 10463:37176 / Event Insights 10463:41992) is its own ticket;
// until it lands, keeping the working tab beats an empty one.
//
// The selected event is lifted to the console so the Events tab's Past card
// can open Insights already scoped to that event ("Insights" button, LOOP-365
// and the brief's default: the Past row's Insights opens this tab for it).

import EngagementChart, {
  buildWeeklySeries,
  type WeeklyRow,
} from '@/app/components/org/EngagementChart';
import TextInputField from '@/app/components/inputs/TextInputField';
import { api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
import { useQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';

interface AnalyticsResponse {
  weekly: WeeklyRow[];
  events: {
    id: number;
    title: string;
    view_count: number;
    rsvp_count: number;
    save_count: number;
    conversion_rate: number;
  }[];
}

export default function OrgInsightsTab({
  orgId,
  token,
  eventFilter,
  onEventFilterChange,
}: {
  orgId: number;
  token: string | null;
  eventFilter: 'all' | number;
  onEventFilterChange: (filter: 'all' | number) => void;
}) {
  const colors = useThemeColors();
  const [search, setSearch] = useState('');

  const analytics = useQuery({
    queryKey: orgKeys.analytics(orgId, String(eventFilter)),
    queryFn: () =>
      api.get<AnalyticsResponse>(`/orgs/${orgId}/analytics?event_id=${eventFilter}`, { token }),
    enabled: !!token && Number.isFinite(orgId),
  });

  const weekly = useMemo(
    () => buildWeeklySeries(analytics.data?.weekly ?? []),
    [analytics.data?.weekly],
  );

  /**
   * The event picker and performance cards, narrowed by the local search box.
   *
   * Substring match rather than the fuzzy scorer in app/lib/localSearch: these
   * are the org's own event titles, which the person searching wrote, so they
   * are typing a prefix they remember rather than guessing at a name.
   *
   * The currently selected event is NOT force-kept in the list. Typing a query
   * that excludes it hides its pill while `eventFilter` still points at it, so
   * the chart keeps showing the event whose pill just scrolled out of view —
   * the same thing that happens when the strip scrolls, and clearing the
   * search brings the pill straight back.
   */
  const visible = useMemo(() => {
    const rows = analytics.data?.events ?? [];
    const needle = search.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((event) => event.title.toLowerCase().includes(needle));
  }, [analytics.data?.events, search]);

  return (
    <View>
      <Text className="font-roboto-semibold text-[16px] text-lhlInk">Event Performance</Text>

      {/* Only the search is built. GET /orgs/:orgId/analytics takes one
          parameter, `event_id`; chips and a sort would need server work, and
          controls that do nothing are worse than one that works. Filtering is
          local because the response already carries every event. */}
      <View className="mt-[10px]">
        <TextInputField
          value={search}
          onChangeText={setSearch}
          placeholder="Search events..."
          autoCapitalize="none"
          autoCorrect={false}
          borderRadius={8}
          clearable
          leftIcon={<LhlSearchIcon size={14} color={colors.inkSecondary} />}
        />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="mt-[10px]"
        contentContainerStyle={{ gap: 8 }}
      >
        <FilterPill
          label="All events"
          selected={eventFilter === 'all'}
          onPress={() => onEventFilterChange('all')}
        />
        {visible.map((e) => (
          <FilterPill
            key={e.id}
            label={e.title}
            selected={eventFilter === e.id}
            onPress={() => onEventFilterChange(e.id)}
          />
        ))}
      </ScrollView>

      {analytics.isLoading ? (
        <ActivityIndicator className="mt-[20px]" color={colors.brand} />
      ) : (
        <>
          <View className="mt-[16px] rounded-[12px] border border-lhlMutedBorder bg-lhlSurface p-[12px]">
            <EngagementChart data={weekly} />
          </View>

          <View className="mt-[16px]">
            {visible.length === 0 ? (
              <Text className="font-roboto mt-[10px] text-center text-[12px] text-lhlSecondaryTextGrey">
                {search.trim() ? 'No events match that search.' : 'No events to report on yet.'}
              </Text>
            ) : (
              visible.map((e) => (
                <View
                  key={e.id}
                  className="mb-[10px] rounded-[10px] border border-lhlMutedBorder bg-lhlSurface px-[12px] py-[10px]"
                >
                  <Text numberOfLines={1} className="font-roboto-semibold text-[13px] text-lhlInk">
                    {e.title}
                  </Text>
                  <View className="mt-[8px] flex-row justify-between">
                    {[
                      ['Views', e.view_count.toLocaleString()],
                      ['Going', e.rsvp_count.toLocaleString()],
                      ['Saved', e.save_count.toLocaleString()],
                      ['Conv.', `${e.conversion_rate}%`],
                    ].map(([label, value]) => (
                      <View key={label} className="items-center">
                        <Text className="font-roboto-semibold text-[13px] text-lhlInk">
                          {value}
                        </Text>
                        <Text className="font-roboto text-[10px] text-lhlSecondaryTextGrey">
                          {label}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ))
            )}
          </View>
        </>
      )}
    </View>
  );
}

function FilterPill({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className={`rounded-full border px-[12px] py-[6px] ${
        selected ? 'border-lhlInk bg-lhlInk' : 'border-lhlMutedBorder bg-lhlSurface'
      }`}
    >
      <Text
        numberOfLines={1}
        className={`font-roboto-medium max-w-[120px] text-[11px] ${
          selected ? 'text-lhlSurface' : 'text-lhlSecondaryTextGrey'
        }`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
