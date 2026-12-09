/**
 * Shared harness for the LOOP-359 route suites (drafts, attendance, org
 * memberships, transfer): the REAL Worker app against a REAL SQLite database
 * built from server/schema.sql, through a thin D1 shim.
 *
 * Not a test file itself (vitest only collects test_*.ts). The older suites
 * each carry their own copy of the shim; this one exists because the console
 * redesign's tests cross route files -- a draft created through /events must
 * be invisible through /orgs, /users and /saved -- so they drive the whole app
 * through worker.fetch rather than one Hono sub-router.
 *
 * batch() runs inside a transaction and rolls back on error, like D1's. The
 * transfer test depends on that: "atomic" is only checkable if a failing
 * statement can undo the ones before it.
 *
 * node:sqlite needs Node 22+. CI runs Node 20, where `DatabaseSync` is null and
 * the suites using this skip themselves.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import worker from '../../src/worker';
import type { Env } from '../../src/worker';

export let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

export const JWT_SECRET = 'test-secret';

class SqliteD1Statement {
  private params: unknown[] = [];
  constructor(
    private readonly db: any,
    readonly sql: string,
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
  async batch(statements: SqliteD1Statement[]): Promise<unknown[]> {
    this.db.exec('BEGIN');
    try {
      const out: unknown[] = [];
      for (const s of statements) out.push(await s.run());
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}

export async function signJwt(email: string): Promise<string> {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=/g, '');
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ email, iat: now, exp: now + 300 })}`;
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

export interface Harness {
  db: any;
  env: Env;
  /** Call the Worker as the user with this email (null = signed out). */
  call(email: string | null, method: string, path: string, body?: unknown): Promise<Response>;
  /** call() then parse JSON, returning status alongside. */
  json(
    email: string | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }>;
}

export function createHarness(): Harness {
  const db = new DatabaseSync!(':memory:');
  db.exec(readFileSync(join(__dirname, '..', '..', 'schema.sql'), 'utf-8'));
  const env = {
    DB: new SqliteD1(db) as unknown as D1Database,
    JWT_SECRET,
    EMAIL_PROVIDER: 'dev',
  } as unknown as Env;

  const call = async (email: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (email) headers.Authorization = `Bearer ${await signJwt(email)}`;
    return worker.fetch(
      new Request(`http://longhorn-loop.test${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );
  };

  return {
    db,
    env,
    call,
    async json(email, method, path, body) {
      const res = await call(email, method, path, body);
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
  };
}

/** Insert users as (id, email) with placeholder names. */
export function seedUsers(db: any, users: Record<string, { id: number; email: string }>): void {
  for (const [name, u] of Object.entries(users)) {
    db.prepare('INSERT INTO users (id, email, first_name, last_name) VALUES (?, ?, ?, ?)').run(
      u.id,
      u.email,
      name[0].toUpperCase() + name.slice(1),
      'Test',
    );
  }
}

/** ISO timestamp `hours` from now, in the stored format (lib/eventDatetime.ts). */
export function hoursFromNow(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}
