import * as haptics from '@/app/lib/haptics';
import { useThemeColors } from '@/app/lib/themeColors';
import { IconProps } from 'phosphor-react-native';
import React from 'react';
import { ActivityIndicator, Pressable, PressableProps, Text, View } from 'react-native';

interface PrimaryButtonProps extends PressableProps {
  isFilled?: boolean;
  label?: string;
  loadingLabel?: string;
  leftIcon?: React.ReactElement<IconProps>;
  rightIcon?: React.ReactElement<IconProps>;
  isLoading?: boolean;
  /**
   * How the UNFILLED button looks. 'ink' (default) is the long-standing heavy
   * outline every existing screen uses. 'muted' is Login v2's disabled look
   * (LOOP-400): the soft lhlDivider edge and a muted label, so a button that
   * can't be pressed yet doesn't read as a live secondary action.
   */
  unfilledTone?: 'ink' | 'muted';
}

export default function PrimaryButton({
  isFilled,
  label,
  loadingLabel,
  leftIcon,
  rightIcon,
  isLoading = false,
  unfilledTone = 'ink',
  disabled,
  onPress,
  ...props
}: PrimaryButtonProps) {
  const colors = useThemeColors();

  // Unfilled is still a primary action, so it takes the heavier lhlInk outline
  // rather than the lighter control border.
  const muted = !isFilled && unfilledTone === 'muted';
  const borderColorClass = isFilled
    ? 'border-lhlBurntOrange'
    : muted
      ? 'border-lhlDivider'
      : 'border-lhlInk';

  const backgroundColorClass = isFilled ? 'bg-lhlBurntOrange' : 'bg-lhlSurface';

  const textColorClass = isFilled
    ? 'text-white'
    : muted
      ? 'text-lhlMutedText'
      : 'text-lhlSecondaryTextGrey';

  // White on a filled brand button in both themes; otherwise the same token
  // the label uses, so the icon and the text can never disagree.
  const iconColorClass = isFilled ? '#FFFFFF' : muted ? colors.inkMuted : colors.inkSecondary;

  const displayedText = isLoading ? loadingLabel || label : label;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!isLoading, busy: !!isLoading }}
      className={`flex-row items-center justify-center gap-x-2 min-h-[55px] border rounded-lg px-2 relative ${borderColorClass} ${backgroundColorClass}`}
      disabled={disabled || isLoading}
      // Every primary action gets the same light tick, so screens built on this
      // button (the create wizard's Continue / Back / Post among them) don't each
      // have to remember it. Pulled out of `...props` so the wrapper isn't
      // overwritten by the spread.
      onPress={
        onPress
          ? (e) => {
              haptics.tap();
              onPress(e);
            }
          : undefined
      }
      {...props}
    >
      <View className="flex-row items-center justify-center gap-x-2">
        {isLoading ? (
          <ActivityIndicator color={iconColorClass} size="small" />
        ) : (
          leftIcon && (
            <View>
              {React.isValidElement(leftIcon)
                ? React.cloneElement(leftIcon, { color: iconColorClass })
                : leftIcon}
            </View>
          )
        )}

        <Text className={`font-['Roboto-Flex'] font-semibold text-xl ${textColorClass} pb-[2px]`}>
          {displayedText}
        </Text>

        {!isLoading && rightIcon && (
          <View>
            {React.isValidElement(rightIcon)
              ? React.cloneElement(rightIcon, { color: iconColorClass })
              : rightIcon}
          </View>
        )}
      </View>
    </Pressable>
  );
}
