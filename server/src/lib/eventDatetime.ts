// One storage format for events.start_datetime / end_datetime (LOOP-296).
//
// WHY THIS EXISTS. Both columns are TEXT, and until this file every writer
// stored whatever its source handed it:
//
//   mccombs, hornslink        2026-12-01T14:00:00+00:00
//   texas_today, law, cola    2026-12-01T08:00:00-06:00
//   user-created events       2026-12-01T14:00:00.000Z
//   all-day Drupal / Localist 2026-12-01
//
// SQLite compares TEXT byte by byte, so `ORDER BY start_datetime` put
// 18:00-05:00 (23:00 UTC) ahead of 20:00+00:00 (20:00 UTC) -- the "dates out of
// order" report in LOOP-286. And `start_datetime > datetime('now')` compared a
// 'T' against datetime()'s ' ' at character 10: every row dated today passed,
// so events that started hours ago stayed in Upcoming.
//
// THE FORMAT is exactly what Date#toISOString() produces,
// "YYYY-MM-DDTHH:MM:SS.sssZ": fixed width and always UTC, so string order IS
// time order. In SQL, compare against SQL_NOW_ISO below, which renders 'now'
// in the same shape. Never datetime('now') against these columns.
//
// ALL-DAY EVENTS. A bare date used to be stored as-is, and the client's
// `new Date('2026-12-01')` reads it as UTC midnight -- 6 PM the evening before
// in Austin, so every all-day event showed on the wrong day. A bare start date
// now means midnight in Chicago, and a bare end date (or a missing end on an
// all-day event) means 23:59:59 in Chicago on that day, so the event stays in
// Upcoming until its day is actually over. Migration 0022 rewrote the rows
// that were already stored.

/** SQL for the current instant, in the stored format. Lexically comparable. */
export const SQL_NOW_ISO = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
// A wall-clock time with no zone ("2026-12-01T10:00", "2026-12-01 10:00:00").
// UT sites mean Austin time; JS would read it as the Worker's zone, UTC.
const ZONELESS = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

const chicagoParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

// Chicago's UTC offset, in ms, at an instant (-6h in winter, -5h in summer).
function chicagoOffsetMsAt(ms: number): number {
  const parts = chicagoParts.formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wallAsUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

// Chicago wall-clock time -> epoch ms. The offset is looked up at the instant
// itself, not at noon that day like scrapers/helpers.ts chicagoOffset() does:
// at midnight on the March DST day, noon's offset is an hour off, which would
// file a midnight start under the previous evening.
function chicagoWallTimeToMs(y: number, mo: number, d: number, h: number, mi: number, s: number) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const guess = wall - chicagoOffsetMsAt(wall);
  // Second pass for the hours either side of a DST switch, where the offset
  // at the guess differs from the offset at the naive wall time.
  return wall - chicagoOffsetMsAt(guess);
}

function toIso(ms: number, raw: string): string {
  // toISOString throws RangeError on NaN, but the message ("Invalid time
  // value") doesn't say which value. Name it.
  if (!Number.isFinite(ms)) throw new RangeError(`unreadable event datetime: "${raw}"`);
  return new Date(ms).toISOString();
}

/**
 * Converts any datetime a scraper or the create form produces to the stored
 * format. `edge` only matters for a bare date: the start of that day in Chicago,
 * or its last second. Throws RangeError on anything unreadable -- an event with
 * an unknown start should be rejected, not stored as a string that silently
 * fails every comparison.
 */
export function toStoredEventDatetime(raw: string, edge: 'start' | 'end' = 'start'): string {
  const value = raw.trim();

  const dateOnly = value.match(DATE_ONLY);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly.map(Number);
    const ms =
      edge === 'start'
        ? chicagoWallTimeToMs(y, mo, d, 0, 0, 0)
        : chicagoWallTimeToMs(y, mo, d, 23, 59, 59);
    return toIso(ms, raw);
  }

  const zoneless = value.match(ZONELESS);
  if (zoneless) {
    const [, y, mo, d, h, mi, s] = zoneless.map((part) => Number(part ?? 0));
    return toIso(chicagoWallTimeToMs(y, mo, d, h, mi, s), raw);
  }

  return toIso(Date.parse(value), raw);
}

/**
 * Start and end together, as ingest and the create/edit routes store them.
 *
 * - The start must parse; otherwise this throws.
 * - An end that doesn't parse, or falls before the start, is dropped rather
 *   than failing the whole event: the end is optional everywhere else.
 * - An all-day event (bare start date) with no end ends at the close of its
 *   day, so "Upcoming" keeps it until the day is over instead of hiding it at
 *   midnight.
 */
export function toStoredEventTiming(
  start: string,
  end: string | null | undefined,
): { startDatetime: string; endDatetime: string | null } {
  const startDatetime = toStoredEventDatetime(start, 'start');

  let endDatetime: string | null = null;
  if (end && end.trim()) {
    try {
      endDatetime = toStoredEventDatetime(end, 'end');
    } catch {
      endDatetime = null;
    }
  } else if (DATE_ONLY.test(start.trim())) {
    endDatetime = toStoredEventDatetime(start, 'end');
  }

  if (endDatetime !== null && endDatetime < startDatetime) endDatetime = null;
  return { startDatetime, endDatetime };
}
