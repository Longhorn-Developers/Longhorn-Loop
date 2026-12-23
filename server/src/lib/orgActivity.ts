// Which orgs count as active, and so appear in the org lists.
//
// Quiet orgs are only left out of the lists people browse (GET /orgs/search
// without a ?q=, and the category counts). Their rows stay, their pages still
// open, and typing a name still finds them. Search has to: it is also how an
// officer finds their org to claim it, and claiming is what makes a quiet org
// show up again.

/** A year, so summers and once-a-semester orgs don't drop out. */
export const ORG_ACTIVE_DAYS = 365;

const SINCE = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${ORG_ACTIVE_DAYS} days')`;

/**
 * SQL condition for "this org is active". `alias` is the organizations table's
 * name in the query around it.
 *
 * Besides a HornsLink event in the past year, two things count:
 *   - someone runs it on Loop (verified, or it has an admin). Plenty of real
 *     orgs never post on HornsLink, Longhorn Developers among them.
 *   - it hosts an event we hold that is still to come or recent. That covers
 *     events made in Loop, and new ones the daily job hasn't counted yet.
 *
 * The last line lets everyone through until the daily job has run once.
 * Without it the directory would be nearly empty from the moment the migration
 * is applied until the next morning, and always on a local database.
 */
export function orgIsActiveSql(alias: string): string {
  return `(
    ${alias}.last_event_at >= ${SINCE}
    OR ${alias}.verified = 1
    OR EXISTS (SELECT 1 FROM org_members am
                WHERE am.org_id = ${alias}.id AND am.role = 'admin')
    OR EXISTS (SELECT 1 FROM events ae
                WHERE ae.host_organization_id = ${alias}.id
                  AND ae.status = 'active'
                  AND ae.start_datetime >= ${SINCE})
    OR NOT EXISTS (SELECT 1 FROM organizations seen WHERE seen.last_event_at IS NOT NULL)
  )`;
}

/** Saves when each org last hosted. Never moves a date backwards. */
export async function saveLastEventDates(
  db: D1Database,
  lastEventByOrg: ReadonlyMap<number, string>,
): Promise<void> {
  if (lastEventByOrg.size === 0) return;
  // One batch, so the first run can't stop halfway and hide the orgs it hadn't
  // reached. A batch also counts as a single query against D1's limit.
  await db.batch(
    [...lastEventByOrg].map(([orgId, at]) =>
      db
        .prepare(
          `UPDATE organizations SET last_event_at = ?
            WHERE id = ? AND (last_event_at IS NULL OR last_event_at < ?)`,
        )
        .bind(at, orgId, at),
    ),
  );
}

/** Whether any org has a date yet, i.e. whether the first full year was read. */
export async function hasLastEventDates(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS found FROM organizations WHERE last_event_at IS NOT NULL LIMIT 1`)
    .first();
  return row !== null;
}
