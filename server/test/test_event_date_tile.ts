/**
 * app/components/org/console/eventTiming.ts — dateTileTop, the top line of an
 * event's date tile.
 *
 * Lives here for the same reason as test_map_clusters.ts: server/ holds the
 * repo's only vitest runner, and eventTiming.ts is dependency-free so it can be
 * imported by relative path.
 *
 * The whole bug surface is the 7-day boundary: "MON / 14" is unambiguous only
 * inside the coming week, so day 6 shows the weekday and day 7 the month.
 */

import { describe, expect, it } from 'vitest';
import { dateTileTop } from '../../app/components/org/console/eventTiming';

// Wed Dec 16 2026, 10:00 local.
const now = new Date(2026, 11, 16, 10, 0);
const daysOut = (n: number, hour = 18) => new Date(2026, 11, 16 + n, hour, 0);

describe('dateTileTop', () => {
  it('shows the weekday for today', () => {
    expect(dateTileTop(daysOut(0), now)).toBe('WED');
  });

  it('shows the weekday up to 6 days out', () => {
    expect(dateTileTop(daysOut(1), now)).toBe('THU');
    expect(dateTileTop(daysOut(6), now)).toBe('TUE');
  });

  it('switches to the month at 7 days so the tile never repeats today’s weekday', () => {
    expect(dateTileTop(daysOut(7), now)).toBe('DEC');
  });

  it('shows the month further out, across a year boundary', () => {
    expect(dateTileTop(new Date(2027, 0, 14, 18, 0), now)).toBe('JAN');
  });

  it('counts calendar days, not 24h blocks', () => {
    // 6 days and 23h59m later is still day 6.
    expect(dateTileTop(daysOut(6, 9), new Date(2026, 11, 16, 23, 59))).toBe('TUE');
  });

  it('shows the month for past events', () => {
    expect(dateTileTop(daysOut(-1), now)).toBe('DEC');
  });
});
