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
   *
   * Passing `disabled` also gets the muted look, whatever this says: the
   * visual has to agree with what a screen reader announces ("dimmed" /
   * "disabled"), or sighted and screen-reader users get opposite answers to
   * "can I press this?".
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
  //
  // Two unfilled looks, and they mean different things:
  //   - ink: LIVE. Pressable, just not the highlighted action — Skip / Cancel,
  //     or an onboarding Next whose press surfaces the validation error for
  //     what's still missing.
  //   - muted: NOT pressable. Also forced by `disabled`, so a disabled button
  //     can never wear the live look.
  const muted = !isFilled && (unfilledTone === 'muted' || !!disabled);
  const borderColorClass = isFilled
    ? 'border-lhlBurntOrange'
    : muted
      ? 'border-lhlDivider'
      : 'border-lhlInk';

  const backgroundColorClass = isFilled ? 'bg-lhlBurntOrange' : 'bg-lhlSurface';

  // The live unfilled label is lhlInk, not lhlSecondaryTextGrey. The grey
  // label on a white button read as "disabled" (a11y audit): onboarding's Next
  // looked untappable until the form was complete, yet pressing it is exactly
  // how the screen tells you what's missing — and screen readers, correctly,
  // called it a normal button. Grey is now reserved for the muted look, which
  // really is disabled.
  const textColorClass = isFilled ? 'text-white' : muted ? 'text-lhlMutedText' : 'text-lhlInk';

  // White on a filled brand button in both themes; otherwise the same token
  // the label uses, so the icon and the text can never disagree.
  const iconColorClass = isFilled ? '#FFFFFF' : muted ? colors.inkMuted : colors.ink;

  const displayedText = isLoading ? loadingLabel || label : label;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled || !!isLoading, busy: !!isLoading }}
      // min-h-control-lg (52): the app's one height for full-width primary
      // actions (app/lib/sizing.ts). Was 55; ConsoleButton's large variant was
      // 45; now the create wizard and Live Check-in agree.
      className={`flex-row items-center justify-center gap-x-2 min-h-control-lg border rounded-lg px-2 relative ${borderColorClass} ${backgroundColorClass}`}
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
