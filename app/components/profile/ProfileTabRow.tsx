// The underline tab row used across the profile (LOOP-312, Figma "Profile
// Event Toggles" / "User Event Toggle"): Going / Saved / Posted on your own
// profile, Upcoming / Past on a public user or org, Followers / Following in
// the follower sheet.
//
// WHY ONE COMPONENT NOW, when there used to be two. The Going/Saved/Posted
// segmented groove and UpcomingPastToggle were deliberately kept apart because
// they switch different KINDS of collection -- three private relationships vs
// one public list split by time -- and a shared component would have needed a
// union tab type. Generic keys solve that without the union: each caller
// passes its own key type and gets it back in onChange, so Going can never be
// handed to the public endpoint. What the two shared was always the look, and
// V4 makes all three rows the same underline control.
//
// GEOMETRY. TAB_ROW.height (44) tall with a 15pt label (app/lib/sizing.ts),
// divided by a full-width hairline with the active tab's 2pt brand underline
// sitting on it. The frame drew 30pt with a 14pt label and hitSlop made up the
// rest; testers still missed, because a 30pt-looking tab invites a 30pt-precise
// tap and Android drops the slop that pokes outside the row. The row is drawn
// at the floor now, so there is no hitSlop. Horizontally each tab is a third or
// half of 362, which is already plenty.
//
// The count is a separate, lighter Text rather than "(2)" glued onto the
// label, which is how the frame draws it and keeps the label from changing
// width when the number does.

import * as haptics from '@/app/lib/haptics';
import { TAB_ROW } from '@/app/lib/sizing';
import React from 'react';
import { Pressable, Text, View } from 'react-native';

export interface ProfileTab<K extends string> {
  key: K;
  label: string;
  /** Omit while unknown; the tab shows no number rather than a fake 0. */
  count?: number;
}

export interface ProfileTabRowProps<K extends string> {
  tabs: ProfileTab<K>[];
  value: K;
  onChange: (key: K) => void;
  /**
   * Also fill the active tab with a light orange, above its underline. For Orgs,
   * where the row switches the whole page; the profile rows keep the bare line.
   * Its text is ink, so white in dark mode: orange on orange was hard to read.
   */
  highlight?: boolean;
}

export default function ProfileTabRow<K extends string>({
  tabs,
  value,
  onChange,
  highlight = false,
}: ProfileTabRowProps<K>) {
  return (
    <View accessibilityRole="tablist" className="flex-row border-b border-lhlDivider">
      {tabs.map((tab) => {
        const isActive = tab.key === value;
        const isFilled = highlight && isActive;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
            accessibilityLabel={tab.count !== undefined ? `${tab.label}, ${tab.count}` : tab.label}
            onPress={() => {
              haptics.select();
              onChange(tab.key);
            }}
            // -1 bottom margin drops the 2pt underline onto the row's hairline
            // instead of stacking under it.
            className={`mb-[-1px] flex-1 flex-row items-center justify-center gap-[4px] border-b-2 ${
              isActive ? 'border-lhlBurntOrange' : 'border-transparent'
            } ${isFilled ? 'rounded-t-[10px] bg-lhlBrandTint' : ''}`}
            style={{ height: TAB_ROW.height }}
          >
            <Text
              className={`font-roboto-semibold text-tab ${
                isActive ? 'text-lhlInk' : 'text-lhlSecondaryTextGrey'
              }`}
            >
              {tab.label}
            </Text>
            {tab.count !== undefined ? (
              <Text
                className={`font-roboto text-control ${isFilled ? 'text-lhlInk' : 'text-lhlSecondaryTextGrey'}`}
              >
                {tab.count}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
