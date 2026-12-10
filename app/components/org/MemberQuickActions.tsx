// The member quick-action row on the org page (Figma "Quick actions"
// 10463:39661, in "Org Page · Your status" 10463:39611).
//
// Three equal tiles, 12 apart: a white card (16 radius, beige hairline, 8/12
// padding), a 40pt light-orange disc around a 20pt glyph, and a 12pt label 8
// below it. The frame's tiles are My points / Request points / Check in.
//
// LOOP-366 builds Check in; the points tiles belong to the points tickets and
// are passed in by the page when they exist. The row always lays out three
// slots, padding with empty ones, so a lone Check in tile keeps the frame's
// one-third width instead of stretching across the page.

import { useElevation } from '@/app/lib/elevation';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

export interface MemberQuickAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  accessibilityLabel?: string;
}

const SLOTS = 3;

export default function MemberQuickActions({ actions }: { actions: MemberQuickAction[] }) {
  const elevation = useElevation();
  if (actions.length === 0) return null;
  const padding = Math.max(SLOTS - actions.length, 0);
  return (
    <View className="flex-row gap-[12px]">
      {actions.map((action) => (
        <Pressable
          key={action.key}
          accessibilityRole="button"
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          onPress={action.onPress}
          className="flex-1 items-center gap-[8px] rounded-[16px] border border-lhlBorderSoft bg-lhlSurface px-[8px] py-[12px]"
          style={elevation.card}
        >
          <View className="h-[40px] w-[40px] items-center justify-center rounded-full bg-lhlBrandTint">
            {action.icon}
          </View>
          <Text numberOfLines={1} className="font-roboto text-[12px] text-lhlInk">
            {action.label}
          </Text>
        </Pressable>
      ))}
      {Array.from({ length: padding }, (_, i) => (
        <View key={`pad-${i}`} className="flex-1" />
      ))}
    </View>
  );
}
