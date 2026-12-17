// Press-and-hold a profile picture to see it big (the Instagram / LinkedIn
// gesture). Used for every person's avatar and for org logos — see
// usePhotoPreview / PreviewableAvatar below for how a call site opts in.
//
// ---------------------------------------------------------------------------
// THE GESTURE.
//
// Hold ~300ms -> a large, rounded copy of the picture fades and scales in over
// the scrim, with a haptic tick. Lift the finger -> it goes away. A plain tap
// is untouched: it still does whatever the call site did before (open the
// profile, nothing, ...), because the long press only ADDS onLongPress /
// onPressOut to the existing pressable.
//
// "Lift to close" works because a touch stays with the view it started on.
// The preview is an RN <Modal>, i.e. a new view controller (iOS) / dialog
// window (Android) on top, but the finger that is still down keeps reporting
// to the avatar's pressable underneath, so that pressable's onPressOut is the
// release. If a platform ever CANCELS the in-flight touch when the modal
// appears instead, onPressOut would fire within a frame or two of opening and
// slam the preview shut before anyone saw it. So an onPressOut that arrives
// within STICKY_WINDOW_MS of opening is treated as that cancellation, and the
// preview stays up until a tap on the backdrop — a degraded but usable
// gesture rather than an invisible one.
//
// Why a Modal and not an overlay at the app root: several avatars live inside
// sheets that are themselves Modals (the followers / following sheet), and an
// in-window overlay would render BEHIND them.
//
// ---------------------------------------------------------------------------
// ACCESSIBILITY.
//
// The avatar gets accessibilityHint "Long press to preview" and a `longpress`
// accessibility action (VoiceOver: double-tap and hold; TalkBack: the actions
// menu). Opened that way there is no finger to lift, so it opens STICKY and
// closes from the backdrop, which is labelled "Close preview".
//
// Nothing to show (no photo, no Bevo, no logo — just initials) means no
// preview: the hint isn't added and the long press does nothing, rather than
// blowing up a monogram.

import {
  AvatarDisplay,
  hasAvatar,
  type AvatarFields,
} from '@/app/components/profile/AvatarDisplay';
import { useThemeColors } from '@/app/lib/themeColors';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

/** What to preview. */
export type PhotoPreviewSource =
  /** A person: photo, then Bevo, then legacy preset — AvatarDisplay's precedence. */
  | { kind: 'user'; user: AvatarFields }
  /**
   * A plain picture (an org logo). `shape` matches the thumbnail it came from:
   * org logos are rounded squares, people are circles.
   */
  | { kind: 'image'; uri: string; shape?: 'circle' | 'rounded' };

/** iOS's own long-press threshold is ~500ms; 300 matches Instagram's snappier feel. */
const LONG_PRESS_MS = 300;

/** See the header: a release this soon after opening is a cancelled touch, not a lift. */
const STICKY_WINDOW_MS = 120;

const OPEN_MS = 180;
const CLOSE_MS = 140;

/** Share of the screen's short side the preview takes, and a cap for tablets. */
const PREVIEW_SHARE = 0.72;
const PREVIEW_MAX = 340;

/** Rounded-square corner as a share of the side, ~ the org header's 16 / 92. */
const ROUNDED_RATIO = 0.18;

/** True when the source has a real picture to enlarge. */
export function canPreview(source: PhotoPreviewSource | null | undefined): boolean {
  if (!source) return false;
  return source.kind === 'user' ? hasAvatar(source.user) : Boolean(source.uri);
}

/** Props to spread onto the pressable that already wraps the thumbnail. */
export interface PhotoPreviewPressProps {
  onLongPress?: () => void;
  onPressOut?: () => void;
  delayLongPress?: number;
  accessibilityHint?: string;
  accessibilityActions?: { name: string; label?: string }[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
}

/**
 * The hook form, for call sites that already have their own Pressable /
 * TouchableOpacity (and its styling, onPress, label) around the thumbnail:
 * spread `pressProps` onto it and render `preview` anywhere next to it.
 *
 * Careful when the pressable has its own onPressOut: compose them, since the
 * spread would replace it. (None of the current call sites have one.)
 */
export function usePhotoPreview(source: PhotoPreviewSource | null | undefined): {
  pressProps: PhotoPreviewPressProps;
  preview: ReactNode;
} {
  const enabled = canPreview(source);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  // Refs alongside the state: onPressOut can run before React has re-rendered
  // with open = true, and must see the live value either way.
  const isOpen = useRef(false);
  const openedAt = useRef(0);
  const sticky = useRef(false);

  const show = useCallback(
    (stickyOpen: boolean) => {
      if (!enabled) return;
      openedAt.current = Date.now();
      sticky.current = stickyOpen;
      isOpen.current = true;
      setClosing(false);
      setOpen(true);
      // Web has no haptics engine (expo-haptics is a no-op or throws there).
      if (Platform.OS !== 'web') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      }
    },
    [enabled],
  );

  const requestClose = useCallback(() => setClosing(true), []);

  const onPressOut = useCallback(() => {
    // Also fires after every ordinary tap, when nothing is open.
    if (!isOpen.current || sticky.current) return;
    if (Date.now() - openedAt.current < STICKY_WINDOW_MS) {
      sticky.current = true;
      return;
    }
    requestClose();
  }, [requestClose]);

  const onAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'longpress') show(true);
    },
    [show],
  );

  const onLongPress = useCallback(() => show(false), [show]);

  // Stable, because the overlay's animation effect depends on it: a fresh
  // closure each render would restart the fade every time the parent did.
  const onClosed = useCallback(() => {
    isOpen.current = false;
    setOpen(false);
    setClosing(false);
  }, []);

  const pressProps: PhotoPreviewPressProps = enabled
    ? {
        onLongPress,
        onPressOut,
        delayLongPress: LONG_PRESS_MS,
        accessibilityHint: 'Long press to preview',
        accessibilityActions: [{ name: 'longpress', label: 'Preview photo' }],
        onAccessibilityAction,
      }
    : {};

  const preview =
    open && source ? (
      <PhotoPreviewOverlay
        source={source}
        closing={closing}
        onRequestClose={requestClose}
        onClosed={onClosed}
      />
    ) : null;

  return { pressProps, preview };
}

/**
 * The wrapper form: put it around the thumbnail where nothing pressable was
 * there before (profile headers, the org logo), or pass the old tap as
 * `onPress`. Takes the thumbnail's frame as `style` / `className`.
 */
export function PreviewableAvatar({
  preview,
  onPress,
  children,
  style,
  className,
  accessibilityLabel,
  pressedOpacity,
}: {
  preview: PhotoPreviewSource | null | undefined;
  onPress?: () => void;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  className?: string;
  /** Read before the hint, e.g. "Jane's profile photo". */
  accessibilityLabel?: string;
  /**
   * Dim to this while pressed — for call sites replacing a TouchableOpacity,
   * so the tap feedback doesn't vanish. Applied through a style function, so
   * leave it unset when using `className` (NativeWind merges a class into a
   * plain style object, not into a function).
   */
  pressedOpacity?: number;
}) {
  const { pressProps, preview: overlay } = usePhotoPreview(preview);
  const interactive = Boolean(onPress) || canPreview(preview);

  if (!interactive) {
    return (
      <View style={style} className={className}>
        {children}
      </View>
    );
  }

  return (
    <>
      <Pressable
        onPress={onPress}
        {...pressProps}
        // A picture with nothing but a preview is an image, not a button: a
        // screen reader announcing "button" would promise a tap that does
        // nothing.
        accessibilityRole={onPress ? 'button' : 'image'}
        accessibilityLabel={accessibilityLabel}
        style={
          pressedOpacity === undefined
            ? style
            : ({ pressed }) => [style, pressed ? { opacity: pressedOpacity } : null]
        }
        className={className}
      >
        {children}
      </Pressable>
      {overlay}
    </>
  );
}

function PhotoPreviewOverlay({
  source,
  closing,
  onRequestClose,
  onClosed,
}: {
  source: PhotoPreviewSource;
  closing: boolean;
  onRequestClose: () => void;
  onClosed: () => void;
}) {
  const colors = useThemeColors();
  const { width, height } = useWindowDimensions();
  const size = Math.min(Math.min(width, height) * PREVIEW_SHARE, PREVIEW_MAX);

  const progress = useSharedValue(0);
  useEffect(() => {
    if (closing) {
      progress.value = withTiming(
        0,
        { duration: CLOSE_MS, easing: Easing.in(Easing.quad) },
        (finished) => {
          if (finished) runOnJS(onClosed)();
        },
      );
    } else {
      progress.value = withTiming(1, { duration: OPEN_MS, easing: Easing.out(Easing.cubic) });
    }
  }, [closing, progress, onClosed]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const photoStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    // Grows out of the thumbnail's direction rather than popping in at full size.
    transform: [{ scale: 0.85 + 0.15 * progress.value }],
  }));

  const radius =
    source.kind === 'image' && source.shape === 'rounded' ? size * ROUNDED_RATIO : size / 2;

  return (
    <Modal
      visible
      transparent
      // Reanimated drives the fade/scale; the Modal's own animation would slide
      // or fade the scrim on a different curve.
      animationType="none"
      statusBarTranslucent
      onRequestClose={onRequestClose}
    >
      <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
        <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
          {/* The theme scrim: dims whatever is behind in both themes (heavier in
              dark, see themeColors). The backdrop is the tap-outside close, and
              the only close when the preview opened sticky. */}
          <Pressable
            style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
            onPress={onRequestClose}
            accessibilityRole="button"
            accessibilityLabel="Close preview"
          />
        </Animated.View>

        <View style={styles.center} pointerEvents="box-none">
          <Animated.View
            style={[
              {
                width: size,
                height: size,
                borderRadius: radius,
                overflow: 'hidden',
                backgroundColor: colors.surface,
              },
              photoStyle,
            ]}
            accessibilityRole="image"
            accessibilityLabel={
              source.kind === 'user' ? 'Profile picture, enlarged' : 'Logo, enlarged'
            }
          >
            {source.kind === 'user' ? (
              // Same precedence as every thumbnail (photo > Bevo > preset), at
              // full preview size: the photo is the uploaded full-size file,
              // and a Bevo is vector, so it is redrawn crisp rather than
              // upscaled.
              <AvatarDisplay user={source.user} size={size} />
            ) : (
              <Image
                accessible
                accessibilityRole="image"
                accessibilityLabel="Photo preview"
                source={{ uri: source.uri }}
                style={{ width: size, height: size }}
                resizeMode="cover"
                accessibilityIgnoresInvertColors
              />
            )}
          </Animated.View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  center: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
