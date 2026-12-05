/**
 * shared/orgPosts.ts formatPostAge (LOOP-338): the "· 1d" on an Updates post.
 *
 * Dates are built in local time because the formatter reads local month/day,
 * which is what the device shows; building them from UTC strings would make
 * the "Sep 3" cases depend on the machine running the test.
 */

import { describe, expect, it } from 'vitest';
import { formatPostAge } from '../../shared/orgPosts';

const now = new Date(2026, 11, 5, 12, 0, 0);
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const MIN = 60_000;

describe('formatPostAge', () => {
  it('reads "now" under a minute, including a post from slightly in the future', () => {
    expect(formatPostAge(ago(30_000), now)).toBe('now');
    expect(formatPostAge(ago(-90_000), now)).toBe('now');
  });

  it('counts minutes, hours and days', () => {
    expect(formatPostAge(ago(5 * MIN), now)).toBe('5m');
    expect(formatPostAge(ago(59 * MIN), now)).toBe('59m');
    expect(formatPostAge(ago(60 * MIN), now)).toBe('1h');
    expect(formatPostAge(ago(23 * 60 * MIN), now)).toBe('23h');
    expect(formatPostAge(ago(24 * 60 * MIN), now)).toBe('1d');
    expect(formatPostAge(ago(6 * 24 * 60 * MIN), now)).toBe('6d');
  });

  it('switches to a date at a week, with the year only when it differs', () => {
    expect(formatPostAge(new Date(2026, 8, 3, 9).toISOString(), now)).toBe('Sep 3');
    expect(formatPostAge(new Date(2025, 11, 1, 9).toISOString(), now)).toBe('Dec 1, 2025');
  });

  it('returns an empty string for a timestamp it cannot parse', () => {
    expect(formatPostAge('not a date', now)).toBe('');
  });
});
