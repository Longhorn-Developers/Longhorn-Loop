import * as haptics from '@/app/lib/haptics';
import LhlPillCross from '@/assets/icons/LhlPillCross';
import LhlPillPlus from '@/assets/icons/LhlPillPlus';
import { useThemeColors } from '@/app/lib/themeColors';
import { useAnimatedValue } from '@/app/lib/useAnimatedValue';
import React, { useEffect } from 'react';
import { Animated, Easing, Pressable, Text } from 'react-native';
import { motionMs, useReduceMotion } from '@/app/lib/motion';
import { CONTROL_HEIGHT, CONTROL_LABEL, hitSlopFor } from '@/app/lib/sizing';

interface PillButtonProps {
  label: string;
  isSelected?: boolean;
  selectable?: boolean;
  onPress?: () => void;
  height?: number;
  textSize?: number;
  gap?: number;
  padding?: number;
  iconSize?: number;
}

export default function PillButton({
  label,
  isSelected = false,
  selectable = true,
  onPress,
  // Compact control by default (app/lib/sizing.ts). Was 26 tall with a 12pt
  // label and no hitSlop -- a 26pt target, and the dropdown fields shrank it
  // further to 28 / 12 / 9.
  height = CONTROL_HEIGHT.compact,
  textSize = CONTROL_LABEL.control,
  gap = 6,
  padding = 14,
  iconSize = 10,
}: PillButtonProps) {
  const colors = useThemeColors();
  const rotationAnim = useAnimatedValue(0);
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    Animated.timing(rotationAnim, {
      toValue: isSelected ? 1 : 0,
      duration: motionMs(200, reduceMotion),
      easing: Easing.bezier(0.4, 0, 0.2, 1),
      useNativeDriver: true,
    }).start();
  }, [isSelected, rotationAnim, reduceMotion]);

  const rotateInterpolate = rotationAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '45deg'],
  });

  let backgroundColor = colors.background;
  let borderColor = colors.border;
  let borderWidth = 1;
  let textColor = colors.inkSecondary;
  let iconColor = colors.ink;

  if (!selectable) {
    backgroundColor = colors.surfaceMuted;
    borderWidth = 0;
  } else if (isSelected) {
    backgroundColor = colors.brand;
    borderColor = colors.brand;
    textColor = '#FFFFFF';
    iconColor = '#FFFFFF';
  }

  return (
    <Pressable
      accessibilityRole={selectable ? 'button' : undefined}
      onPress={
        selectable && onPress
          ? () => {
              haptics.select();
              onPress();
            }
          : undefined
      }
      disabled={!selectable}
      hitSlop={hitSlopFor(height)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        height: height,
        borderRadius: 9999,
        backgroundColor: backgroundColor,
        borderColor: borderColor,
        borderWidth: borderWidth,
        paddingHorizontal: padding,
        gap: selectable ? gap : 0,
      }}
    >
      {selectable && (
        <Animated.View
          style={{
            transform: isSelected ? [] : [{ rotate: rotateInterpolate }],
          }}
        >
          {isSelected ? (
            <LhlPillCross size={iconSize - 1} color={iconColor} />
          ) : (
            <LhlPillPlus size={iconSize} color={iconColor} />
          )}
        </Animated.View>
      )}

      <Text
        style={{
          fontFamily: 'Roboto-Flex',
          fontSize: textSize,
          fontWeight: '500',
          color: textColor,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
