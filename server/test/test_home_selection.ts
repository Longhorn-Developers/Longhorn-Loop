/**
 * Home's Spotlight (weekly top) and Upcoming selection (LOOP-273).
 */

import { describe, expect, it } from 'vitest';
import { selectUpcoming, selectWeeklyTop, WEEKLY_TOP_SIZE } from '../src/lib/homeSelection';
import type { ScorableEvent, UserInterest } from '../src/lib/scoring';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function ev(id: number, startOffsetMs: number, extra: Partial<ScorableEvent> = {}): ScorableEvent {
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

const ids = (events: ScorableEvent[] | null) => (events ?? []).map((e) => e.id);

describe('selectWeeklyTop', () => {
  it('puts featured events first, then the most popular', () => {
    const events = [
      ev(1, 1 * DAY, { rsvp_count: 10 }),
      ev(2, 2 * DAY, { is_featured: 1 }),
      ev(3, 3 * DAY, { save_count: 1 }),
      ev(4, 4 * DAY, { is_featured: 1, rsvp_count: 2 }),
    ];
    expect(ids(selectWeeklyTop(events, NOW))).toEqual([4, 2, 1, 3]);
  });

  it('only takes events starting after now and within the next 7 days', () => {
    const events = [
      ev(1, -1 * HOUR, { is_featured: 1 }), // already started
      ev(2, 6 * DAY),
      ev(3, 7 * DAY), // exactly at the edge: included
      ev(4, 7 * DAY + HOUR, { is_featured: 1 }), // next week
    ];
    expect(ids(selectWeeklyTop(events, NOW))).toEqual([2, 3]);
  });

  it('with no engagement anywhere, falls back to the soonest this week', () => {
    const events = [ev(3, 3 * DAY), ev(1, 1 * DAY), ev(2, 2 * DAY)];
    expect(ids(selectWeeklyTop(events, NOW))).toEqual([1, 2, 3]);
  });

  it(`caps the list at ${WEEKLY_TOP_SIZE}`, () => {
    const events = Array.from({ length: 9 }, (_, i) => ev(i + 1, (i + 1) * HOUR));
    expect(selectWeeklyTop(events, NOW)).toHaveLength(WEEKLY_TOP_SIZE);
  });

  it('skips unreadable dates instead of sorting them unpredictably', () => {
    const bad = { ...ev(1, DAY), start_datetime: 'not a date' };
    expect(ids(selectWeeklyTop([bad, ev(2, DAY)], NOW))).toEqual([2]);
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
