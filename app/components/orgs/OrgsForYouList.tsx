// The full "Orgs For You" list, opened from Home's row by See all
// (view-all.tsx, section=orgs). Same source as the row: GET /orgs/search sorted
// by `trending`, here paged instead of capped at ten. The recommendation logic
// is still to come (see OrgsForYouRow's header); when it lands, the request
// below changes along with the row's.
//
// Rows are the Orgs tab's "Your Orgs" rows (MyOrgsPanel): RowCard, a 44pt
// logo, name with a FOLLOWING badge when the viewer already follows the org,
// "category · followers" underneath, and a chevron. Tapping opens the org's
// profile, where Follow lives.

import Spinner from '@/app/components/Spinner';
import { followerLabel } from '@/app/components/explore/OrgResultRow';
import { RelationBadge } from '@/app/components/orgs/MyOrgsPanel';
import { OrgLogo, RowCard } from '@/app/components/orgs/OrgsUi';
import { api } from '@/app/lib/api';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import { CONTROL_LABEL, MIN_TAP_TARGET } from '@/app/lib/sizing';
import { TYPE } from '@/app/lib/typography';
import { ChevronRightIcon } from '@/assets/icons/LhlOrgsIcons';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import type { ReactElement } from 'react';
import { ActivityIndicator, FlatList, Text, TouchableOpacity, View } from 'react-native';

interface ForYouOrg {
  id: number;
  name: string;
  profile_picture: string | null;
  category: string | null;
  follower_count: number;
  is_following?: boolean;
}

interface Page {
  organizations: ForYouOrg[];
  nextCursor: string | null;
}

const PAGE_SIZE = 30;

export default function OrgsForYouList({
  token,
  header,
  bottomInset,
}: {
  token: string | null;
  /** The page title, scrolled with the list like the events See all. */
  header: ReactElement;
  bottomInset: number;
}) {
  const colors = useThemeColors();
  const router = useRouter();

  const list = useInfiniteQuery({
    queryKey: orgKeys.forYouAll(),
    queryFn: ({ pageParam }) =>
      api.get<Page>(
        `/orgs/search?sort=trending&limit=${PAGE_SIZE}${
          pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''
        }`,
        { token },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !!token,
  });
  const orgs = list.data?.pages.flatMap((p) => p.organizations) ?? [];

  if (list.isPending) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <Spinner />
      </View>
    );
  }

  if (list.isError) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 40 }}>
        <Text style={[TYPE.body, { color: colors.inkMuted, textAlign: 'center' }]}>
          Something went wrong loading orgs.
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => list.refetch()}
          // 44 tall and a 14 label: the floor for a text button (app/lib/sizing.ts).
          style={{
            marginTop: 12,
            minHeight: MIN_TAP_TARGET,
            justifyContent: 'center',
            paddingHorizontal: 8,
          }}
        >
          <Text style={[TYPE.body, { fontSize: CONTROL_LABEL.control, color: colors.accent }]}>
            Try again
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <FlatList
      data={orgs}
      keyExtractor={(o) => String(o.id)}
      showsVerticalScrollIndicator={false}
      // 12 between rows, as in Your Orgs.
      contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: bottomInset, gap: 12 }}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <Text style={[TYPE.body, { color: colors.inkMuted, textAlign: 'center', marginTop: 40 }]}>
          No orgs to suggest right now.
        </Text>
      }
      onEndReached={() => {
        if (list.hasNextPage && !list.isFetchingNextPage) list.fetchNextPage();
      }}
      onEndReachedThreshold={0.5}
      ListFooterComponent={
        list.isFetchingNextPage ? (
          <ActivityIndicator color={colors.accent} style={{ paddingVertical: 12 }} />
        ) : undefined
      }
      renderItem={({ item }) => {
        const subtitle = [item.category, followerLabel(item.follower_count)]
          .filter(Boolean)
          .join(' · ');
        return (
          <RowCard
            accessibilityLabel={item.name}
            onPress={() => router.push(`/org/${item.id}/profile`)}
          >
            <OrgLogo name={item.name} uri={item.profile_picture} size={44} />
            <View className="flex-1 gap-[2px]">
              <View className="flex-row items-center gap-[8px]">
                <Text numberOfLines={1} style={TYPE.cardTitle} className="shrink text-lhlInk">
                  {item.name}
                </Text>
                {item.is_following ? <RelationBadge relation="following" /> : null}
              </View>
              {subtitle ? (
                <Text numberOfLines={1} style={TYPE.body} className="text-lhlSecondaryTextGrey">
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <ChevronRightIcon size={18} color={colors.ink} />
          </RowCard>
        );
      }}
    />
  );
}
