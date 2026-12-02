/**
 * Headcount notifications for org officers (LOOP-345).
 *
 * The ticket's "done when" is three promises, and each has a test block:
 *   - crossing a milestone notifies officers once; dipping below and crossing
 *     again does not;
 *   - the day-of summary sends once per event;
 *   - officers with "New RSVPs" off get nothing.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  headcountMilestone,
  notifyHeadcountMilestone,
  ORG_HEADCOUNT_NOTIFICATION,
  sendHeadcountSummaries,
} from '../src/lib/orgHeadcountNotifications';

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
  async all(): Promise<{ results: Record<string, unknown>[] }> {
    return { results: this.db.prepare(this.sql).all(...this.params) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      meta: { last_row_id: Number(r.lastInsertRowid ?? 0), changes: Number(r.changes ?? 0) },
    };
  }
}
class SqliteD1 {
  constructor(private readonly db: any) {}
  prepare(sql: string) {
    return new SqliteD1Statement(this.db, sql);
  }
  async batch(statements: SqliteD1Statement[]) {
    const out: unknown[] = [];
    for (const s of statements) out.push(await s.run());
    return out;
  }
}

describe('headcountMilestone', () => {
  it('is 10, 25, 50, then every hundred', () => {
    const cases: [number, number][] = [
      [0, 0],
      [9, 0],
      [10, 10],
      [24, 10],
      [25, 25],
      [49, 25],
      [50, 50],
      [99, 50],
      [100, 100],
      [199, 100],
      [200, 200],
      [1234, 1200],
    ];
    for (const [count, milestone] of cases) expect(headcountMilestone(count)).toBe(milestone);
  });
});

const ADMIN = 1;
const EDITOR = 2;
const OUTSIDER = 3;
const ORG = 900;
const EVENT = 500;

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('headcount notifications', () => {
  let raw: any;
  let db: D1Database;

  const notifications = () =>
    raw
      .prepare('SELECT user_id, type, title, subtitle, event_id FROM notifications ORDER BY id')
      .all();
  const setRsvps = (n: number) =>
    raw.exec(`UPDATE events SET rsvp_count = ${n} WHERE id = ${EVENT}`);
  // Moves the last milestone send back in time, standing in for an hour passing.
  const hourPasses = () =>
    raw.exec(
      `UPDATE events SET headcount_notified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-61 minutes')
        WHERE id = ${EVENT}`,
    );

  beforeEach(() => {
    raw = new (DatabaseSync as any)(':memory:');
    raw.exec(readFileSync(join(__dirname, '..', 'schema.sql'), 'utf-8'));
    db = new SqliteD1(raw) as unknown as D1Database;

    raw.exec(
      `INSERT INTO users (id, email, first_name, last_name) VALUES
         (${ADMIN}, 'admin@utexas.edu', 'Ad', 'Min'),
         (${EDITOR}, 'editor@utexas.edu', 'Ed', 'Itor'),
         (${OUTSIDER}, 'out@utexas.edu', 'Out', 'Sider')`,
    );
    raw.exec(
      `INSERT INTO organizations (id, name, source) VALUES (${ORG}, 'Texas Robotics', 'manual')`,
    );
    raw.exec(
      `INSERT INTO org_members (org_id, user_id, role) VALUES
         (${ORG}, ${ADMIN}, 'admin'),
         (${ORG}, ${EDITOR}, 'editor')`,
    );
    raw.exec(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id, host_organization_name)
       VALUES (${EVENT}, 'user_created', 'user-1-x', 'Spring Mixer',
               '2026-12-05T00:00:00.000Z', '2026-12-05T02:00:00.000Z',
               ${ORG}, 'Texas Robotics')`,
    );
  });

  describe('milestones', () => {
    it('sends nothing below the first milestone', async () => {
      setRsvps(9);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
      expect(notifications()).toEqual([]);
    });

    it('notifies every officer once on reaching 10, with the current count', async () => {
      setRsvps(10);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(2);
      expect(notifications()).toEqual([
        {
          user_id: ADMIN,
          type: ORG_HEADCOUNT_NOTIFICATION,
          title: 'Spring Mixer',
          subtitle: '10 people are going',
          event_id: EVENT,
        },
        {
          user_id: EDITOR,
          type: ORG_HEADCOUNT_NOTIFICATION,
          title: 'Spring Mixer',
          subtitle: '10 people are going',
          event_id: EVENT,
        },
      ]);
    });

    it('does not repeat a milestone on the next RSVP', async () => {
      setRsvps(10);
      await notifyHeadcountMilestone(db, EVENT);
      setRsvps(11);
      hourPasses();
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
      expect(notifications()).toHaveLength(2);
    });

    it('does not re-notify after falling below a milestone and crossing it again', async () => {
      setRsvps(10);
      await notifyHeadcountMilestone(db, EVENT);
      setRsvps(9);
      hourPasses();
      setRsvps(10);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
      expect(notifications()).toHaveLength(2);
    });

    it('holds the next milestone for an hour, then sends it with the latest count', async () => {
      setRsvps(10);
      await notifyHeadcountMilestone(db, EVENT);
      // A rush straight past 25 inside the hour: held back.
      setRsvps(26);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
      // An hour later the next RSVP sends it, saying 27, not 25.
      hourPasses();
      setRsvps(27);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(2);
      expect(notifications().at(-1).subtitle).toBe('27 people are going');
    });

    it('skips straight to the highest milestone reached rather than sending each', async () => {
      setRsvps(60);
      await notifyHeadcountMilestone(db, EVENT);
      hourPasses();
      setRsvps(61);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
      expect(notifications()).toHaveLength(2);
    });

    it('sends nothing when the org has "New RSVPs" off', async () => {
      raw.exec(`INSERT INTO org_notification_settings (org_id, new_rsvps) VALUES (${ORG}, 0)`);
      setRsvps(10);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
      expect(notifications()).toEqual([]);
    });

    it('still sends when the org changed an unrelated setting', async () => {
      raw.exec(`INSERT INTO org_notification_settings (org_id, new_followers) VALUES (${ORG}, 0)`);
      setRsvps(10);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(2);
    });

    it('never notifies non-members', async () => {
      setRsvps(10);
      await notifyHeadcountMilestone(db, EVENT);
      const users = notifications().map((n: { user_id: number }) => n.user_id);
      expect(users).not.toContain(OUTSIDER);
    });

    it('does nothing for an event with no host org', async () => {
      raw.exec(`UPDATE events SET host_organization_id = NULL WHERE id = ${EVENT}`);
      setRsvps(10);
      expect(await notifyHeadcountMilestone(db, EVENT)).toBe(0);
    });
  });

  describe('day-of summary', () => {
    // 08:00 CST on Dec 4 2026; the event is 6 PM that evening.
    const EIGHT_AM_DEC_4 = new Date('2026-12-04T14:00:00Z').getTime();

    it('sends "N going today" to officers once, however many ticks run', async () => {
      setRsvps(42);
      expect(await sendHeadcountSummaries(db, EIGHT_AM_DEC_4)).toEqual({
        events: 1,
        notifications: 2,
      });
      expect(notifications()[0].subtitle).toBe('42 going today · Fri, Dec 4, 6:00 PM');

      expect(await sendHeadcountSummaries(db, EIGHT_AM_DEC_4)).toEqual({
        events: 0,
        notifications: 0,
      });
      expect(notifications()).toHaveLength(2);
    });

    it('skips events with no RSVPs', async () => {
      expect((await sendHeadcountSummaries(db, EIGHT_AM_DEC_4)).events).toBe(0);
    });

    it('skips events that are not today', async () => {
      setRsvps(5);
      const eightAmDec5 = new Date('2026-12-05T14:00:00Z').getTime();
      expect((await sendHeadcountSummaries(db, eightAmDec5)).events).toBe(0);
      const eightAmDec3 = new Date('2026-12-03T14:00:00Z').getTime();
      expect((await sendHeadcountSummaries(db, eightAmDec3)).events).toBe(0);
    });

    it('skips archived events', async () => {
      setRsvps(5);
      raw.exec(`UPDATE events SET is_archived = 1 WHERE id = ${EVENT}`);
      expect((await sendHeadcountSummaries(db, EIGHT_AM_DEC_4)).events).toBe(0);
    });

    it('sends nothing to officers when "New RSVPs" is off', async () => {
      raw.exec(`INSERT INTO org_notification_settings (org_id, new_rsvps) VALUES (${ORG}, 0)`);
      setRsvps(5);
      expect((await sendHeadcountSummaries(db, EIGHT_AM_DEC_4)).notifications).toBe(0);
      expect(notifications()).toEqual([]);
    });
  });
});
