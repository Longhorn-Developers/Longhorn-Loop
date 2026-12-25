/**
 * Mark-as-read (LOOP-306).
 *
 * Calls the real Hono app over a node:sqlite D1 shim with a signed JWT, so the
 * ownership checks are tested as wired rather than as mirrored SQL.
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { notificationRoutes } from '../src/routes/notifications.worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const JWT_SECRET = 'test-secret';
const ME = 'me@utexas.edu';
const OLD_READ_AT = '2026-01-01 00:00:00';

/** Only the D1 surface these routes use. */
function d1(db: any) {
  const statement = (sql: string, params: unknown[] = []): any => ({
    bind: (...next: unknown[]) => statement(sql, next),
    run: async () => db.prepare(sql).run(...params),
    first: async () => db.prepare(sql).get(...params) ?? null,
  });
  return { prepare: (sql: string) => statement(sql) };
}

/** HS256, matching getAuthUser() in src/lib/utils.ts (standard base64, not url). */
async function signJwt(email: string): Promise<string> {
  const b64 = (obj: unknown) => btoa(JSON.stringify(obj)).replace(/=+$/, '');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(`${head}.${body}`));
  return `${head}.${body}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
}

describeOrSkip('marking notifications read', () => {
  let raw: any;

  const patch = async (path: string, token?: string) =>
    notificationRoutes.request(
      path,
      { method: 'PATCH', headers: token ? { Authorization: `Bearer ${token}` } : {} },
      { DB: d1(raw), JWT_SECRET },
    );

  /** read_at by notification id: 1 and 2 are mine (2 already read), 3 is not. */
  const readAt = (id: number): string | null =>
    raw.prepare('SELECT read_at FROM notifications WHERE id = ?').get(id).read_at;

  beforeEach(() => {
    raw = new DatabaseSync!(':memory:');
    raw.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
    raw.exec(`
      INSERT INTO users (id, email, first_name, last_name) VALUES
        (1, '${ME}', 'Me', 'One'), (2, 'other@utexas.edu', 'Other', 'Two');
      INSERT INTO notifications (id, user_id, title, read_at) VALUES
        (1, 1, 'mine, unread', NULL),
        (2, 1, 'mine, read', '${OLD_READ_AT}'),
        (3, 2, 'theirs, unread', NULL);
    `);
  });

  it("marks all of my unread rows and nobody else's", async () => {
    const res = await patch('/read', await signJwt(ME));

    expect(res.status).toBe(200);
    expect(readAt(1)).not.toBeNull();
    expect(readAt(2)).toBe(OLD_READ_AT);
    expect(readAt(3)).toBeNull();
  });

  it('marks one of my rows', async () => {
    const res = await patch('/1/read', await signJwt(ME));

    expect(res.status).toBe(200);
    expect(readAt(1)).not.toBeNull();
  });

  it('keeps the first read time', async () => {
    await patch('/2/read', await signJwt(ME));

    expect(readAt(2)).toBe(OLD_READ_AT);
  });

  it("does not mark someone else's row", async () => {
    await patch('/3/read', await signJwt(ME));

    expect(readAt(3)).toBeNull();
  });

  it('rejects a bad id and a signed-out caller', async () => {
    expect((await patch('/abc/read', await signJwt(ME))).status).toBe(400);
    expect((await patch('/read')).status).toBe(401);
    expect((await patch('/1/read')).status).toBe(401);
    expect(readAt(1)).toBeNull();
  });
});
