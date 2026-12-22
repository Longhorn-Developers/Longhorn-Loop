// Point category picker for an org event (LOOP-379; server LOOP-369).
//
// Used by the console's event edit overlay and the create wizard's last step.
// An event's point_category_id decides what checking in earns (an
// auto_checkin category) or what a member may request (photo_proof); the
// server only accepts one of the host org's own categories, and null clears.
//
// Renders NOTHING unless the org's points program is on and has at least one
// category: an officer whose org never opted in should not meet a field
// about a feature they have not got. The settings read is open to the whole
// team, so editors see the picker too (they manage events).
//
// Chips rather than a dropdown: an org has at most 20 categories, most have
// the five seeded ones, and a row of chips shows "Workshops · 20 pts" without
// a tap -- the same pattern as the overlay's interest-bucket chips above it.

import type { PointsSettingsResponse } from '@/app/components/org/points/pointsTypes';
import { api } from '@/app/lib/api';
import { CONTROL_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { org as orgKeys } from '@/app/lib/queryKeys';
import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

export default function PointCategoryPicker({
  orgId,
  token,
  value,
  onChange,
  label,
}: {
  orgId: number | null | undefined;
  token: string | null;
  value: number | null;
  onChange: (next: number | null) => void;
  /** The caller's own field label element, so the picker matches its form. */
  label: React.ReactNode;
}) {
  const query = useQuery({
    queryKey: orgKeys.pointsSettings(orgId ?? 0),
    queryFn: () => api.get<PointsSettingsResponse>(`/orgs/${orgId}/points/settings`, { token }),
    enabled: !!token && orgId != null && Number.isFinite(orgId),
    // A 403 (somehow not on the team) just means no picker.
    retry: false,
  });

  const categories = query.data?.settings.enabled ? query.data.categories : [];
  if (categories.length === 0) return null;
  const selected = categories.find((c) => c.id === value) ?? null;

  const chip = (key: string, text: string, isSelected: boolean, onPress: () => void) => (
    <Pressable
      key={key}
      accessibilityRole="radio"
      accessibilityState={{ selected: isSelected }}
      onPress={onPress}
      // Compact chip (36 + slop to 44, app/lib/sizing.ts), up from 32 / 13.
      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
      className={`min-h-control-sm justify-center rounded-full border px-[14px] ${
        isSelected
          ? 'border-lhlBurntOrange bg-lhlBurntOrange'
          : 'border-lhlMutedBorder bg-lhlSurface'
      }`}
    >
      <Text className={`font-roboto text-control ${isSelected ? 'text-white' : 'text-lhlInk'}`}>
        {text}
      </Text>
    </Pressable>
  );

  return (
    <View>
      {label}
      <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-[8px]">
        {chip('none', 'None', value === null, () => onChange(null))}
        {categories.map((c) =>
          chip(String(c.id), `${c.name} · ${c.points} pts`, c.id === value, () => onChange(c.id)),
        )}
      </View>
      <Text className="font-roboto mt-[6px] text-[12px] text-lhlSecondaryTextGrey">
        {selected
          ? selected.rule === 'auto_checkin'
            ? `Members earn ${selected.points} pts when they check in.`
            : `Members request ${selected.points} pts with a photo; an officer approves.`
          : 'No points for this event.'}
      </Text>
    </View>
  );
}
