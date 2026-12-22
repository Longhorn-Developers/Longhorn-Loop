import type { ImageSourcePropType } from 'react-native';
import { TAXONOMY_BUCKETS, type BucketId, type TaxonomyTag } from '@/shared/taxonomy';

/**
 * Stock photo an event shows when it has no flyer, chosen from its tags.
 *
 * Lasya's event-card component in Figma (LOOP-Design, node 1196-1787) swaps the
 * drawn placeholder for a real photo that matches what the event is about, so a
 * grid of flyerless events reads as "study group, concert, food" instead of a
 * wall of the same tower art. The ten campus photos came from that frame; the
 * sports, food, arts, gaming, travel and spirituality ones were added because
 * nothing in the frame fit those buckets.
 *
 * LICENSING: every file is from Unsplash under the free Unsplash License (no
 * attribution required, commercial use allowed). Two photos in the Figma frame
 * were Unsplash+ (paid, watermarked) and were deliberately left out — do not
 * re-add them, or any `plus.unsplash.com` image, without a paid licence. The
 * Unsplash id of each file is next to it below so it can be traced.
 *
 * Bundled with require() rather than loaded from Unsplash's CDN: these show on
 * a large share of cards, so they must appear instantly and offline, and the
 * set is small (~2.3 MB across 16 files, each capped at 1200px / q78).
 *
 * An event with no tags (or none we know) gets null, and EventFlyerPlaceholder
 * falls back to the drawn artwork, so nothing regresses for untagged events.
 */
const PHOTOS = {
  'sunset-picnic': require('@/assets/images/event-placeholders/sunset-picnic.jpg'), // 96DW4Pow3qI
  'stairwell-study': require('@/assets/images/event-placeholders/stairwell-study.jpg'), // B2vmYGtilHc
  'library-reading-room': require('@/assets/images/event-placeholders/library-reading-room.jpg'), // PjpRF0LhBB8
  'lawn-study': require('@/assets/images/event-placeholders/lawn-study.jpg'), // SQVABUT4DoM
  'laptop-laughing': require('@/assets/images/event-placeholders/laptop-laughing.jpg'), // XkKCui44iM0
  'lecture-hall': require('@/assets/images/event-placeholders/lecture-hall.jpg'), // YRMWVcdyhmI
  'library-stacks': require('@/assets/images/event-placeholders/library-stacks.jpg'), // ggeZ9oyI-PE
  'reading-table': require('@/assets/images/event-placeholders/reading-table.jpg'), // omeaHbEFlN4
  'concert-crowd': require('@/assets/images/event-placeholders/concert-crowd.jpg'), // qgUNuSjnp2Q
  hackathon: require('@/assets/images/event-placeholders/hackathon.jpg'), // rh4xapY-haI
  'sports-huddle': require('@/assets/images/event-placeholders/sports-huddle.jpg'), // ohAr6vNawiI
  'food-share': require('@/assets/images/event-placeholders/food-share.jpg'), // E6HjQaB7UEA
  'art-studio': require('@/assets/images/event-placeholders/art-studio.jpg'), // PxXp68n9vzk
  'gaming-controllers': require('@/assets/images/event-placeholders/gaming-controllers.jpg'), // eCktzGjC-iU
  'travel-backpackers': require('@/assets/images/event-placeholders/travel-backpackers.jpg'), // UmV2wr-Vbq8
  'meditation-loft': require('@/assets/images/event-placeholders/meditation-loft.jpg'), // ciqbTWuGgBI
} satisfies Record<string, ImageSourcePropType>;

type PhotoKey = keyof typeof PHOTOS;

/**
 * One photo per bucket, so every tag has an answer. Typed as a full
 * Record<BucketId, …>: adding a bucket to shared/taxonomy.ts without picking a
 * photo here is a compile error rather than a silent fall back to the artwork.
 */
const BUCKET_PHOTO: Record<BucketId, PhotoKey> = {
  performing: 'concert-crowd',
  arts: 'art-studio',
  sports: 'sports-huddle',
  food: 'food-share',
  tech: 'hackathon',
  education: 'lecture-hall',
  outdoors: 'travel-backpackers',
  gaming: 'gaming-controllers',
  social: 'sunset-picnic',
  travel: 'travel-backpackers',
  nightlife: 'concert-crowd',
  spirituality: 'meditation-loft',
};

/**
 * Tags that fit a different photo than their bucket's. Education carries most
 * of these because most of the Figma photos are study scenes, and spreading
 * them out keeps a feed of academic events from showing one lecture hall over
 * and over. Keyed by TaxonomyTag so a renamed tag fails to compile.
 */
const TAG_PHOTO: Partial<Record<TaxonomyTag, PhotoKey>> = {
  'Poetry & Spoken Word': 'reading-table',
  'Startup & Entrepreneurship': 'laptop-laughing',
  'Workshops & Seminars': 'laptop-laughing',
  'Academic Research': 'library-reading-room',
  'Personal/Leadership Development': 'stairwell-study',
  'Study Groups': 'lawn-study',
  'Finance & Investing': 'library-stacks',
  'Gardening & Fishing': 'sunset-picnic',
};

const BUCKET_OF_TAG: ReadonlyMap<string, BucketId> = new Map(
  TAXONOMY_BUCKETS.flatMap((bucket) =>
    bucket.tags.map((tag) => [tag, bucket.id as BucketId] as const),
  ),
);

function photoForTag(tag: string): PhotoKey | undefined {
  const override = TAG_PHOTO[tag as TaxonomyTag];
  if (override) return override;
  const bucket = BUCKET_OF_TAG.get(tag);
  return bucket ? BUCKET_PHOTO[bucket] : undefined;
}

/**
 * The placeholder photo for an event, or null for the drawn artwork.
 *
 * Tags win over the bucket because they are more specific ("Study Groups"
 * beats "education"). The first known tag decides: the server returns tags in
 * the classifier's order, so that is its strongest match. `discovery_bucket`
 * covers events whose tags are all unknown to this build (a tag added on the
 * server before the client ships).
 */
export function placeholderPhotoFor(
  tags: readonly string[] | null | undefined,
  bucket?: string | null,
): ImageSourcePropType | null {
  for (const tag of tags ?? []) {
    const key = photoForTag(tag);
    if (key) return PHOTOS[key];
  }
  if (bucket && bucket in BUCKET_PHOTO) return PHOTOS[BUCKET_PHOTO[bucket as BucketId]];
  return null;
}
