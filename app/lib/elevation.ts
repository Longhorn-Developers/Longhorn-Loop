// The app's elevation scale: the one place a shadow is defined.
//
// Light mode is white-first: the page (--lhl-background) and a card
// (--lhl-surface) are both #FFFFFF, so a card is told apart from the page by
// one of these shadows plus its hairline border, not by a colour step. Before
// this, each component rolled its own shadowColor / shadowOpacity /
// shadowRadius / elevation, and the same "card" sat at five different depths
// across the app.
//
// Why `boxShadow` and not the shadow* props: React Native 0.76+ (new
// architecture, which Expo 58 always runs) renders the CSS `boxShadow` string
// identically on iOS, Android and web. The legacy props were iOS-only, and
// Android's `elevation` gave a different, harder shadow from a single number,
// which is why the old shadows never matched between platforms.
//
// Use it through the style prop next to className:
//   <View className="rounded-2xl border border-lhlBorderSoft bg-lhlSurface p-4" style={elevation.card} />
//
// Dark mode reuses the same values. A black shadow barely shows on the dark
// page, which is fine: dark separates cards by lightening the surface
// (--lhl-surface is a step above --lhl-background there) instead.
//
// These are black at low alpha in both themes, so they're neutral to the
// hardcoded-colour check in server/test/test_theme_tokens.ts (it scans for
// hex, and these are rgba).

import type { ViewStyle } from 'react-native';

export const elevation = {
  /**
   * The one card per screen that should lead: the featured / "tonight" event,
   * a hero card. Use sparingly; if everything is featured, nothing is.
   */
  featured: { boxShadow: '0px 4px 16px rgba(0, 0, 0, 0.07)' },
  /** Every standard card, list row card, tile and sheet section. */
  card: { boxShadow: '0px 2px 6px rgba(0, 0, 0, 0.04)' },
  /**
   * The SELECTED segment of a segmented control, and small raised controls
   * sitting on a card (a bookmark button over an image). Unselected segments
   * get no shadow at all.
   */
  control: { boxShadow: '0px 1px 4px rgba(0, 0, 0, 0.08)' },
  /**
   * Things that float ABOVE the page rather than sit on it: toasts, dropdown
   * menus, map callouts, sticky bottom bars, buttons over photos. The only
   * level that is allowed to be noticeably darker, because it has to separate
   * from whatever content is scrolling underneath.
   */
  floating: { boxShadow: '0px 6px 20px rgba(0, 0, 0, 0.12)' },
} as const satisfies Record<string, ViewStyle>;

export type ElevationLevel = keyof typeof elevation;
