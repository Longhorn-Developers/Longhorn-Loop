// The app's size scale: control heights, tap areas, and the label sizes that
// go with them. One place, so a tab row on Profile and a tab row in the org
// console are the same height and every page reads as one app.
//
// WHY THIS EXISTS. Most screens were built straight from Figma frames, and the
// frames are drawn for a 402pt artboard at a designer's zoom, not a thumb on a
// 375pt phone. The copy-over gave us 23-35pt tab rows, 26pt chips, 22pt back
// arrows and 12px labels, and each was then rescued (or not) with hitSlop. An
// audit in Dec 2026 found ~270 of ~530 tappable controls short of the floor,
// ~190 with an effective area under 44pt, and testers kept describing the same
// thing: "some parts of the app are a lot smaller to tap than others".
//
// THE RULE. Grow the DRAWING to one of three heights below; reach for hitSlop
// only to pad a `compact` control up to the floor. hitSlop alone was the old
// approach and it has two problems: Android ignores the part of a hitSlop that
// falls outside the parent's bounds (so a slop-padded tab in a tight row still
// misses), and a control that LOOKS 26pt tall invites a 26pt-precise tap, so
// users aim small and miss anyway.
//
// THE NUMBERS.
//   44  iOS HIG minimum target, and WCAG 2.2's recommended target (2.5.5 AAA;
//       the 2.5.8 AA floor is 24). Material asks 48dp, which is ~44pt once
//       Android's density buckets round it, and is what `row` is for.
//   36  compact: buttons and chips that sit INSIDE a card or a dense row, where
//       44 would make the card all buttons. Always paired with hitSlopFor so the
//       finger still gets 44.
//   52  large: full-width primary actions at the foot of a screen or sheet.
//       Was 55 on PrimaryButton and 45 on ConsoleButton size="large"; one
//       number now, so the create wizard and Live Check-in agree.
//
// Label sizes are here, not in typography.ts, because they are chosen FOR the
// control height: 15 is iOS's subheadline and the smallest size that reads as
// a tab rather than a caption at 44pt; 14 is the floor for any text a finger is
// meant to hit (12-13 read as fine print, so users don't realise it's a button).
//
// Tailwind mirrors these as classes (tailwind.config.js -> height / minHeight /
// width / minWidth / fontSize). Prefer the classes in JSX; use these constants
// where a number is needed (hitSlopFor, style objects, icon sizes).

import { MIN_TAP_TARGET, hitSlopFor } from './tapTarget';

export { MIN_TAP_TARGET, hitSlopFor };

/** Control heights. Tailwind: `h-control-sm` / `h-control` / `h-control-lg` (and `min-h-*`). */
export const CONTROL_HEIGHT = {
  /** In-card buttons and chips. Pair with `hitSlopFor(CONTROL_HEIGHT.compact)`. */
  compact: 36,
  /** Tab rows, segmented controls, standalone buttons, sheet footers. */
  default: 44,
  /** Full-width primary actions (PrimaryButton, ConsoleButton size="large"). */
  large: 52,
} as const;

/**
 * Minimum height of a tappable list row. 48 rather than 44 so a row with a
 * 40pt avatar or icon tile still has breathing room, and to meet Material's
 * 48dp on Android. Tailwind: `min-h-row`.
 */
export const ROW_MIN_HEIGHT = 48;

/**
 * Icon-only buttons: the BOX is 44 (`h-tap w-tap`), whatever the glyph. A 15pt
 * back arrow is fine; a 15pt back arrow you have to hit is not. Draw the glyph
 * at its design size inside the 44 box, aligned to the edge it sat on, and pull
 * the box back with a negative margin if the frame's alignment matters.
 */
export const ICON_BUTTON = {
  size: MIN_TAP_TARGET,
  /** Default glyph for a back arrow / close / overflow in a header. */
  glyph: 22,
} as const;

/** Label sizes for controls. Tailwind: `text-tab`, `text-control`, `text-control-lg`. */
export const CONTROL_LABEL = {
  /** Underline tab rows and segmented controls. */
  tab: 15,
  /** Buttons, chips, pills, text buttons: the floor for anything tappable. */
  control: 14,
  /** Large (52) buttons. */
  large: 16,
} as const;

/** Underline tab rows (ProfileTabRow, the org console's section tabs). */
export const TAB_ROW = {
  height: CONTROL_HEIGHT.default,
  label: CONTROL_LABEL.tab,
  /** The active tab's brand underline. */
  underline: 2,
} as const;
