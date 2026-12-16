/**
 * The console Past card's rating pill (Figma 10463:41473): GET
 * /orgs/:orgId/events rows carry average_rating (one decimal, the same
 * rounding as the Feedback results screen) and rating_count, counting only
 * responses with a headline rating. No rated response -> null / 0.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 610;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  a: { id: 2, email: 'a@utexas.edu' },
  b: { id: 3, email: 'b@utexas.edu' },
  c: { id: 4, email: 'c@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org events: past rating pill', () => {
  let h: Harness;

  const event = (id: number, startH: number) =>
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                             host_organization_id)
         VALUES (?, 'user_created', ?, ?, ?, ?, ?)`,
      )
      .run(id, `e${id}`, `Event ${id}`, hoursFromNow(startH), hoursFromNow(startH + 2), ORG);
  const respond = (eventId: number, userId: number, rating: number | null) =>
    h.db
      .prepare(
        `INSERT INTO event_feedback_responses (event_id, user_id, answers, rating)
         VALUES (?, ?, '{}', ?)`,
      )
      .run(eventId, userId, rating);

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Chess Club');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.admin.id);
  });

  it('averages the headline ratings, ignoring unrated responses', async () => {
    event(1, -48); // rated 5, 4, 5 and one unrated -> 4.7 over 3
    respond(1, U.a.id, 5);
    respond(1, U.b.id, 4);
    respond(1, U.c.id, 5);
    respond(1, U.admin.id, null);
    event(2, -24); // only an unrated response
    respond(2, U.a.id, null);
    event(3, -12); // no feedback at all

    const res = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/events?tab=past`);
    expect(res.status).toBe(200);
    const byId = new Map(res.body.events.map((e: any) => [e.id, e]));
    expect(byId.get(1)).toMatchObject({ average_rating: 4.7, rating_count: 3 });
    expect(byId.get(2)).toMatchObject({ average_rating: null, rating_count: 0 });
    expect(byId.get(3)).toMatchObject({ average_rating: null, rating_count: 0 });
  });
});
