import * as haptics from '@/app/lib/haptics';
// Gesture-handler's ScrollView for the carousel, so swiping through the cards
// scrolls them rather than starting Explore's list/map swipe (useSwipeSwitch).
import { ScrollView as GHScrollView } from 'react-native-gesture-handler';
import type { ApiEvent } from '@/app/components/EventCard';
import EventFlyerPlaceholder from '@/app/components/EventFlyerPlaceholder';
import { OVERLAY_TEXT } from '@/app/components/home/overlay';
import { formatDay, formatMonthDay, formatTime } from '@/app/components/home/when';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import { FONT, TYPE } from '@/app/lib/typography';
import { useRouter } from 'expo-router';
import { eventHref } from '@/app/lib/signals';
import { CaretRightIcon } from 'phosphor-react-native';
import { useState } from 'react';
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

/**
 * The "TRENDING THIS WEEK" carousel (LOOP-292, a carousel since LOOP-273):
 * big campus-wide events such as home games, career fairs and festivals, the
 * same for everyone. Wide photo cards, each with a POPULAR (or FEATURED) tag,
 * the title, and "Tonight • 7:00 PM • UT Main Mall".
 *
 * Card values are the Figma `featured-section`. The two fills below are fixed
 * in both themes on purpose, like Home's overlay colours: they sit on a photo
 * that is not themed.
 */
const HERO_HEIGHT = 206;
const HERO_SCRIM = 'rgba(2,11,18,0.55)'; // theme-exempt: darkens the photo for the title
const BADGE_FILL = 'rgba(242,165,111,0.38)'; // theme-exempt: translucent orange tag on a photo

/** Cards in the carousel. Matches the server's WEEKLY_TOP_SIZE (lib/homeSelection.ts). */
export const TRENDING_CAROUSEL_SIZE = 5;
// How much of the next card shows at the right edge, so it reads as swipeable.
const NEXT_CARD_PEEK = 28;
const CARD_GAP = 12;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/**
 * This week's events from Explore's ranked feed (LOOP-292), in the feed's order.
 *
 * The feed keeps an event until a week AFTER it ends (expires_at = end + 7d),
 * so its first entry can be long over. This drops anything that has ended and
 * anything starting more than a week out. The feed's ranking is personalised,
 * so on its own "trending" here means "top of your ranked feed", not a global
 * count. Only used now when the Worker predates weeklyTop; see trendingEvents().
 */
export function trendingThisWeek(events: ApiEvent[], now: Date): ApiEvent[] {
  const nowMs = now.getTime();
  return events.filter((event) => {
    const start = Date.parse(event.start_datetime);
    if (Number.isNaN(start)) return false;
    const end = event.end_datetime ? Date.parse(event.end_datetime) : start;
    return (Number.isNaN(end) ? start : end) >= nowMs && start <= nowMs + WEEK_MS;
  });
}

/**
 * Everything "Trending this week" lists, in order. The carousel shows the first
 * TRENDING_CAROUSEL_SIZE; "See all" (view-all.tsx) shows all of it. Both read
 * this one function; the carousel shows the first imaged ones (see the component).
 *
 * It is GET /feed/explore's `weeklyTop` and nothing else (LOOP-273). That list
 * holds big campus-wide events (featured, athletics, career fairs and so on)
 * and is the same for everyone. It is deliberately NOT padded with the
 * viewer's own feed: a quiet week shows fewer cards, or none, rather than
 * slipping personalized events into a slot meant for campus-wide ones.
 *
 * Only a Worker from before weeklyTop, where the field is missing entirely,
 * falls back to the old list, this week's events from the ranked feed.
 */
export function trendingEvents(
  res: { events: ApiEvent[]; weeklyTop?: ApiEvent[] },
  now: Date,
): ApiEvent[] {
  return res.weeklyTop ?? trendingThisWeek(res.events, now);
}

/** "Tonight", "Today", "Tomorrow", or "Sat 8/21". Started already reads "Happening now". */
function dayLabel(iso: string, now: Date): string {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return '';
  if (start.getTime() <= now.getTime()) return 'Happening now';

  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Rounded: a day is 23 or 25 hours across a DST change.
  const days = Math.round((dayStart(start) - dayStart(now)) / DAY_MS);
  if (days === 0) return start.getHours() >= 17 ? 'Tonight' : 'Today';
  if (days === 1) return 'Tomorrow';
  return `${formatDay(iso)} ${formatMonthDay(iso)}`;
}

type Props = {
  events: ApiEvent[];
  now: Date;
  onSeeAll: () => void;
};

export default function ExploreTrendingHero({ events, now, onSeeAll }: Props) {
  const colors = useThemeColors();
  // Only events with a real flyer. The hero is a photo card, and an event with
  // no image_url fell back to the generated placeholder under the title, which
  // read as a broken card at the top of Explore. They still appear in See all
  // (view-all.tsx), so the carousel is now the head of the IMAGED part of that
  // list rather than of the whole list.
  const cards = events
    .filter((event) => !!event.image_url?.trim())
    .slice(0, TRENDING_CAROUSEL_SIZE);

  // Card width follows the space the list gives us rather than the window, so
  // it stays right on web, tablets and split screen. 0 until the first layout,
  // when nothing is drawn yet.
  const [trackWidth, setTrackWidth] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  // One card fills the row. With more, each is a little narrower so the next
  // one peeks in from the right.
  const cardWidth = cards.length > 1 ? trackWidth - NEXT_CARD_PEEK : trackWidth;
  const step = cardWidth + CARD_GAP;

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (step <= 0) return;
    const index = Math.round(e.nativeEvent.contentOffset.x / step);
    setActiveIndex(Math.max(0, Math.min(cards.length - 1, index)));
  };

  if (cards.length === 0) return null;

  return (
    <View style={{ marginBottom: 20 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 12,
        }}
      >
        <Text accessibilityRole="header" style={[TYPE.sectionTitle, { color: colors.ink }]}>
          TRENDING THIS WEEK
        </Text>
        <Pressable
          onPress={() => {
            haptics.tap();
            onSeeAll();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="See all trending events"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}
        >
          <Text style={[TYPE.sectionLink, { color: colors.accent }]}>See all</Text>
          <CaretRightIcon size={14} color={colors.accent} weight="bold" />
        </Pressable>
      </View>

      <View onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}>
        {trackWidth > 0 ? (
          <GHScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            // Snap a card at a time. decelerationRate "fast" stops a flick on
            // the next card instead of coasting past several.
            snapToInterval={step}
            snapToAlignment="start"
            decelerationRate="fast"
            disableIntervalMomentum
            onScroll={onScroll}
            scrollEventThrottle={32}
            // Room below the cards for their shadow, which the scroll view
            // would otherwise clip. elevation.featured reaches ~12pt below a
            // card (4pt offset + half its 16pt blur); the negative margin
            // gives that room back so the layout below doesn't move.
            contentContainerStyle={{ gap: CARD_GAP, paddingBottom: 14 }}
            style={{ marginBottom: -8 }}
          >
            {cards.map((event, i) => (
              <TrendingCard
                key={event.id}
                event={event}
                now={now}
                width={cardWidth}
                position={`${i + 1} of ${cards.length}`}
              />
            ))}
          </GHScrollView>
        ) : (
          <View style={{ height: HERO_HEIGHT + 6 }} />
        )}
      </View>

      {cards.length > 1 ? (
        // Page dots: where you are, and that there is more to swipe to.
        <View
          style={{ flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: 10 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {cards.map((event, i) => (
            <View
              key={event.id}
              style={{
                width: i === activeIndex ? 16 : 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: i === activeIndex ? colors.accent : colors.borderSoft,
              }}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function TrendingCard({
  event,
  now,
  width,
  position,
}: {
  event: ApiEvent;
  now: Date;
  width: number;
  position: string;
}) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();

  const flyerUri = event.image_url?.trim();
  const [failedFlyerUri, setFailedFlyerUri] = useState<string>();

  const when = [
    dayLabel(event.start_datetime, now),
    formatTime(event.start_datetime),
    event.location_short,
  ]
    .filter(Boolean)
    .join(' • ');

  // Hand-picked events (events.is_featured) say so. Everything else in the
  // carousel is here on engagement, which is what POPULAR always claimed.
  const badge = event.is_featured ? 'FEATURED' : 'POPULAR';

  return (
    // Shadow on the outer view, clipping on the inner one. The split dates from
    // the iOS shadow* props, which a view with overflow: 'hidden' drops;
    // boxShadow does not, but the split is harmless and left as it was.
    // featured: this carousel is Explore's one hero card.
    <View
      style={{
        width,
        borderRadius: 16,
        backgroundColor: colors.placeholder,
        ...elevation.featured,
      }}
    >
      <Pressable
        onPress={() => {
          haptics.tap();
          router.push(eventHref(event.id, 'explore'));
        }}
        accessibilityRole="button"
        accessibilityLabel={`${when ? `${event.title}, ${when}` : event.title}. Trending, ${position}`}
        style={{
          height: HERO_HEIGHT,
          borderRadius: 16,
          overflow: 'hidden',
          justifyContent: 'space-between',
          paddingTop: 16,
          paddingLeft: 16,
          paddingRight: 20,
          paddingBottom: 20,
        }}
      >
        {flyerUri && flyerUri !== failedFlyerUri ? (
          <Image
            accessible={false}
            importantForAccessibility="no"
            source={{ uri: flyerUri }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            onError={() => setFailedFlyerUri(flyerUri)}
          />
        ) : (
          <EventFlyerPlaceholder seed={event.id} variant="fractalGlass" />
        )}
        <View
          style={[StyleSheet.absoluteFill, { backgroundColor: HERO_SCRIM }]}
          pointerEvents="none"
        />

        <View
          style={{
            alignSelf: 'flex-start',
            borderRadius: 999,
            backgroundColor: BADGE_FILL,
            paddingHorizontal: 8,
            paddingVertical: 3.5,
          }}
        >
          {/* On-image sizes are FlyerCard's (pill Medium 11, title Bold 18/22,
              meta 13), so the hero and Home's flyers read as one card style. */}
          <Text style={{ fontFamily: FONT.medium, fontSize: 11, color: OVERLAY_TEXT }}>
            {badge}
          </Text>
        </View>

        <View style={{ gap: 4 }}>
          <Text
            style={{ fontFamily: FONT.bold, fontSize: 18, lineHeight: 22, color: OVERLAY_TEXT }}
            numberOfLines={2}
          >
            {event.title}
          </Text>
          {when ? (
            <Text
              style={{ fontFamily: FONT.regular, fontSize: 13, color: OVERLAY_TEXT }}
              numberOfLines={1}
            >
              {when}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}
