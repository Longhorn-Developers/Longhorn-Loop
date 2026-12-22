// The "Spotlight" block at the top of Home: three events, one tall card on the
// left and two stacked on the right.
//
// DELIBERATELY NOT A GRID. The asymmetry is the redesign: Home used to be rows
// of identically sized cards, which testers described as "scrolling for
// audiobooks or playlists", and the fix is that size now carries meaning — the
// big card is the pick. So there are exactly three fixed slots, in a fixed
// arrangement, and this takes no column count or item-size props. Fewer than
// three events renders nothing rather than a mosaic with a hole in it, and
// extras beyond three are ignored.
//
// Which three events, and in what order (slot 0 is the tall card), is the
// caller's decision — the "weekly top" ranking is still open (LOOP-273).

import * as haptics from '@/app/lib/haptics';
import type { ApiEvent } from '@/app/components/EventCard';
import EventFlyerPlaceholder from '@/app/components/EventFlyerPlaceholder';
import CaptionScrim from '@/app/components/home/CaptionScrim';
import { DIM, OVERLAY_TEXT, OVERLAY_TEXT_SHADOW, PILL_FILL } from '@/app/components/home/overlay';
import { formatDay, formatTime } from '@/app/components/home/when';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors, type ThemeColors } from '@/app/lib/themeColors';
import { useRouter } from 'expo-router';
import { eventHref } from '@/app/lib/signals';
import React, { useMemo } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { MOTION } from '@/app/lib/motion';
import Animated, { FadeIn } from 'react-native-reanimated';

// Whole block height, and the gap between slots. The right-hand cards are each
// half of the height minus one gap.
const MOSAIC_HEIGHT = 190;
const GAP = 10;

/** "Sat · 1:00 PM" */
function formatWhen(iso: string): string {
  const day = formatDay(iso);
  return day ? `${day} · ${formatTime(iso)}` : '';
}

/** The corner tag: first category, else first classifier tag, else none. */
function tagFor(event: ApiEvent): string | null {
  const label = event.categories?.[0]?.name?.trim() || event.tags?.[0]?.trim();
  return label ? label.toUpperCase() : null;
}

function SpotlightCard({ event, large }: { event: ApiEvent; large: boolean }) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const elevation = useElevation();
  const router = useRouter();
  const tag = tagFor(event);
  const when = formatWhen(event.start_datetime);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={when ? `${event.title}, ${when}` : event.title}
      onPress={() => {
        haptics.tap();
        router.push(eventHref(event.id, 'home_spotlight'));
      }}
      // elevation.card, the same lift as Home's flyers and compact rows. Not
      // featured: three tiles at once would all claim to lead.
      style={[styles.card, elevation.card]}
    >
      {event.image_url ? (
        <Image
          accessible={false}
          importantForAccessibility="no"
          source={{ uri: event.image_url }}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
        />
      ) : (
        <EventFlyerPlaceholder seed={event.id} tags={event.tags} bucket={event.discovery_bucket} />
      )}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: DIM }]} pointerEvents="none" />
      {/* The compact tiles get the full-card scrim: their text fills nearly the
          whole tile, so the standard bottom fade left the title on bare photo. */}
      <CaptionScrim coverage={large ? 'bottom' : 'full'} />

      {tag ? (
        <View style={styles.tag}>
          <Text style={styles.tagText} numberOfLines={1}>
            {tag}
          </Text>
        </View>
      ) : null}

      <View style={styles.caption}>
        <Text
          style={[styles.title, large ? styles.titleLarge : styles.compactText]}
          numberOfLines={2}
        >
          {event.title}
        </Text>
        {when ? <Text style={[styles.when, large ? null : styles.compactText]}>{when}</Text> : null}
      </View>
    </Pressable>
  );
}

export default function SpotlightMosaic({ events }: { events: ApiEvent[] }) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  if (events.length < 3) return null;
  const [tall, topRight, bottomRight] = events;

  return (
    <Animated.View style={styles.mosaic} entering={FadeIn.duration(MOTION.slow)}>
      {/* Slightly wider than the right column, as in the design (~52 / 48). */}
      <View style={{ flex: 1.1 }}>
        <SpotlightCard event={tall} large />
      </View>
      <View style={{ flex: 1, gap: GAP }}>
        <SpotlightCard event={topRight} large={false} />
        <SpotlightCard event={bottomRight} large={false} />
      </View>
    </Animated.View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    mosaic: {
      flexDirection: 'row',
      height: MOSAIC_HEIGHT,
      gap: GAP,
    },
    card: {
      flex: 1,
      borderRadius: 16,
      overflow: 'hidden',
      backgroundColor: c.placeholder,
    },
    tag: {
      position: 'absolute',
      top: 8,
      left: 8,
      maxWidth: '80%',
      borderRadius: 10,
      backgroundColor: PILL_FILL,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    tagText: {
      color: OVERLAY_TEXT,
      fontFamily: 'Roboto-Flex-Medium',
      fontSize: 11,
      letterSpacing: 0.4,
    },
    // Same 12pt inset as FlyerCard's caption, so titles line up the same way
    // on every image card on Home.
    caption: {
      position: 'absolute',
      left: 12,
      right: 12,
      bottom: 12,
    },
    title: {
      color: OVERLAY_TEXT,
      // 14 / 17 up from 12 / 14 so these read as titles, not captions. SemiBold
      // (it was Bold for a while) to match the carousel cards' titles below; the
      // CaptionScrim is what keeps them readable on a bright photo now.
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: 14,
      lineHeight: 18,
    },
    // Compact tiles only: a soft shadow under the title and time, on top of
    // the full scrim, for the brightest flyers.
    compactText: {
      textShadowColor: OVERLAY_TEXT_SHADOW,
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 2,
    },
    titleLarge: {
      fontSize: 17,
      lineHeight: 21,
    },
    when: {
      color: OVERLAY_TEXT,
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: 12,
      marginTop: 2,
    },
  });
