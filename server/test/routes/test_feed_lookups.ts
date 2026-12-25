/**
 * The feed's per-viewer flags and slimmer cards (LOOP-351).
 *
 * Skips below Node 22 (node:sqlite), same as its siblings.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync, createHarness, hoursFromNow, seedUsers, type Harness } from './harness';

const U = {
  a: { id: 1, email: 'a@utexas.edu' },
  b: { id: 2, email: 'b@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('feed lookups and payload', () => {
  let h: Harness;

  const explore = async (email: string) =>
    (await h.json(email, 'GET', '/feed/explore')).body.events as any[];
  const flags = (e: any) => [e.id, e.is_saved, e.is_rsvped, e.has_seen];

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    const add = h.db.prepare(
      `INSERT INTO events (id, title, description, start_datetime, source, source_event_id)
       VALUES (?, ?, 'Long text', ?, 'user_created', ?)`,
    );
    add.run(50, 'First', hoursFromNow(1), 'first');
    add.run(51, 'Second', hoursFromNow(2), 'second');
    h.db.exec(
      `INSERT INTO event_tags (event_id, bucket_id, tag) VALUES (50, 'performing', 'Theater & Musicals')`,
    );
    h.db.exec(`INSERT INTO saved_events (user_id, event_id) VALUES (1, 50)`);
    h.db.exec(`INSERT INTO event_rsvps (user_id, event_id) VALUES (1, 51)`);
    h.db.exec(`INSERT INTO event_views (user_id, event_id) VALUES (1, 51), (2, 50)`);
  });

  it('flags only the viewer’s own saves, RSVPs and views', async () => {
    expect((await explore(U.a.email)).map(flags).sort()).toEqual([
      [50, true, false, false],
      [51, false, true, true],
    ]);
    expect((await explore(U.b.email)).map(flags).sort()).toEqual([
      [50, false, false, true],
      [51, false, false, false],
    ]);
  });

  it('keeps descriptions for Explore and leaves them off home and bucket cards', async () => {
    expect((await explore(U.a.email))[0].description).toBe('Long text');

    const home = (await h.json(U.a.email, 'GET', '/feed/home')).body.sections;
    const res = await h.json(U.a.email, 'GET', '/feed/bucket/performing');
    expect(res).toMatchObject({ status: 200 });
    const bucket = res.body.events;
    const cards = [...home.flatMap((s: any) => s.events), ...bucket];
    expect(cards.length).toBeGreaterThan(1);
    for (const card of cards) expect(card).not.toHaveProperty('description');
  });
});
