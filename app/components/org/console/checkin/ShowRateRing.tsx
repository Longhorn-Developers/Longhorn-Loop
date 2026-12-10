// The Live Check-in card's show-rate ring (LOOP-366, Figma 10463:41648).
//
// 92pt square. The frame exports it as two filled paths — a light-orange
// annulus and a burnt-orange arc with round ends — whose band is 8.28pt wide
// (the track's inner radius is 37.72 of 46). Drawn here as two stroked
// circles of that width rather than the exported paths, because the arc's
// length is data: the exported path is frozen at 79%.
//
// The arc starts at 12 o'clock and runs clockwise, as in the frame.

import { useThemeColors } from '@/app/lib/themeColors';
import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

const SIZE = 92;
const STROKE = 8.28;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default function ShowRateRing({ rate }: { rate: number | null }) {
  const colors = useThemeColors();
  // null = nobody RSVP'd Going yet, so there is no rate to show — the server
  // says null rather than dividing by zero, and "—" says the same here.
  const clamped = rate === null ? 0 : Math.max(0, Math.min(100, rate));
  const arc = (clamped / 100) * CIRCUMFERENCE;

  return (
    <View
      className="h-[92px] w-[92px] items-center justify-center"
      accessibilityLabel={rate === null ? 'No show rate yet' : `${Math.round(clamped)}% show rate`}
    >
      <Svg width={SIZE} height={SIZE} style={{ position: 'absolute' }}>
        <Circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          stroke={colors.brandTint}
          strokeWidth={STROKE}
          fill="none"
        />
        {arc > 0 ? (
          <Circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            stroke={colors.brand}
            strokeWidth={STROKE}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={`${arc} ${CIRCUMFERENCE}`}
            // -90deg puts the start at 12 o'clock.
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
          />
        ) : null}
      </Svg>
      <Text className="font-roboto-semibold text-[20px] text-lhlInk">
        {rate === null ? '—' : `${Math.round(clamped)}%`}
      </Text>
      <Text className="font-roboto text-[12px] text-lhlSecondaryTextGrey">show rate</Text>
    </View>
  );
}
