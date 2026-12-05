/**
 * Notifying an org's followers when it posts a new event (LOOP-344).
 *
 * One test per skip rule, because each rule is a toggle someone set on purpose
 * (or a block someone placed for their safety) and a regression in any one of
 * them is a notification that person asked not to get.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  insertNotifications,
  NOTIFICATION_ROWS_PER_STATEMENT,
  formatEventDateForNotification,
} from '../src/lib/notifications';
import {
  findNewEventRecipients,
  findOrgFollowerRecipients,
  notifyFollowersOfNewEvent,
  notifyFollowersOfNewPost,
  ORG_NEW_EVENT_NOTIFICATION,
  ORG_NEW_POST_NOTIFICATION,
  postExcerpt,
} from '../src/lib/orgFollowerNotifications';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

// D1 shim over node:sqlite (mirrors test_org_invites.ts)
class SqliteD1Statement {
  private params: unknown[] = [];
  constructor(
    private readonly db: any,
    private readonly sql: string,
  ) {}
  bind(...params: unknown[]): SqliteD1Statement {
    this.params = params;
    return this;
  }
  async first(): Promise<Record<string, unknown> | null> {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }
  async all(): Promise<{ results: Record<string, unknown>[] }> {
    return { results: this.db.prepare(this.sql).all(...this.params) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      meta: { last_row_id: Number(r.lastInsertRowid ?? 0), changes: Number(r.changes ?? 0) },
    };
  }
}
class SqliteD1 {
  public batches: number[] = [];
  constructor(private readonly db: any) {}
  prepare(sql: string) {
    return new SqliteD1Statement(this.db, sql);
  }
  async batch(statements: SqliteD1Statement[]) {
    this.batches.push(statements.length);
    const out: unknown[] = [];
    for (const s of statements) out.push(await s.run());
    return out;
  }
}

const POSTER = 1;
const FOLLOWER = 2;
const OTHER_MEMBER = 3;
const STRANGER = 4;
const ORG = 900;
const OTHER_ORG = 901;
const EVENT = 500;

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org new-event notifications', () => {
  let raw: any;
  let shim: SqliteD1;
  let db: D1Database;

  const notifications = () =>
    raw
      .prepare(
        'SELECT user_id, type, title, subtitle, event_id FROM notifications ORDER BY user_id',
      )
      .all();
  const recipients = () => findNewEventRecipients(db, ORG, POSTER);
  const follow = (userId: number, orgId = ORG) =>
    raw.exec(`INSERT INTO org_followers (org_id, user_id) VALUES (${orgId}, ${userId})`);

  beforeEach(() => {
    raw = new (DatabaseSync as any)(':memory:');
    raw.exec(readFileSync(join(__dirname, '..', 'schema.sql'), 'utf-8'));
    shim = new SqliteD1(raw);
    db = shim as unknown as D1Database;

    raw.exec(
      `INSERT INTO users (id, email, first_name, last_name) VALUES
         (${POSTER}, 'poster@utexas.edu', 'Po', 'Ster'),
         (${FOLLOWER}, 'follower@utexas.edu', 'Fol', 'Lower'),
         (${OTHER_MEMBER}, 'member@utexas.edu', 'Mem', 'Ber'),
         (${STRANGER}, 'stranger@utexas.edu', 'Str', 'Anger')`,
    );
    raw.exec(
      `INSERT INTO organizations (id, name, source, profile_picture) VALUES
         (${ORG}, 'Texas Robotics', 'manual', 'https://img/org.png'),
         (${OTHER_ORG}, 'Longhorn Chess', 'manual', NULL)`,
    );
    raw.exec(
      `INSERT INTO org_members (org_id, user_id, role) VALUES
         (${ORG}, ${POSTER}, 'editor'),
         (${ORG}, ${OTHER_MEMBER}, 'admin')`,
    );
    raw.exec(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id, host_organization_name, created_by_user_id,
                           image_url)
       VALUES (${EVENT}, 'user_created', 'user-1-x', 'Robot Demo Night',
               '2026-12-05T00:00:00.000Z', '2026-12-05T02:00:00.000Z',
               ${ORG}, 'Texas Robotics', ${POSTER}, 'https://img/event.png')`,
    );
    follow(FOLLOWER);
  });

  it('notifies a follower once, titled with the org and naming the event and date', async () => {
    const sent = await notifyFollowersOfNewEvent(db, EVENT);
    expect(sent).toBe(1);
    expect(notifications()).toEqual([
      {
        user_id: FOLLOWER,
        type: ORG_NEW_EVENT_NOTIFICATION,
        title: 'Texas Robotics',
        // 00:00 UTC on Dec 5 is 6 PM on Dec 4 in Austin -- the date has to be
        // Chicago's, or an evening event reads as the next day.
        subtitle: 'Robot Demo Night · Fri, Dec 4, 6:00 PM',
        event_id: EVENT,
      },
    ]);
  });

  it('does not notify someone who does not follow the org', async () => {
    follow(STRANGER, OTHER_ORG);
    expect(await recipients()).toEqual([FOLLOWER]);
  });

  it('does not notify the poster, even if they follow their own org', async () => {
    follow(POSTER);
    expect(await recipients()).toEqual([FOLLOWER]);
  });

  it('does not notify other members of the org, who already know', async () => {
    follow(OTHER_MEMBER);
    expect(await recipients()).toEqual([FOLLOWER]);
  });

  it('skips a follower who muted this org, and only this org (LOOP-339)', async () => {
    follow(STRANGER);
    follow(STRANGER, OTHER_ORG);
    raw.exec(
      `UPDATE org_followers SET muted_at = '2026-12-05T00:00:00.000Z'
        WHERE org_id = ${ORG} AND user_id = ${FOLLOWER}`,
    );
    raw.exec(
      `UPDATE org_followers SET muted_at = '2026-12-05T00:00:00.000Z'
        WHERE org_id = ${OTHER_ORG} AND user_id = ${STRANGER}`,
    );
    // FOLLOWER muted ORG; STRANGER muted a different org and still hears ORG.
    expect(await recipients()).toEqual([STRANGER]);
  });

  it('skips a follower who paused followed-org notifications', async () => {
    raw.exec(
      `INSERT INTO followed_org_notification_settings (user_id, paused) VALUES (${FOLLOWER}, 1)`,
    );
    expect(await recipients()).toEqual([]);
  });

  it('skips a follower with "New event posts" off', async () => {
    raw.exec(
      `INSERT INTO followed_org_notification_settings (user_id, new_event_posts)
       VALUES (${FOLLOWER}, 0)`,
    );
    expect(await recipients()).toEqual([]);
  });

  it('skips a follower with "New events" off in their own settings', async () => {
    raw.exec(`INSERT INTO user_settings (user_id, new_events) VALUES (${FOLLOWER}, 0)`);
    expect(await recipients()).toEqual([]);
  });

  it('still notifies when the follower changed an unrelated setting', async () => {
    // Settings rows are created lazily; a row existing must not read as "off".
    raw.exec(`INSERT INTO user_settings (user_id, dark_mode) VALUES (${FOLLOWER}, 1)`);
    raw.exec(
      `INSERT INTO followed_org_notification_settings (user_id, event_detail_changes)
       VALUES (${FOLLOWER}, 0)`,
    );
    expect(await recipients()).toEqual([FOLLOWER]);
  });

  it('skips a follower who blocked the poster', async () => {
    raw.exec(
      `INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (${FOLLOWER}, ${POSTER})`,
    );
    expect(await recipients()).toEqual([]);
  });

  it('skips a follower the poster blocked (blocks are mutual)', async () => {
    raw.exec(
      `INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (${POSTER}, ${FOLLOWER})`,
    );
    expect(await recipients()).toEqual([]);
  });

  it('skips a follower who blocked another member of the org', async () => {
    raw.exec(
      `INSERT INTO user_blocks (blocker_user_id, blocked_user_id)
       VALUES (${FOLLOWER}, ${OTHER_MEMBER})`,
    );
    expect(await recipients()).toEqual([]);
  });

  it('ignores blocks that do not involve the org', async () => {
    raw.exec(
      `INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (${FOLLOWER}, ${STRANGER})`,
    );
    expect(await recipients()).toEqual([FOLLOWER]);
  });

  it('sends nothing for an event with no host org', async () => {
    raw.exec(`UPDATE events SET host_organization_id = NULL WHERE id = ${EVENT}`);
    expect(await notifyFollowersOfNewEvent(db, EVENT)).toBe(0);
    expect(notifications()).toEqual([]);
  });

  it('still notifies followers of an org event with no creator', async () => {
    // A NULL creator bound into `user_id <> ?` would make the comparison
    // UNKNOWN for every row and quietly notify nobody.
    raw.exec(`UPDATE events SET created_by_user_id = NULL WHERE id = ${EVENT}`);
    expect(await notifyFollowersOfNewEvent(db, EVENT)).toBe(1);
  });

  it('writes a large fan-out in one batch of chunked statements', async () => {
    const followers = 30;
    for (let i = 0; i < followers; i++) {
      const id = 100 + i;
      raw.exec(
        `INSERT INTO users (id, email, first_name, last_name) VALUES (${id}, 'f${id}@utexas.edu', 'F', 'L')`,
      );
      follow(id);
    }
    const sent = await notifyFollowersOfNewEvent(db, EVENT);
    expect(sent).toBe(followers + 1);
    expect(notifications()).toHaveLength(followers + 1);
    expect(shim.batches).toEqual([Math.ceil((followers + 1) / NOTIFICATION_ROWS_PER_STATEMENT)]);
  });

  describe('Updates posts (LOOP-338)', () => {
    const postRecipients = () => findOrgFollowerRecipients(db, ORG, POSTER, 'post');

    it('ignores the two event-only toggles', async () => {
      // "New event posts" and "New events" are about events; turning them off
      // is not unsubscribing from everything the org says.
      raw.exec(
        `INSERT INTO followed_org_notification_settings (user_id, new_event_posts)
         VALUES (${FOLLOWER}, 0)`,
      );
      raw.exec(`INSERT INTO user_settings (user_id, new_events) VALUES (${FOLLOWER}, 0)`);
      expect(await postRecipients()).toEqual([FOLLOWER]);
      expect(await recipients()).toEqual([]);
    });

    it('still honours pause, the poster, members and blocks', async () => {
      follow(POSTER);
      follow(OTHER_MEMBER);
      follow(STRANGER);
      raw.exec(
        `INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (${STRANGER}, ${POSTER})`,
      );
      raw.exec(
        `INSERT INTO followed_org_notification_settings (user_id, paused) VALUES (${FOLLOWER}, 1)`,
      );
      expect(await postRecipients()).toEqual([]);
    });

    it('writes one row per follower, titled with the org, with no event', async () => {
      const sent = await notifyFollowersOfNewPost(
        db,
        { org_id: ORG, body: 'Spring cohort\n\napplications close Sep 15' },
        POSTER,
      );
      expect(sent).toBe(1);
      expect(notifications()).toEqual([
        {
          user_id: FOLLOWER,
          type: ORG_NEW_POST_NOTIFICATION,
          title: 'Texas Robotics',
          subtitle: 'Spring cohort applications close Sep 15',
          event_id: null,
        },
      ]);
    });

    it('skips a follower who muted the org (LOOP-339)', async () => {
      raw.exec(
        `UPDATE org_followers SET muted_at = '2026-12-05T00:00:00.000Z'
          WHERE org_id = ${ORG} AND user_id = ${FOLLOWER}`,
      );
      expect(await postRecipients()).toEqual([]);
    });

    it('sends nothing for an org that does not exist', async () => {
      expect(await notifyFollowersOfNewPost(db, { org_id: 123456, body: 'hi' }, POSTER)).toBe(0);
    });
  });

  it('insertNotifications does nothing for no rows', async () => {
    expect(await insertNotifications(db, [])).toBe(0);
    expect(shim.batches).toEqual([]);
  });
});

describe('formatEventDateForNotification', () => {
  it('formats in Austin time across DST', () => {
    expect(formatEventDateForNotification('2026-07-04T23:30:00.000Z')).toBe('Sat, Jul 4, 6:30 PM');
    expect(formatEventDateForNotification('2026-12-05T00:00:00.000Z')).toBe('Fri, Dec 4, 6:00 PM');
  });

  it('returns null for missing or unparseable input', () => {
    expect(formatEventDateForNotification(null)).toBeNull();
    expect(formatEventDateForNotification('not a date')).toBeNull();
  });
});

describe('postExcerpt', () => {
  it('keeps a short post whole, on one line', () => {
    expect(postExcerpt('Line one\n\nline   two')).toBe('Line one line two');
  });

  it('cuts a long post at a word boundary with an ellipsis', () => {
    const out = postExcerpt('word '.repeat(60), 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out.endsWith('word…')).toBe(true);
  });

  it('cuts one very long word mid-word rather than dropping it', () => {
    const out = postExcerpt(`see ${'x'.repeat(200)}`, 40);
    expect(out).toHaveLength(40);
    expect(out.startsWith('see xxx')).toBe(true);
  });
});
