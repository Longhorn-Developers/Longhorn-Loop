/**
 * Insights v2 pure rules (LOOP-370, shared/orgInsights.ts): periods and
 * buckets in Austin time, the semester definition and what it is compared
 * against, percent change, class-year normalisation, and the two insight
 * cards (best vs worst time slot; RSVP rate under half the org median).
 */

import { describe, expect, it } from 'vitest';
import {
  bestTimeInsight,
  chicagoMidnightIso,
  chicagoYmd,
  lowConversionInsights,
  normalizeClassYear,
  percentChange,
  periodFor,
  termFor,
  type InsightEvent,
} from '../../shared/orgInsights';

describe('periods', () => {
  // 2026-10-09 02:00 UTC is still Thursday Oct 8 in Austin.
  const now = new Date('2026-10-09T02:00:00Z');

  it('uses the Austin date, not UTC', () => {
    expect(chicagoYmd(now)).toBe('2026-10-08');
    expect(chicagoMidnightIso('2026-10-08')).toBe('2026-10-08T05:00:00.000Z'); // CDT
    expect(chicagoMidnightIso('2026-12-08')).toBe('2026-12-08T06:00:00.000Z'); // CST
  });

  it('week: last 7 days, daily buckets, previous 7 days', () => {
    const p = periodFor('week', now);
    expect(p).toMatchObject({
      start: '2026-10-02',
      end: '2026-10-08',
      previous: { start: '2026-09-25', end: '2026-10-01' },
    });
    expect(p.buckets).toHaveLength(7);
    expect(p.buckets[6]).toEqual({ start: '2026-10-08', end: '2026-10-08' });
  });

  it('month: four whole weeks', () => {
    const p = periodFor('month', now);
    expect(p.start).toBe('2026-09-11');
    expect(p.previous).toEqual({ start: '2026-08-14', end: '2026-09-10' });
    expect(p.buckets).toEqual([
      { start: '2026-09-11', end: '2026-09-17' },
      { start: '2026-09-18', end: '2026-09-24' },
      { start: '2026-09-25', end: '2026-10-01' },
      { start: '2026-10-02', end: '2026-10-08' },
    ]);
  });

  it('semester: term to date, compared like-for-like with the previous term', () => {
    expect(termFor('2026-08-14').name).toBe('Summer');
    expect(termFor('2026-08-15').name).toBe('Fall');
    expect(termFor('2026-05-31').name).toBe('Spring');
    const fall = periodFor('semester', now);
    expect(fall).toMatchObject({ start: '2026-08-15', end: '2026-10-08', label: 'Fall 2026' });
    // 54 days into fall -> the first 54 days of spring, not summer.
    expect(fall.previous).toEqual({ start: '2026-01-01', end: '2026-02-24' });
    expect(fall.buckets[0]).toEqual({ start: '2026-08-15', end: '2026-08-21' });
    expect(fall.buckets.at(-1)!.end).toBe('2026-10-08');

    const spring = periodFor('semester', new Date('2027-02-01T18:00:00Z'));
    expect(spring.previous.start).toBe('2026-08-15');
    // Summer compares with the spring before it, clipped to that spring's end.
    const summer = periodFor('semester', new Date('2026-08-10T18:00:00Z'));
    expect(summer.previous).toEqual({ start: '2026-01-01', end: '2026-03-12' });
  });

  it('percent change is null with nothing to compare to', () => {
    expect(percentChange(15, 10)).toBe(50);
    expect(percentChange(5, 10)).toBe(-50);
    expect(percentChange(5, 0)).toBeNull();
  });

  it('normalizes class years', () => {
    expect(normalizeClassYear('Freshmen')).toBe('Freshman');
    expect(normalizeClassYear('Graduate')).toBe('Graduate');
    expect(normalizeClassYear('')).toBe('Unknown');
    expect(normalizeClassYear('Alumni')).toBe('Unknown');
  });
});

describe('insight cards', () => {
  let id = 0;
  // Austin wall clock -> stored UTC (CDT, -5).
  const ev = (local: string, rsvps: number, views = 0): InsightEvent => ({
    id: ++id,
    title: `E${id}`,
    start_datetime: new Date(`${local}-05:00`).toISOString(),
    view_count: views,
    rsvp_count: rsvps,
  });

  it('finds the best and worst weekday/time slot in Austin time', () => {
    // Oct 8 2026 is a Thursday; 19:00 Austin is Friday 00:00 UTC.
    const card = bestTimeInsight([
      ev('2026-10-08T19:00:00', 30),
      ev('2026-10-01T19:00:00', 20),
      ev('2026-10-05T09:00:00', 5),
      ev('2026-09-28T09:00:00', 5),
    ]);
    expect(card).toMatchObject({ id: 'best_time', title: 'Thursday evenings work best' });
    expect(card!.body).toBe(
      'Your Thursday evening events average 25 RSVPs, 5x your Monday morning events (5).',
    );
  });

  it('stays quiet without enough events or slots', () => {
    expect(bestTimeInsight([ev('2026-10-08T19:00:00', 30), ev('2026-10-05T09:00:00', 5)])).toBe(
      null,
    );
    expect(
      bestTimeInsight([
        ev('2026-10-08T19:00:00', 3),
        ev('2026-10-01T19:00:00', 3),
        ev('2026-09-24T19:00:00', 3),
        ev('2026-09-17T19:00:00', 3),
      ]),
    ).toBeNull();
  });

  it('flags events whose RSVP rate is under half the median', () => {
    const events = [
      ev('2026-10-01T19:00:00', 20, 100), // 20%
      ev('2026-10-02T19:00:00', 10, 50), // 20%
      ev('2026-10-03T19:00:00', 6, 40), // 15%
      ev('2026-10-04T19:00:00', 3, 150), // 2%  <- flagged
      ev('2026-10-05T19:00:00', 0, 10), // too few views to judge
    ];
    const cards = lowConversionInsights(events);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: 'low_conversion', event_id: events[3].id });
    expect(cards[0].body).toContain('2% of the 150 people');
    expect(cards[0].body).toContain('usual 18%');
    expect(lowConversionInsights(events.slice(0, 2))).toEqual([]);
  });
});
