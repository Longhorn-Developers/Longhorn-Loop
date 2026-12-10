// Response shapes for the org points program (server LOOP-369 / LOOP-373;
// client LOOP-379 console, LOOP-380 member side). Rules, limits and
// tierProgress are shared/orgPoints's, the ones the Worker applies.

import { parseServerDate } from '@/app/components/org/console/eventTiming';
import type {
  PointRequestKind,
  PointRequestStatus,
  PointRule,
  PointSource,
  Tier,
} from '@/shared/orgPoints';

export interface PointTier extends Tier {
  sort: number;
  /**
   * Active members whose all-time total falls in this tier's band (LOOP-369,
   * server-computed). On GET /points/settings and /points/tiers only -- the
   * POST / PATCH {tier} responses omit it.
   */
  member_count?: number;
}

export interface PointCategory {
  id: number;
  name: string;
  points: number;
  rule: PointRule;
  sort: number;
  event_count: number;
}

/** GET / PATCH /orgs/:orgId/points/settings. */
export interface PointsSettingsResponse {
  settings: { enabled: boolean; seeded: boolean };
  tiers: PointTier[];
  categories: PointCategory[];
  /** Admins only; the team can read. */
  can_manage: boolean;
  /** The caller, so their own row offers no "Award points" (LOOP-383). */
  viewer_user_id: number;
}

/** POST /orgs/:orgId/points/awards (LOOP-383): the row and the member's new standing. */
export interface PointAwardResponse {
  entry: {
    id: number;
    user_id: number;
    points: number;
    source: 'manual';
    reason: string | null;
    awarded_by: number;
    created_at: string | null;
    category: { id: number; name: string } | null;
  };
  points: number;
  tier: { id: number; name: string; min_points: number } | null;
}

/** One request, as both the member and the team see it. */
export interface PointRequest {
  id: number;
  event: { id: number; title: string; start_datetime: string | null };
  category: { id: number; name: string; rule: PointRule } | null;
  kind: PointRequestKind;
  points: number;
  reason: string | null;
  has_photo: boolean;
  /** An API path; fetch with the Authorization header. */
  photo_url: string | null;
  status: PointRequestStatus;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: number | null;
}

export interface ReviewPointRequest extends PointRequest {
  user: {
    id: number;
    first_name: string;
    last_name: string;
    email: string;
    avatar: string | null;
    profile_photo_url: string | null;
  };
}

/** GET /orgs/:orgId/point-requests (the team). */
export interface PointRequestsResponse {
  requests: ReviewPointRequest[];
  counts: { pending: number; approved: number; declined: number };
  viewer_user_id: number;
}

/** GET /orgs/:orgId/me/points (any member, officers included). */
export interface MyPointsResponse {
  enabled: boolean;
  points: number;
  tier: { id: number; name: string; min_points: number } | null;
  next_tier: { id: number; name: string; min_points: number; points_to_next: number } | null;
  tiers: PointTier[];
  by_category: { category_id: number | null; name: string; points: number; count: number }[];
  history: {
    id: number;
    points: number;
    source: PointSource;
    /** The officer's note on a manual award / deduction (LOOP-383), else null. */
    reason: string | null;
    created_at: string;
    event: { id: number; title: string; start_datetime: string | null } | null;
    category: { id: number; name: string } | null;
  }[];
}

/** GET /orgs/:orgId/me/point-requestable. */
export interface PointRequestableResponse {
  enabled: boolean;
  events: {
    event: {
      id: number;
      title: string;
      start_datetime: string | null;
      end_datetime: string | null;
      image_url: string | null;
    };
    category: { id: number; name: string; points: number; rule: PointRule };
    kind: PointRequestKind;
    photo_required: boolean;
  }[];
  requests: PointRequest[];
}

export type TierTone = 'bronze' | 'silver' | 'gold';

/**
 * The frame colours its three tiers Bronze / Silver / Gold. Tiers are the
 * org's own (renamable, up to 10), so the colour follows the tier's RANK, not
 * its name: lowest bronze, highest gold, everything between silver. An org
 * that renames "Gold" to "Founders" keeps its top tier gold.
 */
export function tierTone(tierId: number | null | undefined, tiers: readonly Tier[]): TierTone {
  const sorted = [...tiers].sort((a, b) => a.min_points - b.min_points || a.id - b.id);
  const index = sorted.findIndex((t) => t.id === tierId);
  if (index <= 0) return 'bronze';
  if (index === sorted.length - 1) return 'gold';
  return 'silver';
}

export const TIER_DOT: Record<TierTone, string> = {
  bronze: 'bg-lhlTierBronze',
  silver: 'bg-lhlTierSilver',
  gold: 'bg-lhlTierGold',
};

/** Tier card fills (10463:42521 / 42527 / 42533). */
export const TIER_FILL: Record<TierTone, string> = {
  bronze: 'bg-lhlBrandTint',
  silver: 'bg-lhlDivider',
  gold: 'bg-lhlTierGoldFill',
};

export const RULE_LABEL: Record<PointRule, string> = {
  auto_checkin: 'Auto on check-in',
  photo_proof: 'Needs photo proof',
};

export const pts = (n: number) => `${n} pt${n === 1 ? '' : 's'}`;

/** "Sat, Nov 15" -- the Select a point / Request Points event lines. */
export function shortEventDate(iso: string | null | undefined): string {
  const d = parseServerDate(iso);
  return d
    ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    : '';
}
