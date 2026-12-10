/**
 * Org points program (LOOP-369) and point requests (LOOP-373), shared by the
 * client and the Worker. Frames: Points & Status 10463:42475, Your Points
 * 10463:39792, Select a Point 10463:39927, Request Points 10463:40039, Point
 * Requests review 10463:42651.
 *
 * Points are ALL-TIME (LOOP-359 brief default): no semester reset, so a
 * member's total is simply the sum of their ledger rows in the org, and their
 * status tier is the highest tier whose min_points that total reaches.
 *
 * Dependency-free so both sides can import it.
 */

/**
 * How a category's points are earned.
 *   auto_checkin  checking in to an event in this category awards them
 *                 automatically (and undoing the check-in takes them back)
 *   photo_proof   the member submits a request with a photo; an officer
 *                 approves it
 */
export const POINT_RULES = ['auto_checkin', 'photo_proof'] as const;
export type PointRule = (typeof POINT_RULES)[number];
export const isPointRule = (v: unknown): v is PointRule =>
  (POINT_RULES as readonly unknown[]).includes(v);

/** Where a ledger row came from. */
export const POINT_SOURCES = ['checkin', 'request', 'manual'] as const;
export type PointSource = (typeof POINT_SOURCES)[number];

export const MAX_POINT_NAME = 40;
export const MAX_POINTS_PER_CATEGORY = 1000;
export const MAX_TIER_MIN_POINTS = 100000;
export const MAX_TIERS = 10;
export const MAX_POINT_CATEGORIES = 20;

/** Seeded the first time an org turns the program on. */
export const DEFAULT_TIERS: readonly { name: string; min_points: number }[] = [
  { name: 'Bronze', min_points: 0 },
  { name: 'Silver', min_points: 100 },
  { name: 'Gold', min_points: 250 },
];

export const DEFAULT_POINT_CATEGORIES: readonly {
  name: string;
  points: number;
  rule: PointRule;
}[] = [
  { name: 'General meetings', points: 10, rule: 'auto_checkin' },
  { name: 'Workshops', points: 20, rule: 'auto_checkin' },
  { name: 'Socials', points: 15, rule: 'auto_checkin' },
  { name: 'Service & volunteering', points: 30, rule: 'photo_proof' },
  { name: 'Competitions', points: 40, rule: 'photo_proof' },
];

export interface Tier {
  id: number;
  name: string;
  min_points: number;
}

/**
 * The tier a total has reached and the one after it. Tiers may arrive in any
 * order. `current` is null when the total is below every tier (an org whose
 * lowest tier starts above 0); `next` is null at the top.
 */
export function tierProgress<T extends Tier>(
  points: number,
  tiers: readonly T[],
): { current: T | null; next: T | null; points_to_next: number | null } {
  const sorted = [...tiers].sort((a, b) => a.min_points - b.min_points || a.id - b.id);
  let current: T | null = null;
  let next: T | null = null;
  for (const t of sorted) {
    if (t.min_points <= points) current = t;
    else {
      next = t;
      break;
    }
  }
  return { current, next, points_to_next: next ? next.min_points - points : null };
}

/** Name 1..MAX_POINT_NAME after trimming, or an error message. */
export function validatePointName(
  v: unknown,
): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || name.length > MAX_POINT_NAME) {
    return { ok: false, error: `Must be 1-${MAX_POINT_NAME} characters` };
  }
  return { ok: true, name };
}

export function isWholeNumberIn(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/** Point requests (LOOP-373). */
export const POINT_REQUEST_STATUSES = ['pending', 'approved', 'declined'] as const;
export type PointRequestStatus = (typeof POINT_REQUEST_STATUSES)[number];
export const isPointRequestStatus = (v: unknown): v is PointRequestStatus =>
  (POINT_REQUEST_STATUSES as readonly unknown[]).includes(v);

export const MAX_POINT_REQUEST_REASON = 500;
/** Proof photos may be larger than event flyers: phone photos, uncropped. */
export const MAX_POINT_REQUEST_PHOTO_BYTES = 10 * 1024 * 1024;

/**
 * Why an event is requestable for a member.
 *   photo_proof     the event's category is photo-proof
 *   missed_checkin  an auto-checkin category, the member RSVP'd, and there is
 *                   no check-in on record ("Missed check-in" in the frame)
 */
export type PointRequestKind = 'photo_proof' | 'missed_checkin';

/**
 * Manual awards (LOOP-383): an officer adding or taking away points by hand,
 * with a reason the member sees in Your Points. The bound keeps a typo
 * ("10000" for "100") from rewriting a member's standing in one tap; it
 * matches the most a category may be worth, so one manual entry can't
 * outweigh any single event.
 */
export const MAX_MANUAL_AWARD_POINTS = MAX_POINTS_PER_CATEGORY;
export const MAX_MANUAL_AWARD_REASON = 200;

/** Reason 1..MAX_MANUAL_AWARD_REASON after trimming, or an error message. */
export function validateAwardReason(
  v: unknown,
): { ok: true; reason: string } | { ok: false; error: string } {
  const reason = typeof v === 'string' ? v.trim() : '';
  if (!reason || reason.length > MAX_MANUAL_AWARD_REASON) {
    return { ok: false, error: `Must be 1-${MAX_MANUAL_AWARD_REASON} characters` };
  }
  return { ok: true, reason };
}

/** A non-zero whole number within ±MAX_MANUAL_AWARD_POINTS. */
export const isManualAwardPoints = (v: unknown): v is number =>
  isWholeNumberIn(v, -MAX_MANUAL_AWARD_POINTS, MAX_MANUAL_AWARD_POINTS) && v !== 0;
