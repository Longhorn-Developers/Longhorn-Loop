// Batched notification inserts (LOOP-344).
//
// Every notification in the codebase before this was one INSERT per row, which
// is fine for a reminder or an invite (one recipient) and not fine for a fan-out
// to an org's followers, where a popular org has hundreds. One statement per
// follower is hundreds of D1 round trips inside a request the poster is waiting
// on.
//
// RELATIONSHIP TO LOOP-306. That ticket owns the shared notification creator
// (settings checks, mark-as-read, one helper for every call site). It had not
// landed when this was written, and LOOP-344 needed batching now. This is
// deliberately only the write half -- no settings logic, which belongs to each
// caller's own recipient query -- so LOOP-306 can absorb it or wrap it without
// untangling policy from storage.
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

const COLUMNS_PER_ROW = 8;
export const NOTIFICATION_ROWS_PER_STATEMENT = 12;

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
    const params = chunk.flatMap((r) => [
      r.userId,
      r.type,
      r.title,
      r.subtitle,
      r.avatarUrl,
      r.thumbnailUrl,
      r.eventId,
      r.orgId,
    ]);
    statements.push(
      db
        .prepare(
          `INSERT INTO notifications
             (user_id, type, title, subtitle, avatar_url, thumbnail_url, event_id, org_id)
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
