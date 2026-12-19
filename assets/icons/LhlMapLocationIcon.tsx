import * as React from 'react';
import Svg, { Path } from 'react-native-svg';

// Explore's map-view toggle. Figma (LOOP-Design, "Explore Page (Map View)")
// uses TDesign's `map-location` (folded map with a pin) at 19px.
//
// Drawn from the icon's STROKED source path, not the Figma export: Figma
// exports it outlined, as a fill with the 1.5px stroke baked in, so its weight
// can't be raised. Stroked, `strokeWidth` sets the weight directly, and the
// toggle draws it heavier than the frame so it reads at a glance.

interface LhlMapLocationIconProps {
  size?: number;
  color?: string;
  /** In the 24-unit viewBox. 2 is TDesign's own weight. */
  strokeWidth?: number;
}

const LhlMapLocationIcon = ({
  size = 24,
  color = '#000',
  strokeWidth = 2,
}: LhlMapLocationIconProps) => (
  <Svg width={size} height={size} fill="none" viewBox="0 0 24 24">
    <Path
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="square"
      d="M15 6.5L9 3L3 6.5V20l6-2.5m6-11L21 4v6m-6-3.5V10m-6 7.5v-14m0 14l1.5.875M17.75 17h.5m3.5-.25c0 3.253-3.75 5.75-3.75 5.75s-3.75-2.497-3.75-5.75a3.75 3.75 0 1 1 7.5 0Z"
    />
  </Svg>
);

export default LhlMapLocationIcon;
