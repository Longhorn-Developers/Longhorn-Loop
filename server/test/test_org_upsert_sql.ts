/**
 * upsertOrganizations writing organizations.description (LOOP-347), against a
 * real SQLite database built from server/schema.sql.
 *
 * What is worth pinning:
 *   1. The directory scrape stores the description and refreshes it.
 *   2. A null description (event ingest, or a directory row with no text)
 *      keeps the stored one instead of wiping it.
 *   3. bio is NEVER written. Officers edit it in the org console, and the
 *      daily scrape runs over every org, so one stray `bio = ...` in the
 *      upsert would silently erase every org's own words each morning.
 *
 * Also pins when the upsert queues an org for re-tagging (tags_stale,
 * LOOP-348): too eager and the daily scrape re-runs the LLM over every org,
 * too shy and an org keeps tags for text it no longer has.
 *
 * Skips below Node 22 (node:sqlite), like test_ingest_batched_sql.ts.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { upsertOrganizations, type OrganizationUpsertInput } from '../src/events/ingest';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

// Minimal D1 shim: upsertOrganizations only uses prepare().bind() and batch().
class Stmt {
  params: unknown[] = [];
  constructor(
    private readonly raw: any,
    readonly sql: string,
  ) {}
  bind(...params: unknown[]): Stmt {
    this.params = params;
    return this;
  }
  exec(): void {
    this.raw.prepare(this.sql).run(...this.params);
  }
}

class SqliteD1 {
  constructor(readonly raw: any) {}
  prepare(sql: string): Stmt {
    return new Stmt(this.raw, sql);
  }
  async batch(statements: Stmt[]): Promise<void> {
    this.raw.exec('BEGIN');
    try {
      statements.forEach((s) => s.exec());
      this.raw.exec('COMMIT');
    } catch (err) {
      this.raw.exec('ROLLBACK');
      throw err;
    }
  }
}

describeOrSkip('upsertOrganizations: description (LOOP-347)', () => {
  let db: SqliteD1;

  beforeEach(() => {
    const raw = new DatabaseSync!(':memory:');
    raw.exec(readFileSync(join(__dirname, '..', 'schema.sql'), 'utf-8'));
    db = new SqliteD1(raw);
  });

  const upsert = (org: Partial<OrganizationUpsertInput>) =>
    upsertOrganizations(db as unknown as D1Database, [
      { id: 408667, name: 'Official Pulse Club', source: 'hornslink', ...org },
    ]);
  const row = () =>
    db.raw.prepare('SELECT description, bio FROM organizations WHERE id = 408667').get() as {
      description: string | null;
      bio: string | null;
    };

  it('stores the description on insert and refreshes it on the next run', async () => {
    await upsert({ description: 'We make perfumes.' });
    expect(row().description).toBe('We make perfumes.');

    await upsert({ description: 'We make perfumes and candles.' });
    expect(row().description).toBe('We make perfumes and candles.');
  });

  it('keeps the stored description when a later write has none', async () => {
    await upsert({ description: 'We make perfumes.' });
    // Event ingest omits it (undefined); a textless directory row sends null.
    await upsert({});
    await upsert({ description: null });
    expect(row().description).toBe('We make perfumes.');
  });

  it('never writes bio, on insert or update', async () => {
    await upsert({ description: 'Scraped text.' });
    expect(row().bio).toBeNull();

    db.raw
      .prepare('UPDATE organizations SET bio = ? WHERE id = 408667')
      .run('Written by our officers.');
    await upsert({ description: 'Newer scraped text.' });

    expect(row()).toEqual({
      description: 'Newer scraped text.',
      bio: 'Written by our officers.',
    });
  });

  describe('tags_stale (LOOP-348)', () => {
    const stale = () =>
      db.raw.prepare('SELECT tags_stale FROM organizations WHERE id = 408667').get().tags_stale;
    // What the tagger does once the LLM has tagged an org.
    const markTagged = () => db.raw.exec('UPDATE organizations SET tags_stale = 0');

    beforeEach(async () => {
      await upsert({ description: 'We make perfumes.' });
    });

    it('queues a new org, and keeps it queued through an unchanged scrape', async () => {
      expect(stale()).toBe(1);
      await upsert({ description: 'We make perfumes.' });
      expect(stale()).toBe(1);
    });

    it('does not re-queue a tagged org when its text is unchanged', async () => {
      markTagged();
      await upsert({ description: 'We make perfumes.' });
      // Fields the tags don't come from.
      await upsert({ description: 'We make perfumes.', slug: 'pulse', profilePicture: 'p.png' });
      expect(stale()).toBe(0);
    });

    it('does not treat a missing description as a change', async () => {
      markTagged();
      await upsert({});
      await upsert({ description: null });
      expect(stale()).toBe(0);
    });

    it('re-queues when the description changes', async () => {
      markTagged();
      await upsert({ description: 'We make candles.' });
      expect(stale()).toBe(1);
    });

    it('re-queues when the name changes', async () => {
      markTagged();
      await upsert({ name: 'Official Candle Club' });
      expect(stale()).toBe(1);
    });

    it('re-queues when an org gets its first description', async () => {
      db.raw.exec('UPDATE organizations SET description = NULL, tags_stale = 0');
      await upsert({ description: 'We make perfumes.' });
      expect(stale()).toBe(1);
    });
  });
});
