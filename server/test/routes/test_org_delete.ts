/**
 * Deleting an org (migration 0053), through the real Worker.
 *
 * What is worth pinning: only an admin who typed the name can do it; the org is
 * then gone from every way of reaching it, including the routes other files
 * mount and the lists; people going to its events are told once; the HornsLink
 * scrape does not bring it back; and scripts/restore-org.sql puts it all back.
 *
 * Skips below Node 22 (node:sqlite), like the other suites on this harness.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ingestEvents, upsertOrganizations } from '../../src/events/ingest';
import type { NormalizedEvent } from '../../src/events/types';
import { publishDuePosts } from '../../src/lib/orgPosts';
import { orgNameMatches } from '../../../shared/orgDeletion';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const describeOrSkip = DatabaseSync ? describe : describe.skip;

const ADMIN = { id: 1, email: 'admin@utexas.edu' };
const EDITOR = { id: 2, email: 'editor@utexas.edu' };
const FAN = { id: 3, email: 'fan@utexas.edu' };
const ORG = 50;
const NAME = 'Robotics  Club';

describe('orgNameMatches', () => {
  it('forgives case and spacing, and nothing else', () => {
    expect(orgNameMatches(' robotics club ', NAME)).toBe(true);
    expect(orgNameMatches('robotics', NAME)).toBe(false);
    expect(orgNameMatches('', '')).toBe(false);
  });
});

describeOrSkip('DELETE /orgs/:orgId', () => {
  let h: Harness;
  const status = (id: number) =>
    h.db.prepare('SELECT status FROM events WHERE id = ?').get(id).status;
  const remove = (email: string | null, confirm_name: string) =>
    h.json(email, 'DELETE', `/orgs/${ORG}`, { confirm_name });

  const addEvent = (id: number, hours: number, extra: { status?: string; series?: string } = {}) =>
    h.db
      .prepare(
        `INSERT INTO events (id, source, source_event_id, title, start_datetime,
                             host_organization_id, status, series_id)
         VALUES (?, 'user', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        String(id),
        `Event ${id}`,
        hoursFromNow(hours),
        ORG,
        extra.status ?? 'active',
        extra.series ?? null,
      );

  const scraped = (id: string): NormalizedEvent => ({
    source: 'hornslink',
    sourceEventId: id,
    title: 'Scraped meeting',
    description: null,
    startDatetime: hoursFromNow(48),
    endDatetime: null,
    venueType: 'in_person',
    locationShort: null,
    locationFull: null,
    latitude: null,
    longitude: null,
    organization: { sourceOrgId: ORG, name: NAME, profilePicture: null },
    eventUrl: null,
    rsvpUrl: null,
    imageUrl: null,
    imageAspectRatio: 'none',
    imageWidth: null,
    imageHeight: null,
    imageMimeType: null,
    imageAltText: null,
    theme: null,
    visibility: 'Public',
    rsvpTotal: 0,
    categories: [],
    benefits: [],
  });

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, { admin: ADMIN, editor: EDITOR, fan: FAN });
    h.db
      .prepare("INSERT INTO organizations (id, name, category) VALUES (?, ?, 'Academic')")
      .run(ORG, NAME);
    h.db.prepare("INSERT INTO org_members (org_id, user_id, role) VALUES (?, 1, 'admin')").run(ORG);
    h.db
      .prepare("INSERT INTO org_members (org_id, user_id, role) VALUES (?, 2, 'editor')")
      .run(ORG);
    h.db.prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, 3)').run(ORG);
    h.db
      .prepare("INSERT INTO org_memberships (org_id, user_id, source) VALUES (?, 3, 'request')")
      .run(ORG);
    addEvent(1, 24);
    addEvent(2, -24);
    addEvent(3, 30, { status: 'cancelled' });
    addEvent(4, 48, { series: 's' });
    addEvent(5, 72, { series: 's' });
    for (const id of [1, 2, 4, 5]) {
      h.db.prepare('INSERT INTO event_rsvps (event_id, user_id) VALUES (?, 3)').run(id);
    }
  });

  it('needs an admin who typed the name', async () => {
    expect((await remove(null, NAME)).status).toBe(401);
    expect((await remove(FAN.email, NAME)).status).toBe(403);
    expect((await remove(EDITOR.email, NAME)).status).toBe(403);
    expect((await remove(ADMIN.email, 'Chess Club')).body.error).toBe('NAME_MISMATCH');
    expect(status(1)).toBe('active');
  });

  it('takes the org off every route and list', async () => {
    const lists: [string, string][] = [
      [ADMIN.email, '/orgs/mine'],
      [ADMIN.email, '/orgs/search'],
      [FAN.email, '/orgs/following'],
      [FAN.email, '/orgs/joined'],
      [FAN.email, '/users/3/following'],
    ];
    for (const [email, path] of lists) {
      const before = await h.json(email, 'GET', path);
      expect(before.status, path).toBe(200);
      expect(JSON.stringify(before.body), path).toContain(NAME);
    }

    expect(await remove(ADMIN.email, 'robotics club')).toEqual({
      status: 200,
      body: { deleted: true },
    });

    for (const [email, path] of lists) {
      expect(JSON.stringify((await h.json(email, 'GET', path)).body), path).not.toContain(NAME);
    }
    // Routes from five different files, all behind the one guard.
    for (const path of ['', '/profile', '/members', '/files', '/points', '/overview', '/export']) {
      expect((await h.json(ADMIN.email, 'GET', `/orgs/${ORG}${path}`)).status, path).toBe(404);
    }
    expect((await h.json(FAN.email, 'POST', `/orgs/${ORG}/follow`)).status).toBe(404);
    // Officer rights outside /orgs go with it.
    expect((await h.json(EDITOR.email, 'PATCH', '/events/1', { title: 'Still mine' })).status).toBe(
      403,
    );
    expect((await h.json(ADMIN.email, 'GET', '/events/2/attendance')).status).toBe(403);
  });

  it('cancels what is coming up and tells each person once per series', async () => {
    await remove(ADMIN.email, NAME);
    expect([1, 2, 3, 4, 5].map(status)).toEqual([
      'cancelled',
      'active',
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
    const notices = h.db
      .prepare('SELECT user_id, type, title FROM notifications ORDER BY title')
      .all()
      .map((n: any) => ({ ...n }));
    expect(notices).toEqual([
      { user_id: 3, type: 'event_cancelled', title: 'Event 1' },
      { user_id: 3, type: 'event_cancelled', title: 'Event 4' },
    ]);
  });

  it('is not undone by the scrapers, and holds scheduled posts', async () => {
    h.db
      .prepare(
        `INSERT INTO org_posts (org_id, author_user_id, body, publish_at, published_at)
         VALUES (?, 1, 'Later', ?, NULL)`,
      )
      .run(ORG, hoursFromNow(-1));
    await remove(ADMIN.email, NAME);

    await upsertOrganizations(h.env.DB, [{ id: ORG, name: NAME, source: 'hornslink' }]);
    const result = await ingestEvents(h.env, [scraped('a')]);
    expect(result.errors).toEqual([]);
    expect((await h.json(FAN.email, 'GET', `/orgs/${ORG}/profile`)).status).toBe(404);
    expect({
      ...h.db.prepare("SELECT status FROM events WHERE source_event_id = 'a'").get(),
    }).toEqual({ status: 'cancelled' });
    expect(await publishDuePosts(h.env.DB)).toEqual({ published: 0 });
  });

  it('comes back whole from scripts/restore-org.sql', async () => {
    await remove(ADMIN.email, NAME);
    await ingestEvents(h.env, [scraped('a')]);
    const sql = readFileSync(join(__dirname, '..', '..', 'scripts', 'restore-org.sql'), 'utf-8');
    h.db.exec(sql.replaceAll('ORG_ID', String(ORG)));

    expect((await h.json(ADMIN.email, 'GET', `/orgs/${ORG}/members`)).status).toBe(200);
    // 3 was cancelled by the officers beforehand and stays cancelled.
    expect([1, 2, 3, 4, 5].map(status)).toEqual([
      'active',
      'active',
      'cancelled',
      'active',
      'active',
    ]);
    expect({
      ...h.db.prepare("SELECT status FROM events WHERE source_event_id = 'a'").get(),
    }).toEqual({ status: 'active' });
  });
});
