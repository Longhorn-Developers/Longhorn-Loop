/**
 * Change notifications on PATCH /events/:id (LOOP-343): the field diff, who is
 * told, and the collapse window.
 *
 * Skips below Node 22 (node:sqlite), same as its siblings.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventRoutes } from '../../src/routes/events.worker';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;
const JWT_SECRET = 'test-secret';
const HOST = 1;
const GOING = 2;
const SAVED = 3;
const EVENT = 10;
const ORG = 100;
const START = '2099-12-04T18:00:00-06:00';
const END = '2099-12-04T19:00:00-06:00';
const NEXT_DAY = {
  start_datetime: '2099-12-05T18:00:00-06:00',
  end_datetime: '2099-12-05T19:00:00-06:00',
};

function d1(db: any) {
  const statement = (sql: string, params: unknown[] = []): any => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => {
      const r = db.prepare(sql).run(...params);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: { run: () => Promise<unknown> }[]) => {
      for (const s of statements) await s.run();
    },
  };
}

/** HS256, matching getAuthUser() in src/lib/utils.ts (standard base64, not url). */
async function signJwt(email: string): Promise<string> {
  const b64 = (obj: unknown) => btoa(JSON.stringify(obj)).replace(/=+$/, '');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ email, exp: Math.floor(Date.now() / 1000) + 3600 });
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(`${head}.${body}`));
  return `${head}.${body}.${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
}

describeOrSkip('event change notifications', () => {
  let raw: any;

  const patch = async (body: Record<string, unknown>) => {
    const res = await eventRoutes.request(
      `/${EVENT}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${await signJwt('host@utexas.edu')}`,
        },
        body: JSON.stringify(body),
      },
      { DB: d1(raw), JWT_SECRET },
    );
    expect(res.status).toBe(200);
  };

  const notes = (): { user_id: number; subtitle: string; read_at: string | null }[] =>
    raw.prepare('SELECT user_id, subtitle, read_at FROM notifications ORDER BY user_id, id').all();

  beforeEach(() => {
    raw = new DatabaseSync!(':memory:');
    raw.exec(readFileSync(join(__dirname, '../../schema.sql'), 'utf8'));
    raw.exec(`
      INSERT INTO users (id, email, first_name, last_name) VALUES
        (${HOST}, 'host@utexas.edu', 'H', 'H'),
        (${GOING}, 'going@utexas.edu', 'G', 'G'),
        (${SAVED}, 'saved@utexas.edu', 'S', 'S');
      INSERT INTO organizations (id, name) VALUES (${ORG}, 'An org');
      INSERT INTO org_members (org_id, user_id, role) VALUES (${ORG}, ${HOST}, 'admin');
      INSERT INTO events (id, source_event_id, title, start_datetime, end_datetime, location_full,
                          host_organization_id, created_by_user_id, status)
        VALUES (${EVENT}, 'test-1', 'Meeting', '${START}', '${END}', 'GDC 1.304', ${ORG}, ${HOST}, 'active');
      INSERT INTO event_rsvps (event_id, user_id) VALUES (${EVENT}, ${GOING}), (${EVENT}, ${HOST});
      INSERT INTO saved_events (event_id, user_id) VALUES (${EVENT}, ${SAVED});
    `);
  });

  it('tells RSVPs and saves about a new time, but not the editor', async () => {
    await patch(NEXT_DAY);

    expect(notes().map((n) => n.user_id)).toEqual([GOING, SAVED]);
    expect(notes()[0].subtitle).toContain('Moved to Sat, Dec 5');
  });

  it('says nothing for a title or description edit, or unchanged values', async () => {
    await patch({ title: 'New name', description: 'New words' });
    await patch({ start_datetime: START, end_datetime: END, location_full: 'gdc  1.304' });

    expect(notes()).toEqual([]);
  });

  it('collapses quick edits into one unread notification per person', async () => {
    await patch(NEXT_DAY);
    raw.exec("UPDATE notifications SET read_at = datetime('now')");
    await patch({ location_full: 'GDC 2.216' });

    expect(notes()).toHaveLength(2);
    expect(notes()[0].subtitle).toMatch(/^Moved to Sat, Dec 5.* · Now at GDC 2\.216$/);
    expect(notes()[0].read_at).toBeNull();
  });

  it('starts a new notification after the window', async () => {
    await patch({ location_full: 'GDC 2.216' });
    raw.exec("UPDATE notifications SET created_at = datetime('now', '-11 minutes')");
    await patch({ location_full: 'GDC 4.302' });

    expect(notes()).toHaveLength(4);
  });

  it('honours a follower who turned off event detail changes', async () => {
    raw.exec(`
      INSERT INTO org_followers (org_id, user_id) VALUES (${ORG}, ${GOING});
      INSERT INTO followed_org_notification_settings (user_id, event_detail_changes)
        VALUES (${GOING}, 0);
    `);
    await patch({ location_full: 'GDC 2.216' });

    expect(notes().map((n) => n.user_id)).toEqual([SAVED]);
  });
});
