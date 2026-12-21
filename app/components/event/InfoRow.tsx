// One row layout for the event detail screen's header block: a leading glyph or
// avatar, one or two lines of text, and an optional action on the right.
//
// The redesign repeats this pattern three times — the host (avatar / name +
// verified check / Follow), the date (calendar badge / weekday + time range /
// Add to GCal) and the location (map badge / address + city, walk time /
// chevron) — and they had been written out as three near-identical layouts.
// They share this, so spacing and type stay in step.
//
// TWO KINDS OF RIGHT-HAND SIDE, ON PURPOSE
//   `chevron`  is part of the row's own tap target: the whole row is one button
//              and the arrow just says so.
//   `trailing` is a separate control (Follow, Add to GCal) and sits OUTSIDE the
//              pressable. Nesting a button inside a button makes iOS VoiceOver
//              treat the pair as one element and the inner button unreachable.

import ChevronIcon from '@/assets/images/dropdown-arrow.svg';
import FollowCheckIcon from '@/assets/images/check-selected.svg';
import { CONTROL_HEIGHT, CONTROL_LABEL, ROW_MIN_HEIGHT, hitSlopFor } from '@/app/lib/sizing';
import { useThemeColors, type ThemeColors } from '@/app/lib/themeColors';
import React, { useMemo, type ReactNode } from 'react';
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

interface InfoRowProps {
  /** A `RowBadge` or `RowAvatar`. */
  leading: ReactNode;
  title: string;
  titleLines?: number;
  /** Rendered inline after the title, e.g. the verified check. */
  titleAccessory?: ReactNode;
  subtitle?: string;
  /** Makes the leading + text (+ chevron) one button. Omit for a plain row. */
  onPress?: () => void;
  /** Only used with `onPress`. Without it the screen reader reads the text. */
  accessibilityLabel?: string;
  chevron?: boolean;
  /** An independent action on the right — see the header. */
  trailing?: ReactNode;
  /**
   * Padding for a row that lives inside a card. The padding is on the pressable
   * itself rather than around it, so the dead space at the row's edges still
   * counts as a tap.
   */
  inset?: boolean;
  style?: StyleProp<ViewStyle>;
}

export default function InfoRow({
  leading,
  title,
  titleLines = 1,
  titleAccessory,
  subtitle,
  onPress,
  accessibilityLabel,
  chevron = false,
  trailing,
  inset = false,
  style,
}: InfoRowProps) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const mainStyle = [
    styles.main,
    inset ? styles.mainInset : null,
    // With a trailing control the right padding belongs to that control's
    // wrapper; without one it belongs here, so the chevron isn't flush.
    inset && !trailing ? styles.mainInsetRight : null,
  ];

  const content = (
    <>
      {leading}
      <View style={{ flex: 1 }}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={titleLines}>
            {title}
          </Text>
          {titleAccessory}
        </View>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {chevron ? (
        // No dedicated right-chevron asset; the dropdown arrow turned a quarter
        // turn, the same one-asset-flipped approach ExpandableText takes.
        <ChevronIcon
          width={16}
          height={16}
          color={colors.ink}
          style={{ transform: [{ rotate: '-90deg' }] }}
        />
      ) : null}
    </>
  );

  return (
    <View style={[styles.row, style]}>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          onPress={onPress}
          style={[mainStyle, styles.mainPressable]}
        >
          {content}
        </Pressable>
      ) : (
        <View style={mainStyle}>{content}</View>
      )}
      {trailing ? <View style={inset ? styles.trailingInset : null}>{trailing}</View> : null}
    </View>
  );
}

/** The beige square behind a glyph. Pass the icon as a child, coloured `ink`. */
export function RowBadge({ children }: { children: ReactNode }) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return <View style={styles.badge}>{children}</View>;
}

/** A round picture, or the first initial on the brand colour when there is none. */
export function RowAvatar({ uri, name }: { uri?: string | null; name: string }) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  if (uri)
    return (
      <Image
        accessible={false}
        importantForAccessibility="no"
        source={{ uri }}
        style={styles.avatar}
      />
    );
  return (
    <View style={[styles.avatar, styles.avatarFallback]}>
      {/* theme-exempt: initial sits on the brand-coloured fill */}
      <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>
        {name[0]?.toUpperCase() ?? '?'}
      </Text>
    </View>
  );
}

interface RowButtonProps {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
  /** A completed toggle (Following): outline instead of the soft fill. */
  active?: boolean;
  /** A write is in flight: dimmed and not tappable. */
  pending?: boolean;
  /** 'pill' is fully round (Follow); the default is the squarer action button. */
  shape?: 'rounded' | 'pill';
  /** A glyph before the label, e.g. the route card's Directions arrow. */
  icon?: ReactNode;
  /** Which side of the label the icon sits on. Add to GCal puts it after. */
  iconPosition?: 'start' | 'end';
  /** Unavailable rather than busy: not tappable, dimmed harder than `pending`. */
  disabled?: boolean;
  /**
   * 'info' is a solid blue button with a white label (Add to GCal); the default
   * is the soft brand fill. `active` (the outline state) only applies to the
   * default tone.
   */
  tone?: 'soft' | 'info';
}

/** The soft-brand action on the right of a row. */
export function RowButton({
  label,
  onPress,
  accessibilityLabel,
  active = false,
  pending = false,
  shape = 'rounded',
  icon,
  iconPosition = 'start',
  disabled = false,
  tone = 'soft',
}: RowButtonProps) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: active, disabled: pending || disabled }}
      disabled={pending || disabled}
      onPress={onPress}
      // Compact in-row button (app/lib/sizing.ts): 36 drawn, slop to 44. It
      // drew ~32-34 with a 13pt label and no slop.
      hitSlop={hitSlopFor(CONTROL_HEIGHT.compact)}
      style={[
        styles.button,
        shape === 'pill' ? styles.buttonPill : null,
        // Brand fill while unset; once done, the "Following" chip (tint,
        // brand border, accent label) shared by every Follow button in the app.
        active ? styles.buttonActive : null,
        tone === 'info' ? styles.buttonInfo : null,
        pending ? { opacity: 0.6 } : null,
        disabled ? { opacity: 0.5 } : null,
      ]}
    >
      {active && tone === 'soft' ? (
        <FollowCheckIcon width={12} height={9} color={colors.accent} />
      ) : null}
      {iconPosition === 'start' ? icon : null}
      <Text
        style={[
          styles.buttonText,
          active ? { color: colors.accent } : null,
          tone === 'info' ? styles.buttonInfoText : null,
        ]}
      >
        {label}
      </Text>
      {iconPosition === 'end' ? icon : null}
    </Pressable>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    main: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    // A tappable row is a list row (app/lib/sizing.ts): the host row was only
    // as tall as its 32pt avatar. Inset rows already clear 48 with padding.
    mainPressable: {
      minHeight: ROW_MIN_HEIGHT,
    },
    mainInset: {
      paddingVertical: 10,
      paddingLeft: 12,
    },
    mainInsetRight: {
      paddingRight: 12,
    },
    trailingInset: {
      paddingVertical: 10,
      paddingRight: 12,
    },
    titleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    title: {
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: 14,
      color: c.ink,
      flexShrink: 1,
    },
    subtitle: {
      fontFamily: 'Roboto-Flex',
      fontSize: 14,
      color: c.ink,
      marginTop: 2,
    },
    badge: {
      width: 34,
      height: 34,
      borderRadius: 8,
      backgroundColor: c.segmentTrack,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatar: {
      width: 32,
      height: 32,
      borderRadius: 16,
    },
    avatarFallback: {
      backgroundColor: c.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    button: {
      minWidth: 84,
      minHeight: CONTROL_HEIGHT.compact,
      flexDirection: 'row',
      gap: 6,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.brand,
      backgroundColor: c.brand,
      paddingHorizontal: 14,
    },
    buttonPill: {
      borderRadius: 999,
      paddingHorizontal: 16,
    },
    buttonActive: {
      borderColor: c.brand,
      backgroundColor: c.brandTint,
    },
    buttonInfo: {
      borderColor: c.infoFill,
      backgroundColor: c.infoFill,
    },
    buttonInfoText: {
      color: '#FFFFFF', // theme-exempt: label on the filled info button, white in both themes
    },
    buttonText: {
      fontFamily: 'Roboto-Flex-SemiBold',
      fontSize: CONTROL_LABEL.control,
      // White on the brand fill (both themes: the brand clears AA with white).
      color: '#FFFFFF', // theme-exempt: label on the filled brand button
    },
  });
