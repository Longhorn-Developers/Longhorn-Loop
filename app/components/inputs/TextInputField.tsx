import IconButton from '@/app/components/buttons/IconButton';
import { useThemeColors } from '@/app/lib/themeColors';
import LhlPillCross from '@/assets/icons/LhlPillCross';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';
import { Pressable, Text, TextInput, TextInputProps, View } from 'react-native';

/** Form-field default. Deliberately unchanged — see the `height` prop. */
const DEFAULT_HEIGHT = 33;

interface TextInputFieldProps extends TextInputProps {
  label?: string;
  leftIcon?: React.ReactNode;
  rightAccessory?: React.ReactNode;
  clearable?: boolean;
  borderRadius?: number; // px
  forceFocusStyles?: boolean;
  /**
   * Error state: red border on a red-tinted fill (Login v2, LOOP-400). Wins
   * over focus, so a field still reads as wrong while it is being fixed. The
   * caller decides WHEN it is invalid (after blur, on submit) and renders its
   * own helper text; this only paints the control.
   */
  invalid?: boolean;
  /**
   * Idle (unfocused, valid) border class. Opt-in override of lhlBorderColor
   * for designs that want the softer lhlDivider edge (Login v2, LOOP-400);
   * every existing field keeps the default.
   */
  idleBorderClassName?: string;
  /**
   * Control height in px.
   *
   * Opt-in rather than a blanket change: 33 is below the 44pt tap-target floor
   * everywhere it is used, but this component backs eleven screens' worth of
   * form fields and raising all of them is a design call, not a bug fix. Only
   * Explore's search bar overrides it today (LOOP-283 flagged the same
   * hit-target problem for that screen's other controls). If the team decides
   * to lift the floor app-wide, change DEFAULT_HEIGHT and drop the overrides.
   */
  height?: number;
  /**
   * Forwarded to the inner TextInput, so a parent can blur/focus it.
   *
   * React 19 passes `ref` as an ordinary prop, which matters here: it is
   * destructured out below rather than left in `...props`, because the spread
   * lands AFTER the internal `ref` on the TextInput and would silently
   * overwrite it — breaking focusInput() and the clear button with it.
   */
  ref?: React.Ref<TextInputInstance>;
}

export default function TextInputField({
  label,
  leftIcon,
  rightAccessory,
  clearable,
  borderRadius = 4,
  forceFocusStyles = false,
  invalid = false,
  idleBorderClassName = 'border-lhlBorderColor',
  height = DEFAULT_HEIGHT,
  ref,
  // Pulled out of `...props` for the same reason as `ref`: the spread lands
  // after the internal handlers on the TextInput, so a caller's onFocus (e.g.
  // a search bar's haptic tick) would replace handleFocus and silently kill the
  // focus border. The internal handlers call these instead.
  onFocus,
  onBlur,
  ...props
}: TextInputFieldProps) {
  const colors = useThemeColors();
  const [isFocused, setIsFocused] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);
  // ReturnType<typeof setTimeout>, not NodeJS.Timeout: RN's types no longer
  // pull in Node's globals (Expo SDK 57), and the handle here is whatever the
  // RN runtime's setTimeout returns — a number on Hermes — not a Node Timeout.
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Callback ref that feeds both the internal ref and the caller's, so
  // forwarding costs the component none of its own control over the input.
  const setInputRef = useCallback(
    (node: TextInputInstance | null) => {
      inputRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) (ref as React.RefObject<TextInputInstance | null>).current = node;
    },
    [ref],
  );

  // A blur schedules a 100ms timer so handleClear() can still fire. If the
  // field unmounts inside that window the timer is still pending and will call
  // setState on a dead component. Harmless in React 19, but it keeps the
  // component alive for no reason and hides real leaks, so clear it.
  useEffect(
    () => () => {
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current);
    },
    [],
  );

  // --- HANDLERS ---
  const handleFocus = (e: any) => {
    // Prevents timedout blur operation if focus is called
    if (blurTimeoutRef.current) {
      clearTimeout(blurTimeoutRef.current);
      blurTimeoutRef.current = null;
    }

    setIsFocused(true);
    onFocus?.(e);
  };

  const handleBlur = (e: any) => {
    // Timeout to allow handleClear() call
    blurTimeoutRef.current = setTimeout(() => {
      setIsFocused(false);
      blurTimeoutRef.current = null;
    }, 100);

    onBlur?.(e);
  };

  const focusInput = () => {
    inputRef.current?.focus();
  };

  const handleClear = () => {
    // Clears text and refocuses text input
    props.onChangeText?.('');
    focusInput();
  };

  // --- DERIVED VALUES ---
  const borderColorClass = invalid
    ? 'border-lhlDestructiveRed'
    : isFocused || forceFocusStyles
      ? 'border-lhlBurntOrange'
      : idleBorderClassName;
  // lhlDestructiveTint, not lhlDestructiveSoft: Login v2's invalid fill is
  // Figma's #FCE9EC (LOOP-400), shared with the error banner and Duo Failed
  // badge. Only LoginPage sets `invalid`, so no other field changes.
  const backgroundClass = invalid ? 'bg-lhlDestructiveTint' : 'bg-lhlSurface';

  // --- RENDER: TEXT INPUT FIELD ---
  return (
    <View>
      {/* LABEL */}
      {/* Label is 600; the input below stays regular. */}
      {label && (
        <Pressable accessible={false} onPress={focusInput}>
          <Text className="font-roboto-semibold text-[16px] text-lhlInk">{label}</Text>
        </Pressable>
      )}

      {/* INPUT CONTAINER */}
      <Pressable
        accessible={false}
        onPress={focusInput}
        className={`
          mt-[6px]
          flex-row items-center
          border
          px-[9px] gap-2
          ${borderColorClass}
          ${backgroundClass}
        `}
        // height moved out of the className: NativeWind needs static classes at
        // build time, so `h-[${height}px]` would not compile to anything.
        style={{
          borderRadius: borderRadius,
          height,
        }}
      >
        {/* Left Icon */}
        {leftIcon && <View>{leftIcon}</View>}

        {/* Text Input */}
        {/*
          text-lhlInk is load-bearing: without an explicit colour the platform
          default is black, which is invisible against the dark-mode surface.
          That was the "dark mode is not working" report on every search field.
        */}
        <TextInput
          ref={setInputRef}
          accessibilityLabel={label}
          accessibilityRole="text"
          className={`
            flex-1 font-['Roboto-Flex'] text-[14px] text-lhlInk
            focus:ring-0 focus:outline-none
            placeholder:text-lhlMutedText
          `}
          underlineColorAndroid="transparent"
          {...props}
          /*
            After the spread, not before it (LOOP-400): a caller's onBlur in
            ...props would otherwise replace handleBlur, isFocused would never
            go back to false, and the field stayed burnt-orange with the clear
            (x) showing after the keyboard closed. Both handlers already call
            the caller's own props.onFocus / props.onBlur, so nothing is lost.
          */
          onFocus={handleFocus}
          onBlur={handleBlur}
          /*
            WHY THE TEXT SAT OFF-CENTRE, and why three properties are needed
            rather than one.

            The row is 33pt with `items-center`, so the input is centred by the
            layout — but a TextInput is not just its text. It ships with its own
            padding, and on Android with extra font padding on top of that, and
            neither is symmetric. Centring a box that has 9pt of built-in top
            padding and 4pt of bottom padding centres the BOX, which leaves the
            glyphs sitting low.

              padding: 0            drops RN's built-in inset on both platforms
              includeFontPadding    Android's extra ascender/descender space,
                                    which is what makes text look high in a
                                    short field
              textAlignVertical     Android defaults this to 'top' for a
                                    single-line input in some configurations

            height 100% so the input fills the row and centres its own text
            inside it, rather than being a short box centred in a taller one.

            Last, after the spread, so these are not silently dropped by a
            caller passing `style` — the caller's own style is merged in rather
            than replaced.
          */
          style={[
            {
              height: '100%',
              padding: 0,
              includeFontPadding: false,
              textAlignVertical: 'center',
            },
            props.style,
          ]}
        />
        {/* Clear Button */}
        {/*
          Bare cross, not LhlXCircleIcon. The circled variant was never in the
          Figma and the bug bash called it out explicitly. Colour comes from the
          theme so it survives dark mode.
        */}
        {clearable && (isFocused || forceFocusStyles) && (
          // 44pt box, glyph on its right edge so the cross sits where it did.
          // It was the bare 11pt cross plus 8 of slop: a 27pt target. -my
          // keeps the field from growing to fit the box.
          <IconButton
            onPressIn={(e) => e.preventDefault?.()}
            onPress={handleClear}
            accessibilityLabel="Clear text"
            align="end"
            className="-my-[12px]"
          >
            <LhlPillCross size={12} color={colors.inkSecondary} />
          </IconButton>
        )}
        {rightAccessory}
      </Pressable>
    </View>
  );
}
