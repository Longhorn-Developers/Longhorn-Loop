/**
 * Push delivery (LOOP-342): who is sent to, chunking, dead tokens and the
 * token endpoints.
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPushReceipts, sendPendingPushes } from '../src/lib/push';
import { userRoutes } from '../src/routes/users.worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;
const JWT_SECRET = 'test-secret';

function d1(db: any): any {
  const statement = (sql: string, params: unknown[] = []): any => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => db.prepare(sql).run(...params),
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

/** Stands in for Expo: records each request and answers with `reply`. */
function expo(reply: (body: any) => unknown) {
  const requests: any[] = [];
  const fetcher = async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    requests.push(body);
    return new Response(JSON.stringify({ data: reply(body) }));
  };
  return { requests, fetcher };
}
const accepted = () =>
  expo((messages) => messages.map((m: any) => ({ status: 'ok', id: `ticket-${m.to}` })));

describeOrSkip('push delivery', () => {
  let raw: any;

  const tokens = (): string[] =>
    raw
      .prepare('SELECT token FROM push_tokens ORDER BY id')
      .all()
      .map((r: any) => r.token);
  const notify = (userId: number) =>
    raw.exec(
      `INSERT INTO notifications (user_id, type, title, subtitle, event_id)
       VALUES (${userId}, 'event_cancelled', 'Meeting', 'was cancelled', NULL)`,
    );
  const addToken = (userId: number, token: string) =>
    raw.exec(
      `INSERT INTO push_tokens (user_id, token, platform) VALUES (${userId}, '${token}', 'ios')`,
    );

  beforeEach(() => {
    raw = new DatabaseSync!(':memory:');
    raw.exec(readFileSync(join(__dirname, '../schema.sql'), 'utf8'));
    raw.exec(`
      INSERT INTO users (id, email, first_name, last_name) VALUES
        (1, 'on@utexas.edu', 'On', 'One'), (2, 'off@utexas.edu', 'Off', 'Two');
      INSERT INTO user_settings (user_id, channel_push) VALUES (2, 0);
    `);
  });

  it('sends to a registered phone, but not to a user with push off', async () => {
    addToken(1, 'a');
    addToken(2, 'b');
    notify(1);
    notify(2);
    const { requests, fetcher } = accepted();

    expect(await sendPendingPushes(d1(raw), fetcher)).toBe(1);
    expect(requests[0]).toEqual([
      {
        to: 'a',
        title: 'Meeting',
        body: 'was cancelled',
        data: { type: 'event_cancelled', notificationId: 1 },
      },
    ]);
  });

  it('sends each notification once', async () => {
    addToken(1, 'a');
    notify(1);
    const { requests, fetcher } = accepted();

    await sendPendingPushes(d1(raw), fetcher);
    await sendPendingPushes(d1(raw), fetcher);

    expect(requests).toHaveLength(1);
  });

  it('leaves old rows alone', async () => {
    addToken(1, 'a');
    notify(1);
    raw.exec("UPDATE notifications SET created_at = datetime('now', '-2 hours')");

    expect(await sendPendingPushes(d1(raw), accepted().fetcher)).toBe(0);
  });

  it('splits messages into requests of 100', async () => {
    for (let i = 0; i < 250; i++) addToken(1, `t${i}`);
    notify(1);
    const { requests, fetcher } = accepted();

    await sendPendingPushes(d1(raw), fetcher);

    expect(requests.map((r) => r.length)).toEqual([100, 100, 50]);
  });

  it('drops a token Expo rejects when sending', async () => {
    addToken(1, 'gone');
    notify(1);
    const { fetcher } = expo(() => [
      { status: 'error', details: { error: 'DeviceNotRegistered' } },
    ]);

    await sendPendingPushes(d1(raw), fetcher);

    expect(tokens()).toEqual([]);
  });

  it('drops a token the receipt reports as gone, and forgets the ticket', async () => {
    addToken(1, 'gone');
    addToken(1, 'here');
    notify(1);
    await sendPendingPushes(d1(raw), accepted().fetcher);
    raw.exec("UPDATE push_tickets SET created_at = datetime('now', '-20 minutes')");
    const { fetcher } = expo(() => ({
      'ticket-gone': { status: 'error', details: { error: 'DeviceNotRegistered' } },
      'ticket-here': { status: 'ok' },
    }));

    await checkPushReceipts(d1(raw), fetcher);

    expect(tokens()).toEqual(['here']);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM push_tickets').get().n).toBe(0);
  });

  describe('token endpoints', () => {
    const call = async (method: string, email: string, body: unknown) =>
      userRoutes.request(
        '/me/push-token',
        {
          method,
          headers: { Authorization: `Bearer ${await signJwt(email)}` },
          body: JSON.stringify(body),
        },
        { DB: d1(raw), JWT_SECRET },
      );
    const owner = () => raw.prepare('SELECT user_id FROM push_tokens').all();
    const phone = { token: 'ExponentPushToken[abc123]', platform: 'ios' };

    it('moves a phone to whoever signed in last, and only they can remove it', async () => {
      expect((await call('POST', 'on@utexas.edu', phone)).status).toBe(200);
      expect((await call('POST', 'off@utexas.edu', phone)).status).toBe(200);
      expect(owner()).toEqual([{ user_id: 2 }]);

      await call('DELETE', 'on@utexas.edu', phone);
      expect(owner()).toHaveLength(1);
      await call('DELETE', 'off@utexas.edu', phone);
      expect(owner()).toEqual([]);
    });

    it('rejects something that is not an Expo token', async () => {
      const res = await call('POST', 'on@utexas.edu', { token: 'hello', platform: 'ios' });

      expect(res.status).toBe(400);
    });
  });
});
