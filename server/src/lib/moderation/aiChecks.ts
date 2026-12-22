// The three model calls (LOOP-402).
//
// None of these throw. A model that is down, slow or talking nonsense returns
// verdict null, which the caller records and retries. An unreadable answer must
// never be read as "ok": that is what a post written to confuse the model would
// be aiming for.

import {
  AI_TIMEOUT_MS,
  GUARD_MODEL,
  POLICY_MODEL,
  POLICY_PROMPT,
  SECOND_LOOK_MODEL,
} from './config';
import {
  RULE_CODES,
  type AiCall,
  type AiVerdict,
  type ModerationContent,
  type RuleCode,
} from './types';

// Llama Guard's categories, narrowed to the ones our rules cover. The rest
// (defamation, professional advice, privacy, copyright, elections, code) trip
// on ordinary campus events -- a tax clinic, a voter drive -- so they are
// treated as safe and left to the policy model.
const GUARD_RULES: Record<string, RuleCode> = {
  S1: 'violence',
  S2: 'scam',
  S3: 'sexual',
  S4: 'sexual',
  S9: 'violence',
  S10: 'hate',
  S11: 'self_harm',
  S12: 'sexual',
};

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['ok', 'violates', 'unsure'] },
    rule: { type: 'string', enum: ['none', ...RULE_CODES] },
  },
  required: ['verdict', 'rule'],
};

type RawResponse = {
  response?: unknown;
  choices?: { message?: { content?: unknown } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; neurons?: unknown };
};

const numberOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Both response shapes Workers AI uses: native `response` and OpenAI `choices`. */
function answerOf(raw: RawResponse | null | undefined): unknown {
  return raw?.response ?? raw?.choices?.[0]?.message?.content ?? null;
}

export function parseGuard(answer: unknown): AiVerdict | null {
  let safe: boolean;
  let categories: string[];
  if (typeof answer === 'string') {
    const text = answer.trim();
    const first = text.split(/\s+/)[0]?.toLowerCase();
    if (first !== 'safe' && first !== 'unsafe') return null;
    safe = first === 'safe';
    categories = text.toUpperCase().match(/\bS\d{1,2}\b/g) ?? [];
  } else if (answer && typeof answer === 'object' && 'safe' in answer) {
    const a = answer as { safe: unknown; categories?: unknown };
    if (typeof a.safe !== 'boolean') return null;
    safe = a.safe;
    categories = Array.isArray(a.categories) ? a.categories.map(String) : [];
  } else {
    return null;
  }
  if (safe) return { verdict: 'ok', rule: null };
  // "unsafe" with no category is not something we can act on or explain.
  if (categories.length === 0) return { verdict: 'unsure', rule: null };
  const rule = categories.map((c) => GUARD_RULES[c]).find(Boolean);
  return rule ? { verdict: 'violates', rule } : { verdict: 'ok', rule: null };
}

export function parsePolicy(answer: unknown): AiVerdict | null {
  let value = answer;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const { verdict, rule } = value as { verdict?: unknown; rule?: unknown };
  if (verdict !== 'ok' && verdict !== 'violates' && verdict !== 'unsure') return null;
  if (verdict === 'ok') return { verdict, rule: null };
  return { verdict, rule: RULE_CODES.find((r) => r === rule) ?? null };
}

async function call(
  ai: Ai,
  model: string,
  input: Record<string, unknown>,
  parse: (answer: unknown) => AiVerdict | null,
): Promise<AiCall> {
  const started = Date.now();
  const failed = (error: string, usage?: RawResponse['usage']): AiCall => ({
    model,
    verdict: null,
    rule: null,
    tokensIn: numberOrNull(usage?.prompt_tokens),
    tokensOut: numberOrNull(usage?.completion_tokens),
    neurons: numberOrNull(usage?.neurons),
    ms: Date.now() - started,
    error,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), AI_TIMEOUT_MS);
    });
    const run = ai.run as unknown as (m: string, i: unknown) => Promise<RawResponse>;
    const raw = await Promise.race([run.call(ai, model, input), timeout]);
    const parsed = parse(answerOf(raw));
    if (!parsed) return failed('unreadable answer', raw?.usage);
    return { ...failed('', raw?.usage), ...parsed, error: null };
  } catch (err) {
    return failed(String(err instanceof Error ? err.message : err).slice(0, 200));
  } finally {
    clearTimeout(timer);
  }
}

/** JSON so the post stays one quoted value, whatever punctuation is in it. */
function asData(content: ModerationContent): string {
  return JSON.stringify({
    title: content.title,
    text: content.body,
    location: content.location,
    options: content.extras?.length ? content.extras : undefined,
  });
}

export function runGuard(ai: Ai, content: ModerationContent): Promise<AiCall> {
  return call(
    ai,
    GUARD_MODEL,
    {
      messages: [{ role: 'user', content: asData(content) }],
      temperature: 0,
      max_tokens: 32,
    },
    parseGuard,
  );
}

function policyInput(content: ModerationContent, hint: string) {
  return {
    messages: [
      { role: 'system', content: POLICY_PROMPT + hint },
      { role: 'user', content: asData(content) },
    ],
    temperature: 0,
    // Both models reason before they answer, and the answer is lost if that
    // runs out of room.
    max_tokens: 1200,
    response_format: { type: 'json_schema', json_schema: VERDICT_SCHEMA },
  };
}

/** Reason codes only, and only from our own list (reports.ts reportedAs). */
const reportHint = (codes: string[]): string =>
  codes.length > 0
    ? `\n\nReaders reported this post as: ${codes.join(', ')}. Reports are often wrong.`
    : '';

export function runPolicy(
  ai: Ai,
  content: ModerationContent,
  wordHits: number,
  reported: string[] = [],
): Promise<AiCall> {
  const hint =
    (wordHits > 0
      ? '\n\nA simple word filter matched something in this post. It is often wrong.'
      : '') + reportHint(reported);
  return call(ai, POLICY_MODEL, policyInput(content, hint), parsePolicy);
}

/** Not told what the first two said, so it cannot simply agree with them. */
export function runSecondLook(
  ai: Ai,
  content: ModerationContent,
  reported: string[] = [],
): Promise<AiCall> {
  return call(ai, SECOND_LOOK_MODEL, policyInput(content, reportHint(reported)), parsePolicy);
}
