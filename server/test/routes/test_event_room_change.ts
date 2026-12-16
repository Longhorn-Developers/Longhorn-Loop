/**
 * Room-change history (LOOP-340): PATCH /events/:id records the room a
 * published event moved out of, and shared/eventLocationChange decides when
 * My Orgs' Up next card flags it.
 *
 * Pins: a real move on a published event records previous_location and
 * location_changed_at; a draft's move records nothing; a case / spacing tidy
 * is not a move; moving back clears the history; the pin follows the new
 * room; the fields reach GET /orgs/:orgId/profile/events, which the card
 * reads. Then the 48h rule itself.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  isDifferentLocation,
  isRecentRoomChange,
  ROOM_CHANGE_FLAG_WINDOW_HOURS,
} from '../../../shared/eventLocationChange';
import { createHarness, DatabaseSync, hoursFromNow, seedUsers, type Harness } from './harness';

const ORG = 710;
const PUBLISHED = 30;
const DRAFT = 31;
const U = { admin: { id: 1, email: 'admin@utexas.edu' } };

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('PATCH /events/:id room-change history (LOOP-340)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'AIAA');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.admin.id);
    const insert = h.db.prepare(
      `INSERT INTO events (id, source, source_event_id, title, start_datetime, end_datetime,
                           host_organization_id, status, location_full, location_short)
       VALUES (?, 'user_created', ?, 'GM', ?, ?, ?, ?, 'WEL 2.224', 'WEL 2.224')`,
    );
    insert.run(PUBLISHED, 'e30', hoursFromNow(20), hoursFromNow(22), ORG, 'active');
    insert.run(DRAFT, 'e31', hoursFromNow(20), hoursFromNow(22), ORG, 'draft');
  });

  const move = (id: number, location: string) =>
    h.json(U.admin.email, 'PATCH', `/events/${id}`, { location });
  const row = (id: number) =>
    h.db
      .prepare(
        'SELECT location_full, previous_location, location_changed_at, latitude FROM events WHERE id = ?',
      )
      .get(id);

  it('records the old room when a published event moves', async () => {
    const before = Date.now();
    const res = await move(PUBLISHED, 'GDC 2.216');
    expect(res.status).toBe(200);
    expect(res.body.event.previous_location).toBe('WEL 2.224');
    const r = row(PUBLISHED);
    expect(r.location_full).toBe('GDC 2.216');
    expect(r.previous_location).toBe('WEL 2.224');
    expect(Date.parse(r.location_changed_at)).toBeGreaterThanOrEqual(before - 1000);
    // The pin follows the room (GDC resolves from the building list).
    expect(r.latitude).toEqual(expect.any(Number));
  });

  it('records nothing for a draft', async () => {
    expect((await move(DRAFT, 'GDC 2.216')).status).toBe(200);
    expect(row(DRAFT).previous_location).toBeNull();
    expect(row(DRAFT).location_changed_at).toBeNull();
  });

  it('treats a case or spacing tidy as an edit, not a move', async () => {
    expect((await move(PUBLISHED, '  wel   2.224 ')).status).toBe(200);
    expect(row(PUBLISHED).previous_location).toBeNull();
  });

  it('keeps the latest previous room across two moves, and clears on a move back', async () => {
    await move(PUBLISHED, 'GDC 2.216');
    await move(PUBLISHED, 'PAR 101');
    expect(row(PUBLISHED).previous_location).toBe('GDC 2.216');

    await move(PUBLISHED, 'GDC 2.216');
    expect(row(PUBLISHED).previous_location).toBeNull();
    expect(row(PUBLISHED).location_changed_at).toBeNull();
  });

  it('leaves the history alone when the PATCH does not touch the location', async () => {
    await move(PUBLISHED, 'GDC 2.216');
    const res = await h.json(U.admin.email, 'PATCH', `/events/${PUBLISHED}`, { title: 'GM 2' });
    expect(res.status).toBe(200);
    expect(row(PUBLISHED).previous_location).toBe('WEL 2.224');
  });

  it('exposes the history on the org events rows My Orgs reads', async () => {
    await move(PUBLISHED, 'GDC 2.216');
    const res = await h.json(U.admin.email, 'GET', `/orgs/${ORG}/profile/events?tab=upcoming`);
    const ev = res.body.events.find((e: any) => e.id === PUBLISHED);
    expect(ev.previous_location).toBe('WEL 2.224');
    expect(ev.location_changed_at).toEqual(expect.any(String));
    expect(isRecentRoomChange(ev, Date.now())).toBe(true);
  });
});

describe('isRecentRoomChange (LOOP-340)', () => {
  const H = 60 * 60 * 1000;
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  const at = (hours: number) => new Date(now + hours * H).toISOString();
  const base = { previous_location: 'WEL 2.224', start_datetime: at(24), end_datetime: at(26) };

  it('flags a move made within the window before the start', () => {
    expect(isRecentRoomChange({ ...base, location_changed_at: at(-1) }, now)).toBe(true);
    // Exactly at the edge counts.
    const edge = at(24 - ROOM_CHANGE_FLAG_WINDOW_HOURS);
    expect(isRecentRoomChange({ ...base, location_changed_at: edge }, now)).toBe(true);
  });

  it('does not flag a move made well before the window', () => {
    const early = at(24 - ROOM_CHANGE_FLAG_WINDOW_HOURS - 1);
    expect(isRecentRoomChange({ ...base, location_changed_at: early }, now)).toBe(false);
  });

  it('flags a move during the event, and stops once it is over', () => {
    const live = { ...base, start_datetime: at(-1), end_datetime: at(1) };
    expect(isRecentRoomChange({ ...live, location_changed_at: at(-0.5) }, now)).toBe(true);
    const over = { ...base, start_datetime: at(-3), end_datetime: at(-1) };
    expect(isRecentRoomChange({ ...over, location_changed_at: at(-4) }, now)).toBe(false);
  });

  it('needs a previous room and a timestamp', () => {
    expect(
      isRecentRoomChange({ ...base, previous_location: null, location_changed_at: at(-1) }, now),
    ).toBe(false);
    expect(isRecentRoomChange({ ...base, location_changed_at: null }, now)).toBe(false);
  });

  it('reads D1 datetime() stamps as UTC', () => {
    const d1 = at(-1)
      .replace('T', ' ')
      .replace(/\.\d+Z$/, '');
    expect(isRecentRoomChange({ ...base, location_changed_at: d1 }, now)).toBe(true);
  });

  it('isDifferentLocation ignores case and spacing only', () => {
    expect(isDifferentLocation('GDC 2.216', ' gdc  2.216')).toBe(false);
    expect(isDifferentLocation('GDC 2.216', 'GDC 2.210')).toBe(true);
    expect(isDifferentLocation(null, 'GDC')).toBe(true);
  });
});
