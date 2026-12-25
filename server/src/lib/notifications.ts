// The shared notification creator (LOOP-306, batching from LOOP-344).
//
// Notification rows are written through here, so that there is one place to
// hang delivery off (push, LOOP-342) instead of a column list per call site.
//
//   createNotification      one row, written now
//   insertNotifications     many rows, written now, in one batch
//   notificationStatement   one row as a statement, for a caller whose row has
//                           to commit or roll back with its own writes
//
// The exceptions are lib/orgDeletion.ts and the reminder job in worker.ts,
// which derive their recipients and rows in a single INSERT ... SELECT.
//
// SETTINGS are not checked here. Each caller's recipient query already applies
// the ones that exist, joined against the data it is selecting from.
//
// CHUNKING. D1 caps a statement at 100 bound parameters (the same limit the feed
// works around in lib/scoring.ts). Eight columns per row (org_id joined in
// LOOP-367) at 12 rows is 96 -- still legal, with no room left: a NINTH column
// must drop this to 11 rows (99), or the fan-out 500s on the first chunk.

export type NotificationRow = {
  userId: number;
  type: string;
  title: string;
  subtitle: string | null;
  avatarUrl: string | null;
  thumbnailUrl: string | null;
  eventId: number | null;
  /**
   * The org the row is about (LOOP-367, migration 0038). Required rather than
   * optional so every new caller has to decide: the client opens the org by
   * this id, and a row that silently omits it falls back to a by-name lookup.
   */
  orgId: number | null;
};

const COLUMNS = 'user_id, type, title, subtitle, avatar_url, thumbnail_url, event_id, org_id';
const COLUMNS_PER_ROW = 8;
export const NOTIFICATION_ROWS_PER_STATEMENT = 12;

function values(r: NotificationRow) {
  return [r.userId, r.type, r.title, r.subtitle, r.avatarUrl, r.thumbnailUrl, r.eventId, r.orgId];
}

const ONE_ROW = Array(COLUMNS_PER_ROW).fill('?').join(', ');

/**
 * One notification as an unexecuted statement, to put in the caller's batch.
 *
 * `onlyIf` is a SELECT that must return a row for the notification to be
 * written, so a guarded write that matched nothing doesn't announce itself.
 */
export function notificationStatement(
  db: D1Database,
  row: NotificationRow,
  onlyIf?: { sql: string; params: unknown[] },
): D1PreparedStatement {
  if (!onlyIf) {
    return db
      .prepare(`INSERT INTO notifications (${COLUMNS}) VALUES (${ONE_ROW})`)
      .bind(...values(row));
  }
  return db
    .prepare(
      `INSERT INTO notifications (${COLUMNS}) SELECT ${ONE_ROW} WHERE EXISTS (${onlyIf.sql})`,
    )
    .bind(...values(row), ...onlyIf.params);
}

/** Write one notification. */
export async function createNotification(db: D1Database, row: NotificationRow): Promise<void> {
  await notificationStatement(db, row).run();
}

/**
 * Insert every row, NOTIFICATION_ROWS_PER_STATEMENT at a time, in one D1 batch.
 *
 * One batch rather than awaiting each chunk: D1 runs a batch as a single
 * transaction, so a failure part way through a fan-out leaves nobody notified
 * rather than the first 36 followers notified and the rest not -- a partial
 * send is impossible to retry without double-notifying the ones who got it.
 */
export async function insertNotifications(
  db: D1Database,
  rows: readonly NotificationRow[],
): Promise<number> {
  if (rows.length === 0) return 0;

  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += NOTIFICATION_ROWS_PER_STATEMENT) {
    const chunk = rows.slice(i, i + NOTIFICATION_ROWS_PER_STATEMENT);
    const placeholders = chunk.map(() => `(${Array(COLUMNS_PER_ROW).fill('?').join(', ')})`);
    const params = chunk.flatMap(values);
    statements.push(
      db
        .prepare(
          `INSERT INTO notifications (${COLUMNS})
           VALUES ${placeholders.join(', ')}`,
        )
        .bind(...params),
    );
  }

  await db.batch(statements);
  return rows.length;
}

const chicagoEventDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * "Fri, Dec 5, 6:00 PM" in Austin time.
 *
 * Explicitly Chicago: the Worker runs in UTC, and an evening event formatted in
 * the Worker's zone reads as the next morning. Returns null for anything that
 * does not parse, so a bad row costs the date, not the notification.
 */
export function formatEventDateForNotification(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return chicagoEventDate.format(date);
}
