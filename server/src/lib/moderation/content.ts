// Reads the words of a post back out of the database (LOOP-402).
//
// From the saved row, never from the request: an edit that changes only the
// title still has to be judged together with the description it sits above, and
// a retry an hour later has to see what is there now.

import type { ContentType, ModerationContent } from './types';

export type LoadedContent = { content: ModerationContent; orgId: number | null };

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

export async function loadContent(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<LoadedContent | null> {
  if (type === 'event') {
    const row = await db
      .prepare(
        `SELECT title, description, COALESCE(location_full, location_short) AS location,
                host_organization_id AS org_id
           FROM events WHERE id = ?`,
      )
      .bind(id)
      .first();
    if (!row) return null;
    const { results } = await db
      .prepare('SELECT benefit_name AS label FROM event_benefits WHERE event_id = ? ORDER BY id')
      .bind(id)
      .all();
    return {
      content: {
        title: text(row.title),
        body: text(row.description),
        location: text(row.location),
        extras: results.map((r) => String(r.label)),
      },
      orgId: (row.org_id as number | null) ?? null,
    };
  }

  if (type === 'announcement') {
    const row = await db
      .prepare(
        `SELECT a.body, e.title, e.host_organization_id AS org_id
           FROM event_announcements a JOIN events e ON e.id = a.event_id
          WHERE a.id = ?`,
      )
      .bind(id)
      .first();
    if (!row) return null;
    // The event's title comes along because "Moved to WEL 1.308, bring shoes"
    // on its own reads like gibberish.
    return {
      content: { title: text(row.title), body: text(row.body) },
      orgId: (row.org_id as number | null) ?? null,
    };
  }

  if (type === 'profile') {
    const row = await db
      .prepare(`SELECT first_name || ' ' || last_name AS name, bio FROM users WHERE id = ?`)
      .bind(id)
      .first();
    if (!row) return null;
    // Labelled, or the policy model reads a bio as a very bad event.
    return {
      content: { title: `Student profile: ${text(row.name) ?? ''}`, body: text(row.bio) },
      orgId: null,
    };
  }

  const row = await db
    .prepare('SELECT title, body, org_id FROM org_posts WHERE id = ?')
    .bind(id)
    .first();
  if (!row) return null;
  const { results } = await db
    .prepare('SELECT label FROM org_post_poll_options WHERE post_id = ? ORDER BY sort, id')
    .bind(id)
    .all();
  return {
    content: {
      title: text(row.title),
      body: text(row.body),
      extras: results.map((r) => String(r.label)),
    },
    orgId: (row.org_id as number | null) ?? null,
  };
}
