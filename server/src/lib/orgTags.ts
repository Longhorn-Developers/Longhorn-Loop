// Taxonomy tags for organizations (LOOP-348).
//
// Runs the event classifier (semanticTags.ts) over orgs whose text changed and
// stores the result in org_tags. Which orgs those are is decided by the code
// that writes the text -- the directory scrape and PATCH /orgs/:orgId set
// organizations.tags_stale (migration 0057) -- so this file only works through
// the queue.

import type { Env } from '../worker';
import type { ClassifierMatch } from './classifier';
import { classifyEventsBatch } from './semanticTags';

/**
 * Tags kept per org. The LLM path already stops at four; the keyword fallback
 * returns every match, and a 2,000-character mission statement can hit a dozen.
 */
const MAX_ORG_TAGS = 4;

/**
 * Orgs classified and saved at a time. Matches semanticTags.ts's LLM batch, so
 * one chunk is one LLM call, and a run that is cut off keeps every chunk
 * before it.
 */
const TAG_CHUNK = 10;

interface StaleOrg {
  id: number;
  name: string;
  bio: string | null;
  description: string | null;
}

export interface OrgTagResult {
  /** Orgs tagged by the LLM; these leave the queue. */
  tagged: number;
  /** Orgs the LLM gave nothing for; these stay queued and are retried. */
  fallback: number;
  /** Orgs still queued after this run, including the `fallback` ones. */
  remaining: number;
  errors: string[];
}

/**
 * The text an org is tagged from: the officers' bio, then HornsLink's
 * description.
 *
 * WHY BOTH, when the ticket says to prefer the bio. A bio is capped at 150
 * characters and is often a slogan ("Join us Tuesdays!"). Using it INSTEAD of
 * the description would make an org's tags worse the moment an officer filled
 * it in. The bio goes first because it is the org's own, current wording.
 */
export function orgTaggingText(org: Pick<StaleOrg, 'bio' | 'description'>): string | null {
  return [org.bio, org.description].filter(Boolean).join('\n\n') || null;
}

/** Replace the org's tags with the LLM's and take it off the queue. */
function llmTagStatements(
  db: D1Database,
  org: StaleOrg,
  tags: ClassifierMatch[],
): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM org_tags WHERE org_id = ?').bind(org.id),
    ...tags.map((t) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO org_tags (org_id, bucket_id, tag, source, score)
           VALUES (?, ?, ?, 'semantic', ?)`,
        )
        .bind(org.id, t.bucketId, t.tag, t.score ?? null),
    ),
    // Only if the text is still what the LLM read. The call takes seconds, and
    // an officer who saves a new bio meanwhile has just set tags_stale = 1;
    // clearing it blindly would lose that edit until the next one. IS, not =,
    // because bio and description are often NULL.
    db
      .prepare(
        `UPDATE organizations
            SET tags_checked_at = datetime('now'),
                tags_stale = CASE
                  WHEN name IS ? AND bio IS ? AND description IS ? THEN 0
                  ELSE tags_stale END
          WHERE id = ?`,
      )
      .bind(org.name, org.bio, org.description, org.id),
  ];
}

/**
 * Store keyword tags as a stopgap, unless the org has LLM tags: those came
 * from slightly older text but are still the better guess, and a Workers AI
 * outage must not replace them. tags_stale is left at 1 so the LLM gets
 * another go; tags_checked_at moves the org to the back of the queue.
 */
function fallbackTagStatements(
  db: D1Database,
  org: StaleOrg,
  tags: ClassifierMatch[],
): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM org_tags WHERE org_id = ? AND source = 'keyword'`).bind(org.id),
    // Checked in SQL rather than read beforehand, so a backfill call running
    // alongside the daily job can't have its LLM tags overwritten.
    ...tags.map((t) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO org_tags (org_id, bucket_id, tag, source, score)
           SELECT ?, ?, ?, 'keyword', NULL
            WHERE NOT EXISTS (
              SELECT 1 FROM org_tags WHERE org_id = ? AND source = 'semantic'
            )`,
        )
        .bind(org.id, t.bucketId, t.tag, org.id),
    ),
    db
      .prepare(`UPDATE organizations SET tags_checked_at = datetime('now') WHERE id = ?`)
      .bind(org.id),
  ];
}

/**
 * Tag up to `limit` queued orgs, least recently attempted first (never
 * attempted sorts first: SQLite orders NULL before everything). Orgs their
 * admin deleted are left out but keep their place, so a restored one is tagged.
 */
export async function tagStaleOrgs(env: Env, limit: number): Promise<OrgTagResult> {
  const db = env.DB;
  const result: OrgTagResult = { tagged: 0, fallback: 0, remaining: 0, errors: [] };

  const { results } = await db
    .prepare(
      `SELECT id, name, bio, description
         FROM organizations
        WHERE tags_stale = 1
          AND deleted_at IS NULL
        ORDER BY tags_checked_at, id
        LIMIT ?`,
    )
    .bind(Math.max(1, Math.trunc(limit)))
    .all<StaleOrg>();

  for (let i = 0; i < results.length; i += TAG_CHUNK) {
    const chunk = results.slice(i, i + TAG_CHUNK);
    const classified = await classifyEventsBatch(
      env,
      chunk.map((org) => ({ title: org.name, description: orgTaggingText(org) })),
    );

    for (let j = 0; j < chunk.length; j++) {
      const org = chunk[j];
      const tags = classified[j].slice(0, MAX_ORG_TAGS);
      // classifyEventsBatch falls back per org without saying so; the source
      // on the tags is the only sign of which path produced them.
      const fromLlm = tags.some((t) => t.source === 'semantic');

      try {
        // One batch per org: atomic, so an org is never left with its old tags
        // deleted and no new ones, and one bad row can't sink the others.
        await db.batch(
          fromLlm ? llmTagStatements(db, org, tags) : fallbackTagStatements(db, org, tags),
        );
        if (fromLlm) result.tagged++;
        else result.fallback++;
      } catch (err) {
        result.errors.push(`org ${org.id}: ${String(err)}`);
      }
    }
  }

  const left = await db
    .prepare('SELECT COUNT(*) AS n FROM organizations WHERE tags_stale = 1 AND deleted_at IS NULL')
    .first<{ n: number }>();
  result.remaining = left?.n ?? 0;

  const summary =
    `[orgTags] ${result.tagged} tagged by LLM, ${result.fallback} keyword fallback, ` +
    `${result.errors.length} error(s), ${result.remaining} still queued`;
  if (result.errors.length > 0) {
    console.error(`${summary}: ${result.errors.slice(0, 5).join(' | ')}`);
  } else {
    console.log(summary);
  }

  return result;
}
