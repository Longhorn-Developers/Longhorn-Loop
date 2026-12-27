/**
 * Each event gets a score from four positive terms, then an optional penalty:
 *
 *   score = INTEREST*interest + POPULARITY*popularity
 *         + TIMELINESS*timeliness + FEATURED*featured
 *         - SEEN_PENALTY
 *
 * The seen penalty is user-specific. If this viewer already opened an event
 * but did not save or RSVP to it, we gently move it down so the feed can show
 * them something new. Saving or RSVP'ing is explicit interest and cancels the
 * penalty.
 */

// One tag on an event, with its stored classification confidence.
// score is null for keyword-fallback tags; see KEYWORD_CONFIDENCE below.
export type ScorableTag = { tag: string; score: number | null };

// Raw signals a scorer needs about one event. Maps to columns on `events`.
// scoredTags carries the tag + its confidence for ranking; the app-facing
// `tags: string[]` field lives on FeedEvent separately (different shape).
export type ScorableEvent = {
  id: number;
  start_datetime: string;
  is_featured: number | boolean;
  save_count: number;
  rsvp_count: number;
  view_count: number;
  scoredTags: ScorableTag[];
  bucketIds: string[];

  // Viewer-specific interaction state. Optional so tests/other callers that do
  // not load user state keep working and simply receive no seen penalty.
  has_seen?: boolean;
  is_saved?: boolean;
  is_rsvped?: boolean;
};

// The viewer's interest profile, from user_tags / selected buckets
export type UserInterest = {
  tags: ReadonlySet<string>;
  bucketIds: ReadonlySet<string>;
};

// Tunable weights. We want interest to dominate and
export const WEIGHTS = {
  interest: 0.5,
  popularity: 0.25,
  timeliness: 0.2,
  featured: 0.05,
} as const;

// Opening an event without taking a stronger action is a soft negative signal,
// not a hard exclusion. 0.15 is enough to rotate already-seen cards downward
// without overpowering a very strong interest/popularity match.
const SEEN_WITHOUT_ACTION_PENALTY = 0.15;

// Popularity is a weighted blend of the three signals (RSVP > save > view),
// then squashed by log so a few viral events don't dwarf everything else.
const POPULARITY_SIGNAL_WEIGHTS = { rsvp: 3, save: 2, view: 1 } as const;
// ~ score of 0.5 at this many weighted points; tuned on real data in phase 7.
const POPULARITY_MIDPOINT = 20;

// Timeliness half-life: an event this many hours out scores ~0.5.
const TIMELINESS_HALFLIFE_HOURS = 72;

// Map a stored tag score to a [0,1] confidence weight.
// During the LLM migration, an LLM-selected tag stores 0.72, which maps to
// full confidence without changing the existing feed-ranking behavior.
const CONFIDENCE_FLOOR = 0.55;
const CONFIDENCE_TOP = 0.72;
// Keyword-fallback tags have no score; treat as moderately confident.
const KEYWORD_CONFIDENCE = 0.6;

// Interest credit for an event that shares only a BUCKET with the user, no tag.
// Was 0.3, nearly half of one exact match (0.7). LOOP-273: "ranking surfaces
// events on tags only distantly related". A bucket is broad. Picking "AI &
// Machine Learning" puts you in Technology, and every hackathon and IT
// workshop then got close to half the credit of what you actually asked for.
// At 0.15 a bucket-only match still beats no match at all, but it is no longer
// enough to carry an event past better-timed or more popular ones.
const BUCKET_ONLY_INTEREST = 0.15;

function tagConfidence(score: number | null): number {
  const s = score ?? KEYWORD_CONFIDENCE;
  const ramp = (s - CONFIDENCE_FLOOR) / (CONFIDENCE_TOP - CONFIDENCE_FLOOR);
  return Math.max(0, Math.min(1, ramp));
}

/**
 * Interest term in [0, 1]. Each matched tag is weighted by its confidence so a
 * noisy low-score tag barely moves ranking. Bucket-only matches are a weaker
 * fallback. Saturates so one strong match ranks well.
 */
export function interestScore(
  event: Pick<ScorableEvent, 'scoredTags' | 'bucketIds'>,
  user: UserInterest,
): number {
  const matchConfidences = event.scoredTags
    .filter((t) => user.tags.has(t.tag))
    .map((t) => tagConfidence(t.score))
    .sort((a, b) => b - a);

  // First match full weight, extras discounted (0.7^i), scaled so one
  // full-confidence match reaches the 0.7 "one tag" level.
  let tagTerm = 0;
  matchConfidences.forEach((c, i) => {
    tagTerm += c * Math.pow(0.7, i);
  });
  tagTerm *= 0.7;

  const bucketMatches = event.bucketIds.filter((b) => user.bucketIds.has(b)).length;
  // Bucket-only affinity (no exact tag hit) is a weaker signal.
  const bucketTerm = tagTerm === 0 && bucketMatches > 0 ? BUCKET_ONLY_INTEREST : 0;

  return Math.min(1, tagTerm + bucketTerm);
}

/** Popularity term in [0, 1] from the denormalized signal counters. */
export function popularityScore(event: ScorableEvent): number {
  const points =
    Math.max(0, event.rsvp_count) * POPULARITY_SIGNAL_WEIGHTS.rsvp +
    Math.max(0, event.save_count) * POPULARITY_SIGNAL_WEIGHTS.save +
    Math.max(0, event.view_count) * POPULARITY_SIGNAL_WEIGHTS.view;

  if (points <= 0) return 0;
  // log1p ratio → smooth 0..~1 curve that hits ~0.5 at POPULARITY_MIDPOINT.
  return Math.log1p(points) / (Math.log1p(POPULARITY_MIDPOINT) * 2);
}

/**
 * Timeliness term in [0, 1]. Soonest upcoming events score highest; already-
 * started/past events score 0. Exponential decay with a 72h half-life.
 * `nowMs` is injected so scoring stays deterministic and testable.
 */
export function timelinessScore(event: ScorableEvent, nowMs: number): number {
  const startMs = new Date(event.start_datetime).getTime();
  if (!Number.isFinite(startMs)) return 0;

  const hoursOut = (startMs - nowMs) / (1000 * 60 * 60);
  if (hoursOut <= 0) return 0; // started or in the past

  return Math.pow(0.5, hoursOut / TIMELINESS_HALFLIFE_HOURS);
}

/**
 * User-specific repeat-exposure penalty.
 *
 * A view by itself means "I already inspected this once" and gently lowers the
 * card. A save or RSVP is stronger evidence that the user still wants it, so
 * those actions cancel the penalty completely.
 */
export function seenPenalty(event: ScorableEvent): number {
  if (!event.has_seen) return 0;
  if (event.is_saved || event.is_rsvped) return 0;
  return SEEN_WITHOUT_ACTION_PENALTY;
}

function featuredScore(event: ScorableEvent): number {
  return event.is_featured ? 1 : 0;
}

/** Combined weighted score. Higher = ranked earlier. */
export function scoreEvent(event: ScorableEvent, user: UserInterest, nowMs: number): number {
  const positiveScore =
    WEIGHTS.interest * interestScore(event, user) +
    WEIGHTS.popularity * popularityScore(event) +
    WEIGHTS.timeliness * timelinessScore(event, nowMs) +
    WEIGHTS.featured * featuredScore(event);

  return positiveScore - seenPenalty(event);
}

/**
 * Sort a list of events by descending score (stable: ties fall back to sooner
 * start time, then lower id). Returns a new array; does not mutate the input.
 */
export function rankEvents<T extends ScorableEvent>(
  events: T[],
  user: UserInterest,
  nowMs: number,
): T[] {
  return [...events]
    .map((event) => ({ event, score: scoreEvent(event, user, nowMs) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // NaN !== NaN, so two unreadable dates used to return NaN here, and a
      // comparator that returns a non-number makes sort order undefined.
      // Unreadable sorts last; ingest rejects them now (LOOP-296), but rows
      // written before that still exist.
      const aStart = new Date(a.event.start_datetime).getTime();
      const bStart = new Date(b.event.start_datetime).getTime();
      const aKey = Number.isNaN(aStart) ? Infinity : aStart;
      const bKey = Number.isNaN(bStart) ? Infinity : bStart;
      if (aKey !== bKey) return aKey < bKey ? -1 : 1;
      return a.event.id - b.event.id;
    })
    .map((entry) => entry.event);
}

// ---------------------------------------------------------------------------
// Organizations (LOOP-349)
//
//   org_score = INTEREST*interest + SOCIAL*social_proof + VERIFIED*verified
//
// Nothing here is about time or events: an org doesn't expire, and whether it
// is still active decides if it is a candidate, not where it ranks
// (lib/orgRecommendations.ts).
// ---------------------------------------------------------------------------

export type OrgTag = ScorableTag & { bucketId: string };

export type ScorableOrg = {
  id: number;
  name: string;
  verified: boolean;
  follower_count: number;
  followers_this_week: number;
  orgTags: OrgTag[];
};

// Starting guesses, like WEIGHTS above. Revisit once orgs have real LLM tags.
export const ORG_WEIGHTS = { interest: 0.6, socialProof: 0.3, verified: 0.1 } as const;

// follower_count already includes this week's followers, so a new follow is
// worth 3 points in total. That lets a growing org pass a bigger, static one.
const ORG_SOCIAL_SIGNAL_WEIGHTS = { follower: 1, thisWeek: 2 } as const;
// ~ score of 0.5 at this many weighted points; 1.0 at 440.
const ORG_SOCIAL_MIDPOINT = 20;

function hasInterests(user: UserInterest): boolean {
  return user.tags.size > 0 || user.bucketIds.size > 0;
}

function orgInterestScore(org: ScorableOrg, user: UserInterest): number {
  return interestScore(
    { scoredTags: org.orgTags, bucketIds: [...new Set(org.orgTags.map((t) => t.bucketId))] },
    user,
  );
}

/** Social proof in [0, 1]: followers on a log curve, recent ones counting more. */
export function orgSocialProofScore(
  org: Pick<ScorableOrg, 'follower_count' | 'followers_this_week'>,
): number {
  const points =
    Math.max(0, org.follower_count) * ORG_SOCIAL_SIGNAL_WEIGHTS.follower +
    Math.max(0, org.followers_this_week) * ORG_SOCIAL_SIGNAL_WEIGHTS.thisWeek;
  // Capped, unlike popularityScore: a very big org must not be able to
  // outgrow its 0.3 share and beat a real interest match.
  return Math.min(1, Math.log1p(points) / (Math.log1p(ORG_SOCIAL_MIDPOINT) * 2));
}

/**
 * Combined org score. Higher = ranked earlier.
 *
 * With no interests to match, social proof is the whole score. Keeping the
 * verified term there would put every verified org nobody follows above
 * unverified ones people do.
 */
export function scoreOrg(org: ScorableOrg, user: UserInterest): number {
  const socialProof = orgSocialProofScore(org);
  if (!hasInterests(user)) return socialProof;
  return (
    ORG_WEIGHTS.interest * orgInterestScore(org, user) +
    ORG_WEIGHTS.socialProof * socialProof +
    ORG_WEIGHTS.verified * (org.verified ? 1 : 0)
  );
}

/**
 * Sort by descending score. Ties (common while most orgs have no followers) go
 * to verified orgs, then by name and id so the order is stable between
 * requests. Returns a new array.
 */
export function rankOrgs<T extends ScorableOrg>(orgs: T[], user: UserInterest): T[] {
  return orgs
    .map((org) => ({ org, score: scoreOrg(org, user) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.org.verified) - Number(a.org.verified) ||
        a.org.name.localeCompare(b.org.name) ||
        a.org.id - b.org.id,
    )
    .map((entry) => entry.org);
}

/**
 * The one bucket an org is recommended under, for capping results per bucket.
 * It is the bucket of its strongest tag the user picked, else of its strongest
 * tag in a bucket they picked from. Null if it matches nothing. For a user with
 * no interests it is simply the org's strongest tag.
 */
export function orgGroup(org: ScorableOrg, user: UserInterest): string | null {
  const strongest = [...org.orgTags].sort(
    (a, b) => tagConfidence(b.score) - tagConfidence(a.score),
  );
  const match = hasInterests(user)
    ? (strongest.find((t) => user.tags.has(t.tag)) ??
      strongest.find((t) => user.bucketIds.has(t.bucketId)))
    : strongest[0];
  return match?.bucketId ?? null;
}
