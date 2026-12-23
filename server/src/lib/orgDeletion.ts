// Deleting an org (migration 0053).
//
// A deleted org keeps all of its rows and disappears from the app. Two things
// do the hiding:
//
//   1. blockDeletedOrgs answers 404 for every /orgs/:orgId route, whichever
//      file it lives in. A new per-org route is covered without doing anything.
//   2. Queries that LIST orgs, or that grant something from org_members outside
//      /orgs/:orgId (posting an event as the org, the door roster), add
//      `deleted_at IS NULL` themselves. A new one has to remember to.
//
// Undoing it is scripts/restore-org.sql, run by us: there is no button, since
// nobody can open the console of an org that is not there.

import type { MiddlewareHandler } from 'hono';
import type { Env } from '../worker';
import { SQL_NOW_ISO } from './eventDatetime';

export const blockDeletedOrgs: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const raw = c.req.param('orgId') ?? '';
  // "mine", "search" and the other named routes match this path too.
  if (/^\d+$/.test(raw)) {
    const gone = await c.env.DB.prepare(
      'SELECT 1 FROM organizations WHERE id = ? AND deleted_at IS NOT NULL',
    )
      .bind(Number(raw))
      .first();
    if (gone) return c.json({ error: 'ORG_NOT_FOUND' }, 404);
  }
  await next();
};

/**
 * Hide the org, cancel what it had coming up, and tell the people who were
 * going. One batch, so a failure leaves the org exactly as it was.
 *
 * Past events are left alone: they are in the history of whoever attended.
 * Cancelled rather than archived for the reason on DELETE /events/:id, that an
 * attendee has to be able to tell "called off" from "over".
 */
export async function deleteOrg(db: D1Database, orgId: number, userId: number): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE organizations
            SET deleted_at = datetime('now'), deleted_by_user_id = ?, updated_at = datetime('now')
          WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(userId, orgId),
    db
      .prepare(
        `UPDATE events
            SET status = 'cancelled', cancelled_with_org = 1, updated_at = datetime('now')
          WHERE host_organization_id = ?
            AND COALESCE(status, 'active') = 'active'
            AND COALESCE(end_datetime, start_datetime) >= ${SQL_NOW_ISO}`,
      )
      .bind(orgId),
    // One per person per series, not one per date: a weekly meeting saved for
    // the whole term would otherwise send fifteen. SQLite takes the bare
    // columns from the row that holds the MIN, so the notice names the next one.
    db
      .prepare(
        `INSERT INTO notifications (user_id, type, title, subtitle, thumbnail_url, event_id)
         SELECT user_id, 'event_cancelled', title, 'was cancelled by the host', image_url, id
           FROM (SELECT a.user_id, e.title, e.image_url, e.id, MIN(e.start_datetime)
                   FROM events e
                   JOIN (SELECT event_id, user_id FROM event_rsvps
                         UNION
                         SELECT event_id, user_id FROM saved_events) a ON a.event_id = e.id
                  WHERE e.host_organization_id = ? AND e.cancelled_with_org = 1
                  GROUP BY a.user_id, COALESCE('s' || e.series_id, 'e' || e.id))`,
      )
      .bind(orgId),
  ]);
}
