// Screen-reader plumbing for "card is the button, with smaller buttons inside
// it" — FlyerCard, CompactEventRow, EventCard, ProfileEventCard, EventMiniCard
// and Home's Orgs For You cards.
//
// THE PROBLEM. Each of those cards is one Pressable (opens the event / org)
// with a Save, Follow or Dismiss control nested inside. A Pressable is
// `accessible` by default, and on iOS an accessible view is a leaf: VoiceOver
// reads it as one element and never visits anything inside it. So the nested
// bookmark was simply unreachable — a VoiceOver user could open an event but
// not save it from the card. TalkBack is the opposite failure: it does still
// focus a clickable child, so the same control was reachable on Android only,
// and announced as a bare "Save event" with no hint which card it belonged to.
//
// THE FIX, the standard React Native one. The card stays the single focusable
// element, with a label that summarises everything printed on it, and each
// nested control becomes a custom accessibility action on the card
// (`accessibilityActions` + `onAccessibilityAction`). VoiceOver offers them on
// the swipe-up/down actions rotor; TalkBack lists them in its Actions menu.
// The nested controls are then hidden from the screen reader so TalkBack
// doesn't expose each one twice (once as an action, once as its own stop).
//
// WEB IS DELIBERATELY LEFT ALONE. react-native-web renders each Pressable /
// TouchableOpacity as a focusable div, so the nested controls are already
// reachable with Tab and activatable with Enter/Space (RNW's PressResponder
// stops the keydown there, so it doesn't also open the card). Custom actions
// have no web equivalent — RNW drops `accessibilityActions` — so the nested
// controls ARE the web affordance. Hiding them there would strand keyboard and
// web screen-reader users, hence the Platform check below rather than relying
// on RNW happening to strip the hide props today (0.21 does; a future
// version mapping them to aria-hidden would leave focusable, unnamed buttons).

import { Platform, type ViewProps } from 'react-native';

/**
 * One screen-reader label from the pieces a card shows, in reading order,
 * skipping the ones this card doesn't have. Commas, not the visual "·" / "•"
 * separators: VoiceOver reads a comma as a short pause, and some voices read
 * the bullet characters aloud ("dot").
 */
export function cardLabel(...parts: (string | null | undefined | false)[]): string {
  return parts
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean)
    .join(', ');
}

/**
 * Spread onto a control nested inside a card Pressable whose job has been
 * re-exposed as one of the card's accessibilityActions. Native only — see the
 * header for why web keeps the control focusable. `no-hide-descendants` rather
 * than `no` so the glyph inside can't surface on its own either. Touch handling
 * is untouched: these props only affect the accessibility tree.
 */
export const NESTED_CONTROL_A11Y: Pick<
  ViewProps,
  'accessibilityElementsHidden' | 'importantForAccessibility'
> =
  Platform.OS === 'web'
    ? {}
    : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' };
