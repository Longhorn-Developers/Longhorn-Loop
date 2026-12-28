// Acting on a decision (LOOP-402): move a post between states, tell its
// audience the first time it becomes visible, and tell its author when it does
// not.

import {
  moderationNotice,
  type ModerationResult,
  type ModerationState,
} from '../../../../shared/moderation';
import { notifyAnnouncement } from '../eventAudience';
import { insertNotifications } from '../notifications';
import { notifyFollowersOfNewEvent } from '../orgFollowerNotifications';
import { notifyPublished } from '../orgPosts';
import { AI_UNAVAILABLE, type ContentType, type Decision, type Trigger } from './types';

export const TABLES: Record<ContentType, string> = {
  event: 'events',
  announcement: 'event_announcements',
  org_post: 'org_posts',
  profile: 'users',
};

const NOUNS = {
  event: 'event',
  announcement: 'announcement',
  org_post: 'update',
  profile: 'bio',
} as const;

export const MODERATION_NOTIFICATION = 'moderation';

export async function getState(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<ModerationState | null> {
  const row = await db
    .prepare(`SELECT moderation_state AS s FROM ${TABLES[type]} WHERE id = ?`)
    .bind(id)
    .first<{ s: ModerationState }>();
  return row?.s ?? null;
}

/**
 * Sets a post's state. For one date of a series this covers every date that
 * still carries the same words: twelve copies of a troll event are one troll
 * event, and only the first was checked. A date someone has since edited has
 * its own words and its own check, so it is left alone.
 */
export async function setState(
  db: D1Database,
  type: ContentType,
  id: number,
  state: ModerationState,
): Promise<void> {
  await db
    .prepare(`UPDATE ${TABLES[type]} SET moderation_state = ? WHERE id = ?`)
    .bind(state, id)
    .run();
  if (type !== 'event') return;
  await db
    .prepare(
      `UPDATE events SET moderation_state = ?
        WHERE series_id = (SELECT series_id FROM events WHERE id = ?)
          AND title = (SELECT title FROM events WHERE id = ?)
          AND COALESCE(description, '') =
              (SELECT COALESCE(description, '') FROM events WHERE id = ?)`,
    )
    .bind(state, id, id, id)
    .run();
}

async function isPublished(db: D1Database, postId: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT published_at FROM org_posts WHERE id = ?')
    .bind(postId)
    .first<{ published_at: string | null }>();
  return !!row?.published_at;
}

async function announce(db: D1Database, type: ContentType, id: number): Promise<void> {
  if (type === 'event') {
    await notifyFollowersOfNewEvent(db, id);
  } else if (type === 'announcement') {
    await notifyAnnouncement(db, id);
  } else if (type === 'org_post') {
    const post = await db
      .prepare('SELECT org_id, author_user_id FROM org_posts WHERE id = ?')
      .bind(id)
      .first<{ org_id: number; author_user_id: number | null }>();
    if (post) await notifyPublished(db, Number(post.org_id), id, post.author_user_id ?? -1);
  }
}

/**
 * Makes a post visible, and sends the "new event" / "new post" notification if
 * it was held back before its audience ever heard about it.
 *
 * The claim on announced_at comes first: two releases racing (the retry cron
 * and a moderator) must not notify every follower twice, and a failed fan-out
 * is better lost than repeated.
 */
export async function release(db: D1Database, type: ContentType, id: number): Promise<void> {
  await setState(db, type, id, 'visible');
  // A scheduled post's one announcement is sent when it goes out
  // (notifyPublished), so it must not be used up now.
  if (type === 'org_post' && !(await isPublished(db, id))) return;
  const claim = await db
    .prepare(
      `UPDATE moderation_checks SET announced_at = datetime('now')
        WHERE content_type = ? AND content_id = ? AND trigger IN ('create', 'publish')
          AND mode = 'enforce' AND announced_at IS NULL`,
    )
    .bind(type, id)
    .run();
  if ((claim.meta.changes ?? 0) === 0) return;
  try {
    await announce(db, type, id);
  } catch (err) {
    console.error(`[moderation] announcing ${type} ${id} failed:`, err);
  }
}

type Subject = { title: string; eventId: number | null; orgId: number | null };

async function subjectOf(db: D1Database, type: ContentType, id: number): Promise<Subject | null> {
  const sql = {
    event: `SELECT title, id AS event_id, host_organization_id AS org_id FROM events WHERE id = ?`,
    announcement: `SELECT a.body AS title, a.event_id, e.host_organization_id AS org_id
                     FROM event_announcements a JOIN events e ON e.id = a.event_id WHERE a.id = ?`,
    org_post: `SELECT COALESCE(title, body) AS title, NULL AS event_id, org_id
                 FROM org_posts WHERE id = ?`,
    profile: `SELECT COALESCE(bio, '') AS title, NULL AS event_id, NULL AS org_id
                FROM users WHERE id = ?`,
  }[type];
  const row = await db
    .prepare(sql)
    .bind(id)
    .first<{ title: string; event_id: number | null; org_id: number | null }>();
  return row ? { title: row.title.slice(0, 80), eventId: row.event_id, orgId: row.org_id } : null;
}

/** Who answers for it now. Null for a scraped event. */
export async function authorOf(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<number | null> {
  const sql = {
    event: 'SELECT created_by_user_id AS id FROM events WHERE id = ?',
    announcement: 'SELECT author_user_id AS id FROM event_announcements WHERE id = ?',
    org_post: 'SELECT author_user_id AS id FROM org_posts WHERE id = ?',
    profile: 'SELECT id FROM users WHERE id = ?',
  }[type];
  const row = await db.prepare(sql).bind(id).first<{ id: number | null }>();
  return row?.id ?? null;
}

/** One line in the author's activity list about what happened to their post. */
export async function notifyAuthor(
  db: D1Database,
  userId: number | null,
  type: ContentType,
  id: number,
  message: { state: ModerationState; reason: string | null } | string,
): Promise<void> {
  if (userId === null) return;
  const subject = await subjectOf(db, type, id);
  if (!subject) return;
  const text =
    typeof message === 'string'
      ? message
      : (moderationNotice(message, NOUNS[type])?.title ?? `Your ${NOUNS[type]} is live`);
  await insertNotifications(db, [
    {
      userId,
      type: MODERATION_NOTIFICATION,
      title: text,
      subtitle: subject.title,
      avatarUrl: null,
      thumbnailUrl: null,
      eventId: subject.eventId,
      orgId: subject.orgId,
    },
  ]);
}

/** Rows about this post, or another date of its series. Takes the id twice. */
export const SAME_CONTENT = `(content_id = ? OR (content_type = 'event' AND content_id IN (
  SELECT s.id FROM events s JOIN events e ON e.series_id = s.series_id WHERE e.id = ?)))`;

/**
 * A moderator's latest decision about it was to take it down. For a date of a
 * series that decision may be recorded on another date, and then it only counts
 * while this one is hidden too: a date with its own words was never removed.
 */
export async function removedByPerson(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT decision, content_id FROM moderation_checks
        WHERE content_type = ? AND ${SAME_CONTENT} AND trigger = 'moderator'
        ORDER BY id DESC LIMIT 1`,
    )
    .bind(type, id, id)
    .first<{ decision: string; content_id: number }>();
  if (row?.decision !== 'reject') return false;
  return Number(row.content_id) === id || (await getState(db, type, id)) === 'hidden';
}

export type LastDecision = {
  id: number;
  trigger: Trigger;
  decision: Decision | null;
  reason: string | null;
};

/** The newest check that was allowed to take effect. */
export function lastDecision(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<LastDecision | null> {
  return db
    .prepare(
      `SELECT id, trigger, decision, reason FROM moderation_checks
        WHERE content_type = ? AND content_id = ? AND mode = 'enforce'
        ORDER BY id DESC LIMIT 1`,
    )
    .bind(type, id)
    .first<LastDecision>();
}

/**
 * Once per decision, so not after an appeal. Not while a check is still owed an
 * answer, because there is nothing to disagree with yet. And not against a
 * person: the larger model does not get to overrule a moderator.
 */
export function canAppeal(last: LastDecision | null): boolean {
  if (!last) return true;
  return (
    last.trigger !== 'appeal' &&
    last.trigger !== 'moderator' &&
    last.decision !== null &&
    last.reason !== AI_UNAVAILABLE
  );
}

/**
 * Why a post is held back, for the person who can fix it. Null when it is
 * visible. A series is checked once, on its first date, so the reason for any
 * of its dates may be recorded against a sibling.
 */
export async function moderationFor(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<ModerationResult | null> {
  const state = await getState(db, type, id);
  if (!state || state === 'visible') return null;
  const row = await db
    .prepare(
      `SELECT reason FROM moderation_checks
        WHERE content_type = ? AND decision IS NOT NULL AND trigger <> 'appeal'
          AND ${SAME_CONTENT}
        ORDER BY (content_id = ?) DESC, id DESC LIMIT 1`,
    )
    .bind(type, id, id, id)
    .first<{ reason: string | null }>();
  // Limited, but the last check found nothing: reports are what is keeping it out.
  const reason = row?.reason ?? (state === 'limited' ? 'reported' : null);
  const appealable =
    canAppeal(await lastDecision(db, type, id)) && !(await removedByPerson(db, type, id));
  return { state, reason, can_appeal: appealable };
}
