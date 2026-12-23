/**
 * Turning event reminders off has to actually stop them.
 *
 * The Settings switch and the sign-up choice were both stored and never read
 * by the reminder job, while the privacy policy says either one works.
 *
 * Skips below Node 22 (node:sqlite), same as its siblings.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../../src/worker';
import { DatabaseSync, createHarness, hoursFromNow, seedUsers, type Harness } from './harness';

const U = {
  accepted: { id: 1, email: 'accepted@utexas.edu' },
  declined: { id: 2, email: 'declined@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('event reminders follow the person’s choice', () => {
  let h: Harness;

  const runReminders = async () => {
    const work: Promise<unknown>[] = [];
    // 00:15 UTC: a tick with only the every-tick jobs, so no scraper runs.
    await worker.scheduled(
      { scheduledTime: Date.UTC(2026, 0, 1, 0, 15) } as ScheduledEvent,
      h.env,
      { waitUntil: (p: Promise<unknown>) => work.push(p) } as unknown as ExecutionContext,
    );
    await Promise.all(work);
    return h.db
      .prepare(`SELECT user_id FROM notifications WHERE type = 'event_reminder' ORDER BY user_id`)
      .all()
      .map((r: any) => r.user_id);
  };
  const setting = async (email: string) =>
    (await h.json(email, 'GET', '/settings')).body.settings.event_reminders;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.exec(`UPDATE users SET notifications_enabled = 1 WHERE id = ${U.accepted.id}`);
    h.db
      .prepare(
        `INSERT INTO events (id, title, start_datetime, source, source_event_id)
         VALUES (50, 'Soon', ?, 'user', 'soon')`,
      )
      .run(hoursFromNow(1));
    h.db.exec(`INSERT INTO saved_events (user_id, event_id) VALUES (1, 50), (2, 50)`);
  });

  it('uses the sign-up choice until Settings is touched, and shows it there', async () => {
    expect(await setting(U.accepted.email)).toBe(true);
    expect(await setting(U.declined.email)).toBe(false);
    expect(await runReminders()).toEqual([U.accepted.id]);
  });

  it('lets Settings override it either way', async () => {
    await h.json(U.accepted.email, 'PATCH', '/settings', { event_reminders: false });
    await h.json(U.declined.email, 'PATCH', '/settings', { event_reminders: true });
    expect(await runReminders()).toEqual([U.declined.id]);
  });

  it('does not switch reminders on when someone who declined changes another toggle', async () => {
    await h.json(U.declined.email, 'PATCH', '/settings', { new_events: false });
    expect(await setting(U.declined.email)).toBe(false);
    expect(await runReminders()).toEqual([U.accepted.id]);
  });
});
