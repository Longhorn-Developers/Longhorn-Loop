import { ApiEvent } from '@/app/components/EventCard';
import Spinner from '@/app/components/Spinner';
import ExploreInterestGrid, {
  type InterestTile,
} from '@/app/components/explore/ExploreInterestsGrid';
import { trendingEvents } from '@/app/components/explore/ExploreTrendingHero';
import FlyerCard from '@/app/components/home/FlyerCard';
import OrgsForYouList from '@/app/components/orgs/OrgsForYouList';
import { useOnboarding } from '@/app/context/OnboardingContext';
import { api } from '@/app/lib/api';
import { INTEREST_CATEGORIES } from '@/app/lib/interestCategories';
import { events as eventsKeys, feed as feedKeys } from '@/app/lib/queryKeys';
import { MIN_TAP_TARGET } from '@/app/lib/sizing';
import { useThemeColors } from '@/app/lib/themeColors';
import { useTabBarOverlap } from '@/app/lib/glassTabBar';
import { useGoToTab } from '@/app/lib/openInTabs';
import { useSavedEvents } from '@/app/lib/useSavedEvents';
import ArrowLeftIcon from '@/assets/images/arrow-left.svg';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  FlatList,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import FadeInOnOpen from '@/app/components/FadeInOnOpen';

type EventsListResponse = { events: ApiEvent[] };
type FeedHomeSections = { sections: { key: string; events: ApiEvent[] }[] };

// Page inset and the gap between the two columns.
const GUTTER = 20;
const COLUMN_GAP = 12;

function readInterestTiles(rawCounts?: string): InterestTile[] {
  if (!rawCounts) return [];

  try {
    const pairs: unknown = JSON.parse(rawCounts);
    if (!Array.isArray(pairs)) return [];

    return pairs.flatMap((pair) => {
      if (!Array.isArray(pair)) return [];

      const [id, count] = pair;
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
        return [];
      }

      const category = INTEREST_CATEGORIES.find((item) => item.id === id);
      return category ? [{ ...category, count }] : [];
    });
  } catch {
    return [];
  }
}

export default function ViewAllScreen() {
  const colors = useThemeColors();
  const tabBarOverlap = useTabBarOverlap();
  const router = useRouter();
  const goToTab = useGoToTab();
  const { width: screenWidth } = useWindowDimensions();
  // Home carousels pass `bucketId` (ranked feed). A legacy `search` param is
  // still honored for any caller building a raw /events query.
  //
  // `section=upcoming` is Home's Upcoming row, which is not a bucket and has no
  // endpoint of its own. It reads the Upcoming section out of GET /feed/home —
  // the same request, and the same cache entry, Home already made — so it shows
  // exactly the events in the row (up to 10), not a longer list.
  const { title, bucketId, section, search, interestCounts } = useLocalSearchParams<{
    title: string;
    bucketId?: string;
    section?: string;
    search?: string;
    interestCounts?: string;
  }>();
  const upcoming = section === 'upcoming';
  const trending = section === 'trending';
  const interests = section === 'interests';
  // Home's Orgs For You row. Orgs, not events, so it has its own list
  // (OrgsForYouList) and none of the event queries below run for it.
  const orgs = section === 'orgs';
  const { data } = useOnboarding();
  const token = data.token || null;
  const { savedIds, toggleSave: handleToggleSave } = useSavedEvents(token);

  // Upcoming: Home's feed, shared with Home (same key, same fetch), narrowed to
  // the Upcoming section. `select` does the narrowing so the cached value stays
  // the whole response Home expects.
  const upcomingQuery = useQuery({
    queryKey: feedKeys.home(),
    queryFn: () => api.get<FeedHomeSections>('/feed/home', { token }),
    select: (home): EventsListResponse => ({
      events: home.sections.find((s) => s.key === 'upcoming')?.events ?? [],
    }),
    enabled: upcoming,
    staleTime: 30_000,
  });

  // Trending: Explore's own feed request (same key, same fetch), narrowed with
  // the same function Explore's carousel uses, so the carousel is the head of
  // this list: the weekly top first, then the rest of this week (LOOP-273).
  const trendingQuery = useQuery({
    queryKey: feedKeys.explore({ limit: '100' }),
    queryFn: () =>
      api.get<EventsListResponse & { weeklyTop?: ApiEvent[] }>('/feed/explore?limit=100', {
        token,
      }),
    select: (res): EventsListResponse => ({
      events: trendingEvents(res, new Date()),
    }),
    enabled: trending,
    staleTime: 30_000,
  });

  // Everything else: one bucket's ranked list, or a raw /events query.
  const listQuery = useQuery({
    queryKey: bucketId
      ? feedKeys.bucket(bucketId)
      : eventsKeys.list({ filter: `view-all-${search}` }),
    queryFn: () =>
      bucketId
        ? api.get<EventsListResponse>(`/feed/bucket/${bucketId}?limit=50`, { token })
        : api.get<EventsListResponse>(`/events?${search}&limit=50`, { token }),
    enabled: !upcoming && !trending && !interests && !orgs,
    staleTime: 30_000,
  });

  const eventsQuery = upcoming ? upcomingQuery : trending ? trendingQuery : listQuery;
  const events = eventsQuery.data?.events ?? [];

  // Two flyer cards across, the same card Home's rows use. Sized from the screen
  // rather than flex-filled so a lone card on an odd last row stays one column
  // wide instead of stretching across the page.
  const cardWidth = Math.floor((screenWidth - GUTTER * 2 - COLUMN_GAP) / 2);

  // Keying the list on what was asked for remounts it per section, so every
  // open starts at the top. It mattered most when See all was a tab that
  // stayed mounted between visits (open Career's See all after scrolling
  // Upcoming's and it started halfway down); it is a pushed screen now, but a
  // param change on a screen that is already showing still reuses it.
  const openKey = [section, bucketId, search, title].join('|');

  // Back, with somewhere to go if this was opened without history (a deep link).
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/home'));

  return (
    // No bottom edge: this screen lives inside the tab navigator now, and the tab
    // bar already clears the home indicator. Adding the inset here as well would
    // leave a band of empty space between the grid and the bar.
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right']}
    >
      {/* Pinned: the arrow stays put while the grid scrolls under it, so the way
          out is never a long scroll back to the top (LOOP-283). The title below
          scrolls with the content. */}
      <View style={{ paddingHorizontal: GUTTER, paddingTop: 12, paddingBottom: 8 }}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={goBack}
          hitSlop={12}
          style={{ alignSelf: 'flex-start' }}
        >
          <ArrowLeftIcon width={28} height={28} color={colors.ink} />
        </TouchableOpacity>
      </View>

      {orgs ? (
        <OrgsForYouList
          key={openKey}
          token={token}
          bottomInset={32 + tabBarOverlap}
          header={
            <Text
              accessibilityRole="header"
              style={{
                fontFamily: 'Roboto-Flex-Bold',
                fontSize: 28,
                color: colors.ink,
                marginTop: 8,
                marginBottom: 4,
              }}
            >
              {title || 'Orgs For You'}
            </Text>
          }
        />
      ) : interests ? (
        <ScrollView
          key={openKey}
          contentContainerStyle={{ paddingHorizontal: GUTTER, paddingBottom: 32 + tabBarOverlap }}
        >
          <Text
            accessibilityRole="header"
            style={{
              fontFamily: 'Roboto-Flex-Bold',
              fontSize: 28,
              color: colors.ink,
              marginTop: 8,
              marginBottom: 16,
            }}
          >
            Browse by Interest
          </Text>
          <ExploreInterestGrid
            tiles={readInterestTiles(interestCounts)}
            // Explore may be UNDER this screen (See all opened from Explore),
            // so this is goToTab, not router.navigate — see useGoToTab.
            onSelect={(id) => goToTab('explore', { interest: id })}
          />
        </ScrollView>
      ) : eventsQuery.isPending ? (
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <Spinner />
        </View>
      ) : eventsQuery.isError ? (
        // A failed request is not "no events". This used to fall through to the
        // empty message, so a server error read as an empty category.
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 40 }}>
          <Text style={{ fontSize: 16, color: colors.inkMuted, textAlign: 'center' }}>
            Something went wrong loading events.
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => eventsQuery.refetch()}
            // Drawn at the 44pt floor (app/lib/sizing.ts); padding 8 around a
            // 16pt line came to ~35. marginTop 12 -> 8 keeps the label in place.
            style={{
              marginTop: 8,
              paddingHorizontal: 8,
              minHeight: MIN_TAP_TARGET,
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontSize: 16, color: colors.accent }}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : events.length === 0 ? (
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 40 }}>
          <Text style={{ fontSize: 16, color: colors.inkMuted, textAlign: 'center' }}>
            {upcoming
              ? 'No upcoming events right now.'
              : trending
                ? 'Nothing trending this week.'
                : 'No events found in this category right now.'}{' '}
          </Text>
        </View>
      ) : (
        <FadeInOnOpen style={{ flex: 1 }}>
          <FlatList
            key={openKey}
            data={events}
            // Redraw cells when saved state changes, or a bookmark tap never
            // fills the icon (see the same line in home.tsx).
            extraData={savedIds}
            numColumns={2}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: GUTTER,
              paddingBottom: 32 + tabBarOverlap,
              gap: COLUMN_GAP,
            }}
            columnWrapperStyle={{ gap: COLUMN_GAP }}
            keyExtractor={(item) => `${item.source}-${item.source_event_id}`}
            ListHeaderComponent={
              <Text
                accessibilityRole="header"
                style={{
                  fontFamily: 'Roboto-Flex-Bold',
                  fontSize: 28,
                  color: colors.ink,
                  marginTop: 8,
                  marginBottom: 8,
                }}
              >
                {title || 'Events'}
              </Text>
            }
            renderItem={({ item }) => (
              <FlyerCard
                item={item}
                width={cardWidth}
                isSaved={savedIds.has(item.id)}
                onToggleSave={handleToggleSave}
              />
            )}
          />
        </FadeInOnOpen>
      )}
    </SafeAreaView>
  );
}
