/**
 * The shared feed pool is cached for five minutes; everything about the viewer
 * is not (LOOP-351).
 *
 * Skips below Node 22 (node:sqlite), same as its siblings.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEED_POOL_TTL_MS } from '../../src/routes/feed.worker';
import { DatabaseSync, createHarness, hoursFromNow, seedUsers, type Harness } from './harness';

const U = {
  a: { id: 1, email: 'a@utexas.edu' },
  b: { id: 2, email: 'b@utexas.edu' },
};
const A = U.a.email;
const B = U.b.email;

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('cached feed pool', () => {
  let h: Harness;

  const add = (id: number, author: number | null, hours = 24, title = `Event ${id}`) =>
    h.db
      .prepare(
        `INSERT INTO events
           (id, title, start_datetime, created_by_user_id, source, source_event_id)
         VALUES (?, ?, ?, ?, 'user_created', ?)`,
      )
      .run(id, title, hoursFromNow(hours), author, `e${id}`);
  const feed = async (email: string) =>
    (await h.json(email, 'GET', '/feed/explore')).body.events as any[];
  const ids = async (email: string) => (await feed(email)).map((e) => e.id).sort();
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    h = createHarness();
    seedUsers(h.db, U);
    add(50, U.a.id);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows someone else’s new event only once the pool expires', async () => {
    expect(await ids(B)).toEqual([50]);
    add(51, U.a.id);
    expect(await ids(B)).toEqual([50]);
    later(FEED_POOL_TTL_MS + 1000);
    expect(await ids(B)).toEqual([50, 51]);
  });

  it('shows the viewer’s own publish, edit and cancel at once', async () => {
    expect(await ids(B)).toEqual([50]);
    add(51, U.b.id);
    expect(await ids(B)).toEqual([50, 51]);
    h.db.exec(`UPDATE events SET title = 'Renamed' WHERE id = 51`);
    expect((await feed(B)).find((e) => e.id === 51).title).toBe('Renamed');
    h.db.exec(`UPDATE events SET status = 'cancelled' WHERE id = 51`);
    expect(await ids(B)).toEqual([50]);
  });

  it('keeps one viewer’s saves off another’s feed, and updates them at once', async () => {
    expect((await feed(A))[0].is_saved).toBe(false);
    await h.json(A, 'POST', '/saved/50');
    expect((await feed(A))[0].is_saved).toBe(true);
    expect((await feed(B))[0].is_saved).toBe(false);
  });

  it('applies a block or a report at once, for that viewer only', async () => {
    add(51, null);
    expect(await ids(B)).toEqual([50, 51]);
    h.db.exec(`INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (1, 2)`);
    expect(await ids(B)).toEqual([51]);
    h.db.exec(
      `INSERT INTO event_reports (event_id, user_id, reasons, description) VALUES (51, 2, '["other"]', '')`,
    );
    expect(await ids(B)).toEqual([]);
    expect(await ids(A)).toEqual([50, 51]);
  });

  it('drops an event that ends while still cached', async () => {
    add(51, null, 0.01);
    expect(await ids(B)).toEqual([50, 51]);
    later(60 * 1000);
    expect(await ids(B)).toEqual([50]);
  });

  it('brings up the next date of a series when one date is reported', async () => {
    for (const [id, hours] of [
      [60, 30],
      [61, 40],
    ]) {
      add(id, null, hours, 'Weekly');
      h.db.exec(
        `UPDATE events SET source = 'cns', host_organization_name = 'CNS' WHERE id = ${id}`,
      );
    }
    expect(await ids(B)).toEqual([50, 60]);
    h.db.exec(
      `INSERT INTO event_reports (event_id, user_id, reasons, description) VALUES (60, 2, '["other"]', '')`,
    );
    expect(await ids(B)).toEqual([50, 61]);
  });
});
