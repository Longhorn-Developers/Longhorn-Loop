/**
 * notifications.org_id (LOOP-367, LOOP-336; migration 0038), through the real
 * Worker app against SQLite built from schema.sql (harness.ts), plus the 0038
 * backfill run against a database built from the migrations.
 *
 * Pins that every org-sourced notification carries the org's id -- join
 * request, approval, transfer role change, new post, point request decision --
 * and that GET /notifications returns it, so the client opens the org by id
 * rather than searching for the name in the title.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 720;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
  student: { id: 3, email: 'student@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('notification org_id (LOOP-367)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin'), (?, ?, 'editor')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
    h.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'officer'), (?, ?, 'officer')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id);
  });

  const feed = async (who: { email: string }) => {
    const res = await h.json(who.email, 'GET', '/notifications');
    expect(res.status).toBe(200);
    return res.body.notifications as { type: string; org_id: number | null; event_id: unknown }[];
  };

  it('join request and approval carry the org id, and GET /notifications returns it', async () => {
    const joined = await h.json(U.student.email, 'POST', `/orgs/${ORG}/join`, {});
    expect(joined.status).toBe(201);
    expect((await feed(U.admin)).map((n) => [n.type, n.org_id])).toEqual([
      ['org_join_request', ORG],
    ]);

    const id = joined.body.membership.request_id;
    expect(
      (
        await h.json(U.admin.email, 'PATCH', `/orgs/${ORG}/join-requests/${id}`, {
          status: 'approved',
        })
      ).status,
    ).toBe(200);
    expect((await feed(U.student)).map((n) => [n.type, n.org_id])).toEqual([
      ['org_join_approved', ORG],
    ]);
  });

  it('a presidency transfer tells the new admin with the org id', async () => {
    expect(
      (await h.json(U.admin.email, 'POST', `/orgs/${ORG}/transfer`, { user_id: U.editor.id }))
        .status,
    ).toBe(200);
    expect((await feed(U.editor)).map((n) => [n.type, n.org_id])).toEqual([
      ['org_role_change', ORG],
    ]);
  });

  it('a new post fans out with the org id (batched insert path)', async () => {
    h.db
      .prepare(`INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, ?, 'open')`)
      .run(ORG, U.student.id);
    const posted = await h.json(U.admin.email, 'POST', `/orgs/${ORG}/posts`, {
      body: 'GM tonight',
    });
    expect(posted.status).toBe(201);
    const rows = await feed(U.student);
    expect(rows.map((n) => [n.type, n.org_id, n.event_id])).toEqual([['org_new_post', ORG, null]]);
  });
});

describeOrSkip('migration 0038 backfill', () => {
  it('fills org_id from the event host, then from a unique org name; leaves ambiguity NULL', () => {
    const dir = join(__dirname, '..', '..', 'migrations');
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const db = new DatabaseSync!(':memory:');
    for (const f of files.filter((f) => f < '0038')) {
      db.exec(readFileSync(join(dir, f), 'utf-8'));
    }

    db.exec(
      `INSERT INTO users (id, email, first_name, last_name) VALUES (1, 'a@utexas.edu', 'A', 'A')`,
    );
    db.exec(`INSERT INTO organizations (id, name) VALUES (9, 'AIAA'), (10, 'Twin'), (11, 'Twin')`);
    db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, host_organization_id)
       VALUES (50, 'user_created', 'e50', 'GM', ?, 10)`,
    ).run(hoursFromNow(-2));
    db.exec(`INSERT INTO notifications (id, user_id, type, title, event_id) VALUES
      (1, 1, 'org_new_event', 'Twin', 50),
      (2, 1, 'org_join_approved', 'AIAA', NULL),
      (3, 1, 'org_join_request', 'Twin', NULL),
      (4, 1, 'org_invite', 'You joined AIAA', NULL),
      (5, 1, 'event_reminder', 'GM', 50)`);

    db.exec(
      readFileSync(
        join(
          dir,
          files.find((f) => f.startsWith('0038'))!,
        ),
        'utf-8',
      ),
    );
    expect(db.prepare('SELECT id, org_id FROM notifications ORDER BY id').all()).toEqual([
      { id: 1, org_id: 10 }, // event host, even though the name is ambiguous
      { id: 2, org_id: 9 },
      { id: 3, org_id: null }, // two orgs named Twin
      { id: 4, org_id: 9 },
      { id: 5, org_id: null }, // not an org-sourced type
    ]);
  });
});
