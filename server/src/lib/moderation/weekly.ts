// The weekly email to moderators (LOOP-402): what a person should look at, not
// everything that happened. Sent Mondays, and skipped in a week with nothing.

import type { EmailSection } from '../../email/templates';
import type { Env } from '../../worker';
import { emailModerators } from './accounts';
import { STAY_OUT_POINTS } from './config';
import { loadQueue } from './moderators';

const MAX_LINES = 10;

const section = (title: string, lines: string[]): EmailSection[] =>
  lines.length === 0
    ? []
    : [
        {
          title: `${title} (${lines.length})`,
          lines:
            lines.length > MAX_LINES
              ? [...lines.slice(0, MAX_LINES), `and ${lines.length - MAX_LINES} more`]
              : lines,
        },
      ];

export async function buildWeeklySummary(db: D1Database): Promise<EmailSection[]> {
  const { accounts, items } = await loadQueue(db);

  // "Two out of three" is where the AI is least sure of itself.
  const { results: close } = await db
    .prepare(
      `SELECT content_json, reason FROM moderation_checks
        WHERE created_at >= datetime('now', '-7 days') AND mode = 'enforce'
          AND decision = 'reject' AND overturned_at IS NULL
          AND json_array_length(calls_json) = 3
        ORDER BY id DESC LIMIT 50`,
    )
    .all<{ content_json: string; reason: string | null }>();
  const { results: totals } = await db
    .prepare(
      `SELECT decision, COUNT(*) AS n FROM moderation_checks
        WHERE created_at >= datetime('now', '-7 days') AND trigger <> 'moderator'
          AND decision IS NOT NULL
        GROUP BY decision ORDER BY n DESC`,
    )
    .all<{ decision: string; n: number }>();

  const attention = [
    ...section(
      'Accounts waiting for a decision',
      accounts.map((a) => `${a.name}: ${a.flag ?? 'asked for a review of their suspension'}`),
    ),
    ...section(
      'Reports waiting for a person',
      items
        .filter((i) => i.section === 'reports')
        .map((i) => `${i.title}: ${[...new Set(i.reports.flatMap((r) => r.reasons))].join(', ')}`),
    ),
    ...section(
      'Appeals the AI turned down',
      items
        .filter((i) => i.section === 'appeal')
        .map((i) => `${i.title}${i.appeal?.explanation ? `: “${i.appeal.explanation}”` : ''}`),
    ),
    ...section(
      `Kept out of feeds by reports the AI disagrees with (${STAY_OUT_POINTS}+ points)`,
      items
        .filter((i) => i.section === 'limited' && i.reports.length > 0 && i.reason === null)
        .map((i) => i.title),
    ),
    ...section(
      'Rejected on a close call',
      close.map((r) => {
        const content = JSON.parse(r.content_json) as { title?: string; body?: string };
        return `${content.title ?? content.body ?? 'Untitled'}: ${r.reason}`;
      }),
    ),
  ];
  if (attention.length === 0) return [];
  return [
    ...attention,
    { title: 'This week', lines: totals.map((t) => `${t.decision}: ${Number(t.n)}`) },
  ];
}

export async function sendWeeklySummary(env: Env): Promise<{ sent: number }> {
  const sections = await buildWeeklySummary(env.DB);
  if (sections.length === 0) return { sent: 0 };
  return { sent: await emailModerators(env, 'Moderation this week', sections) };
}
