import * as haptics from '@/app/lib/haptics';
import EventFlyerPlaceholder from '@/app/components/EventFlyerPlaceholder';
import BookmarkGlyph from '@/app/components/icons/BookmarkGlyph';
import LocationIcon from '@/assets/images/location.svg';
import VerifiedIcon from '@/assets/images/verified.svg';
import { cardLabel, NESTED_CONTROL_A11Y } from '@/app/lib/cardA11y';
import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import { useRouter } from 'expo-router';
import { type ViewStyle } from 'react-native';
import React from 'react';
import { Image, Pressable, Text, TouchableOpacity, View } from 'react-native';
import { hitSlopFor } from '@/app/lib/tapTarget';

export interface ApiEvent {
  id: number;
  source: string;
  source_event_id: string;
  title: string;
  description: string | null;
  start_datetime: string;
  end_datetime: string | null;
  location_short: string | null;
  location_full: string | null;
  latitude: number | null;
  longitude: number | null;
  host_organization_id: number | null;
  host_organization_name: string | null;
  event_url: string | null;
  rsvp_url: string | null;
  image_url: string | null;
  image_aspect_ratio: string | null;
  theme: string | null;
  visibility: string;
  rsvp_total: number;
  save_count: number;
  rsvp_count: number;
  view_count: number;
  org_profile_picture: string | null;
  // Detail endpoint only (GET /events/:id); list and feed rows omit them.
  org_verified?: boolean;
  is_following_org?: boolean;
  // Whether the caller may PATCH this event: its creator, or an admin/editor
  // of the host org (LOOP-282). Gates the event page's edit button.
  can_edit?: boolean;
  // 'in_person' | 'online' (shared/venueType.ts). Returned by the detail endpoint
  // and the create flow; list rows may omit it, which reads as in person.
  venue_type?: string;
  categories: { id: string; name: string }[];
  // Classifier-assigned taxonomy tags (Phase 2). Rendered as chips.
  tags: string[];
  discovery_bucket?: string | null;
  benefits: string[];
  expires_at: string | null;
  is_featured: number;
  created_by_user_id: number | null;
  is_archived: number;
  archived_at: string | null;
  is_rsvped: boolean;
  created_at?: string;
}

// Formats an ISO datetime as "Fri, 4/29 • 6:00 PM".
export function formatEventDate(isoString: string): string {
  const date = new Date(isoString);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const day = days[date.getDay()];
  const month = date.getMonth() + 1;
  const dayNum = date.getDate();

  let hours = date.getHours();
  const minutes = date.getMinutes();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const timeStr =
    minutes === 0
      ? `${hours}:00 ${ampm}`
      : `${hours}:${minutes.toString().padStart(2, '0')} ${ampm}`;

  return `${day}, ${month}/${dayNum} • ${timeStr}`;
}

interface EventCardProps {
  item: ApiEvent;
  isSaved: boolean;
  onToggleSave: (eventId: number) => void;
  style?: ViewStyle;
}

export default function EventCard({ item, isSaved, onToggleSave, style }: EventCardProps) {
  const elevation = useElevation();
  const colors = useThemeColors();
  const router = useRouter();
  const hasImage = !!item.image_url;
  const hasBenefits = item.benefits && item.benefits.length > 0;

  const handlePress = () => {
    haptics.tap();
    router.push(`/event/${item.id}`);
  };

  const toggleSave = () => onToggleSave(item.id);

  return (
    <Pressable
      // The card had no label at all, so VoiceOver stitched one together from
      // whatever text it found inside. It is now one stop with a label built
      // from what the card shows (perk tag included), and Save is a custom
      // action: VoiceOver can't reach a button nested inside an accessible
      // Pressable (see lib/cardA11y.ts).
      accessibilityRole="button"
      accessibilityLabel={cardLabel(
        item.title,
        item.host_organization_name,
        formatEventDate(item.start_datetime).replace(' • ', ', '),
        item.location_short || 'Location TBD',
        item.benefits?.[0],
        isSaved && 'Saved',
      )}
      accessibilityHint="Opens event details"
      accessibilityActions={[{ name: 'save', label: isSaved ? 'Remove from saved' : 'Save event' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'save') toggleSave();
      }}
      onPress={handlePress}
      style={[elevation.card, { width: 180 }, style]}
      className="mr-4 rounded-2xl overflow-hidden bg-lhlSurface border border-lhlMutedBorder"
    >
      <View
        style={{
          height: 160,
          width: '100%',
          backgroundColor: colors.placeholder,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {!hasImage && (
          <EventFlyerPlaceholder seed={item.id} tags={item.tags} bucket={item.discovery_bucket} />
        )}

        {hasImage && (
          <>
            {/* Blurred copy of the poster fills the card, giving the
                foreground image an atmospheric backdrop. */}
            <Image
              accessible={false}
              importantForAccessibility="no"
              source={{ uri: item.image_url! }}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                opacity: 0.55,
              }}
              blurRadius={18}
              resizeMode="cover"
            />
            <Image
              accessible={false}
              importantForAccessibility="no"
              source={{ uri: item.image_url! }}
              style={{ width: '100%', height: '100%' }}
              resizeMode="contain"
            />
          </>
        )}

        {/*
          Bottom-RIGHT, not bottom-left. EventFlyerPlaceholder anchors its
          artwork "xMinYMax" — bottom-left — because that is where the tower
          sits and centring it would crop the subject on wide containers. The
          tag used to be pinned to that same corner, so on every flyerless card
          it landed squarely on the tower. Not an occasional overlap: the two
          were anchored to the same point, so it happened every time.

          Lasya, in Discord: "can we maybe right align the tags? so it doesn't
          cover up the logo on the no flyer case!"

          The right side is free — the save button is top-right, and a poster
          that fills the frame has no subject pinned to a corner either way.
        */}
        {hasBenefits && (
          <View
            style={{
              position: 'absolute',
              bottom: 8,
              right: 8,
              backgroundColor: colors.brand,
              borderRadius: 12,
              paddingHorizontal: 8,
              paddingVertical: 3,
            }}
          >
            <Text style={{ color: '#fff', fontSize: 10, fontWeight: '600' }}>
              {item.benefits[0]}
            </Text>
          </View>
        )}

        <TouchableOpacity
          hitSlop={hitSlopFor(34, 34)}
          // Still labelled for web, where it stays a focusable control; hidden
          // from VoiceOver/TalkBack, which get it as the card's 'save' action.
          accessibilityRole="button"
          accessibilityLabel={isSaved ? 'Remove from saved' : 'Save event'}
          {...NESTED_CONTROL_A11Y}
          onPress={(e) => {
            // Stop the tap so it doesn't also open the event.
            e.stopPropagation();
            toggleSave();
          }}
          style={{
            position: 'absolute',
            top: 10,
            right: 10,
            backgroundColor: colors.surface,
            borderRadius: 999,
            width: 34,
            height: 34,
            alignItems: 'center',
            justifyContent: 'center',
            // control, not floating: a small raised button on the card's own
            // flyer, the case elevation.ts names for this level.
            ...elevation.control,
          }}
        >
          <BookmarkGlyph saved={isSaved} width={10} height={14} />
        </TouchableOpacity>
      </View>

      <View style={{ padding: 12 }}>
        <Text
          style={{ fontSize: 14, fontWeight: '700', color: colors.ink, marginBottom: 2 }}
          numberOfLines={1}
        >
          {item.title}
        </Text>

        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
          {item.org_profile_picture && (
            <Image
              accessible={false}
              importantForAccessibility="no"
              source={{ uri: item.org_profile_picture }}
              style={{ width: 14, height: 14, borderRadius: 7, marginRight: 4 }}
            />
          )}
          <Text style={{ fontSize: 12, color: colors.ink, flex: 1 }} numberOfLines={1}>
            {item.host_organization_name}
          </Text>
          <VerifiedIcon width={16} height={16} style={{ marginLeft: 4, flexShrink: 0 }} />
        </View>

        <Text style={{ fontSize: 12, color: colors.inkMuted, marginBottom: 4 }}>
          {formatEventDate(item.start_datetime)}
        </Text>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <LocationIcon width={14} height={14} color={colors.ink} />
          <Text style={{ fontSize: 12, color: colors.inkMuted }} numberOfLines={1}>
            {item.location_short || 'TBD'}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}
