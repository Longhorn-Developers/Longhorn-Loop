// Home's compact event row (the ENTERTAINMENT section in the redesign): a small
// square thumbnail, then title, org and one "date • time • place" line, with the
// bookmark on the right.
//
// The same data as FlyerCard at a lower density. That is the point: a feed made
// of one repeated large card reads as "a wall of squares" (tester feedback), and
// alternating in a row of these breaks it up.

import * as haptics from '@/app/lib/haptics';
import type { ApiEvent } from '@/app/components/EventCard';
import EventFlyerPlaceholder from '@/app/components/EventFlyerPlaceholder';
import BookmarkGlyph from '@/app/components/icons/BookmarkGlyph';
import { formatDay, formatMonthDay, formatTime } from '@/app/components/home/when';
import { cardLabel, NESTED_CONTROL_A11Y } from '@/app/lib/cardA11y';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import VerifiedIcon from '@/assets/images/verified.svg';
import { useRouter } from 'expo-router';
import React from 'react';
import { Image, Pressable, Text, TouchableOpacity, View } from 'react-native';

interface CompactEventRowProps {
  item: ApiEvent;
  isSaved: boolean;
  onToggleSave: (eventId: number) => void;
}

export default function CompactEventRow({ item, isSaved, onToggleSave }: CompactEventRowProps) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();

  // "Fri 2/26 • 4:00 PM • BLT 2.503", with any missing piece simply left out.
  const day = formatDay(item.start_datetime);
  const detailParts = [
    day ? `${day} ${formatMonthDay(item.start_datetime)}` : '',
    day ? formatTime(item.start_datetime) : '',
    item.location_short ?? '',
  ];
  const detail = detailParts.filter(Boolean).join(' • ');

  const toggleSave = () => onToggleSave(item.id);

  return (
    <Pressable
      // One screen-reader stop for the whole row, labelled with everything it
      // shows (it used to be the title alone), with Save exposed as a custom
      // action because VoiceOver can't reach a button nested inside an
      // accessible Pressable (see lib/cardA11y.ts). The verified tick is
      // spelled out because the label replaces the children, badge included.
      accessibilityRole="button"
      accessibilityLabel={cardLabel(
        item.title,
        item.host_organization_name,
        item.host_organization_name && item.org_verified && 'Verified organization',
        ...detailParts,
        isSaved && 'Saved',
      )}
      accessibilityHint="Opens event details"
      accessibilityActions={[{ name: 'save', label: isSaved ? 'Remove from saved' : 'Save event' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'save') toggleSave();
      }}
      onPress={() => {
        haptics.tap();
        router.push(`/event/${item.id}`);
      }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        backgroundColor: colors.surface,
        borderRadius: 14,
        padding: 10,
        ...elevation.card,
      }}
    >
      <View
        style={{
          width: 60,
          height: 60,
          borderRadius: 10,
          overflow: 'hidden',
          backgroundColor: colors.placeholder,
        }}
      >
        {item.image_url ? (
          <Image
            accessible={false}
            importantForAccessibility="no"
            source={{ uri: item.image_url }}
            style={{ width: '100%', height: '100%' }}
            resizeMode="cover"
          />
        ) : (
          <EventFlyerPlaceholder seed={item.id} tags={item.tags} bucket={item.discovery_bucket} />
        )}
      </View>

      <View style={{ flex: 1 }}>
        <Text
          style={{ fontFamily: 'Roboto-Flex-SemiBold', fontSize: 16, color: colors.ink }}
          numberOfLines={1}
        >
          {item.title}
        </Text>
        {item.host_organization_name ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
            <Text
              style={{
                fontFamily: 'Roboto-Flex',
                fontSize: 13,
                color: colors.inkSecondary,
                flexShrink: 1,
              }}
              numberOfLines={1}
            >
              {item.host_organization_name}
            </Text>
            {item.org_verified ? (
              <VerifiedIcon width={12} height={12} style={{ flexShrink: 0 }} />
            ) : null}
          </View>
        ) : null}
        {detail ? (
          <Text
            style={{
              fontFamily: 'Roboto-Flex',
              fontSize: 12,
              color: colors.inkMuted,
              marginTop: 4,
            }}
            numberOfLines={1}
          >
            {detail}
          </Text>
        ) : null}
      </View>

      <TouchableOpacity
        // Still labelled for web, where it stays a focusable control; hidden
        // from VoiceOver/TalkBack, which get it as the row's 'save' action.
        accessibilityRole="button"
        accessibilityLabel={isSaved ? 'Remove from saved' : 'Save event'}
        {...NESTED_CONTROL_A11Y}
        onPress={(e) => {
          // Stop the tap so it doesn't also open the event.
          e.stopPropagation();
          toggleSave();
        }}
        // Glyph a notch larger (16 x 20, was 14 x 18) and padding 6 (was 4), so
        // the visible target is ~28 x 32 and, with the slop, about 44pt: the
        // minimum comfortable tap size.
        hitSlop={8}
        style={{ padding: 6 }}
      >
        <BookmarkGlyph saved={isSaved} width={16} height={20} />
      </TouchableOpacity>
    </Pressable>
  );
}
