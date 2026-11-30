/**
 * One storage format for event datetimes (LOOP-296, lib/eventDatetime.ts and
 * migration 0022).
 *
 * Prod held "+00:00", "-06:00", ".000Z" and bare dates side by side. TEXT
 * sorts byte-wise, so the feed put a 6 PM Central event ahead of a 2 PM UTC
 * one (LOOP-286), and `> datetime('now')` let every event dated today through
 * whatever its time. These pin:
 *   - the conversion, DST switch days included;
 *   - that migration 0022 rewrites stored rows to exactly what the TypeScript
 *     would write, so old and new rows can't disagree;
 *   - true chronological order and a correct "has it started" filter in SQL.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SQL_NOW_ISO, toStoredEventDatetime, toStoredEventTiming } from '../src/lib/eventDatetime';

let DatabaseSync: (new (path: string) => any) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const withSqlite = DatabaseSync ? describe : describe.skip;

const MIGRATION = readFileSync(
  join(__dirname, '..', 'migrations', '0022_normalize_event_datetimes.sql'),
  'utf8',
);
const STORED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('toStoredEventDatetime', () => {
  it.each([
    ['UTC offset (mccombs)', '2026-12-01T14:00:00+00:00', '2026-12-01T14:00:00.000Z'],
    ['Central offset (texasToday)', '2026-12-01T08:00:00-06:00', '2026-12-01T14:00:00.000Z'],
    ['already stored (create route)', '2026-12-01T14:00:00.000Z', '2026-12-01T14:00:00.000Z'],
    ['summer offset', '2026-07-04T19:30:00-05:00', '2026-07-05T00:30:00.000Z'],
    // No zone means Austin time, not the Worker's UTC.
    ['zoneless, winter', '2026-12-01T08:00:00', '2026-12-01T14:00:00.000Z'],
    ['zoneless, summer, no seconds', '2026-07-04 19:30', '2026-07-05T00:30:00.000Z'],
  ])('%s', (_label, raw, stored) => {
    expect(toStoredEventDatetime(raw)).toBe(stored);
  });

  // The client reads a bare date as UTC midnight: 6 PM the evening before in
  // Austin. Midnight Chicago is what an all-day event means.
  it.each([
    ['winter', '2026-12-25', '2026-12-25T06:00:00.000Z', '2026-12-26T05:59:59.000Z'],
    ['summer', '2026-07-04', '2026-07-04T05:00:00.000Z', '2026-07-05T04:59:59.000Z'],
    // Clocks go forward at 2 AM: midnight is still CST, 23:59:59 is CDT.
    ['March DST day', '2027-03-14', '2027-03-14T06:00:00.000Z', '2027-03-15T04:59:59.000Z'],
    // Clocks go back at 2 AM: midnight is still CDT, 23:59:59 is CST.
    ['November DST day', '2026-11-01', '2026-11-01T05:00:00.000Z', '2026-11-02T05:59:59.000Z'],
  ])('bare date, %s', (_label, raw, start, end) => {
    expect(toStoredEventDatetime(raw, 'start')).toBe(start);
    expect(toStoredEventDatetime(raw, 'end')).toBe(end);
  });

  it('rejects what it cannot read instead of storing it', () => {
    expect(() => toStoredEventDatetime('TBA')).toThrow(/unreadable event datetime: "TBA"/);
    expect(() => toStoredEventDatetime('')).toThrow(RangeError);
  });
});

describe('toStoredEventTiming', () => {
  it('gives an all-day event with no end the rest of its day', () => {
    expect(toStoredEventTiming('2026-12-01', null)).toEqual({
      startDatetime: '2026-12-01T06:00:00.000Z',
      endDatetime: '2026-12-02T05:59:59.000Z',
    });
  });

  it('leaves a timed event with no end without one', () => {
    expect(toStoredEventTiming('2026-12-01T08:00:00-06:00', null).endDatetime).toBeNull();
  });

  it('drops an unreadable or inverted end but keeps the event', () => {
    expect(toStoredEventTiming('2026-12-01T08:00:00-06:00', 'soon').endDatetime).toBeNull();
    expect(
      toStoredEventTiming('2026-12-01T08:00:00-06:00', '2026-12-01T07:00:00-06:00').endDatetime,
    ).toBeNull();
  });

  it('throws when the start is unreadable', () => {
    expect(() => toStoredEventTiming('TBA', null)).toThrow(RangeError);
  });
});

function freshDb() {
  const db = new DatabaseSync!(':memory:');
  db.exec(
    `CREATE TABLE events (id INTEGER PRIMARY KEY, start_datetime TEXT NOT NULL, end_datetime TEXT)`,
  );
  return db;
}

withSqlite('migration 0022', () => {
  // Every shape prod held, around both DST switches and at year end.
  const rows: [string, string | null][] = [
    ['2026-12-01T14:00:00+00:00', null],
    ['2026-12-01T08:00:00-06:00', '2026-12-01T10:00:00-06:00'],
    ['2026-07-04T19:30:00-05:00', '2026-07-04T21:00:00-05:00'],
    ['2026-08-19T14:00:00.000Z', '2026-08-19T16:00:00.000Z'],
    ['2026-12-31T23:30:00-06:00', null],
    ...[
      '2027-03-13',
      '2027-03-14',
      '2027-03-15',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-07-04',
      '2026-12-31',
    ].map((d): [string, null] => [d, null]),
    ['2026-11-30', '2026-12-02'], // multi-day all-day
    ['2026-12-01T10:00:00-06:00', '2026-12-01T09:00:00-06:00'], // inverted
  ];

  it('stores exactly what ingest would store for the same input', () => {
    const db = freshDb();
    const insert = db.prepare('INSERT INTO events (start_datetime, end_datetime) VALUES (?, ?)');
    for (const [start, end] of rows) insert.run(start, end);

    db.exec(MIGRATION);

    const migrated = db
      .prepare('SELECT start_datetime, end_datetime FROM events ORDER BY id')
      .all()
      .map((r: any) => ({ startDatetime: r.start_datetime, endDatetime: r.end_datetime }));
    expect(migrated).toEqual(rows.map(([start, end]) => toStoredEventTiming(start, end)));
    for (const row of migrated) {
      expect(row.startDatetime).toMatch(STORED);
      if (row.endDatetime !== null) expect(row.endDatetime).toMatch(STORED);
    }
  });

  it('is a no-op on rows already in the stored format', () => {
    const db = freshDb();
    db.prepare('INSERT INTO events (start_datetime, end_datetime) VALUES (?, ?)').run(
      '2026-12-01T14:00:00.000Z',
      '2026-12-01T16:00:00.000Z',
    );
    db.exec(MIGRATION);
    db.exec(MIGRATION);
    expect(db.prepare('SELECT start_datetime, end_datetime FROM events').get()).toEqual({
      start_datetime: '2026-12-01T14:00:00.000Z',
      end_datetime: '2026-12-01T16:00:00.000Z',
    });
  });
});

withSqlite('stored datetimes in SQL', () => {
  // LOOP-286's exact pair: the 2 PM UTC event is earlier, and used to sort
  // second because '1' < '2' at character 11.
  it('ORDER BY start_datetime is chronological', () => {
    const db = freshDb();
    const insert = db.prepare('INSERT INTO events (id, start_datetime) VALUES (?, ?)');
    insert.run(1, toStoredEventDatetime('2026-10-15T18:00:00-05:00')); // 23:00 UTC
    insert.run(2, toStoredEventDatetime('2026-10-15T20:00:00+00:00')); // 20:00 UTC
    insert.run(3, toStoredEventDatetime('2026-10-15T14:00:00.000Z'));
    insert.run(4, toStoredEventDatetime('2026-10-15')); // 05:00 UTC
    const order = db
      .prepare('SELECT id FROM events ORDER BY start_datetime ASC')
      .all()
      .map((r: any) => r.id);
    expect(order).toEqual([4, 3, 2, 1]);
  });

  // The feed's filter. With datetime('now') the 'T' at character 10 beat its
  // ' ', so anything dated today counted as upcoming whatever its time.
  it(`"> ${SQL_NOW_ISO}" drops an event that started an hour ago`, () => {
    const db = freshDb();
    const hour = 60 * 60 * 1000;
    const insert = db.prepare('INSERT INTO events (id, start_datetime) VALUES (?, ?)');
    insert.run(1, new Date(Date.now() - hour).toISOString());
    insert.run(2, new Date(Date.now() + hour).toISOString());
    const upcoming = db
      .prepare(`SELECT id FROM events WHERE start_datetime > ${SQL_NOW_ISO}`)
      .all()
      .map((r: any) => r.id);
    expect(upcoming).toEqual([2]);
  });
});
