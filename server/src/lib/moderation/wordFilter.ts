// Word filter (LOOP-402). A hint for the AI, never a decision.
//
// On made-up campus titles it flagged "Moby Dick reading group" and "Dickinson
// poetry night" and missed every scam and threat, so a hit on its own must not
// be able to hold anything back. decide.ts does not take it as an input.

import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from 'obscenity';
import type { ModerationContent } from './types';

const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

export function countWordHits(content: ModerationContent): number {
  return [content.title, content.body, content.location, ...(content.extras ?? [])]
    .filter((text): text is string => !!text)
    .reduce((n, text) => n + matcher.getAllMatches(text).length, 0);
}
