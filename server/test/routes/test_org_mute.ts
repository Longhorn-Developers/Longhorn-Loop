/**
 * "Mute updates" on an org (LOOP-339), through orgRoutes against a real SQLite
 * database built from server/schema.sql.
 *
 * Pins: only a follower can mute; muting keeps the follow; the profile reports
 * it; unfollowing clears it, so following again starts unmuted; a mute is
 * idempotent and keeps its original time.
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { orgRoutes } from '../../src/routes/orgs.worker';
import type { Env } from '../../src/worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const JWT_SECRET = 'test-secret';
const ORG = 900;
const USERS = {
  follower: { id: 1, email: 'follower@utexas.edu' },
  stranger: { id: 2, email: 'stranger@utexas.edu' },
};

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
  async run(): Promise<{ meta: { last_row_id: number; changes: number } }> {
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      meta: { last_row_id: Number(r.lastInsertRowid ?? 0), changes: Number(r.changes ?? 0) },
    };
  }
}

class SqliteD1 {
  constructor(private readonly db: any) {}
  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this.db, sql);
  }
}

async function signJwt(email: string): Promise<string> {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=/g, '');
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ email, iat: now, exp: now + 60 })}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g, '')}`;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org mute (LOOP-339)', () => {
  let db: any;
  let env: Env;

  async function call(
    who: keyof typeof USERS | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (who) headers.Authorization = `Bearer ${await signJwt(USERS[who].email)}`;
    return orgRoutes.request(
      `http://longhorn-loop.test${path}`,
      { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
      env,
    );
  }
  const mute = (who: keyof typeof USERS, muted: unknown) =>
    call(who, 'PUT', `/${ORG}/mute`, { muted });
  const profile = async (who: keyof typeof USERS) =>
    (await call(who, 'GET', `/${ORG}/profile`)).json() as Promise<any>;
  const mutedAt = () =>
    db
      .prepare('SELECT muted_at FROM org_followers WHERE org_id = ? AND user_id = ?')
      .get(ORG, USERS.follower.id)?.muted_at;

  beforeEach(() => {
    db = new DatabaseSync!(':memory:');
    db.exec(readFileSync(join(__dirname, '..', '..', 'schema.sql'), 'utf-8'));
    for (const u of Object.values(USERS)) {
      db.prepare(
        `INSERT INTO users (id, email, first_name, last_name) VALUES (?, ?, 'T', 'U')`,
      ).run(u.id, u.email);
    }
    db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics Club');
    env = { DB: new SqliteD1(db) as unknown as D1Database, JWT_SECRET } as Env;
  });

  it('mutes and unmutes a followed org without unfollowing it', async () => {
    expect((await call('follower', 'POST', `/${ORG}/follow`)).status).toBe(200);
    expect(await profile('follower')).toMatchObject({ is_following: true, is_muted: false });

    const res = await mute('follower', true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ muted: true });
    expect(await profile('follower')).toMatchObject({ is_following: true, is_muted: true });

    expect((await mute('follower', false)).status).toBe(200);
    expect(await profile('follower')).toMatchObject({ is_following: true, is_muted: false });
  });

  it('keeps the original time when muting twice', async () => {
    await call('follower', 'POST', `/${ORG}/follow`);
    await mute('follower', true);
    db.prepare('UPDATE org_followers SET muted_at = ? WHERE org_id = ?').run(
      '2026-01-01T00:00:00.000Z',
      ORG,
    );
    await mute('follower', true);
    expect(mutedAt()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('refuses a non-follower with 409 and creates no row', async () => {
    const res = await mute('stranger', true);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe('NOT_FOLLOWING');
    expect(db.prepare('SELECT COUNT(*) AS c FROM org_followers').get().c).toBe(0);
    expect(await profile('stranger')).toMatchObject({ is_following: false, is_muted: false });
  });

  it('clears the mute on unfollow, so following again starts unmuted', async () => {
    await call('follower', 'POST', `/${ORG}/follow`);
    await mute('follower', true);
    await call('follower', 'DELETE', `/${ORG}/follow`);
    await call('follower', 'POST', `/${ORG}/follow`);
    expect(await profile('follower')).toMatchObject({ is_following: true, is_muted: false });
  });

  it('validates the body and requires sign-in', async () => {
    await call('follower', 'POST', `/${ORG}/follow`);
    expect((await mute('follower', 'yes')).status).toBe(400);
    expect((await call('follower', 'PUT', `/${ORG}/mute`)).status).toBe(400);
    expect((await call(null, 'PUT', `/${ORG}/mute`, { muted: true })).status).toBe(401);
  });
});
