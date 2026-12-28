// The decision rule (LOOP-402), with no I/O so every branch is testable.
//
//   guard   policy     result
//   ok      ok         publish
//   bad     bad        reject
//   anything else      ask the larger model: ok -> publish, bad -> reject,
//                      unsure -> limit
//
// Two models have to agree before anything is rejected. One model alone is
// wrong often enough that a single "violates" is a reason to look again.

import type { AiVerdict, Decision, RuleCode } from './types';

export function needsSecondLook(guard: AiVerdict, policy: AiVerdict): boolean {
  return guard.verdict === 'unsure' || guard.verdict !== policy.verdict;
}

export function decide(
  guard: AiVerdict,
  policy: AiVerdict,
  second: AiVerdict | null,
): { decision: Decision; reason: RuleCode | null } {
  const rule = second?.rule ?? policy.rule ?? guard.rule;
  if (!needsSecondLook(guard, policy)) {
    return guard.verdict === 'ok'
      ? { decision: 'publish', reason: null }
      : { decision: 'reject', reason: rule ?? 'other' };
  }
  if (second?.verdict === 'ok') return { decision: 'publish', reason: null };
  if (second?.verdict === 'violates') return { decision: 'reject', reason: rule ?? 'other' };
  return { decision: 'limit', reason: rule };
}

/** The larger model on its own: enough reports to leave feeds. */
export function decideAlone(v: AiVerdict): { decision: Decision; reason: RuleCode | null } {
  if (v.verdict === 'ok') return { decision: 'publish', reason: null };
  if (v.verdict === 'violates') return { decision: 'reject', reason: v.rule ?? 'other' };
  return { decision: 'limit', reason: v.rule };
}
