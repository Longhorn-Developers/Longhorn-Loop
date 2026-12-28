// Backdrop + card layout for the centred dialogs that sit inside an RN <Modal>.
//
// WHY THIS EXISTS — the screen-reader bug it replaces:
//
// Every centred dialog used to be built as
//
//   <Pressable onPress={close}>          ← full-screen scrim, tap-outside-to-close
//     <Pressable onPress={() => {}}>     ← the card, swallowing its own taps
//       title / body / buttons
//
// Pressable is `accessible` by default, and on iOS an accessible view is ONE
// VoiceOver element: everything inside it is flattened into a single label and
// none of the children can be focused on their own. So in ProfileModal (and the
// check-in QR overlay, which even labelled the scrim "Close QR code") VoiceOver
// could land on the backdrop and nothing else — the title, the body, and every
// button, including "Yes, Delete" on the delete-account confirm, were
// unreachable. Marking the inner card `accessible={false}` did not help,
// because the OUTER Pressable is the one doing the grouping.
//
// The fix is structural rather than a prop: the scrim is a SIBLING of the card,
// not its parent, so it can never be an accessibility container for the
// dialog's content.
//
//   <View flex-1>
//     <View content layer, zIndex 1, pointerEvents box-none>   ← centres the card
//       <View card, accessibilityViewIsModal, role=dialog on web>
//     <Pressable scrim, absoluteFill, zIndex 0, hidden from AT> ← tap-outside-to-close
//
// Calls that are not obvious from the markup:
//
// 1. THE SCRIM COMES LAST IN THE TREE, then is pushed behind with zIndex. On web,
//    react-native-web's Modal focus trap (ModalFocusTrap.focusFirstDescendant)
//    calls `.focus()` on each DOM node in order until one sticks, and
//    `.focus()` sticks on a tabIndex=-1 element too. With the scrim first, the
//    trap parked keyboard/screen-reader focus on an empty, unlabelled
//    full-screen div. With the card first, focus lands on the dialog's first
//    real control. zIndex then restores the visual stacking on all three
//    platforms (RNW Views are position:relative, so CSS z-index applies).
//
// 2. THE CONTENT LAYER IS `pointerEvents: 'box-none'`. It fills the screen so it
//    can centre the card, but it must not eat taps meant for the scrim beneath
//    it: box-none lets touches on its own empty area fall through while the card
//    still receives its own. Taps on the card's blank space no longer need an
//    "absorbing" Pressable — the scrim is a sibling, not an ancestor, so a tap on
//    the card never bubbles to it on native (responder chain) or web (DOM).
//    It's a style, not the prop: react-native-web warns on the prop form.
//
// 3. THE SCRIM IS HIDDEN FROM ASSISTIVE TECH, deliberately. It has no label and
//    every dialog that uses this frame has its own Cancel / Close / Done button,
//    which is the accessible way out. `aria-hidden` maps to
//    accessibilityElementsHidden (iOS), importantForAccessibility
//    "no-hide-descendants" (Android) and aria-hidden (web). A focusable "Close
//    dialog" scrim would just be a second, worse, close button announced
//    before the content.
//
//    Focusability differs per platform (see `scrimFocusProps`). On native,
//    `tabIndex={-1}` keeps it off Android keyboard focus (RN maps tabIndex -1
//    to focusable=false). On web -1 is NOT enough: it still lets `.focus()`
//    stick, and the RNW focus trap calls focusLastDescendant when you Shift+Tab
//    off the first button. That walks the DOM from the END, where the scrim
//    lives (note 1), so keyboard and screen-reader focus would vanish onto an
//    aria-hidden full-screen div. RNW's Pressable always writes a tabIndex
//    (0, or -1 when disabled) unless one is passed; passing null makes
//    createDOMProps emit no tabindex attribute, so the div is not focusable at
//    all and the trap wraps to the card's last control instead.
//
// 4. MODALITY FOR SCREEN READERS. `accessibilityViewIsModal` (iOS) makes
//    VoiceOver ignore the card's siblings. `onAccessibilityEscape` is the
//    VoiceOver two-finger "Z" scrub; UIKit delivers it up the view hierarchy
//    from the focused element, so it reaches the card from any button inside.
//    Callers should pass the same handler as the Modal's `onRequestClose`
//    (Android back), so the "go back" gesture means the same thing everywhere.
//    Android needs neither: RN's Modal is a separate Dialog window, and
//    TalkBack already confines focus to it.
//
// 5. WEB DIALOG SEMANTICS. react-native-web's Modal already wraps its content
//    in an unnamed role="dialog" aria-modal element and closes on Escape (via
//    onRequestClose). The card adds role="dialog" + aria-modal + aria-label so
//    the dialog is announced by NAME ("Delete account, dialog"). Web-only on
//    purpose: on Android an `aria-label` on a container becomes its
//    contentDescription, which makes TalkBack read the card as one node — the
//    very grouping bug this file exists to remove.
//
// 6. THE CARD'S EDGE LIVES HERE. Every dialog gets the same soft hairline and
//    floating shadow, so no caller has to remember them: a white card over the
//    white light-mode page, or a near-black one over the dark page, reads as
//    flat without an edge. Callers' cardStyle comes last and can override it.

import { useElevation } from '@/app/lib/elevation';
import { useThemeColors } from '@/app/lib/themeColors';
import React from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';

export interface ModalDialogFrameProps {
  /** The dialog's spoken name on web (note 5). Usually its title. */
  label: string;
  /** Tap on the scrim. Leave undefined when an outside tap must not close. */
  onBackdropPress?: () => void;
  /** VoiceOver escape scrub (note 4). Pass the Modal's onRequestClose handler. */
  onAccessibilityEscape?: () => void;
  /** Scrim colour. A className or a style — callers differ in how they tint it. */
  backdropClassName?: string;
  backdropStyle?: StyleProp<ViewStyle>;
  /** The full-screen layer that centres the card; carries the side padding. */
  containerClassName?: string;
  containerStyle?: StyleProp<ViewStyle>;
  cardClassName?: string;
  cardStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export default function ModalDialogFrame({
  label,
  onBackdropPress,
  onAccessibilityEscape,
  backdropClassName,
  backdropStyle,
  containerClassName,
  containerStyle,
  cardClassName,
  cardStyle,
  children,
}: ModalDialogFrameProps) {
  const colors = useThemeColors();
  const elevation = useElevation();
  // Note 5: web-only dialog semantics.
  const webDialogProps: ViewProps =
    Platform.OS === 'web' ? { role: 'dialog', 'aria-modal': true, 'aria-label': label } : {};
  // Note 3: no tabindex at all on web (null is outside RN's `0 | -1` type but is
  // exactly what react-native-web's Pressable needs to omit the attribute);
  // -1 on native.
  const scrimFocusProps: PressableProps =
    Platform.OS === 'web' ? ({ tabIndex: null } as unknown as PressableProps) : { tabIndex: -1 };

  return (
    <View style={styles.root}>
      {/* Note 2: centres the card without blocking taps meant for the scrim. */}
      <View style={[styles.contentLayer, containerStyle]} className={containerClassName}>
        <View
          accessibilityViewIsModal
          onAccessibilityEscape={onAccessibilityEscape}
          {...webDialogProps}
          // Note 6.
          style={[
            { borderWidth: 1, borderColor: colors.borderSoft },
            elevation.floating,
            cardStyle,
          ]}
          className={cardClassName}
        >
          {children}
        </View>
      </View>

      {/* Notes 1 and 3: last in the tree, drawn behind, invisible to AT. */}
      <Pressable
        accessible={false}
        aria-hidden
        {...scrimFocusProps}
        onPress={onBackdropPress}
        style={[styles.backdrop, backdropStyle]}
        className={backdropClassName}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  contentLayer: { flex: 1, zIndex: 1, pointerEvents: 'box-none' },
  // absoluteFill, not absoluteFillObject: RN 0.83 removed the latter at
  // runtime (see DragDismissSheet).
  backdrop: { ...StyleSheet.absoluteFill, zIndex: 0 },
});
