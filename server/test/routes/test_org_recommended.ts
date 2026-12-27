/**
 * GET /orgs/recommended (LOOP-349) through the real route and schema.sql.
 *
 * What is worth pinning: who is left out, that the route isn't swallowed by
 * /:orgId, and that it still returns something before any org has tags. The
 * scoring math is in test_org_scoring.ts.
 *
 * Skips below Node 22 (node:sqlite), like the other suites on this harness.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const ME = { id: 1, email: 'me@utexas.edu' };
const OTHER = { id: 2, email: 'other@utexas.edu' };

describeOrSkip('GET /orgs/recommended (LOOP-349)', () => {
  let h: Harness;
  const get = (query = '') => h.json(ME.email, 'GET', `/orgs/recommended${query}`);
  const names = async (query = '') =>
    (await get(query)).body.organizations.map((o: { name: string }) => o.name);
  const addOrg = (id: number, name: string, tag?: [bucket: string, tag: string]) => {
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(id, name);
    if (tag) {
      h.db
        .prepare(
          "INSERT INTO org_tags (org_id, bucket_id, tag, source, score) VALUES (?, ?, ?, 'semantic', 0.72)",
        )
        .run(id, ...tag);
    }
  };
  const like = (tag: string) =>
    h.db.prepare('INSERT INTO user_tags (user_id, tag) VALUES (?, ?)').run(ME.id, tag);
  const follow = (orgId: number, userId: number) =>
    h.db.prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)').run(orgId, userId);

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, { me: ME, other: OTHER });
  });

  it('puts orgs matching my interests first', async () => {
    addOrg(1, 'Popular');
    follow(1, OTHER.id);
    addOrg(2, 'Improv Club', ['performing', 'Comedy']);
    addOrg(3, 'Drama Club', ['performing', 'Theater']);
    like('Comedy');
    expect((await names())[0]).toBe('Improv Club');
    expect(await names()).toHaveLength(3);
  });

  it('leaves out orgs I follow, run or joined, and deleted ones', async () => {
    for (const [id, name] of [
      [1, 'Followed'],
      [2, 'Officer'],
      [3, 'Member'],
      [4, 'Deleted'],
      [5, 'New to me'],
    ] as const) {
      addOrg(id, name);
    }
    follow(1, ME.id);
    h.db.prepare("INSERT INTO org_members (org_id, user_id, role) VALUES (2, 1, 'editor')").run();
    h.db
      .prepare("INSERT INTO org_memberships (org_id, user_id, source) VALUES (3, 1, 'open')")
      .run();
    h.db.prepare('UPDATE organizations SET deleted_at = ? WHERE id = 4').run(hoursFromNow(-1));
    // Somebody else's follow or membership must not hide an org from me.
    follow(5, OTHER.id);
    h.db.prepare("INSERT INTO org_members (org_id, user_id, role) VALUES (5, 2, 'admin')").run();

    expect(await names()).toEqual(['New to me']);
  });

  it('leaves out orgs that went quiet, as the directory does', async () => {
    addOrg(1, 'Active');
    addOrg(2, 'Quiet');
    h.db.prepare('UPDATE organizations SET last_event_at = ? WHERE id = 1').run(hoursFromNow(-24));
    expect(await names()).toEqual(['Active']);
  });

  it('falls back to followers when I have no interests, or no org has tags', async () => {
    addOrg(1, 'A');
    addOrg(2, 'B');
    follow(2, OTHER.id);
    expect(await names()).toEqual(['B', 'A']);
    like('Comedy');
    expect(await names()).toEqual(['B', 'A']);
  });

  it('mixes my interests instead of filling up on one', async () => {
    for (let id = 1; id <= 5; id++) {
      addOrg(id, `Comedy ${id}`, ['performing', 'Comedy']);
      follow(id, OTHER.id);
    }
    addOrg(6, 'Anime Club', ['arts', 'Anime']);
    like('Comedy');
    like('Anime');
    expect(await names('?limit=4')).toEqual(['Comedy 1', 'Comedy 2', 'Comedy 3', 'Anime Club']);
  });

  it('returns the same org fields as /orgs/search', async () => {
    addOrg(1, 'A');
    follow(1, OTHER.id);
    const recommended = (await get()).body.organizations;
    const search = (await h.json(ME.email, 'GET', '/orgs/search')).body.organizations;
    expect(recommended).toEqual(search);
    expect(recommended[0]).toMatchObject({ follower_count: 1, followers_this_week: 1 });
  });

  it('defaults to 10, caps at 25, and needs a sign-in', async () => {
    for (let id = 1; id <= 30; id++) addOrg(id, `Org ${id}`);
    expect(await names()).toHaveLength(10);
    expect(await names('?limit=999')).toHaveLength(25);
    expect((await h.json(null, 'GET', '/orgs/recommended')).status).toBe(401);
  });
});
