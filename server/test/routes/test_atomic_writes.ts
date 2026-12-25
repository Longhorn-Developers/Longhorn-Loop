/**
 * Counters and reminder marks commit with the row they describe (LOOP-353).
 *
 * Skips below Node 22 (node:sqlite), same as its siblings.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/worker';
import { DatabaseSync, createHarness, hoursFromNow, seedUsers, type Harness } from './harness';

const U = {
  a: { id: 1, email: 'a@utexas.edu' },
  b: { id: 2, email: 'b@utexas.edu' },
};
const A = U.a.email;

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('writes that have to land together', () => {
  let h: Harness;

  const counts = () =>
    h.db
      .prepare('SELECT save_count, rsvp_count, maybe_count, view_count FROM events WHERE id = 50')
      .get();
  const rows = (table: string) => h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  /** Make every write of this kind fail, standing in for D1 dying part way. */
  const breakWrites = (on: string) =>
    h.db.exec(`CREATE TRIGGER broken BEFORE ${on} BEGIN SELECT RAISE(ABORT, 'boom'); END`);

  const runReminders = async () => {
    const work: Promise<unknown>[] = [];
    // 00:15 UTC: a tick with only the every-tick jobs, so no scraper runs.
    await worker.scheduled(
      { scheduledTime: Date.UTC(2026, 0, 1, 0, 15) } as ScheduledEvent,
      h.env,
      { waitUntil: (p: Promise<unknown>) => work.push(p) } as unknown as ExecutionContext,
    );
    await Promise.all(work);
  };

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.exec(`UPDATE users SET notifications_enabled = 1`);
    h.db
      .prepare(
        `INSERT INTO events (id, title, start_datetime, source, source_event_id)
         VALUES (50, 'Soon', ?, 'user', 'soon')`,
      )
      .run(hoursFromNow(1));
  });

  it('counts a save, RSVP and view once however often they repeat', async () => {
    for (let i = 0; i < 2; i++) {
      await h.json(A, 'POST', '/saved/50');
      await h.json(A, 'POST', '/events/50/rsvp', { status: 'going' });
      await h.json(A, 'POST', '/events/50/view');
    }
    expect(counts()).toEqual({ save_count: 1, rsvp_count: 1, maybe_count: 0, view_count: 1 });

    for (let i = 0; i < 2; i++) {
      await h.json(A, 'DELETE', '/saved/50');
      await h.json(A, 'DELETE', '/events/50/rsvp');
    }
    expect(counts()).toEqual({ save_count: 0, rsvp_count: 0, maybe_count: 0, view_count: 1 });
  });

  it('moves a count across when an RSVP switches, and takes back the right one', async () => {
    await h.json(U.b.email, 'POST', '/events/50/rsvp', { status: 'going' });
    await h.json(A, 'POST', '/events/50/rsvp', { status: 'maybe' });
    expect(counts()).toMatchObject({ rsvp_count: 1, maybe_count: 1 });
    await h.json(A, 'POST', '/events/50/rsvp', { status: 'going' });
    expect(counts()).toMatchObject({ rsvp_count: 2, maybe_count: 0 });
    await h.json(A, 'POST', '/events/50/rsvp', { status: 'maybe' });
    await h.json(A, 'DELETE', '/events/50/rsvp');
    expect(counts()).toMatchObject({ rsvp_count: 1, maybe_count: 0 });
  });

  it('keeps no row when its counter cannot be updated', async () => {
    breakWrites('UPDATE ON events');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [path, body] of [
      ['/saved/50', undefined],
      ['/events/50/rsvp', { status: 'going' }],
      ['/events/50/view', undefined],
    ] as const) {
      const failed = await h.call(A, 'POST', path, body).then(
        (res) => !res.ok,
        () => true,
      );
      expect(failed).toBe(true);
    }
    expect([rows('saved_events'), rows('event_rsvps'), rows('event_views')]).toEqual([0, 0, 0]);
    vi.restoreAllMocks();
  });

  it('sends one reminder each, with the hours in words', async () => {
    h.db.exec(`INSERT INTO saved_events (user_id, event_id) VALUES (1, 50), (2, 50)`);
    await runReminders();
    await runReminders();
    expect(
      h.db.prepare('SELECT user_id, title, subtitle FROM notifications ORDER BY user_id').all(),
    ).toEqual([
      { user_id: 1, title: 'Soon', subtitle: 'is happening in 1 hour!' },
      { user_id: 2, title: 'Soon', subtitle: 'is happening in 1 hour!' },
    ]);
  });

  it('writes no reminder when it cannot be marked as sent', async () => {
    h.db.exec(`INSERT INTO saved_events (user_id, event_id) VALUES (1, 50)`);
    breakWrites('UPDATE ON saved_events');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await runReminders();
    expect(rows('notifications')).toBe(0);
    h.db.exec('DROP TRIGGER broken');
    await runReminders();
    expect(rows('notifications')).toBe(1);
    vi.restoreAllMocks();
  });
});
