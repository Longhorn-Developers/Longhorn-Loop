// Poll posts (LOOP-385): options, votes and the results inlined on a post.
// Tables in migration 0041; the rules (2-6 options, 80 chars, who sees the
// counts) in shared/orgPosts.ts. Who may vote is the posts read rule
// (orgPosts.visiblePost), applied by the vote route.
//
// RESULTS ARE INLINE. Every response that carries a poll post carries its
// `poll` -- the feed, the scheduled list, create, edit and the vote itself --
// so the client never needs a second request to draw a card, and the
// visibility rule is applied in exactly one place (attachPolls) rather than
// per route.

import type { OrgPost, OrgPostPoll } from '../../../shared/orgPosts';
import type { PostViewer } from './orgPosts';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

/** D1 allows 100 bound params a statement; a page is at most 51 posts. */
const CHUNK = 90;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** Whether a poll that closes at `closesAt` is closed at `now`. ISO strings compare as times. */
export function pollClosed(closesAt: string | null, now: Date = new Date()): boolean {
  return closesAt !== null && closesAt <= now.toISOString();
}

/** The `poll` stub toPost puts on a poll row; attachPolls fills in the options. */
export function pollStub(multi: boolean, closesAt: string | null): OrgPostPoll {
  return {
    options: [],
    total_votes: null,
    my_vote: null,
    multi,
    closes_at: closesAt,
    closed: pollClosed(closesAt),
    results_visible: false,
  };
}

/** Statements inserting a poll's options, in the order given. */
export function insertPollOptions(
  db: D1Database,
  postId: number,
  labels: string[],
): D1PreparedStatement[] {
  return labels.map((label, i) =>
    db
      .prepare('INSERT INTO org_post_poll_options (post_id, label, sort) VALUES (?, ?, ?)')
      .bind(postId, label, i),
  );
}

/**
 * Statements removing a post's votes and options. Votes first: they point at
 * the options. Explicit rather than trusting ON DELETE CASCADE, which D1 does
 * not promise to enforce (PRAGMA foreign_keys may be off).
 */
export function deletePollRows(db: D1Database, postId: number): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM org_post_poll_votes WHERE post_id = ?').bind(postId),
    db.prepare('DELETE FROM org_post_poll_options WHERE post_id = ?').bind(postId),
  ];
}

/**
 * Fill in `poll` on each poll post for `viewer`. Counts are shown to the
 * team, to anyone who has voted, and to everyone once the poll has closed;
 * otherwise votes/share/total_votes are null (shared/orgPosts.ts says why).
 */
export async function attachPolls(
  db: D1Database,
  posts: OrgPost[],
  viewer: PostViewer,
): Promise<OrgPost[]> {
  const polls = posts.filter((p) => p.poll);
  if (polls.length === 0) return posts;

  const options = new Map<number, { id: number; label: string; votes: number }[]>();
  const voters = new Map<number, number>();
  const mine = new Map<number, number[]>();
  for (const ids of chunks(polls.map((p) => p.id))) {
    const marks = ids.map(() => '?').join(', ');
    const [opts, totals, own] = await Promise.all([
      db
        .prepare(
          `SELECT o.id, o.post_id, o.label, COUNT(v.user_id) AS votes
             FROM org_post_poll_options o
             LEFT JOIN org_post_poll_votes v ON v.option_id = o.id
            WHERE o.post_id IN (${marks})
            GROUP BY o.id
            ORDER BY o.post_id, o.sort, o.id`,
        )
        .bind(...ids)
        .all<{ id: number; post_id: number; label: string; votes: number }>(),
      db
        .prepare(
          `SELECT post_id, COUNT(DISTINCT user_id) AS voters FROM org_post_poll_votes
            WHERE post_id IN (${marks}) GROUP BY post_id`,
        )
        .bind(...ids)
        .all<{ post_id: number; voters: number }>(),
      viewer.userId === null
        ? Promise.resolve({ results: [] as { post_id: number; option_id: number }[] })
        : db
            .prepare(
              `SELECT post_id, option_id FROM org_post_poll_votes
                WHERE user_id = ? AND post_id IN (${marks})`,
            )
            .bind(viewer.userId, ...ids)
            .all<{ post_id: number; option_id: number }>(),
    ]);
    for (const o of opts.results ?? []) {
      const list = options.get(Number(o.post_id)) ?? [];
      list.push({ id: Number(o.id), label: String(o.label), votes: Number(o.votes) });
      options.set(Number(o.post_id), list);
    }
    for (const t of totals.results ?? []) voters.set(Number(t.post_id), Number(t.voters));
    for (const v of own.results ?? []) {
      const list = mine.get(Number(v.post_id)) ?? [];
      list.push(Number(v.option_id));
      mine.set(Number(v.post_id), list);
    }
  }

  return posts.map((post) => {
    if (!post.poll) return post;
    const total = voters.get(post.id) ?? 0;
    const myVote = mine.get(post.id) ?? null;
    const visible = viewer.team || myVote !== null || post.poll.closed;
    return {
      ...post,
      poll: {
        ...post.poll,
        options: (options.get(post.id) ?? []).map((o) => ({
          id: o.id,
          label: o.label,
          votes: visible ? o.votes : null,
          share: visible ? (total > 0 ? Math.round((o.votes / total) * 100) : 0) : null,
        })),
        total_votes: visible ? total : null,
        my_vote: myVote,
        results_visible: visible,
      },
    };
  });
}

export type VoteOutcome =
  { ok: true } | { ok: false; status: 400 | 409; error: string; message?: string };

/**
 * Replace `userId`'s vote on a poll with `optionIds` ([] withdraws it). The
 * caller has already checked the voter may see the post. One batch, so a
 * half-replaced vote is never visible: delete the old rows, insert the new.
 *
 * The closed check runs in SQL against the database clock, the same clock
 * publish_at and the cron use, rather than the Worker's.
 */
export async function castVote(
  db: D1Database,
  postId: number,
  userId: number,
  optionIds: number[],
): Promise<VoteOutcome> {
  const poll = await db
    .prepare(
      `SELECT poll_multi, poll_closes_at,
              CASE WHEN poll_closes_at IS NOT NULL AND poll_closes_at <= ${NOW}
                   THEN 1 ELSE 0 END AS closed
         FROM org_posts WHERE id = ? AND type = 'poll'`,
    )
    .bind(postId)
    .first<{ poll_multi: number; poll_closes_at: string | null; closed: number }>();
  if (!poll) return { ok: false, status: 400, error: 'NOT_A_POLL' };
  if (Number(poll.closed) === 1) return { ok: false, status: 409, error: 'POLL_CLOSED' };

  if (new Set(optionIds).size !== optionIds.length) {
    return { ok: false, status: 400, error: 'INVALID_VOTE', message: 'Pick each option once' };
  }
  // One row per voter on a single-choice poll: the table's PK can't say so
  // (migration 0041), so this is where it is enforced.
  if (Number(poll.poll_multi) !== 1 && optionIds.length > 1) {
    return { ok: false, status: 400, error: 'INVALID_VOTE', message: 'Pick one option' };
  }
  if (optionIds.length > 0) {
    const { results } = await db
      .prepare('SELECT id FROM org_post_poll_options WHERE post_id = ?')
      .bind(postId)
      .all<{ id: number }>();
    const valid = new Set((results ?? []).map((r) => Number(r.id)));
    if (!optionIds.every((id) => valid.has(id))) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_VOTE',
        message: 'Not an option on this poll',
      };
    }
  }

  await db.batch([
    db
      .prepare('DELETE FROM org_post_poll_votes WHERE post_id = ? AND user_id = ?')
      .bind(postId, userId),
    ...optionIds.map((optionId) =>
      db
        .prepare('INSERT INTO org_post_poll_votes (post_id, option_id, user_id) VALUES (?, ?, ?)')
        .bind(postId, optionId, userId),
    ),
  ]);
  return { ok: true };
}
