/**
 * "Deleted or reported events still show" -- the server half.
 *
 * Deleting an event (DELETE /events/:id) sets status = 'cancelled' (LOOP-277),
 * and reporting one hides it from the reporter, and from everyone once it has
 * enough reports. The feeds already honoured all of that; these
 * read paths did not, so each one is asked in turn whether it can still see a
 * cancelled, self-reported or mass-reported event:
 *
 *   - GET /events/:id answered 200 for a cancelled event to anyone. It now
 *     404s like a draft does, except to the people who could have deleted it.
 *   - GET /saved and the profile's Going / Saved tabs (GET /users/me/events)
 *     kept listing all three, so the card opened onto the event page's 404.
 *   - An org post linking a cancelled or archived event kept its event card.
 *
 * Driven through the whole Worker (harness.ts) because the bug is a mismatch
 * BETWEEN routes: the event page says "gone" while a list still says "here".
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { OFF_MODE_HIDE_COUNT } from '../../src/lib/moderation/config';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const ORG = 700;
const U = {
  host: { id: 1, email: 'host@utexas.edu' }, // creator of every event below
  admin: { id: 2, email: 'admin@utexas.edu' }, // ORG admin, not the creator
  fan: { id: 3, email: 'fan@utexas.edu' }, // saves and RSVPs
  stranger: { id: 4, email: 'stranger@utexas.edu' },
};
// Enough distinct users to cross the global threshold without the fan.
const REPORTERS = Array.from({ length: OFF_MODE_HIDE_COUNT }, (_, i) => ({
  id: 100 + i,
  email: `reporter${i}@utexas.edu`,
}));

describeOrSkip('cancelled and reported events stay hidden', () => {
  let h: Harness;

  const addEvent = (id: number, title: string) =>
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                             host_organization_id, created_by_user_id)
         VALUES (?, 'user_created', ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, `e${id}`, title, hoursFromNow(24), hoursFromNow(26), ORG, U.host.id);

  const saveAndGo = (userId: number, eventId: number) => {
    h.db.prepare('INSERT INTO saved_events (user_id, event_id) VALUES (?, ?)').run(userId, eventId);
    h.db
      .prepare(`INSERT INTO event_rsvps (user_id, event_id, status) VALUES (?, ?, 'going')`)
      .run(userId, eventId);
  };

  // Through the route, because reaching the count is what hides the event.
  // Moderation is off here; test_moderation_reports.ts covers the rest.
  const report = async (email: string, eventId: number) => {
    const body = { reasons: ['other'], description: 'x' };
    const res = await h.json(email, 'POST', `/events/${eventId}/report`, body);
    expect(res.status).toBe(200);
  };

  const cancel = async (eventId: number) => {
    const res = await h.json(U.host.email, 'DELETE', `/events/${eventId}`);
    expect(res.status).toBe(200);
  };

  const ids = (events: { id: number }[]) => events.map((e) => Number(e.id)).sort((a, b) => a - b);

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    for (const r of REPORTERS) {
      h.db
        .prepare('INSERT INTO users (id, email, first_name, last_name) VALUES (?, ?, ?, ?)')
        .run(r.id, r.email, 'Reporter', 'Test');
    }
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Robotics Club');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.admin.id);
  });

  describe('GET /events/:id for a cancelled event', () => {
    beforeEach(async () => {
      addEvent(10, 'Build Night');
      saveAndGo(U.fan.id, 10);
      await cancel(10);
    });

    it('is a 404 to an attendee, a stranger and a signed-out caller', async () => {
      for (const who of [U.fan.email, U.stranger.email, null]) {
        const res = await h.json(who, 'GET', '/events/10');
        expect(res.status, String(who)).toBe(404);
        expect(res.body.error).toBe('EVENT_NOT_FOUND');
      }
    });

    it('still loads for its creator and the host org admin, marked cancelled', async () => {
      for (const who of [U.host.email, U.admin.email]) {
        const res = await h.json(who, 'GET', '/events/10');
        expect(res.status, who).toBe(200);
        expect(res.body.status).toBe('cancelled');
      }
    });

    it('leaves an active event visible to everyone', async () => {
      addEvent(11, 'Still On');
      expect((await h.json(U.stranger.email, 'GET', '/events/11')).status).toBe(200);
      expect((await h.json(null, 'GET', '/events/11')).status).toBe(200);
    });
  });

  // One fixture for both collection routes: a control event that must stay,
  // and one event per way of being hidden. The fan saved and RSVP'd to all.
  describe('the caller’s own collections', () => {
    const KEEP = 20;
    const CANCELLED = 21;
    const REPORTED_BY_ME = 22;
    const MASS_REPORTED = 23;

    beforeEach(async () => {
      addEvent(KEEP, 'Keep');
      addEvent(CANCELLED, 'Cancelled');
      addEvent(REPORTED_BY_ME, 'Reported by me');
      addEvent(MASS_REPORTED, 'Mass reported');
      for (const id of [KEEP, CANCELLED, REPORTED_BY_ME, MASS_REPORTED]) saveAndGo(U.fan.id, id);
      await cancel(CANCELLED);
      await report(U.fan.email, REPORTED_BY_ME);
      for (const r of REPORTERS) await report(r.email, MASS_REPORTED);
    });

    it('GET /saved drops cancelled, self-reported and mass-reported events', async () => {
      const res = await h.json(U.fan.email, 'GET', '/saved');
      expect(res.status).toBe(200);
      expect(ids(res.body.events)).toEqual([KEEP]);
    });

    it('GET /saved still lists a self-reported event for someone who did not report it', async () => {
      saveAndGo(U.stranger.id, REPORTED_BY_ME);
      const res = await h.json(U.stranger.email, 'GET', '/saved');
      expect(ids(res.body.events)).toEqual([REPORTED_BY_ME]);
    });

    it('GET /saved keeps an event one report short of the threshold', async () => {
      // "At least N reports", not "more than N". One short must stay listed.
      addEvent(24, 'Almost');
      saveAndGo(U.fan.id, 24);
      for (const r of REPORTERS.slice(1)) await report(r.email, 24);
      const res = await h.json(U.fan.email, 'GET', '/saved');
      expect(ids(res.body.events)).toEqual([KEEP, 24]);
    });

    for (const tab of ['going', 'saved'] as const) {
      it(`GET /users/me/events?tab=${tab} drops them, and its count agrees`, async () => {
        const res = await h.json(U.fan.email, 'GET', `/users/me/events?tab=${tab}`);
        expect(res.status).toBe(200);
        expect(ids(res.body.events)).toEqual([KEEP]);
        expect(res.body.counts.going).toBe(1);
        expect(res.body.counts.saved).toBe(1);
      });
    }

    it('a mass-reported event is off its org page and opens only for its host', async () => {
      const page = await h.json(U.stranger.email, 'GET', `/orgs/${ORG}/profile/events`);
      expect(ids(page.body.events)).not.toContain(MASS_REPORTED);
      const open = (who: { email: string }) => h.json(who.email, 'GET', `/events/${MASS_REPORTED}`);
      expect((await open(U.stranger)).status).toBe(404);
      expect((await open(U.host)).status).toBe(200);
    });

    it('leaves the host’s Posted tab its reported events, but not its cancelled one', async () => {
      // Posted is the host's record and where the Manage sheet (and Delete)
      // lives, so reports do not hide an event from its own host.
      const res = await h.json(U.host.email, 'GET', '/users/me/events?tab=posted');
      expect(res.status).toBe(200);
      expect(ids(res.body.events)).toEqual([KEEP, REPORTED_BY_ME, MASS_REPORTED]);
      expect(res.body.counts.posted).toBe(3);
    });

    it('keeps the saved_events and RSVP rows themselves', async () => {
      // Hiding is a read-side filter; nothing the fan owns is thrown away.
      const saved = h.db
        .prepare('SELECT COUNT(*) AS c FROM saved_events WHERE user_id = ?')
        .get(U.fan.id) as { c: number };
      expect(saved.c).toBe(4);
    });
  });

  describe('an org post linking an event', () => {
    const POST_EVENT = 30;

    beforeEach(() => {
      addEvent(POST_EVENT, 'Linked');
      h.db
        .prepare(
          `INSERT INTO org_posts (org_id, author_user_id, body, event_id, published_at)
           VALUES (?, ?, 'See you there', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
        )
        .run(ORG, U.admin.id, POST_EVENT);
    });

    const postsAs = async (email: string | null) => {
      const res = await h.json(email, 'GET', `/orgs/${ORG}/posts`);
      expect(res.status).toBe(200);
      return res.body.posts as { body: string; event: { id: number } | null }[];
    };

    it('shows the event card while the event is live', async () => {
      const [post] = await postsAs(null);
      expect(post.event).toMatchObject({ id: POST_EVENT, title: 'Linked' });
    });

    it('drops the card, not the post, once the event is cancelled', async () => {
      await cancel(POST_EVENT);
      for (const who of [null, U.stranger.email, U.admin.email]) {
        const posts = await postsAs(who);
        expect(posts, String(who)).toHaveLength(1);
        expect(posts[0].body).toBe('See you there');
        expect(posts[0].event, String(who)).toBeNull();
      }
    });

    it('keeps the card on a scheduled post, which only the team sees', async () => {
      // The composer's edit form rebuilds event_id from post.event?.id, so a
      // null card here would unlink the event on the team's next save.
      h.db
        .prepare(
          `INSERT INTO org_posts (id, org_id, author_user_id, body, event_id, publish_at)
           VALUES (900, ?, ?, 'Later', ?, ?)`,
        )
        .run(ORG, U.admin.id, POST_EVENT, hoursFromNow(5));
      await cancel(POST_EVENT);
      const res = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/posts/scheduled`);
      expect(res.status).toBe(200);
      const scheduled = res.body.posts as { id: number; event: { id: number } | null }[];
      expect(scheduled.map((p) => p.id)).toEqual([900]);
      expect(scheduled[0].event).toMatchObject({ id: POST_EVENT });
      // ...while the published post beside it still loses its card.
      const [published] = await postsAs(U.admin.email);
      expect(published.event).toBeNull();
    });

    it('drops the card once the event is archived', async () => {
      h.db.prepare('UPDATE events SET is_archived = 1 WHERE id = ?').run(POST_EVENT);
      const [post] = await postsAs(null);
      expect(post.body).toBe('See you there');
      expect(post.event).toBeNull();
    });
  });
});
