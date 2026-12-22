// The create wizard's chip (Figma "Chip", section 7).
//
// Lifted out of EventDetails in LOOP-398, when the timing step grew three more
// chip rows (Duration, the Repeat presets) that have to look and behave
// exactly like step 4's Where / Event type / Perks chips. One component means
// one selected state and one hit-slop rule across the whole wizard.

import * as haptics from '@/app/lib/haptics';
import React from 'react';
import { Pressable, Text } from 'react-native';

/**
 * Every chip in the wizard is a compact control, 36 tall (Figma had 26; this
 * was 32 until the app-wide sizing scale in app/lib/sizing.ts), 8 apart both
 * ways.
 */
export const CHIP_GAP = 8;
/**
 * Half the gap on every side, so neighbouring chips' touch areas meet without
 * overlapping. A slop that reached further would poke into the next row of a
 * wrapped chip group, and a tap between two rows would land on whichever chip
 * happened to be drawn last. 36 + 4 + 4 is exactly the 44 floor, which is why
 * the chip is 36 and not the 32 it was (32 + 8 left these at 40).
 */
const CHIP_HIT_SLOP = CHIP_GAP / 2;

/**
 * One chip. Figma "Chip": 26 tall, the label 13 in from each side on a 16pt
 * line (x=13, y=5 inside 26).
 *
 * Selected is the wizard's existing chosen-state -- a solid brand fill with a
 * white label, as the event type chips always were -- rather than a new
 * swatch, so a chip reads the same on every step.
 */
export default function Chip({
  label,
  selected,
  onPress,
  role,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  role: 'radio' | 'checkbox';
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={role === 'radio' ? { selected } : { checked: selected }}
      accessibilityLabel={label}
      onPress={() => {
        haptics.select();
        onPress();
      }}
      hitSlop={CHIP_HIT_SLOP}
      // Selected: brand-tinted with a brand edge and accent label, rather than
      // solid brand -- it marks the choice without shouting over the section
      // cards' own orange icons. Unselected: a neutral fill with a faint edge.
      className={`h-control-sm justify-center rounded-full border px-[14px] ${
        selected
          ? 'border-lhlBurntOrange bg-lhlBrandTint'
          : 'border-lhlBorderSoft bg-lhlSurfaceGrey'
      }`}
    >
      <Text
        className={`text-control ${
          selected ? 'font-roboto-medium text-lhlAccent' : 'font-roboto text-lhlInk'
        }`}
      >
        {label}
      </Text>
    </Pressable>
  );
}
