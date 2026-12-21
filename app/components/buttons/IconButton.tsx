// An icon-only button: back arrows, close crosses, clear-text, remove badges.
//
// WHY A COMPONENT. The Dec 2026 sizing audit found about forty hand-rolled
// icon buttons, and they were the worst targets in the app: 22x22 back arrows
// with no hitSlop on most of the settings and profile screens, an 11pt clear
// cross on every search field, 10-16pt remove badges. Each screen had drawn the
// glyph at its design size and made the glyph itself the Pressable.
//
// Here the BOX is always 44x44 (ICON_BUTTON.size, app/lib/sizing.ts) and the
// glyph sits inside it at whatever size the design wants. `align` keeps the
// glyph on the edge it was designed against -- a back arrow lines up with the
// page's left margin, a close cross with the right -- so swapping a bare glyph
// for this moves the drawing by nothing horizontally. The extra height lands
// above and below; screens that need the old vertical rhythm pull it back with
// a negative margin via `className`.
//
// No hitSlop: the box is already the floor, and Android ignores the part of a
// slop that falls outside the parent anyway.

import React from 'react';
import { Pressable, type GestureResponderEvent } from 'react-native';

export default function IconButton({
  accessibilityLabel,
  onPress,
  onPressIn,
  children,
  align = 'center',
  className,
  disabled,
}: {
  accessibilityLabel: string;
  onPress: (e: GestureResponderEvent) => void;
  onPressIn?: (e: GestureResponderEvent) => void;
  /** The glyph, drawn at its design size. */
  children: React.ReactNode;
  /** Which edge of the 44 box the glyph sits on. */
  align?: 'start' | 'center' | 'end';
  className?: string;
  disabled?: boolean;
}) {
  const alignClass =
    align === 'start' ? 'items-start' : align === 'end' ? 'items-end' : 'items-center';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={onPressIn}
      className={`h-tap w-tap justify-center ${alignClass} ${disabled ? 'opacity-40' : ''} ${
        className ?? ''
      }`}
    >
      {children}
    </Pressable>
  );
}
