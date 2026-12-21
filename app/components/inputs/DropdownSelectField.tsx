import LhlCaretDownIcon from '@/assets/icons/LhlCaretDownIcon';
import { useThemeColors } from '@/app/lib/themeColors';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { hitSlopFor } from '@/app/lib/tapTarget';

interface DropdownSelectFieldProps {
  label?: string;
  leftIcon?: React.ReactNode;
  placeholder?: string;
  options: string[];
  selectedValue: string;
  onSelect: (value: string) => void;
  isOpen: boolean;
  onToggle: () => void;
  borderRadius?: number;
}

export default function DropdownSelectField({
  label,
  leftIcon,
  placeholder,
  options = [],
  selectedValue,
  onSelect,
  isOpen,
  onToggle,
  borderRadius = 4,
}: DropdownSelectFieldProps) {
  const colors = useThemeColors();
  const borderColorClass = isOpen ? 'border-lhlBurntOrange' : 'border-lhlBorderColor';

  return (
    <View>
      {label && (
        <Pressable accessible={false} onPress={onToggle}>
          <Text className="font-roboto-semibold text-[16px] text-lhlInk">{label}</Text>
        </Pressable>
      )}

      <Pressable
        hitSlop={hitSlopFor(33)}
        onPress={onToggle}
        accessibilityRole="combobox"
        accessibilityState={{ expanded: isOpen }}
        className={`
          mt-[6px]
          flex-row items-center
          border
          px-[9px] min-h-[33px] gap-2
          ${borderColorClass}
          bg-lhlSurface
        `}
        style={
          {
            borderRadius: borderRadius,
            outlineStyle: 'none',
          } as any
        }
      >
        {leftIcon && <View>{leftIcon}</View>}

        <Text
          numberOfLines={1}
          className={`flex-1 font-['Roboto-Flex'] text-[14px] ${
            selectedValue ? 'text-lhlInk' : 'text-lhlMutedText'
          }`}
        >
          {selectedValue || placeholder}
        </Text>

        <View className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : 'rotate-0'}`}>
          {/* ink, not '#000': black vanished on the dark-mode page. */}
          <LhlCaretDownIcon color={colors.ink} />
        </View>
      </Pressable>

      {isOpen && (
        <View
          className="mt-1 border border-lhlBorderColor bg-lhlSurface overflow-hidden"
          style={{ borderRadius: borderRadius }}
        >
          {options.map((option, index) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: option === selectedValue }}
              key={option}
              onPress={() => {
                onSelect(option);
                onToggle();
              }}
              // min-h-row: a tappable list row (app/lib/sizing.ts); py-2 on a
              // 14pt line drew ~33.
              className={`
                min-h-row justify-center px-4 py-2
                active:bg-neutral-100 
                border-neutral-100
                ${index !== options.length - 1 ? 'border-b' : ''}
              `}
            >
              <Text className="font-['Roboto-Flex'] text-[14px] text-lhlInk">{option}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
