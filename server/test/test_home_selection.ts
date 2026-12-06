/**
 * Explore's "Trending this week" (campus-wide weekly top) and Home's Upcoming
 * selection (LOOP-273).
 */

import { describe, expect, it } from 'vitest';
import { TAXONOMY_BUCKETS } from '../../shared/taxonomy';
import {
  CAMPUS_WIDE_TAGS,
  campusWideTier,
  selectUpcoming,
  selectWeeklyTop,
  WEEKLY_TOP_LIMIT,
} from '../src/lib/homeSelection';
import type { ScorableEvent, UserInterest } from '../src/lib/scoring';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type TestEvent = ScorableEvent & { source?: string };

function ev(id: number, startOffsetMs: number, extra: Partial<TestEvent> = {}): TestEvent {
  return {
    id,
    start_datetime: new Date(NOW + startOffsetMs).toISOString(),
    is_featured: 0,
    save_count: 0,
    rsvp_count: 0,
    view_count: 0,
    scoredTags: [],
    bucketIds: [],
    ...extra,
  };
}

// Shorthands for the three ways an event qualifies.
const featured = (id: number, offset: number, extra: Partial<TestEvent> = {}) =>
  ev(id, offset, { is_featured: 1, ...extra });
const game = (id: number, offset: number, extra: Partial<TestEvent> = {}) =>
  ev(id, offset, { source: 'texas_athletics', ...extra });
const careerFair = (id: number, offset: number, extra: Partial<TestEvent> = {}) =>
  ev(id, offset, { scoredTags: [{ tag: 'Career Fairs', score: 0.72 }], ...extra });

const ids = (events: ScorableEvent[] | null) => (events ?? []).map((e) => e.id);

describe('campusWideTier', () => {
  it('ranks featured over athletics over campus-wide tags, and excludes the rest', () => {
    expect(campusWideTier(featured(1, DAY))).toBe(3);
    expect(campusWideTier(game(2, DAY))).toBe(2);
    expect(campusWideTier(careerFair(3, DAY))).toBe(1);
    // An ordinary departmental talk is not campus-wide, however soon it is.
    expect(
      campusWideTier(
        ev(4, DAY, { source: 'cs', scoredTags: [{ tag: 'Talks & Speaker Series', score: 0.72 }] }),
      ),
    ).toBe(0);
  });

  it('does not treat the texas_today calendar as campus-wide by source alone', () => {
    expect(campusWideTier(ev(1, DAY, { source: 'texas_today' }))).toBe(0);
  });

  it('every campus-wide tag exists in the taxonomy, so a rename cannot silently empty it', () => {
    const allTags = new Set(TAXONOMY_BUCKETS.flatMap((b) => b.tags));
    for (const tag of CAMPUS_WIDE_TAGS) expect(allTags.has(tag)).toBe(true);
  });
});

describe('selectWeeklyTop', () => {
  it('only takes campus-wide events: no padding with ordinary ones', () => {
    // The bug this replaced: with no engagement, "popular" became "soonest",
    // so the carousel filled with whatever small event started next.
    const events = [ev(1, HOUR), game(2, 2 * DAY), ev(3, 2 * HOUR)];
    expect(ids(selectWeeklyTop(events, NOW))).toEqual([2]);
  });

  it('is empty in a week with nothing campus-wide', () => {
    expect(selectWeeklyTop([ev(1, HOUR), ev(2, DAY)], NOW)).toEqual([]);
  });

  it('orders by tier, then popularity, then soonest', () => {
    const events = [
      careerFair(1, 1 * DAY, { rsvp_count: 50 }),
      game(2, 3 * DAY),
      game(3, 2 * DAY),
      featured(4, 5 * DAY),
      game(5, 4 * DAY, { rsvp_count: 1 }),
    ];
    // featured; then games: the popular one, then the two by start; then the fair.
    expect(ids(selectWeeklyTop(events, NOW))).toEqual([4, 5, 3, 2, 1]);
  });

  it('only takes events starting after now and within the next 7 days', () => {
    const events = [
      featured(1, -1 * HOUR), // already started
      game(2, 6 * DAY),
      game(3, 7 * DAY), // exactly at the edge: included
      featured(4, 7 * DAY + HOUR), // next week
    ];
    expect(ids(selectWeeklyTop(events, NOW))).toEqual([2, 3]);
  });

  it(`caps the list at ${WEEKLY_TOP_LIMIT}`, () => {
    const events = Array.from({ length: WEEKLY_TOP_LIMIT + 5 }, (_, i) =>
      game(i + 1, (i + 1) * HOUR),
    );
    expect(selectWeeklyTop(events, NOW)).toHaveLength(WEEKLY_TOP_LIMIT);
  });

  it('skips unreadable dates instead of sorting them unpredictably', () => {
    const bad = { ...game(1, DAY), start_datetime: 'not a date' };
    expect(ids(selectWeeklyTop([bad, game(2, DAY)], NOW))).toEqual([2]);
  });
});

describe('selectUpcoming', () => {
  const interest: UserInterest = {
    tags: new Set(['AI & Machine Learning']),
    bucketIds: new Set(['tech']),
  };
  const tagged = (id: number, offset: number) =>
    ev(id, offset, {
      scoredTags: [{ tag: 'AI & Machine Learning', score: 0.72 }],
      bucketIds: ['tech'],
    });
  const bucketOnly = (id: number, offset: number) =>
    ev(id, offset, { scoredTags: [{ tag: 'Hackathons', score: 0.72 }], bucketIds: ['tech'] });

  it('keeps sooner bucket-only events from crowding out exact tag matches', () => {
    // Bug: bucket-only events start sooner, and chronology used to be the only
    // ordering, so the two real matches fell off a 2-slot row.
    const events = [
      bucketOnly(1, HOUR),
      bucketOnly(2, 2 * HOUR),
      tagged(3, DAY),
      tagged(4, 2 * DAY),
    ];
    expect(ids(selectUpcoming(events, interest, NOW, 2))).toEqual([3, 4]);
  });

  it('fills leftover slots with bucket-only matches, then sorts by start', () => {
    const events = [tagged(3, DAY), bucketOnly(1, HOUR), bucketOnly(2, 3 * DAY), ev(9, 2 * HOUR)];
    // One exact match; two bucket-only fill the row; the unrelated event never appears.
    expect(ids(selectUpcoming(events, interest, NOW, 3))).toEqual([1, 3, 2]);
  });

  it('drops events that have already started', () => {
    const events = [tagged(1, -HOUR), tagged(2, HOUR)];
    expect(ids(selectUpcoming(events, interest, NOW, 5))).toEqual([2]);
  });

  it('returns null when nothing matches, so the caller can fall back', () => {
    expect(selectUpcoming([ev(1, HOUR)], interest, NOW, 5)).toBeNull();
    const signedOut: UserInterest = { tags: new Set(), bucketIds: new Set() };
    expect(selectUpcoming([tagged(1, HOUR)], signedOut, NOW, 5)).toBeNull();
  });
});
