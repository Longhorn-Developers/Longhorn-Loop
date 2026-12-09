/**
 * Rotating door-QR tokens and the check-in window (LOOP-363).
 *
 * The ticket's "done when" is that a replayed token from a past window is
 * refused. These pin the exact acceptance rule -- current slot and the one
 * before, nothing older, nothing for another event or another secret -- and
 * the default window arithmetic, plus the deep link both ends parse.
 */

import { describe, expect, it } from 'vitest';
import {
  CHECKIN_TOKEN_ROTATION_MS,
  buildCheckinDeepLink,
  parseCheckinDeepLink,
} from '../../shared/checkin';
import {
  checkinSlot,
  checkinWindow,
  signCheckinToken,
  verifyCheckinToken,
} from '../src/lib/checkinToken';

const SECRET = 'test-secret';
const EVENT = 42;
// Mid-slot, so "one slot earlier" is unambiguous.
const NOW = 1_800_000_000_000 + CHECKIN_TOKEN_ROTATION_MS / 2;

describe('check-in token', () => {
  it('accepts the current and the previous slot only', async () => {
    const slot = checkinSlot(NOW);
    const current = await signCheckinToken(SECRET, EVENT, slot);
    const previous = await signCheckinToken(SECRET, EVENT, slot - 1);
    const stale = await signCheckinToken(SECRET, EVENT, slot - 2);
    const future = await signCheckinToken(SECRET, EVENT, slot + 1);

    expect(await verifyCheckinToken(SECRET, EVENT, current, NOW)).toBe(true);
    expect(await verifyCheckinToken(SECRET, EVENT, previous, NOW)).toBe(true);
    expect(await verifyCheckinToken(SECRET, EVENT, stale, NOW)).toBe(false);
    expect(await verifyCheckinToken(SECRET, EVENT, future, NOW)).toBe(false);
  });

  it('expires a token two rotations after it was shown', async () => {
    const token = await signCheckinToken(SECRET, EVENT, checkinSlot(NOW));
    const later = NOW + 2 * CHECKIN_TOKEN_ROTATION_MS;
    expect(await verifyCheckinToken(SECRET, EVENT, token, later)).toBe(false);
  });

  it('is bound to the event and the secret', async () => {
    const token = await signCheckinToken(SECRET, EVENT, checkinSlot(NOW));
    expect(await verifyCheckinToken(SECRET, EVENT + 1, token, NOW)).toBe(false);
    expect(await verifyCheckinToken('other-secret', EVENT, token, NOW)).toBe(false);
    const tampered = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
    expect(await verifyCheckinToken(SECRET, EVENT, tampered, NOW)).toBe(false);
    expect(await verifyCheckinToken(SECRET, EVENT, '', NOW)).toBe(false);
  });

  it('is short, URL-safe and stable within a slot', async () => {
    const slot = checkinSlot(NOW);
    const token = await signCheckinToken(SECRET, EVENT, slot);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await signCheckinToken(SECRET, EVENT, slot)).toBe(token);
    expect(await signCheckinToken(SECRET, EVENT, slot + 1)).not.toBe(token);
  });
});

describe('check-in window', () => {
  const start = '2026-12-10T18:00:00.000Z';
  const end = '2026-12-10T20:00:00.000Z';
  const base = {
    start_datetime: start,
    end_datetime: end,
    checkin_opens_at: null,
    checkin_closes_at: null,
  };

  it('defaults to 30 min before start through 60 min after end', () => {
    const w = checkinWindow(base, Date.parse('2026-12-10T17:31:00.000Z'));
    expect(w).toEqual({
      opens_at: '2026-12-10T17:30:00.000Z',
      closes_at: '2026-12-10T21:00:00.000Z',
      is_open: true,
      paused: false,
      paused_at: null,
    });
    expect(checkinWindow(base, Date.parse('2026-12-10T17:29:00.000Z')).is_open).toBe(false);
    expect(checkinWindow(base, Date.parse('2026-12-10T21:01:00.000Z')).is_open).toBe(false);
  });

  it('falls back to the start when there is no end, and honours overrides', () => {
    const noEnd = checkinWindow({ ...base, end_datetime: null }, Date.parse(start));
    expect(noEnd.closes_at).toBe('2026-12-10T19:00:00.000Z');

    const override = checkinWindow(
      { ...base, checkin_opens_at: '2026-12-10T12:00:00.000Z', checkin_closes_at: null },
      Date.parse('2026-12-10T12:30:00.000Z'),
    );
    expect(override).toMatchObject({ opens_at: '2026-12-10T12:00:00.000Z', is_open: true });
  });

  it('has no window for an undated draft', () => {
    expect(checkinWindow({ ...base, start_datetime: '', end_datetime: null }, NOW)).toEqual({
      opens_at: null,
      closes_at: null,
      is_open: false,
      paused: false,
      paused_at: null,
    });
  });

  it('is shut while paused, keeping its times (LOOP-363)', () => {
    const pausedAt = '2026-12-10T18:10:00.000Z';
    expect(
      checkinWindow(
        { ...base, checkin_paused_at: pausedAt },
        Date.parse('2026-12-10T18:30:00.000Z'),
      ),
    ).toEqual({
      opens_at: '2026-12-10T17:30:00.000Z',
      closes_at: '2026-12-10T21:00:00.000Z',
      is_open: false,
      paused: true,
      paused_at: pausedAt,
    });
  });
});

describe('check-in deep link', () => {
  it('round-trips and rejects anything else', () => {
    const link = buildCheckinDeepLink(42, 'abc_-123');
    expect(link).toBe('longhornloop://checkin/42?t=abc_-123');
    expect(parseCheckinDeepLink(link)).toEqual({ eventId: 42, token: 'abc_-123' });
    expect(parseCheckinDeepLink('longhornloop://checkin/42?x=1&t=tok')).toEqual({
      eventId: 42,
      token: 'tok',
    });
    for (const bad of [
      'https://checkin/42?t=a',
      'longhornloop://checkin/abc?t=a',
      'longhornloop://checkin/42',
      'longhornloop://checkin/0?t=a',
    ]) {
      expect(parseCheckinDeepLink(bad), bad).toBeNull();
    }
  });
});
