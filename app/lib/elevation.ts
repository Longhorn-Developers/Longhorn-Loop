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
// Use it through the hook, under the same name, next to className:
//   const elevation = useElevation();
//   <View className="rounded-2xl border border-lhlBorderSoft bg-lhlSurface p-4" style={elevation.card} />
//
// Why a hook and not a constant: the light values all but vanish on the dark
// page (#14171C) -- a 4%-black shadow on near-black is no shadow at all, so in
// dark the featured card stopped leading and toasts stopped floating. Dark
// needs much stronger shadows plus a faint light rim, which is the usual way
// depth reads on a dark UI. Cards in dark also still separate by fill (surface
// sits a step above the page, and surface-raised a step above that), so the
// dark shadows only have to add depth, not carry it alone.
//
// These are rgba, not hex, so they're neutral to the hardcoded-colour check in
// server/test/test_theme_tokens.ts.

import type { ViewStyle } from 'react-native';

import { useAppTheme } from '@/app/context/ThemeContext';

type Scale = {
  /**
   * The one card per screen that should lead: the featured / "tonight" event,
   * a hero card. Use sparingly; if everything is featured, nothing is. Pair it
   * with bg-lhlSurfaceRaised so it also leads in dark, where shadows are weak.
   */
  featured: ViewStyle;
  /** Every standard card, list row card, tile and sheet section. */
  card: ViewStyle;
  /**
   * The SELECTED segment of a segmented control, and small raised controls
   * sitting on a card or a photo (a bookmark button). Unselected segments get
   * no shadow at all.
   */
  control: ViewStyle;
  /**
   * Things that float ABOVE the page rather than sit on it: toasts, dropdown
   * menus, map callouts, sticky bars, sheets over a photo. The only level that
   * is allowed to be noticeably darker, because it has to separate from
   * whatever content is scrolling underneath.
   */
  floating: ViewStyle;
};

/** The values from the Organizations handoff. */
export const LIGHT_ELEVATION = {
  featured: { boxShadow: '0px 4px 16px rgba(0, 0, 0, 0.07)' },
  card: { boxShadow: '0px 2px 6px rgba(0, 0, 0, 0.04)' },
  control: { boxShadow: '0px 1px 4px rgba(0, 0, 0, 0.08)' },
  floating: { boxShadow: '0px 6px 20px rgba(0, 0, 0, 0.12)' },
} as const satisfies Scale;

/**
 * Same four levels, retuned for the dark page. Each keeps the light level's
 * offset and blur so the "shape" of depth is the same in both themes; only the
 * strength changes. The 1px white rim (a zero-blur spread ring at a few
 * percent) is what actually outlines a raised surface on near-black -- the
 * shadow alone is close to invisible there. `card` gets no rim because every
 * card already has a hairline border in dark; featured's shadow is no darker than
 * a card's, since its raised fill already sets it apart; featured and floating get one
 * because they have to read as one step above everything else, and floating
 * things are often borderless.
 */
export const DARK_ELEVATION = {
  featured: {
    boxShadow: '0px 4px 16px rgba(0, 0, 0, 0.3), 0px 0px 0px 1px rgba(255, 255, 255, 0.06)',
  },
  card: { boxShadow: '0px 2px 6px rgba(0, 0, 0, 0.3)' },
  control: { boxShadow: '0px 1px 4px rgba(0, 0, 0, 0.45)' },
  floating: {
    boxShadow: '0px 6px 20px rgba(0, 0, 0, 0.55), 0px 0px 0px 1px rgba(255, 255, 255, 0.08)',
  },
} as const satisfies Scale;

export type ElevationLevel = keyof Scale;
export type Elevation = typeof LIGHT_ELEVATION | typeof DARK_ELEVATION;

/** The active scale. Re-renders when the Dark Mode toggle flips. */
export function useElevation(): Elevation {
  const { isDark } = useAppTheme();
  return isDark ? DARK_ELEVATION : LIGHT_ELEVATION;
}
