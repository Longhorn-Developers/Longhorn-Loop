/**
 * Which account a UT sign-in lands on (LOOP-408), run against a real SQLite
 * database built from server/schema.sql.
 *
 * The failure modes here are silent and serious: a student whose UT email
 * changed gets a fresh empty account (and loses their saves, follows, orgs),
 * or worse, one student is signed in to another's account. Each case below is
 * one rule in lib/utAccount.ts.
 *
 * Skips below Node 22 (node:sqlite). CI runs Node 20 and does not run this
 * suite; this is a local guard.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeEppn, resolveUtAccount } from '../src/lib/utAccount';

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
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { meta: { changes: Number(r.changes ?? 0) } };
  }
}
class SqliteD1 {
  constructor(private readonly db: any) {}
  prepare(sql: string) {
    return new SqliteD1Statement(this.db, sql);
  }
}

const EPPN = 'abc123@utexas.edu';
const OLD = 'stu@utexas.edu';
const NEW = 'stu.dent@utexas.edu';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describe('normalizeEppn', () => {
  it('lowercases and trims, and treats blank as missing', () => {
    expect(normalizeEppn(' ABC123@UTexas.edu ')).toBe(EPPN);
    expect(normalizeEppn('')).toBeNull();
    expect(normalizeEppn(null)).toBeNull();
    expect(normalizeEppn(undefined)).toBeNull();
  });
});

describeOrSkip('resolveUtAccount (LOOP-408)', () => {
  let raw: any;
  let db: D1Database;

  const user = (id: number) => raw.prepare('SELECT email, ut_eppn FROM users WHERE id = ?').get(id);
  const addUser = (id: number, email: string, eppn: string | null = null) =>
    raw
      .prepare(
        'INSERT INTO users (id, email, first_name, last_name, ut_eppn) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, email, 'Stu', 'Dent', eppn);

  beforeEach(() => {
    raw = new (DatabaseSync as any)(':memory:');
    raw.exec(readFileSync(join(__dirname, '..', 'schema.sql'), 'utf-8'));
    db = new SqliteD1(raw) as unknown as D1Database;
  });

  it('new student: no row is created, onboarding does that', async () => {
    expect(await resolveUtAccount(db, EPPN, OLD)).toEqual({ ok: true, email: OLD, linked: 'new' });
    expect(raw.prepare('SELECT COUNT(*) AS n FROM users').get().n).toBe(0);
  });

  it('existing emailed-code account is linked by email and gets the EPPN', async () => {
    addUser(1, OLD);
    expect(await resolveUtAccount(db, 'ABC123@utexas.edu', OLD)).toEqual({
      ok: true,
      email: OLD,
      linked: 'email',
    });
    expect(user(1)).toEqual({ email: OLD, ut_eppn: EPPN });
  });

  it('linked account is found by EPPN on later sign-ins', async () => {
    addUser(1, OLD, EPPN);
    expect(await resolveUtAccount(db, EPPN, OLD)).toEqual({ ok: true, email: OLD, linked: 'eppn' });
  });

  it('email change: same account, row moves to the new email', async () => {
    addUser(1, OLD, EPPN);
    expect(await resolveUtAccount(db, EPPN, NEW)).toEqual({ ok: true, email: NEW, linked: 'eppn' });
    expect(user(1)).toEqual({ email: NEW, ut_eppn: EPPN });
  });

  it('email change that collides with another row keeps the EPPN account on its old email', async () => {
    addUser(1, OLD, EPPN);
    addUser(2, NEW);
    expect(await resolveUtAccount(db, EPPN, NEW)).toEqual({ ok: true, email: OLD, linked: 'eppn' });
    expect(user(1)).toEqual({ email: OLD, ut_eppn: EPPN });
    expect(user(2)).toEqual({ email: NEW, ut_eppn: null });
  });

  it('refuses an email whose account belongs to a different EPPN', async () => {
    addUser(1, OLD, 'zzz999@utexas.edu');
    expect(await resolveUtAccount(db, EPPN, OLD)).toEqual({ ok: false, error: 'ACCOUNT_CONFLICT' });
    expect(user(1)).toEqual({ email: OLD, ut_eppn: 'zzz999@utexas.edu' });
  });

  it('no EPPN in the assertion falls back to email only and writes nothing', async () => {
    addUser(1, OLD);
    expect(await resolveUtAccount(db, null, OLD)).toEqual({ ok: true, email: OLD, linked: 'none' });
    expect(user(1)).toEqual({ email: OLD, ut_eppn: null });
  });

  it('the unique index stops two accounts sharing an EPPN', () => {
    addUser(1, OLD, EPPN);
    expect(() => addUser(2, NEW, EPPN)).toThrow();
  });
});
