import type { ApiEvent } from '@/app/components/EventCard';
import type { ThemeColors } from '@/app/lib/themeColors';
import { useThemeColors } from '@/app/lib/themeColors';
import type { EventLocation } from '@/app/lib/useEventLocation';
import React, { useMemo } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import EventLocationMap from './EventLocationMap';
import ModalDialogFrame from './ModalDialogFrame';
import IconButton from '@/app/components/buttons/IconButton';
import { CONTROL_HEIGHT, CONTROL_LABEL } from '@/app/lib/sizing';

interface EventLocationMapModalProps {
  visible: boolean;
  onClose: () => void;
  event: ApiEvent;
  // The screen's location state (venue coordinate, the viewer's position, the
  // walk estimate), NOT a copy of it. The modal used to run its own
  // useEventLocation, so granting location from the modal's distance pill
  // updated only the modal: the route card and the info card behind it stayed on
  // "Show walking time" until the screen was reopened. Sharing one instance
  // means allowing it in either place updates both, and the coordinate is
  // geocoded and backfilled once instead of once per consumer.
  location: EventLocation;
}

export default function EventLocationMapModal({
  visible,
  onClose,
  event,
  location,
}: EventLocationMapModalProps) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const {
    coord,
    resolving,
    user,
    locating,
    walkMinutes,
    requestUserLocation,
    openInMaps,
    hasLocation,
  } = location;

  const locationName = event.location_short || event.location_full || null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* Scrim as a sibling of the card, not a wrapper around it (see
          ModalDialogFrame). The old wrapping Pressable was already marked
          accessible={false}, so VoiceOver could reach the content, but on web
          both it and the card were unlabelled tab stops and the focus trap
          parked focus on the empty scrim. */}
      <ModalDialogFrame
        label={locationName ?? 'Event location'}
        onBackdropPress={onClose}
        onAccessibilityEscape={onClose}
        backdropStyle={styles.scrim}
        containerStyle={styles.center}
        cardStyle={styles.card}
      >
        {/* 44 box (app/lib/sizing.ts) centred where the bare glyph sat
            (12 down, 14 in), not a 16pt glyph padded with slop. */}
        <IconButton
          accessibilityLabel="Close"
          onPress={onClose}
          className="absolute right-0 top-0 z-[2]"
        >
          <Text style={styles.closeText}>✕</Text>
        </IconButton>

        {!hasLocation ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyText}>No location listed for this event.</Text>
          </View>
        ) : (
          <>
            <View style={styles.headerText}>
              {locationName && (
                <Text accessibilityRole="header" style={styles.title}>
                  {locationName}
                </Text>
              )}
              <Text style={styles.subtitle} numberOfLines={2}>
                {event.title}
              </Text>
            </View>

            <View style={styles.mapFrame}>
              {resolving ? (
                <View style={styles.mapLoading}>
                  <ActivityIndicator color={colors.brand} />
                </View>
              ) : coord ? (
                <EventLocationMap
                  event={coord}
                  label={locationName || event.title}
                  user={user}
                  showRoute={user != null}
                />
              ) : (
                <View style={styles.mapLoading}>
                  <Text style={styles.emptyText}>Couldn&apos;t place this address on the map.</Text>
                </View>
              )}

              {coord && (
                <TouchableOpacity
                  accessibilityRole="button"
                  style={styles.distancePill}
                  onPress={requestUserLocation}
                  disabled={locating}
                >
                  {locating ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.distancePillText}>
                      {walkMinutes != null
                        ? `${walkMinutes} min walk`
                        : 'Tap to see current distance'}
                    </Text>
                  )}
                </TouchableOpacity>
              )}
            </View>

            <TouchableOpacity
              accessibilityRole="button"
              style={styles.openButton}
              onPress={() => openInMaps()}
              activeOpacity={0.85}
            >
              <Text style={styles.openButtonText}>Open in Maps</Text>
            </TouchableOpacity>
          </>
        )}
      </ModalDialogFrame>
    </Modal>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    scrim: {
      backgroundColor: c.scrim,
    },
    // The centring and edge padding the scrim used to carry, now that the scrim
    // is a sibling layer behind the card rather than its parent.
    center: {
      alignItems: 'center',
      justifyContent: 'center',
      padding: 20,
    },
    card: {
      width: '100%',
      maxWidth: 400,
      backgroundColor: c.background,
      borderRadius: 16,
      padding: 16,
      gap: 20,
    },
    closeText: {
      fontSize: 16,
      color: c.ink,
    },
    headerText: {
      paddingTop: 8,
      gap: 6,
      paddingRight: 24,
    },
    title: {
      fontSize: 23,
      fontWeight: '500',
      color: c.ink,
    },
    subtitle: {
      fontSize: 15,
      color: c.ink,
    },
    mapFrame: {
      height: 260,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceMuted,
      overflow: 'hidden',
    },
    mapLoading: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 24,
    },
    // A standalone button over the map: the 44 control height and 14pt label
    // floor (app/lib/sizing.ts). Was 12pt padding around a 12pt label (~38).
    distancePill: {
      position: 'absolute',
      bottom: 12,
      alignSelf: 'center',
      backgroundColor: c.inkSecondary,
      borderRadius: 8,
      paddingHorizontal: 14,
      minHeight: CONTROL_HEIGHT.default,
      justifyContent: 'center',
      minWidth: 170,
      alignItems: 'center',
    },
    distancePillText: {
      color: '#FFFFFF',
      fontSize: CONTROL_LABEL.control,
    },
    openButton: {
      height: 55,
      borderRadius: 8,
      backgroundColor: c.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    openButtonText: {
      color: '#FFFFFF',
      fontSize: 20,
      fontWeight: '500',
    },
    emptyState: {
      paddingVertical: 40,
      paddingHorizontal: 16,
      alignItems: 'center',
    },
    emptyText: {
      fontSize: 15,
      color: c.inkMuted,
      textAlign: 'center',
      lineHeight: 22,
    },
  });
