/**
 * Org Updates posts (LOOP-338), through orgRoutes against a real SQLite
 * database built from server/schema.sql.
 *
 * Pins: anyone reads; admins AND editors write; strangers can't; an officer of
 * one org can't touch another org's post by id; one pin per org, shown first
 * and only on the first page; "Updates N" counts everything.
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
const OTHER_ORG = 901;
const USERS = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  stranger: { id: 3, email: 'stranger@utexas.edu' },
  otherAdmin: { id: 4, email: 'other@utexas.edu' },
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
  // Creating a post fans out follower notifications through db.batch.
  async batch(statements: SqliteD1Statement[]) {
    const out: unknown[] = [];
    for (const s of statements) out.push(await s.run());
    return out;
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

describeOrSkip('org posts (LOOP-338)', () => {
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
  const post = async (who: keyof typeof USERS, body: unknown) =>
    call(who, 'POST', `/${ORG}/posts`, body);
  const feed = async (query = '') =>
    (await call(null, 'GET', `/${ORG}/posts${query}`)).json() as Promise<any>;

  beforeEach(() => {
    db = new DatabaseSync!(':memory:');
    db.exec(readFileSync(join(__dirname, '..', '..', 'schema.sql'), 'utf-8'));
    for (const u of Object.values(USERS)) {
      db.prepare(
        `INSERT INTO users (id, email, first_name, last_name) VALUES (?, ?, 'T', 'U')`,
      ).run(u.id, u.email);
    }
    db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)').run(
      ORG,
      'Robotics Club',
      OTHER_ORG,
      'Chess Club',
    );
    db.prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`).run(
      ORG,
      USERS.admin.id,
    );
    db.prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'editor')`).run(
      ORG,
      USERS.editor.id,
    );
    db.prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`).run(
      OTHER_ORG,
      USERS.otherAdmin.id,
    );
    env = { DB: new SqliteD1(db) as unknown as D1Database, JWT_SECRET } as Env;
  });

  it('lets admins and editors post, and anyone read, newest first', async () => {
    expect((await post('admin', { body: 'Spring cohort applications close Sep 15' })).status).toBe(
      201,
    );
    expect((await post('editor', { body: 'Demo night recap' })).status).toBe(201);

    const res = await call(null, 'GET', `/${ORG}/posts`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.total).toBe(2);
    expect(data.posts.map((p: any) => p.body)).toEqual([
      'Demo night recap',
      'Spring cohort applications close Sep 15',
    ]);
    expect(data.posts[0]).toMatchObject({ org_id: ORG, pinned: false });
    // ISO with a T and a Z, which every JS engine parses.
    expect(data.posts[0].created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // The author is the org, not the officer: no user id goes out.
    expect(data.posts[0]).not.toHaveProperty('author_user_id');
  });

  it('refuses strangers and the signed-out', async () => {
    expect((await post('stranger', { body: 'hi' })).status).toBe(403);
    expect((await call(null, 'POST', `/${ORG}/posts`, { body: 'hi' })).status).toBe(401);
    expect((await feed()).total).toBe(0);
  });

  it('validates the body', async () => {
    const empty = await post('admin', { body: '   \n ' });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as any).errors.body).toBeTruthy();
    expect((await post('admin', { body: 'x'.repeat(1001) })).status).toBe(400);
    expect((await post('admin', {})).status).toBe(400);
  });

  it('keeps one pin per org, shown first and only on the first page', async () => {
    const a = ((await (await post('admin', { body: 'A', pinned: true })).json()) as any).post;
    await post('admin', { body: 'B' });
    await post('admin', { body: 'C' });
    let data = await feed();
    expect(data.posts.map((p: any) => [p.body, p.pinned])).toEqual([
      ['A', true],
      ['C', false],
      ['B', false],
    ]);

    // Pinning C unpins A.
    const c = data.posts[1];
    expect((await call('editor', 'PATCH', `/${ORG}/posts/${c.id}`, { pinned: true })).status).toBe(
      200,
    );
    data = await feed();
    expect(data.posts.filter((p: any) => p.pinned).map((p: any) => p.body)).toEqual(['C']);

    // Paging: limit 1 gives the pin plus one; the next page never repeats the pin.
    const first = await feed('?limit=1');
    expect(first.posts.map((p: any) => p.body)).toEqual(['C', 'B']);
    const second = await feed(`?limit=1&before=${first.nextCursor}`);
    expect(second.posts.map((p: any) => p.body)).toEqual(['A']);
    expect(second.nextCursor).toBeNull();
    expect(a.id).toBeLessThan(c.id);
  });

  it('edits and deletes, scoped to the org', async () => {
    const id = ((await (await post('admin', { body: 'Typo hree' })).json()) as any).post.id;

    const other = await call('otherAdmin', 'PATCH', `/${OTHER_ORG}/posts/${id}`, {
      body: 'hacked',
    });
    expect(other.status).toBe(404);
    expect((await call('otherAdmin', 'DELETE', `/${OTHER_ORG}/posts/${id}`)).status).toBe(404);

    const edited = await call('editor', 'PATCH', `/${ORG}/posts/${id}`, { body: 'Typo here' });
    expect(((await edited.json()) as any).post.body).toBe('Typo here');
    expect((await call('admin', 'PATCH', `/${ORG}/posts/${id}`, {})).status).toBe(400);

    expect((await call('editor', 'DELETE', `/${ORG}/posts/${id}`)).status).toBe(200);
    expect((await feed()).total).toBe(0);
  });

  it('notifies followers of a new post, once, and not on pin or edit', async () => {
    db.prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?), (?, ?)').run(
      ORG,
      USERS.stranger.id,
      ORG,
      USERS.editor.id,
    );
    const notifications = () =>
      db
        .prepare('SELECT user_id, type, title, subtitle, event_id FROM notifications')
        .all() as any[];

    const res = await post('admin', { body: 'Applications\n\nclose Sep 15' });
    expect(res.status).toBe(201);
    // The follower hears; the editor follows too but is on the team, so doesn't.
    expect(notifications()).toEqual([
      {
        user_id: USERS.stranger.id,
        type: 'org_new_post',
        title: 'Robotics Club',
        subtitle: 'Applications close Sep 15',
        event_id: null,
      },
    ]);

    const id = ((await res.json()) as any).post.id;
    await call('admin', 'PATCH', `/${ORG}/posts/${id}`, { pinned: true });
    await call('admin', 'PATCH', `/${ORG}/posts/${id}`, { body: 'Edited' });
    expect(notifications()).toHaveLength(1);
  });

  it('404s an unknown org on read', async () => {
    expect((await call(null, 'GET', '/123456/posts')).status).toBe(404);
  });
});
