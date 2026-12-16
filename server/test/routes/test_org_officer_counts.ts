/**
 * Per-officer counts on the console's Officers cards (Figma 10463:40486):
 * GET /orgs/:orgId/members rows carry event_count (the org's published events
 * the officer created -- no drafts, no cancelled, archived still counted) and
 * post_count (the org's published posts they authored -- not scheduled ones).
 * Another org's events and posts never count.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 620;
const OTHER = 621;
const U = {
  admin: { id: 1, email: 'admin@utexas.edu' },
  editor: { id: 2, email: 'editor@utexas.edu' },
};

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('org officers: events and posts per officer', () => {
  let h: Harness;
  let nextId = 1;

  const event = (orgId: number, creator: number, extra: Record<string, unknown> = {}) => {
    const id = nextId++;
    const cols = [
      'id',
      'source',
      'source_event_id',
      'title',
      'start_datetime',
      'host_organization_id',
      'created_by_user_id',
      ...Object.keys(extra),
    ];
    h.db
      .prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(
        id,
        'user_created',
        `e${id}`,
        `Event ${id}`,
        hoursFromNow(24),
        orgId,
        creator,
        ...Object.values(extra),
      );
  };
  const post = (orgId: number, author: number, publishedAt: string | null) =>
    h.db
      .prepare(
        `INSERT INTO org_posts (org_id, author_user_id, body, publish_at, published_at)
         VALUES (?, ?, 'Hello', ?, ?)`,
      )
      .run(orgId, author, publishedAt ? null : hoursFromNow(5), publishedAt);

  beforeEach(() => {
    h = createHarness();
    nextId = 1;
    seedUsers(h.db, U);
    h.db
      .prepare('INSERT INTO organizations (id, name) VALUES (?, ?), (?, ?)')
      .run(ORG, 'Chess Club', OTHER, 'Go Club');
    h.db
      .prepare(
        `INSERT INTO org_members (org_id, user_id, role) VALUES
           (?, ?, 'admin'), (?, ?, 'editor'), (?, ?, 'admin')`,
      )
      .run(ORG, U.admin.id, ORG, U.editor.id, OTHER, U.admin.id);
  });

  it('counts published events created and published posts authored, per org', async () => {
    event(ORG, U.admin.id);
    event(ORG, U.admin.id, { is_archived: 1 }); // archived: still theirs
    event(ORG, U.admin.id, { status: 'draft' }); // not out yet
    event(ORG, U.admin.id, { status: 'cancelled' }); // didn't happen
    event(OTHER, U.admin.id); // another org
    event(ORG, U.editor.id);
    post(ORG, U.admin.id, hoursFromNow(-1));
    post(ORG, U.editor.id, hoursFromNow(-2));
    post(ORG, U.editor.id, hoursFromNow(-3));
    post(ORG, U.editor.id, null); // scheduled
    post(OTHER, U.editor.id, hoursFromNow(-1));

    const res = await h.json(U.editor.email, 'GET', `/orgs/${ORG}/members`);
    expect(res.status).toBe(200);
    const byId = new Map(res.body.members.map((m: any) => [m.id, m]));
    expect(byId.get(U.admin.id)).toMatchObject({ event_count: 2, post_count: 1 });
    expect(byId.get(U.editor.id)).toMatchObject({ event_count: 1, post_count: 2 });
  });
});
