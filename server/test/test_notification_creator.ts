/**
 * The shared notification creator (LOOP-306).
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createNotification,
  notificationStatement,
  type NotificationRow,
} from '../src/lib/notifications';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

/** Only the D1 surface the creator uses for single rows. */
function d1(db: any): D1Database {
  const statement = (sql: string, params: unknown[] = []): any => ({
    bind: (...next: unknown[]) => statement(sql, next),
    run: async () => db.prepare(sql).run(...params),
  });
  return { prepare: (sql: string) => statement(sql) } as unknown as D1Database;
}

const ROW: NotificationRow = {
  userId: 1,
  type: 'org_role_change',
  title: 'An org',
  subtitle: 'You are now an admin',
  avatarUrl: 'avatar.png',
  thumbnailUrl: 'thumb.png',
  eventId: null,
  orgId: null,
};

describeOrSkip('notification creator', () => {
  let raw: any;
  const rows = () =>
    raw
      .prepare(
        `SELECT user_id, type, title, subtitle, avatar_url, thumbnail_url, event_id, org_id,
                read_at
           FROM notifications`,
      )
      .all();
  const stored = {
    user_id: 1,
    type: 'org_role_change',
    title: 'An org',
    subtitle: 'You are now an admin',
    avatar_url: 'avatar.png',
    thumbnail_url: 'thumb.png',
    event_id: null,
    org_id: null,
    read_at: null,
  };

  beforeEach(() => {
    raw = new DatabaseSync!(':memory:');
    raw.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
    raw.exec(
      `INSERT INTO users (id, email, first_name, last_name)
       VALUES (1, 'me@utexas.edu', 'Me', 'One')`,
    );
  });

  it('writes every column, unread', async () => {
    await createNotification(d1(raw), ROW);

    expect(rows()).toEqual([stored]);
  });

  it('writes a guarded row only when the guard matches', async () => {
    const guarded = (id: number) =>
      notificationStatement(d1(raw), ROW, {
        sql: 'SELECT 1 FROM users WHERE id = ?',
        params: [id],
      }).run();

    await guarded(999);
    expect(rows()).toEqual([]);

    await guarded(1);
    expect(rows()).toEqual([stored]);
  });
});
