// "+ Add walk-in" (LOOP-366): find a Loop user and check them in by hand.
//
// Walk-ins must be existing Loop users (LOOP-359 brief), found by name or UT
// email through GET /events/:id/attendance/search — at least two characters,
// at most 20 results, team-only. The server leaves the email empty for people
// with no RSVP, check-in or membership here, and matches them by email only on
// the complete address. The server picks the method: 'manual' for someone with an RSVP, 'walk_in' for someone
// without, so the picker does not ask.
//
// Each result reads "Computer Science · Senior · email" (personLine): two
// people can share a name, and major + class year is how an officer at the
// door tells them apart without reading out an email.
//
// The frame has no picker; this reuses the console's centred modal shell
// (ProfileModal, as the Officers tab's invite flow does) rather than invent a
// new sheet.

import ProfileModal, { ModalAction } from '@/app/components/modals/ProfileModal';
import TextInputField from '@/app/components/inputs/TextInputField';
import { InitialsAvatar } from '@/app/components/org/console/ConsoleUi';
import {
  personLine,
  type WalkInSearchResponse,
} from '@/app/components/org/console/checkin/checkinTypes';
import { api } from '@/app/lib/api';
import { events as eventKeys } from '@/app/lib/queryKeys';
import { useThemeColors } from '@/app/lib/themeColors';
import { useDebounced } from '@/app/lib/useDebounced';
import LhlSearchIcon from '@/assets/icons/LhlSearchIcon';
import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

export default function AddWalkInModal({
  visible,
  eventId,
  token,
  pendingUserId,
  error,
  onPick,
  onClose,
}: {
  visible: boolean;
  eventId: number;
  token: string | null;
  /** The user whose check-in is in flight, to spin their row. */
  pendingUserId: number | null;
  error: string | null;
  onPick: (userId: number) => void;
  onClose: () => void;
}) {
  const colors = useThemeColors();
  const [query, setQuery] = useState('');
  // Reset on open, during render, so a previous search never flashes back.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setQuery('');
  }
  const q = useDebounced(query.trim(), 250);

  const search = useQuery({
    queryKey: eventKeys.attendanceSearch(eventId, q),
    queryFn: () =>
      api.get<WalkInSearchResponse>(
        `/events/${eventId}/attendance/search?q=${encodeURIComponent(q)}`,
        { token },
      ),
    enabled: visible && !!token && q.length >= 2,
  });
  const users = search.data?.users ?? [];

  return (
    <ProfileModal
      visible={visible}
      onDismiss={onClose}
      wide
      title="Add walk-in"
      body="Search by name or full UT email. They need a Loop account."
      actions={<ModalAction label="Done" variant="outline" fullWidth onPress={onClose} />}
    >
      <TextInputField
        value={query}
        onChangeText={setQuery}
        placeholder="Name or full email"
        autoCapitalize="none"
        autoCorrect={false}
        height={44}
        borderRadius={8}
        leftIcon={<LhlSearchIcon size={15} color={colors.ink} />}
        accessibilityLabel="Search people"
      />
      {error ? (
        <Text className="font-roboto mt-[6px] text-[12px] text-lhlDestructiveRed">{error}</Text>
      ) : null}
      <View className="mt-[8px] max-h-[280px] gap-[8px]">
        {q.length < 2 ? null : search.isLoading ? (
          <ActivityIndicator color={colors.brand} />
        ) : users.length === 0 ? (
          <Text className="font-roboto text-center text-[12px] text-lhlSecondaryTextGrey">
            No one matches “{q}”.
          </Text>
        ) : (
          users.map((u) => (
            <Pressable
              key={u.id}
              accessibilityRole="button"
              accessibilityLabel={
                u.checked_in
                  ? `${u.first_name} ${u.last_name}, already checked in`
                  : `Check in ${u.first_name} ${u.last_name}`
              }
              disabled={u.checked_in || pendingUserId !== null}
              onPress={() => onPick(u.id)}
              className="flex-row items-center gap-[12px] rounded-[8px] border border-lhlBorderSoft bg-lhlSurface p-[8px]"
            >
              <InitialsAvatar first={u.first_name} last={u.last_name} size={36} />
              <View className="flex-1">
                <Text numberOfLines={1} className="font-roboto-semibold text-[14px] text-lhlInk">
                  {u.first_name} {u.last_name}
                </Text>
                <Text
                  numberOfLines={1}
                  className="font-roboto text-[12px] text-lhlSecondaryTextGrey"
                >
                  {[personLine(u), u.email].filter(Boolean).join(' · ')}
                </Text>
              </View>
              {pendingUserId === u.id ? (
                <ActivityIndicator color={colors.brand} />
              ) : (
                <Text
                  className={`font-roboto-semibold text-[12px] ${
                    u.checked_in ? 'text-lhlSageText' : 'text-lhlAccent'
                  }`}
                >
                  {u.checked_in ? 'Checked in' : 'Check in'}
                </Text>
              )}
            </Pressable>
          ))
        )}
      </View>
    </ProfileModal>
  );
}
