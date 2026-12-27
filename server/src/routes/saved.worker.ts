// Saved-events (bookmark) routes for Cloudflare Worker
import { Hono } from 'hono';
import { blockedAuthorFilter } from '../lib/blocks';
import { EVENT_NOT_HIDDEN, isHiddenState } from '../lib/moderation/visibility';
import { NOT_DRAFT_CONDITION } from '../lib/eventVisibility';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';
import { REPORT_HIDE_THRESHOLD } from './events.worker';

export const savedRoutes = new Hono<{ Bindings: Env }>();

// GET /saved -- list the current user's saved/bookmarked events
savedRoutes.get('/', async (c) => {
  const authUser = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!authUser) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, authUser.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  // Blocking (LOOP-180). An event saved before the block was placed is still
  // in this table afterwards, so without the filter the bookmark list is a way
  // back to a blocked person's event. The saved_events ROW is deliberately
  // left alone — it's the caller's own bookmark, and un-blocking should
  // restore the event rather than reveal that it was thrown away.
  const blocked = blockedAuthorFilter(userId);

  const { results } = await c.env.DB.prepare(
    `SELECT e.*, o.profile_picture as org_profile_picture
     FROM saved_events s
     JOIN events e ON e.id = s.event_id
     LEFT JOIN organizations o ON e.host_organization_id = o.id
     WHERE s.user_id = ?
       -- Defence in depth (LOOP-360): POST below refuses to save a draft, but
       -- a bookmark list is a public-facing read and must not depend on that.
       AND ${NOT_DRAFT_CONDITION}
       -- Hidden by moderation (LOOP-402).
       AND ${EVENT_NOT_HIDDEN}
       -- Deleted by its host (DELETE /events/:id sets status = 'cancelled',
       -- LOOP-277). The delete modal promises savers "will no longer see it",
       -- and the event page now 404s for them, so a card left here would open
       -- onto "not found". COALESCE: status is nullable (eventVisibility.ts).
       AND COALESCE(e.status, 'active') <> 'cancelled'
       -- Reported: by the caller, or by enough people that it is hidden from
       -- everyone. Same two rules as loadCandidates in feed.worker.ts and GET
       -- /events/:id, which already 404s these -- without them here, reporting
       -- an event you had saved left it in your Saved list.
       AND (SELECT COUNT(*) FROM event_reports er WHERE er.event_id = e.id) < ?
       AND NOT EXISTS (
         SELECT 1 FROM event_reports er2 WHERE er2.event_id = e.id AND er2.user_id = ?
       )
     ${blocked.sql}
     ORDER BY e.start_datetime ASC`,
  )
    // Positional: s.user_id, the two report binds, then the block filter's.
    // The saved_events rows themselves are left alone, as with blocking above.
    .bind(userId, REPORT_HIDE_THRESHOLD, userId, ...blocked.params)
    .all();

  return c.json({ events: results });
});

// POST /saved/:eventId -- bookmark an event
savedRoutes.post('/:eventId', async (c) => {
  const authUser = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!authUser) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, authUser.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const eventId = parseInt(c.req.param('eventId'), 10);
  if (isNaN(eventId)) return c.json({ error: 'INVALID_EVENT_ID' }, 400);

  // A draft is not saveable (LOOP-360): same 404 as a missing id.
  const event = await c.env.DB.prepare('SELECT status, moderation_state FROM events WHERE id = ?')
    .bind(eventId)
    .first<{ status: string | null; moderation_state: string }>();
  if (!event || event.status === 'draft' || isHiddenState(event.moderation_state))
    return c.json({ error: 'EVENT_NOT_FOUND' }, 404);

  // One batch, so the bookmark and the counter commit together or not at all
  // (LOOP-353). `changes()` is what the statement just before touched: a
  // re-save inserts nothing and so doesn't inflate save_count.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO saved_events (user_id, event_id)
       VALUES (?, ?)
       ON CONFLICT(user_id, event_id) DO NOTHING`,
    ).bind(userId, eventId),
    c.env.DB.prepare(
      'UPDATE events SET save_count = save_count + 1 WHERE id = ? AND changes() > 0',
    ).bind(eventId),
  ]);

  return c.json({ saved: true });
});

// DELETE /saved/:eventId -- remove a bookmark
savedRoutes.delete('/:eventId', async (c) => {
  const authUser = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  if (!authUser) return c.json({ error: 'UNAUTHORIZED' }, 401);

  const userId = await getUserId(c.env.DB, authUser.email);
  if (!userId) return c.json({ error: 'USER_NOT_FOUND' }, 404);

  const eventId = parseInt(c.req.param('eventId'), 10);
  if (isNaN(eventId)) return c.json({ error: 'INVALID_EVENT_ID' }, 400);

  // Batched like the save above. Only decrements when a bookmark was actually
  // removed, so a repeat DELETE can't drive save_count negative.
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM saved_events WHERE user_id = ? AND event_id = ?').bind(
      userId,
      eventId,
    ),
    c.env.DB.prepare(
      'UPDATE events SET save_count = save_count - 1 WHERE id = ? AND changes() > 0',
    ).bind(eventId),
  ]);

  return c.json({ saved: false });
});
