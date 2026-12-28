// What a moderator sees and can do (LOOP-402). Routes: moderation.worker.ts.
//
// Every action writes a moderation_actions row holding who, why, and what it
// takes to undo it. Decisions about a post also write a moderation_checks row
// (trigger 'moderator'), so the log has the whole history of a post in one
// place and the rest of the code sees a person's decision like any other.

import {
  SUSPENDED_UNTIL_REVIEWED,
  suspensionText,
  type ModerationState,
} from '../../../../shared/moderation';
import type { Env } from '../../worker';
import { insertNotifications } from '../notifications';
import { considerFlag, strikesOf, type Strike } from './accounts';
import { answerWaitingAppeals, overturn } from './appeals';
import { loadContent } from './content';
import { reportsOf, settleReports } from './reports';
import { authorOf, getState, notifyAuthor, release, setState, TABLES } from './state';
import type { ContentType, ReportableType, RuleCode } from './types';

export async function isModerator(db: D1Database, userId: number): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 FROM moderators WHERE user_id = ?').bind(userId).first());
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/** Why it is on the list. 'none' only when one post is looked up directly. */
export type QueueSection = 'reports' | 'appeal' | 'hidden' | 'limited' | 'rejected' | 'none';

export type QueueItem = {
  type: ContentType;
  id: number;
  title: string;
  body: string | null;
  author: string | null;
  org: string | null;
  /** Where to look at it in the app: a report may be about a picture. */
  page: string;
  state: ModerationState;
  section: QueueSection;
  reason: string | null;
  /** Each model's answer, e.g. "gemma-4-26b-a4b-it: unsure (hate)". */
  ai: string[];
  reports: { reasons: string[]; description: string }[];
  appeal: { explanation: string | null; outcome: string | null } | null;
};

const QUEUE_LIMIT = 50;

const SOURCES: Record<ContentType, string> = {
  event: `SELECT t.id, t.title, t.description AS body, t.moderation_state AS state,
                 t.series_id AS series, u.first_name || ' ' || u.last_name AS author, o.name AS org,
                 '/event/' || t.id AS page
            FROM events t LEFT JOIN users u ON u.id = t.created_by_user_id
            LEFT JOIN organizations o ON o.id = t.host_organization_id`,
  org_post: `SELECT t.id, COALESCE(t.title, 'Update') AS title, t.body, t.moderation_state AS state,
                    NULL AS series, u.first_name || ' ' || u.last_name AS author, o.name AS org,
                    '/org/' || t.org_id AS page
               FROM org_posts t LEFT JOIN users u ON u.id = t.author_user_id
               LEFT JOIN organizations o ON o.id = t.org_id`,
  announcement: `SELECT t.id, 'Announcement: ' || e.title AS title, t.body,
                        t.moderation_state AS state, NULL AS series,
                        u.first_name || ' ' || u.last_name AS author, o.name AS org,
                        '/event/' || t.event_id AS page
                   FROM event_announcements t JOIN events e ON e.id = t.event_id
                   LEFT JOIN users u ON u.id = t.author_user_id
                   LEFT JOIN organizations o ON o.id = e.host_organization_id`,
  profile: `SELECT t.id, 'Profile: ' || t.first_name || ' ' || t.last_name AS title, t.bio AS body,
                   t.moderation_state AS state, NULL AS series,
                   t.first_name || ' ' || t.last_name AS author, NULL AS org,
                   '/user/' || t.id AS page
              FROM users t`,
};

type SourceRow = {
  id: number;
  title: string;
  body: string | null;
  state: ModerationState;
  series: string | null;
  author: string | null;
  org: string | null;
  page: string;
  /** Has a report only a person can answer (needsPerson in reports.ts). */
  open: number;
  last_check: string | null;
  appeal: string | null;
  reports: string | null;
};

function toItem(type: ContentType, r: SourceRow): QueueItem {
  const last = r.last_check
    ? (JSON.parse(r.last_check) as { trigger: string; reason: string | null; calls: string })
    : null;
  const calls = (last ? JSON.parse(last.calls) : []) as {
    model: string;
    verdict: string | null;
    rule: string | null;
    error: string | null;
  }[];
  const appeal = r.appeal ? (JSON.parse(r.appeal) as QueueItem['appeal']) : null;
  const byReports = !last || last.trigger.startsWith('report');
  let section: QueueSection = 'none';
  // Settled by a person already, so not waiting for one.
  if (r.state !== 'visible' && last?.trigger !== 'moderator') {
    if (appeal?.outcome === 'upheld') section = 'appeal';
    else if (r.state === 'limited') section = 'limited';
    else section = byReports ? 'hidden' : 'rejected';
  }
  if (section === 'none' && Number(r.open) === 1) section = 'reports';
  return {
    type,
    id: Number(r.id),
    title: r.title,
    body: r.body,
    author: r.author,
    org: r.org,
    page: r.page,
    state: r.state,
    section,
    reason: last?.reason ?? null,
    ai: calls.map(
      (c) =>
        `${c.model.split('/').pop()}: ${c.verdict ?? c.error ?? 'no answer'}${c.rule ? ` (${c.rule})` : ''}`,
    ),
    reports: (JSON.parse(r.reports ?? '[]') as { reasons: string; description: string }[]).map(
      (x) => ({ reasons: JSON.parse(x.reasons) as string[], description: x.description }),
    ),
    appeal,
  };
}

/** Ids of one kind with a report waiting for a person. */
function openReports(type: ContentType): string | null {
  if (type === 'announcement') return null;
  const { table, on } = reportsOf(type);
  const column = type === 'event' ? 'event_id' : 'target_id';
  const kind = on.replace(`${column} = ?`, '1');
  return `SELECT ${column} FROM ${table} WHERE ${kind} AND needs_person = 1 AND outcome IS NULL`;
}

/**
 * Content of one kind that is held back or has a report waiting for a person, or
 * one post when `id` is given.
 */
async function loadItems(db: D1Database, type: ContentType, id?: number): Promise<QueueItem[]> {
  // One statement with subqueries: a query per post would run into D1's
  // per-request query limit on a busy day.
  const reports =
    type === 'announcement'
      ? 'NULL'
      : `(SELECT json_group_array(json_object('reasons', r.reasons, 'description', r.description))
            FROM (SELECT reasons, description FROM ${reportsOf(type).table}
                   WHERE ${reportsOf(type).on.replace('?', 's.id')} ORDER BY id DESC LIMIT 20) r)`;
  const open = openReports(type);
  const isOpen = open ? `t.id IN (${open})` : '0';
  const { results } = await db
    .prepare(
      `SELECT s.*,
              (SELECT json_object('trigger', m.trigger, 'reason', m.reason, 'calls', m.calls_json)
                 FROM moderation_checks m
                WHERE m.content_type = '${type}' AND m.content_id = s.id AND m.mode = 'enforce'
                  AND m.trigger <> 'appeal' AND m.decision IS NOT NULL
                ORDER BY m.id DESC LIMIT 1) AS last_check,
              (SELECT json_object('explanation', a.explanation, 'outcome', a.outcome)
                 FROM moderation_appeals a
                WHERE a.content_type = '${type}' AND a.content_id = s.id
                ORDER BY a.id DESC LIMIT 1) AS appeal,
              ${reports} AS reports
         FROM (${SOURCES[type].replace('SELECT ', `SELECT ${isOpen} AS open, `)}
                WHERE ${id === undefined ? `t.moderation_state IN ('hidden', 'limited') OR ${isOpen}` : 't.id = ?'}
                ORDER BY open DESC, t.id DESC LIMIT ${QUEUE_LIMIT}) s`,
    )
    .bind(...(id === undefined ? [] : [id]))
    .all<SourceRow>();

  // Fifty-two dates of one series are one decision. The first date is the one
  // that was checked, and rows come newest first, so the last one wins. Unless a date
  // has reports waiting: they are only listed on, and answered for, that date.
  const byPost = new Map<string, SourceRow>();
  for (const r of results) {
    // Same words, as in setState: a date edited since is a decision of its own.
    const key =
      r.series && Number(r.open) !== 1 ? JSON.stringify([r.series, r.title, r.body]) : `#${r.id}`;
    // A person decided on this date, and that covered the others.
    const decided = byPost.get(key)?.last_check;
    if (decided && (JSON.parse(decided) as { trigger: string }).trigger === 'moderator') continue;
    byPost.set(key, r);
  }
  return [...byPost.values()].map((r) => toItem(type, r));
}

export async function loadItem(
  db: D1Database,
  type: ContentType,
  id: number,
): Promise<QueueItem | null> {
  return (await loadItems(db, type, id))[0] ?? null;
}

export type QueueAccount = {
  user_id: number;
  name: string;
  flag: 'strikes' | 'threat' | null;
  strikes: Strike[];
  suspended_until: string | null;
  review_note: string | null;
};

export type QueueAction = {
  id: number;
  moderator: string | null;
  action: string;
  type: string;
  content_id: number;
  reason: string;
  created_at: string;
  undone: boolean;
  can_undo: boolean;
};

export async function loadQueue(db: D1Database): Promise<{
  accounts: QueueAccount[];
  items: QueueItem[];
  actions: QueueAction[];
}> {
  const people = await db
    .prepare(
      `SELECT u.id, u.first_name || ' ' || u.last_name AS name, f.reason AS flag,
              CASE WHEN u.suspended_until > datetime('now') THEN u.suspended_until END AS until,
              u.suspension_review_note AS note
         FROM users u LEFT JOIN moderation_flags f ON f.user_id = u.id AND f.status = 'open'
        WHERE f.id IS NOT NULL
           OR (u.suspension_review_at IS NOT NULL AND u.suspended_until > datetime('now'))
        ORDER BY f.reason = 'threat' DESC, f.id LIMIT 20`,
    )
    .all<{
      id: number;
      name: string;
      flag: QueueAccount['flag'];
      until: string | null;
      note: string | null;
    }>();
  const accounts: QueueAccount[] = [];
  for (const p of people.results) {
    accounts.push({
      user_id: Number(p.id),
      name: p.name,
      flag: p.flag,
      strikes: await strikesOf(db, Number(p.id)),
      suspended_until: p.until,
      review_note: p.note,
    });
  }

  const items: QueueItem[] = [];
  for (const type of Object.keys(SOURCES) as ContentType[]) {
    items.push(...(await loadItems(db, type)).filter((i) => i.section !== 'none'));
  }

  const { results } = await db
    .prepare(
      `SELECT a.id, u.first_name || ' ' || u.last_name AS moderator, a.action,
              a.content_type AS type, a.content_id, a.reason, a.created_at,
              a.undone_at IS NOT NULL AS undone,
              a.undone_at IS NULL AND NOT EXISTS (
                SELECT 1 FROM moderation_actions n
                 WHERE n.content_type = a.content_type AND n.content_id = a.content_id
                   AND n.undone_at IS NULL AND n.id > a.id) AS can_undo
         FROM moderation_actions a LEFT JOIN users u ON u.id = a.moderator_user_id
        ORDER BY a.id DESC LIMIT 30`,
    )
    .all<QueueAction>();
  const actions = results.map((a) => ({
    ...a,
    undone: Number(a.undone) === 1,
    can_undo: Number(a.can_undo) === 1,
  }));
  return { accounts, items, actions };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

type ReportRow = { id: number; points: number; outcome: string | null; needs_person: number };
type SuspensionColumns = {
  suspended_until: string | null;
  suspension_reason: string | null;
  suspension_review_note: string | null;
  suspension_review_at: string | null;
};

type Undo =
  | {
      kind: 'content';
      state: ModerationState;
      reports: ReportRow[];
      checkId: number;
      overturned: number[];
    }
  | { kind: 'account'; before: SuspensionColumns; flagId: number | null; reports: ReportRow[] };

const reportRows = async (db: D1Database, type: ReportableType, id: number) => {
  const { table, on } = reportsOf(type);
  const { results } = await db
    .prepare(`SELECT id, points, outcome, needs_person FROM ${table} WHERE ${on}`)
    .bind(id)
    .all<ReportRow>();
  return results;
};

const restoreReports = (db: D1Database, type: ReportableType, rows: ReportRow[]) =>
  rows.map((r) =>
    db
      .prepare(
        `UPDATE ${reportsOf(type).table} SET points = ?, outcome = ?, needs_person = ? WHERE id = ?`,
      )
      .bind(r.points, r.outcome, r.needs_person, r.id),
  );

async function record(
  db: D1Database,
  moderatorId: number,
  action: string,
  type: ContentType | 'account',
  id: number,
  reason: string,
  undo: Undo,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO moderation_actions
         (moderator_user_id, action, content_type, content_id, reason, undo_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(moderatorId, action, type, id, reason, JSON.stringify(undo))
    .run();
}

export type ContentAction = 'approve' | 'remove' | 'dismiss-reports';
export const isContentAction = (v: string): v is ContentAction =>
  v === 'approve' || v === 'remove' || v === 'dismiss-reports';
export const isContentType = (v: string): v is ContentType => v in TABLES;

/** False when there is no such post. */
export async function actOnContent(
  env: Env,
  moderatorId: number,
  type: ContentType,
  id: number,
  action: ContentAction,
  input: { reason: string; rule: RuleCode },
): Promise<boolean> {
  const db = env.DB;
  const before = await getState(db, type, id);
  const loaded = await loadContent(db, type, id);
  if (!before || !loaded) return false;
  const author = await authorOf(db, type, id);

  const reports = type === 'announcement' ? [] : await reportRows(db, type, id);

  // A check still waiting for the AI must not come back later and overrule this.
  await db
    .prepare(
      `UPDATE moderation_checks SET next_attempt_at = NULL WHERE content_type = ? AND content_id = ?`,
    )
    .bind(type, id)
    .run();
  const overturned = action === 'remove' ? [] : await overturn(db, type, id);
  const check = await db
    .prepare(
      `INSERT INTO moderation_checks
         (content_type, content_id, trigger, author_user_id, org_id, content_json, mode,
          decision, reason, checked_at)
       VALUES (?, ?, 'moderator', ?, ?, ?, 'enforce', ?, ?, datetime('now'))`,
    )
    .bind(
      type,
      id,
      author,
      loaded.orgId,
      JSON.stringify(loaded.content),
      action === 'remove' ? 'reject' : 'publish',
      action === 'remove' ? input.rule : null,
    )
    .run();

  if (action === 'remove') {
    await setState(db, type, id, 'hidden');
    if (type !== 'announcement') await settleReports(db, type, id, 'reject');
    if (before !== 'hidden') {
      await notifyAuthor(db, author, type, id, { state: 'hidden', reason: input.rule });
    }
    // Strikes only: whoever just removed it does not need an urgent email.
    await considerFlag(env, { authorUserId: author }, null);
  } else {
    if (type !== 'announcement') {
      const { table, on } = reportsOf(type);
      await db
        .prepare(
          // needs_person: a person has now looked, whichever button they chose.
          `UPDATE ${table} SET points = 0, needs_person = 0${action === 'dismiss-reports' ? `, outcome = 'kept'` : ''}
            WHERE ${on}`,
        )
        .bind(id)
        .run();
    }
    await release(db, type, id);
    if (before !== 'visible') {
      await notifyAuthor(db, author, type, id, { state: 'visible', reason: null });
    }
  }

  await answerWaitingAppeals(db, type, id, author, action === 'remove' ? 'upheld' : 'overturned');

  await record(db, moderatorId, action, type, id, input.reason, {
    kind: 'content',
    state: before === 'pending' ? 'limited' : before,
    reports,
    checkId: Number(check.meta.last_row_id),
    overturned,
  });
  return true;
}

const readSuspension = (db: D1Database, userId: number) =>
  db
    .prepare(
      `SELECT suspended_until, suspension_reason, suspension_review_note, suspension_review_at
         FROM users WHERE id = ?`,
    )
    .bind(userId)
    .first<SuspensionColumns>();

const writeSuspension = (db: D1Database, userId: number, v: SuspensionColumns) =>
  db
    .prepare(
      `UPDATE users SET suspended_until = ?, suspension_reason = ?, suspension_review_note = ?,
              suspension_review_at = ? WHERE id = ?`,
    )
    .bind(
      v.suspended_until,
      v.suspension_reason,
      v.suspension_review_note,
      v.suspension_review_at,
      userId,
    )
    .run();

const NOT_SUSPENDED: SuspensionColumns = {
  suspended_until: null,
  suspension_reason: null,
  suspension_review_note: null,
  suspension_review_at: null,
};

const tellUser = (db: D1Database, userId: number, title: string, subtitle: string) =>
  insertNotifications(db, [
    {
      userId,
      type: 'account',
      title,
      subtitle,
      avatarUrl: null,
      thumbnailUrl: null,
      eventId: null,
      orgId: null,
    },
  ]);

export type AccountAction =
  /** days null = until reviewed */
  { kind: 'suspend'; days: number | null } | { kind: 'lift' } | { kind: 'dismiss-flag' };

/** The only code in Loop that suspends anyone. False when there is no such user. */
export async function actOnAccount(
  env: Env,
  moderatorId: number,
  userId: number,
  action: AccountAction,
  reason: string,
): Promise<boolean> {
  const db = env.DB;
  const before = await readSuspension(db, userId);
  if (!before) return false;

  const reports = action.kind === 'suspend' ? await reportRows(db, 'profile', userId) : [];
  // Lifting an old suspension says nothing about a new flag.
  let flagId: number | null = null;
  if (action.kind !== 'lift') {
    const flag = await db
      .prepare(
        `UPDATE moderation_flags SET status = ?, decided_at = datetime('now')
          WHERE user_id = ? AND status = 'open' RETURNING id`,
      )
      .bind(action.kind === 'suspend' ? 'suspended' : 'dismissed', userId)
      .first<{ id: number }>();
    flagId = flag ? Number(flag.id) : null;
  }

  if (action.kind === 'suspend') {
    const until =
      action.days === null
        ? SUSPENDED_UNTIL_REVIEWED
        : new Date(Date.now() + action.days * 86_400_000)
            .toISOString()
            .slice(0, 19)
            .replace('T', ' ');
    await writeSuspension(db, userId, {
      ...NOT_SUSPENDED,
      suspended_until: until,
      suspension_reason: reason,
    });
    await tellUser(db, userId, 'Your account is suspended', suspensionText(until, reason));
    await settleReports(
      db,
      'profile',
      userId,
      'reject',
      'We reviewed it and took action on their account.',
    );
  } else if (action.kind === 'lift') {
    await writeSuspension(db, userId, NOT_SUSPENDED);
    if (before.suspended_until) {
      await tellUser(db, userId, 'Your suspension was lifted', 'You can post again.');
    }
  }
  await record(db, moderatorId, action.kind, 'account', userId, reason, {
    kind: 'account',
    before,
    flagId,
    reports,
  });
  return true;
}

/** Reverses the latest action on something. */
export async function undoAction(env: Env, actionId: number): Promise<'ok' | 'gone' | 'not_last'> {
  const db = env.DB;
  const row = await db
    .prepare(
      `SELECT content_type AS type, content_id AS id, undo_json,
              EXISTS (SELECT 1 FROM moderation_actions n
                       WHERE n.content_type = a.content_type AND n.content_id = a.content_id
                         AND n.undone_at IS NULL AND n.id > a.id) AS newer
         FROM moderation_actions a WHERE id = ? AND undone_at IS NULL`,
    )
    .bind(actionId)
    .first<{ type: ContentType | 'account'; id: number; undo_json: string; newer: number }>();
  if (!row) return 'gone';
  if (Number(row.newer) === 1) return 'not_last';
  // Claimed first, so a double tap undoes it once.
  const claim = await db
    .prepare(
      `UPDATE moderation_actions SET undone_at = datetime('now')
        WHERE id = ? AND undone_at IS NULL`,
    )
    .bind(actionId)
    .run();
  if ((claim.meta.changes ?? 0) === 0) return 'gone';

  const undo = JSON.parse(row.undo_json) as Undo;
  const id = Number(row.id);
  if (undo.kind === 'account') {
    await writeSuspension(db, id, undo.before);
    if (undo.flagId !== null) {
      // OR IGNORE: they may have been flagged again since.
      await db
        .prepare(
          `UPDATE OR IGNORE moderation_flags SET status = 'open', decided_at = NULL WHERE id = ?`,
        )
        .bind(undo.flagId)
        .run();
    }
    const restore = restoreReports(db, 'profile', undo.reports);
    if (restore.length > 0) await db.batch(restore);
    return 'ok';
  }

  const type = row.type as ContentType;
  const now = await getState(db, type, id);
  await db.prepare('DELETE FROM moderation_checks WHERE id = ?').bind(undo.checkId).run();
  const restore = [
    ...undo.overturned.map((checkId) =>
      db.prepare('UPDATE moderation_checks SET overturned_at = NULL WHERE id = ?').bind(checkId),
    ),
    ...(type === 'announcement' ? [] : restoreReports(db, type, undo.reports)),
  ];
  if (restore.length > 0) await db.batch(restore);
  await setState(db, type, id, undo.state);
  if (now !== undo.state) {
    await notifyAuthor(db, await authorOf(db, type, id), type, id, {
      state: undo.state,
      reason: null,
    });
  }
  return 'ok';
}
