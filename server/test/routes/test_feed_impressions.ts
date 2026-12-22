/**
 * Feed impression logging (LOOP-350).
 *
 * Runs the REAL feed handlers against a REAL SQLite database built from
 * server/schema.sql, through the same thin D1 shim test_public_profiles.ts
 * uses. The contract is "what rows end up in feed_impressions", so a fake that
 * only records the SQL it was handed can't answer it.
 *
 * What matters here:
 *   - every event a response returns gets exactly one row, with the position
 *     it was shown at, so CTR and position bias can be read later;
 *   - rows are labelled with the surface and section they were shown in;
 *   - responses longer than one insert chunk (16 rows) are logged in full --
 *     a chunking bug drops rows silently, nothing else would notice;
 *   - a failed write never costs the user their feed.
 *
 * Skips below Node 22 (node:sqlite), like its siblings. CI runs Node 20 and
 * does not run this suite.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { feedRoutes } from '../../src/routes/feed.worker';
import type { Env } from '../../src/worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const JWT_SECRET = 'test-secret';
const ME = 1;
const ME_EMAIL = 'me@utexas.edu';

// More than IMPRESSION_ROWS_PER_INSERT (16) so explore needs two inserts.
const EVENT_COUNT = 20;
const FEATURED = 1; // the one event that qualifies for "Trending this week"

// ---------------------------------------------------------------------------
// D1 shim over node:sqlite (mirrors routes/test_public_profiles.ts)
// ---------------------------------------------------------------------------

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
    const result = this.db.prepare(this.sql).run(...this.params);
    return {
      meta: {
        last_row_id: Number(result.lastInsertRowid ?? 0),
        changes: Number(result.changes ?? 0),
      },
    };
  }
}

class SqliteD1 {
  constructor(private readonly db: any) {}

  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this.db, sql);
  }

  async batch(statements: SqliteD1Statement[]): Promise<unknown[]> {
    const out: unknown[] = [];
    for (const s of statements) out.push(await s.run());
    return out;
  }
}

async function signJwt(email: string): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    email,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60,
  };

  const headerB64 = btoa(JSON.stringify(header)).replace(/=/g, '');
  const payloadB64 = btoa(JSON.stringify(payload)).replace(/=/g, '');
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/g, '');
  return `${signingInput}.${sigB64}`;
}

type ImpressionRow = {
  user_id: number | null;
  item_type: string;
  item_id: number;
  surface: string;
  section_key: string | null;
  position: number;
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('feed impression logging (LOOP-350)', () => {
  let db: any;
  let env: Env;

  async function feed(path: string, opts: { signedIn?: boolean } = {}): Promise<Response> {
    const token = opts.signedIn === false ? null : await signJwt(ME_EMAIL);
    return feedRoutes.request(
      `http://longhorn-loop.test${path}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      env,
    );
  }

  const impressions = (where = '1 = 1'): ImpressionRow[] =>
    db
      .prepare(
        `SELECT user_id, item_type, item_id, surface, section_key, position
         FROM feed_impressions WHERE ${where} ORDER BY id`,
      )
      .all();

  beforeEach(() => {
    db = new DatabaseSync!(':memory:');
    db.exec(readFileSync(join(__dirname, '..', '..', 'schema.sql'), 'utf-8'));

    db.exec(`INSERT INTO users (id, email, first_name, last_name) VALUES
      (${ME}, '${ME_EMAIL}', 'Mel', 'Mine')`);
    // 'Music' sits in the 'performing' bucket, so Home gets a bucket carousel.
    db.exec(`INSERT INTO user_tags (user_id, tag) VALUES (${ME}, 'Music')`);

    // Distinct titles so dedupeRecurring keeps every row. Spread over the next
    // day so all of them are upcoming and inside the weekly-top window.
    //
    // ISO timestamps, not datetime('now'): the feed compares start/end against
    // SQL_NOW_ISO as text, and "2026-12-21 13:00" sorts BEFORE
    // "2026-12-21T09:00" (space < 'T'), so a later-today event in SQLite's
    // default format reads as already over and drops out of the feed.
    const iso = (hours: number) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${hours} hours')`;
    for (let id = 1; id <= EVENT_COUNT; id++) {
      db.exec(`INSERT INTO events
        (id, source, source_event_id, title, start_datetime, end_datetime,
         host_organization_name, is_featured, is_archived, status)
        VALUES (${id}, 'texas_today', 'e${id}', 'Concert ${id}',
          ${iso(id)}, ${iso(id + 2)},
          'Butler School', ${id === FEATURED ? 1 : 0}, 0, 'active')`);
      db.exec(`INSERT INTO event_tags (event_id, bucket_id, tag, source, score)
        VALUES (${id}, 'performing', 'Music', 'semantic', 0.72)`);
    }

    env = {
      DB: new SqliteD1(db) as unknown as D1Database,
      JWT_SECRET,
      RESEND_API_KEY: '',
    } as Env;
  });

  it('logs one row per returned explore event, at the position it was shown', async () => {
    const res = await feed('/explore');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: { id: number }[] };

    const rows = impressions(`surface = 'explore' AND section_key IS NULL`);
    expect(rows.map((r) => r.item_id)).toEqual(body.events.map((e) => e.id));
    expect(rows.map((r) => r.position)).toEqual(body.events.map((_, i) => i));
    expect(rows.every((r) => r.user_id === ME && r.item_type === 'event')).toBe(true);
  });

  it('logs every row when a response spans more than one insert chunk', async () => {
    const body = (await (await feed('/explore')).json()) as { events: unknown[] };
    // Guard the fixture: the test is only meaningful past one 16-row chunk.
    expect(body.events.length).toBe(EVENT_COUNT);
    expect(impressions(`surface = 'explore' AND section_key IS NULL`)).toHaveLength(EVENT_COUNT);
  });

  it("logs explore's Trending this week as its own section", async () => {
    const body = (await (await feed('/explore')).json()) as { weeklyTop: { id: number }[] };
    expect(body.weeklyTop.map((e) => e.id)).toEqual([FEATURED]);

    const rows = impressions(`section_key = 'weekly_top'`);
    expect(rows).toEqual([
      {
        user_id: ME,
        item_type: 'event',
        item_id: FEATURED,
        surface: 'explore',
        section_key: 'weekly_top',
        position: 0,
      },
    ]);
  });

  it('labels home rows by section, with positions restarting per section', async () => {
    const body = (await (await feed('/home')).json()) as {
      sections: { key: string; events: { id: number }[] }[];
    };
    expect(body.sections.map((s) => s.key)).toEqual(['upcoming', 'bucket:performing']);

    for (const section of body.sections) {
      const rows = impressions(`surface = 'home' AND section_key = '${section.key}'`);
      expect(rows.map((r) => r.item_id)).toEqual(section.events.map((e) => e.id));
      expect(rows[0].position).toBe(0);
    }
  });

  it('labels bucket page rows with the bucket', async () => {
    const body = (await (await feed('/bucket/performing')).json()) as {
      events: { id: number }[];
    };
    const rows = impressions(`surface = 'bucket'`);
    expect(rows).toHaveLength(body.events.length);
    expect(rows.every((r) => r.section_key === 'bucket:performing')).toBe(true);
  });

  it('records signed-out viewers with a NULL user', async () => {
    expect((await feed('/explore', { signedIn: false })).status).toBe(200);
    const rows = impressions();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.user_id === null)).toBe(true);
  });

  it('still serves the feed when the impression write fails', async () => {
    // A missing table is the realistic failure: code deployed before the
    // migration was applied.
    db.exec('DROP TABLE feed_impressions');
    const res = await feed('/explore');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { events: unknown[] };
    expect(body.events).toHaveLength(EVENT_COUNT);
  });
});
