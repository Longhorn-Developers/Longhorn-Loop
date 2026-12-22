// The inline route card on the event detail screen: a short map framed on the
// viewer-to-venue line, then the venue name, "6 min walk · 0.3 mi" and a
// Directions button. It is what EventLocationMapModal used to be the only way
// to see; the modal is still there behind the info card's location row for a
// full, pannable map.
//
// The route is a straight line and the walk time is distance at a fixed pace
// (see useEventLocation). The design draws a street-following path with a
// routed time; that needs a Directions API this app doesn't have, so what is
// shown is an estimate, and Directions hands off to Maps for the real route.

import type { ApiEvent } from '@/app/components/EventCard';
import { RowButton } from '@/app/components/event/InfoRow';
import EventLocationMap from '@/app/components/modals/EventLocationMap';
import { type Elevation, useElevation } from '@/app/lib/elevation';
import { MIN_TAP_TARGET } from '@/app/lib/sizing';
import { useThemeColors, type ThemeColors } from '@/app/lib/themeColors';
import { formatMiles, type EventLocation } from '@/app/lib/useEventLocation';
import DirectionsIcon from '@/assets/images/directions.svg';
import React, { useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

interface EventRouteCardProps {
  event: ApiEvent;
  location: EventLocation;
}

export default function EventRouteCard({ event, location }: EventRouteCardProps) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors, elevation), [colors, elevation]);
  const {
    coord,
    resolving,
    user,
    locating,
    meters,
    walkMinutes,
    requestUserLocation,
    openInMaps,
    hasLocation,
  } = location;

  // Nothing to show: an online event (its "location" is a meeting link), or an
  // event with no address at all — the info card already says "Location TBD".
  if (!hasLocation) return null;

  // There IS an address but it couldn't be put on a map. Most scraped events
  // carry no coordinates (LOOP-275), and the address can still fail to resolve,
  // so this is a common state, not an error. Rather than a card that
  // disappears — or an empty grey frame — it collapses to the footer alone:
  // the venue, a plain statement that there is no map, and Directions, which
  // still works because Maps takes the address text when there is no
  // coordinate (see openInMaps).
  const unplaced = !resolving && !coord;

  const venueName = event.location_short || event.location_full || event.title;

  return (
    <View style={styles.card}>
      {unplaced ? null : (
        <View style={styles.mapFrame}>
          {coord ? (
            <EventLocationMap
              event={coord}
              label={venueName}
              user={user}
              showRoute={user != null}
              variant="inline"
              walkMinutes={walkMinutes}
            />
          ) : (
            <View style={styles.mapLoading}>
              <ActivityIndicator color={colors.brand} />
            </View>
          )}
        </View>
      )}

      <View style={styles.footer}>
        <View style={{ flex: 1 }}>
          <Text style={styles.venue} numberOfLines={1}>
            {venueName}
          </Text>
          {unplaced ? (
            <Text style={[styles.detail, { color: colors.inkMuted }]}>
              Map unavailable for this location
            </Text>
          ) : walkMinutes != null && meters != null ? (
            <Text style={styles.detail}>
              {walkMinutes} min walk · {formatMiles(meters)}
            </Text>
          ) : (
            // Without a position there is nothing to compute. Asking is a tap,
            // not something the screen does on open: see autoLocate in
            // useEventLocation for why the OS prompt isn't raised unprompted.
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Show walking time from your location"
              onPress={requestUserLocation}
              disabled={locating || !coord}
              // A bare text link drawn at the 44pt floor (app/lib/sizing.ts),
              // not a 19pt line + 6 slop (31). The -12 tucks the band's top
              // under the venue line (same column, so Android still routes the
              // touch) and keeps the label where it sat.
              style={{
                minHeight: MIN_TAP_TARGET,
                justifyContent: 'center',
                alignSelf: 'flex-start',
                marginTop: -12,
              }}
            >
              <Text style={[styles.detail, { color: colors.accent }]}>
                {locating ? 'Finding you…' : 'Show walking time'}
              </Text>
            </Pressable>
          )}
        </View>

        <RowButton
          label="Directions"
          accessibilityLabel="Get walking directions"
          // Same solid blue as Add to GCal: both hand off to another app, and
          // matching them makes "this leaves Loop" read as one kind of action.
          // theme-exempt: the glyph sits on the filled blue button, white in both themes
          icon={<DirectionsIcon width={16} height={16} color="#FFFFFF" />}
          tone="info"
          onPress={() => openInMaps('directions')}
        />
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors, elevation: Elevation) =>
  StyleSheet.create({
    // Same surface as the info and About cards: raised off the sheet, which
    // is itself the card colour.
    card: {
      backgroundColor: c.surfaceRaised,
      borderRadius: 12,
      marginBottom: 16,
      overflow: 'hidden',
      ...elevation.card,
    },
    mapFrame: {
      height: 170,
      backgroundColor: c.surfaceMuted,
    },
    mapLoading: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    venue: {
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: 15,
      color: c.ink,
    },
    detail: {
      fontFamily: 'Roboto-Flex',
      fontSize: 14,
      color: c.ink,
      marginTop: 2,
    },
  });
