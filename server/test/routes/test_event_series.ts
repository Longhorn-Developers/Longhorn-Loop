/**
 * Posting a series from the create wizard (LOOP-399): POST /events/create
 * with an `occurrences` array writes one events row per date, all sharing a
 * series_id, in one atomic batch.
 *
 * What this pins, against the real route and a real SQLite schema:
 *   - a request WITHOUT occurrences is the old single-event request, byte for
 *     byte: one row, no series_id, `{ event }` back;
 *   - N dates become N rows with one series_id, each carrying the post's
 *     tags, categories and perks (written by the json_each statements, which
 *     only a real SQLite can check);
 *   - the shared cap (MAX_SERIES_OCCURRENCES) and the per-date rules refuse
 *     the whole request and write nothing;
 *   - followers hear about the series ONCE, naming its first date.
 *
 * Skips below Node 22 (node:sqlite); see harness.ts.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_SERIES_OCCURRENCES } from '../../../shared/eventRecurrence';
import { TAXONOMY_BUCKETS } from '../../../shared/taxonomy';
import { createHarness, DatabaseSync, seedUsers, type Harness } from './harness';

const ORG = 700;
const U = {
  officer: { id: 1, email: 'officer@utexas.edu' },
  follower: { id: 2, email: 'follower@utexas.edu' },
};

const BUCKET = TAXONOMY_BUCKETS[0];
const TAGS = BUCKET.tags.slice(0, 2);

/** `count` weekly 6-7 PM slots from a fixed future Tuesday, in UTC ISO. */
function weekly(count: number): { start_datetime: string; end_datetime: string }[] {
  const base = Date.parse('2030-01-15T00:00:00.000Z');
  return Array.from({ length: count }, (_, i) => {
    const start = base + i * 7 * 86_400_000;
    return {
      start_datetime: new Date(start).toISOString(),
      end_datetime: new Date(start + 3_600_000).toISOString(),
    };
  });
}

const describeOrSkip = DatabaseSync ? describe : describe.skip;

describeOrSkip('event series create (LOOP-399)', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    seedUsers(h.db, U);
    h.db.prepare('INSERT INTO organizations (id, name) VALUES (?, ?)').run(ORG, 'Build Club');
    h.db
      .prepare(`INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, 'admin')`)
      .run(ORG, U.officer.id);
    h.db
      .prepare('INSERT INTO org_followers (org_id, user_id) VALUES (?, ?)')
      .run(ORG, U.follower.id);
  });

  const post = (extra: Record<string, unknown>) =>
    h.json(U.officer.email, 'POST', '/events/create', {
      title: 'Weekly Build Night',
      host_organization_id: ORG,
      discoveryBucket: BUCKET.id,
      categories: TAGS,
      benefits: ['Free Food'],
      ...extra,
    });

  const eventRows = () =>
    h.db
      .prepare('SELECT id, start_datetime, end_datetime, series_id FROM events ORDER BY id')
      .all() as { id: number; start_datetime: string; end_datetime: string; series_id: string }[];

  const followerNotifications = () =>
    h.db.prepare('SELECT event_id FROM notifications WHERE user_id = ?').all(U.follower.id) as {
      event_id: number;
    }[];

  it('leaves a single-event request unchanged', async () => {
    const [slot] = weekly(1);
    const res = await post(slot);

    expect(res.status).toBe(201);
    expect(Object.keys(res.body)).toEqual(['event']);
    const rows = eventRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].series_id).toBeNull();
    expect(rows[0].start_datetime).toBe(slot.start_datetime);
    expect(followerNotifications()).toHaveLength(1);
  });

  it('writes a one-date occurrences list as a plain event, not a series', async () => {
    const res = await post({ occurrences: weekly(1) });
    expect(res.status).toBe(201);
    expect(res.body.event_ids).toBeUndefined();
    expect(eventRows()[0].series_id).toBeNull();
  });

  it('creates one event per date, sharing a series_id, each fully tagged', async () => {
    const slots = weekly(12);
    // Shuffled on purpose: the server sorts, and the first id is the first date.
    const res = await post({ occurrences: [...slots].reverse() });

    expect(res.status).toBe(201);
    const rows = eventRows();
    expect(rows).toHaveLength(12);
    const seriesIds = new Set(rows.map((r) => r.series_id));
    expect(seriesIds.size).toBe(1);
    expect(res.body.series_id).toBe([...seriesIds][0]);

    // Ids come back in date order, and the full event is the first date.
    const byStart = [...rows].sort((a, b) => a.start_datetime.localeCompare(b.start_datetime));
    expect(res.body.event_ids).toEqual(byStart.map((r) => r.id));
    expect(res.body.event.start_datetime).toBe(slots[0].start_datetime);
    expect(byStart.map((r) => r.end_datetime)).toEqual(slots.map((s) => s.end_datetime));

    // Children copied per event.
    for (const r of rows) {
      const cats = h.db
        .prepare('SELECT category_name FROM event_categories WHERE event_id = ? ORDER BY 1')
        .all(r.id)
        .map((c: { category_name: string }) => c.category_name);
      expect(cats).toEqual([...TAGS].sort());
      const tags = h.db
        .prepare('SELECT bucket_id, tag, source, score FROM event_tags WHERE event_id = ?')
        .all(r.id);
      expect(tags).toHaveLength(TAGS.length);
      expect(tags[0]).toMatchObject({ bucket_id: BUCKET.id, source: 'user', score: 1 });
      const perks = h.db
        .prepare('SELECT benefit_name FROM event_benefits WHERE event_id = ?')
        .all(r.id);
      expect(perks).toEqual([{ benefit_name: 'Free Food' }]);
    }
  });

  it('notifies each follower once for the whole series, naming the first date', async () => {
    const res = await post({ occurrences: weekly(5) });
    expect(res.status).toBe(201);

    const sent = followerNotifications();
    expect(sent).toHaveLength(1);
    expect(sent[0].event_id).toBe(res.body.event_ids[0]);
  });

  it('enforces the shared cap', async () => {
    const atCap = await post({ occurrences: weekly(MAX_SERIES_OCCURRENCES) });
    expect(atCap.status).toBe(201);
    expect(atCap.body.event_ids).toHaveLength(MAX_SERIES_OCCURRENCES);

    h.db.exec('DELETE FROM events');
    const over = await post({ occurrences: weekly(MAX_SERIES_OCCURRENCES + 1) });
    expect(over.status).toBe(400);
    expect(over.body.fields.occurrences).toBeTruthy();
    expect(eventRows()).toHaveLength(0);
  });

  it('rejects invalid ranges, bad datetimes, duplicates and empty lists, writing nothing', async () => {
    const [a, b] = weekly(2);
    const cases: unknown[] = [
      // End before start.
      [a, { start_datetime: b.end_datetime, end_datetime: b.start_datetime }],
      // No timezone.
      [a, { start_datetime: '2030-01-22T18:00', end_datetime: '2030-01-22T19:00' }],
      // Missing end.
      [a, { start_datetime: b.start_datetime }],
      // Two dates at the same instant.
      [a, { ...a }],
      // Not a list of objects / not a list / empty.
      ['2030-01-15T00:00:00Z'],
      'tuesdays',
      [],
    ];
    for (const occurrences of cases) {
      const res = await post({ occurrences });
      expect(res.status, JSON.stringify(occurrences)).toBe(400);
      expect(res.body.fields.occurrences).toBeTruthy();
    }
    expect(eventRows()).toHaveLength(0);
    expect(followerNotifications()).toHaveLength(0);
  });

  it('refuses a series saved as a draft', async () => {
    const res = await post({ status: 'draft', occurrences: weekly(3) });
    expect(res.status).toBe(400);
    expect(res.body.fields.occurrences).toBeTruthy();
    expect(eventRows()).toHaveLength(0);
  });
});
