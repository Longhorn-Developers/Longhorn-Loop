/**
 * Org scoring and the per-bucket cap (LOOP-349). Pure functions, no database.
 * The endpoint and its exclusions are in routes/test_org_recommended.ts.
 */

import { describe, expect, it } from 'vitest';
import { MAX_ORGS_PER_BUCKET, selectOrgs } from '../src/lib/orgRecommendations';
import {
  orgGroup,
  orgSocialProofScore,
  rankOrgs,
  scoreOrg,
  type OrgTag,
  type ScorableOrg,
  type UserInterest,
} from '../src/lib/scoring';

const LLM = 0.72; // what an LLM-picked tag stores
const tag = (bucketId: string, name: string, score: number | null = LLM): OrgTag => ({
  bucketId,
  tag: name,
  score,
});
const org = (id: number, fields: Partial<ScorableOrg> = {}): ScorableOrg => ({
  id,
  name: `Org ${String(id).padStart(3, '0')}`,
  verified: false,
  follower_count: 0,
  followers_this_week: 0,
  orgTags: [],
  ...fields,
});
const user = (tags: string[], bucketIds: string[]): UserInterest => ({
  tags: new Set(tags),
  bucketIds: new Set(bucketIds),
});
const NOBODY = user([], []);
const ids = (orgs: ScorableOrg[]) => orgs.map((o) => o.id);

describe('orgSocialProofScore', () => {
  it('is 0 with no followers, 0.5 at the midpoint, and never above 1', () => {
    const score = (follower_count: number) =>
      orgSocialProofScore({ follower_count, followers_this_week: 0 });
    expect(score(0)).toBe(0);
    expect(score(20)).toBeCloseTo(0.5);
    expect(score(1_000_000)).toBe(1);
  });

  it('counts recent follows for more', () => {
    expect(orgSocialProofScore({ follower_count: 20, followers_this_week: 10 })).toBeGreaterThan(
      orgSocialProofScore({ follower_count: 30, followers_this_week: 0 }),
    );
  });
});

describe('scoreOrg', () => {
  const me = user(['Comedy'], ['performing']);

  it('adds up 0.6 interest, 0.3 social proof and 0.1 verified', () => {
    const o = org(1, {
      verified: true,
      follower_count: 20,
      orgTags: [tag('performing', 'Comedy')],
    });
    // One full-confidence tag match is worth 0.7 interest.
    expect(scoreOrg(o, me)).toBeCloseTo(0.6 * 0.7 + 0.3 * 0.5 + 0.1);
  });

  it('puts a tag match above the biggest verified org that matches nothing', () => {
    const match = org(1, { orgTags: [tag('performing', 'Comedy')] });
    const huge = org(2, { verified: true, follower_count: 1_000_000 });
    expect(ids(rankOrgs([huge, match], me))).toEqual([1, 2]);
  });

  it('ranks a tag match above a bucket-only match above none', () => {
    const none = org(1);
    const bucketOnly = org(2, { orgTags: [tag('performing', 'Theater')] });
    const exact = org(3, { orgTags: [tag('performing', 'Comedy')] });
    expect(ids(rankOrgs([none, bucketOnly, exact], me))).toEqual([3, 2, 1]);
  });

  it('uses only social proof for a user with no interests', () => {
    const verified = org(1, { verified: true });
    const followed = org(2, { follower_count: 1 });
    expect(ids(rankOrgs([verified, followed], NOBODY))).toEqual([2, 1]);
  });

  it('breaks ties by verified, then name', () => {
    const orgs = [
      org(1, { name: 'B' }),
      org(2, { name: 'A' }),
      org(3, { name: 'C', verified: true }),
    ];
    expect(ids(rankOrgs(orgs, NOBODY))).toEqual([3, 2, 1]);
  });
});

describe('orgGroup', () => {
  const o = org(1, {
    orgTags: [tag('arts', 'Anime', null), tag('sports', 'Team Sports'), tag('performing', 'Music')],
  });

  it('prefers a picked tag over a stronger tag that only shares a bucket', () => {
    expect(orgGroup(o, user(['Anime'], ['arts', 'sports']))).toBe('arts');
    expect(orgGroup(o, user(['Combat Sports'], ['sports']))).toBe('sports');
  });

  it('is null with no match, and the strongest tag when there is nothing to match', () => {
    expect(orgGroup(o, user(['Coding'], ['tech']))).toBeNull();
    expect(orgGroup(o, NOBODY)).toBe('sports');
    expect(orgGroup(org(2), NOBODY)).toBeNull();
  });
});

describe('selectOrgs', () => {
  const comedy = (id: number) => org(id, { orgTags: [tag('performing', 'Comedy')] });
  const anime = (id: number) => org(id, { orgTags: [tag('arts', 'Anime')] });
  const both = user(['Comedy', 'Anime'], ['performing', 'arts']);

  it('caps a bucket so other interests get in, keeping rank order', () => {
    const ranked = [1, 2, 3, 4, 5].map(comedy).concat([6, 7].map(anime));
    expect(MAX_ORGS_PER_BUCKET).toBe(3);
    expect(ids(selectOrgs(ranked, both, 5))).toEqual([1, 2, 3, 6, 7]);
  });

  it('fills places the cap left empty with the next best orgs', () => {
    const ranked = [1, 2, 3, 4, 5].map(comedy).concat([anime(6)]);
    expect(ids(selectOrgs(ranked, both, 5))).toEqual([1, 2, 3, 4, 6]);
  });

  it('gives someone with one interest a full list of it, not unrelated orgs', () => {
    const ranked = [1, 2, 3, 4, 5, 6].map(comedy).concat([org(7), org(8)]);
    expect(ids(selectOrgs(ranked, both, 5))).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps an unrelated org whose score earned its place', () => {
    const ranked = [comedy(1), org(2), anime(3)];
    expect(ids(selectOrgs(ranked, both, 2))).toEqual([1, 2]);
  });
});
