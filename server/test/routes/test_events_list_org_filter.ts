/**
 * GET /events?orgId= validation (LOOP-310).
 *
 * parseInt('abc') is NaN, and the route used to bind it straight into
 * `host_organization_id = ?`, so a bad id came back as an empty list -- the
 * same answer as an org with no events. Now it's a 400, and a good id reaches
 * the query as a number.
 */

import { describe, expect, it } from 'vitest';
import worker, { type Env } from '../../src/worker';

// Records every statement; answers every read with no rows.
function recordingDb() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => {
      const stmt = {
        params: [] as unknown[],
        bind(...params: unknown[]) {
          stmt.params = params;
          return stmt;
        },
        all: async () => {
          calls.push({ sql, params: stmt.params });
          return { results: [] };
        },
        first: async () => null,
      };
      return stmt;
    },
  } as unknown as D1Database;
  return { db, calls };
}

const get = (query: string, db: D1Database) =>
  worker.fetch(new Request(`https://loop.test/events${query}`), {
    DB: db,
    JWT_SECRET: 'test',
  } as unknown as Env);

describe('GET /events?orgId=', () => {
  it.each(['abc', '12abc', '-3', '0', '1.5'])('rejects %s with a 400', async (bad) => {
    const { db, calls } = recordingDb();
    const res = await get(`?orgId=${bad}`, db);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'INVALID_ORG_ID' });
    expect(calls).toEqual([]);
  });

  it('binds a valid id as a number', async () => {
    const { db, calls } = recordingDb();
    const res = await get('?orgId=42', db);
    expect(res.status).toBe(200);
    const list = calls.find((c) => c.sql.includes('host_organization_id = ?'));
    expect(list?.params).toContain(42);
  });

  it('leaves the filter off when orgId is absent', async () => {
    const { db, calls } = recordingDb();
    expect((await get('', db)).status).toBe(200);
    expect(calls.some((c) => c.sql.includes('host_organization_id = ?'))).toBe(false);
  });
});
