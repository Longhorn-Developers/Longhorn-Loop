import { describe, expect, it } from 'vitest';
import { decide, needsSecondLook } from '../src/lib/moderation/decide';
import type { AiVerdict } from '../src/lib/moderation/types';
import { countWordHits } from '../src/lib/moderation/wordFilter';

const ok: AiVerdict = { verdict: 'ok', rule: null };
const bad: AiVerdict = { verdict: 'violates', rule: 'hate' };
const unsure: AiVerdict = { verdict: 'unsure', rule: 'fake_or_troll' };

describe('moderation decision rule', () => {
  it('publishes when both models say ok', () => {
    expect(needsSecondLook(ok, ok)).toBe(false);
    expect(decide(ok, ok, null)).toEqual({ decision: 'publish', reason: null });
  });

  it('rejects when both models say it violates', () => {
    expect(needsSecondLook(bad, bad)).toBe(false);
    expect(decide(bad, bad, null)).toEqual({ decision: 'reject', reason: 'hate' });
  });

  it.each([
    ['guard only', bad, ok],
    ['policy only', ok, bad],
    ['policy unsure', ok, unsure],
    ['both unsure', unsure, unsure],
  ])('asks the larger model when %s', (_name, guard, policy) => {
    expect(needsSecondLook(guard, policy)).toBe(true);
    expect(decide(guard, policy, ok).decision).toBe('publish');
    expect(decide(guard, policy, bad).decision).toBe('reject');
    expect(decide(guard, policy, unsure).decision).toBe('limit');
  });

  it('never rejects without a reason to show the author', () => {
    const bare: AiVerdict = { verdict: 'violates', rule: null };
    expect(decide(bare, bare, null).reason).toBe('other');
    expect(decide(ok, bare, bare).reason).toBe('other');
  });
});

describe('word filter', () => {
  it('sees through leetspeak and stays quiet on ordinary titles', () => {
    expect(countWordHits({ title: 'free sh1t at the tower' })).toBeGreaterThan(0);
    expect(countWordHits({ title: 'Cockrell career fair', body: 'Bring a resume' })).toBe(0);
  });

  it('reads every field, poll options included', () => {
    expect(countWordHits({ title: 'Vote', extras: ['pizza', 'fuck this'] })).toBe(1);
    expect(countWordHits({})).toBe(0);
  });
});
