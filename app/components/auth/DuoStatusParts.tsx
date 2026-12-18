// Pieces shared by the Duo Success and Duo Failed screens (LOOP-401, Figma
// "Duo Success" / "Duo Failed" frames). Every size is copied from Figma Dev
// Mode: a 362pt column inside 20pt gutters, a 189pt round status badge, and
// 362x55 radius-8 buttons labelled in LHL H3 (600 20/23).
//
// Not PrimaryButton: its label is font-['Roboto-Flex'] + font-semibold, which
// only renders semibold on web (see tailwind.config.js fontFamily), and its
// unfilled look is an ink outline, where Figma's secondary is a soft
// lhlDivider edge with a slate label. Changing PrimaryButton's defaults would
// move every other screen, so these two buttons stay local to the Duo pair.

import React from 'react';
import { Pressable, Text, View } from 'react-native';

/** 189x189 circle. The tone picks the fill: cream for success, pink for failure. */
export function DuoStatusBadge({
  tone,
  children,
}: {
  tone: 'success' | 'failure';
  children: React.ReactNode;
}) {
  return (
    <View
      // Decorative: the H2 right below says the same thing in words.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={`h-[189px] w-[189px] items-center justify-center rounded-full ${
        tone === 'success' ? 'bg-lhlBrandTint' : 'bg-lhlDestructiveTint'
      }`}
    >
      {children}
    </View>
  );
}

/** Message block: column, centered, gap 8. H2 title over an H4 slate line. */
export function DuoStatusMessage({ title, body }: { title: string; body: string }) {
  return (
    <View className="w-full items-center gap-[8px]">
      {/* LHL H2: 500 24/28. */}
      <Text
        accessibilityRole="header"
        className="text-center font-roboto-medium text-[24px] leading-[28px] text-lhlInk"
      >
        {title}
      </Text>
      {/* LHL H4: 600 16/19, slate. */}
      <Text className="text-center font-roboto-semibold text-[16px] leading-[19px] text-lhlSecondaryTextGrey">
        {body}
      </Text>
    </View>
  );
}

/** 362x55 (full column width), radius 8. Primary = burnt orange; secondary = outlined. */
export function DuoButton({
  label,
  onPress,
  variant = 'primary',
  loading = false,
  loadingLabel,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  loading?: boolean;
  /**
   * Shown while `loading`. A label rather than a spinner: an ActivityIndicator
   * needs a literal colour, and there is no white lhl* token to give it.
   */
  loadingLabel?: string;
  disabled?: boolean;
}) {
  const primary = variant === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      disabled={disabled || loading}
      onPress={onPress}
      className={`h-[55px] w-full items-center justify-center rounded-[8px] ${
        primary ? 'bg-lhlBurntOrange' : 'border border-lhlDivider bg-lhlSurface'
      }`}
    >
      {/* LHL H3: 600 20/23. */}
      <Text
        className={`font-roboto-semibold text-[20px] leading-[23px] ${
          primary ? 'text-white' : 'text-lhlSecondaryTextGrey'
        }`}
      >
        {loading && loadingLabel ? loadingLabel : label}
      </Text>
    </Pressable>
  );
}
