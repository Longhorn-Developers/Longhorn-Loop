// Each discovery bucket's colour: a pastel icon tile and a deep icon ink.
//
// From the Figma ("Create Event (2 of 6)", Frame 287 tiles), where every
// bucket card leads with its own coloured tile instead of one grey plate. The
// colour follows the bucket, not the screen: step 2's list and step 3's "your
// bucket" card read from here, so the choice you made is the same colour on
// the next page.
//
// Figma defines six of the twelve buckets (social, gaming, education, sports,
// food, nightlife). The other six are new pairs in the same family -- a light
// tile around 85-90% lightness, an ink dark enough to clear 4.5:1 on it --
// so they sit in the set rather than standing out from it. Swap them here if
// design gives them their own.
//
// Dark mode flips the pair: the deep ink becomes a muted tile (at partial
// alpha over the dark surface) and the pastel becomes the icon, so the tile
// keeps its hue without glowing.
//
// Hex here is deliberate and the one place it lives: these are per-category
// accents with no lhl* token to stand behind (twelve pairs, two themes), the
// same footing the taxonomy gives category icons in interestCategories.ts.

import { useAppTheme } from '@/app/context/ThemeContext';
import { withAlpha } from '@/app/lib/themeColors';

type Pair = { tile: string; ink: string };

const PAIRS: Record<string, Pair> = {
  // Figma.
  social: { tile: '#EBC6E8', ink: '#7A3A78' },
  gaming: { tile: '#D9CCF0', ink: '#4B3A8C' },
  education: { tile: '#D3E6C6', ink: '#2F5A1E' },
  sports: { tile: '#F6DC8A', ink: '#7A5A0A' },
  food: { tile: '#F2D3B3', ink: '#7A3A06' },
  nightlife: { tile: '#BFCDEB', ink: '#2F4A82' },
  // Same family, not in the Figma.
  tech: { tile: '#C6E6E3', ink: '#1E5A55' },
  performing: { tile: '#F4C9CF', ink: '#8A2F3C' },
  arts: { tile: '#F6E9DB', ink: '#A34E0B' },
  outdoors: { tile: '#CFE3D6', ink: '#2C5E3F' },
  spirituality: { tile: '#E6DCCB', ink: '#5E4A2C' },
  travel: { tile: '#C8E0F2', ink: '#1F4F73' },
};

/** Figma's "Campus-Wide" tile; also the fallback for an unknown bucket id. */
const FALLBACK: Pair = { tile: '#F6E9DB', ink: '#A34E0B' };

export type BucketColors = { tile: string; icon: string };

/** The tile background and icon colour for a bucket, in the active theme. */
export function useBucketColors(): (bucketId: string | null | undefined) => BucketColors {
  const { isDark } = useAppTheme();
  return (bucketId) => {
    const pair = (bucketId && PAIRS[bucketId]) || FALLBACK;
    return isDark
      ? { tile: withAlpha(pair.ink, 0.55), icon: pair.tile }
      : { tile: pair.tile, icon: pair.ink };
  };
}
