// Colours for text and controls drawn over an event's flyer on Home.
//
// Fixed in both themes on purpose: the flyer underneath is not themed, so a
// themed text colour could land dark-on-dark on a dark photo. Shared by every
// Home card that puts text over an image so they darken and tag the same way.

export const OVERLAY_TEXT = '#FFFFFF'; // theme-exempt: text over a darkened flyer
export const SCRIM_CLEAR = 'rgba(0,0,0,0)'; // theme-exempt
// The caption scrim's three stops (see CaptionScrim.tsx). These are the knobs
// for readability: raise SCRIM_DARK for titles on very bright flyers, lower it
// if the bottom of the photo goes too murky. SCRIM_MID shapes the fade; keep it
// well under SCRIM_DARK or the scrim reads as a dark box with a soft top edge.
export const SCRIM_DARK = 'rgba(0,0,0,0.80)'; // theme-exempt: bottom of the caption scrim
export const SCRIM_MID = 'rgba(0,0,0,0.35)'; // theme-exempt: midpoint of the caption scrim
// The compact Spotlight cards' scrim (CaptionScrim coverage="full"). Those
// tiles are short enough that a two-line title plus the time fills nearly the
// whole height, so the bottom-60% fade left the first line on bare photo. This
// one covers the full card: lightly darkened at the top, under the category
// tag, and at the title's own strength from the middle down.
export const SCRIM_FULL_TOP = 'rgba(0,0,0,0.20)'; // theme-exempt
export const SCRIM_FULL_MID = 'rgba(0,0,0,0.65)'; // theme-exempt
export const SCRIM_FULL_BOTTOM = 'rgba(0,0,0,0.85)'; // theme-exempt
/** Soft shadow under text on the full scrim, for the brightest flyers. */
export const OVERLAY_TEXT_SHADOW = 'rgba(0,0,0,0.5)'; // theme-exempt
export const DIM = 'rgba(0,0,0,0.12)'; // theme-exempt: evens out very bright flyers
export const PILL_FILL = 'rgba(70,70,70,0.6)'; // theme-exempt: translucent grey tag
