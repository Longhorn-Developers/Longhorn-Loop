// Point requests with photo proof (LOOP-373). Frames: Select a Point
// 10463:39927, Request Points 10463:40039 (member), Point Requests review
// 10463:42651 (console).
//
//   GET   /orgs/:orgId/me/point-requestable        member: what they can ask for
//   POST  /orgs/:orgId/point-requests              member: submit (multipart)
//   GET   /orgs/:orgId/point-requests?status=      org team: review queue
//   PATCH /orgs/:orgId/point-requests/:id {status} org team: approve / decline
//   GET   /orgs/:orgId/point-requests/:id/photo    requester or org team (first photo)
//   GET   /orgs/:orgId/point-requests/:id/photos/:photoId   same, any photo (0046)
//
// Mounted at /orgs beside orgRoutes and pointsRoutes (worker.ts); every path
// is /:orgId/<two or more segments>.
//
// WHAT IS REQUESTABLE. A past, live event of this org with a points category,
// where the member has no award and no request yet, and either
//   - the category is photo-proof (service, competitions: things a door QR
//     can't see), or
//   - the category is auto-checkin, the member RSVP'd (going or maybe) and
//     there is no check-in on record -- "Missed check-in": the scanner was
//     down, their phone died.
// Photo is required for photo-proof only (LOOP-359 brief default).
//
// WHO REVIEWS. The org team -- admins AND editors -- per the ticket: points
// for an event are event work, like check-in. Nobody reviews their own
// request (officers are members and can hold points), which would make the
// review meaningless.
//
// PHOTOS ARE NOT PUBLIC. They go to the same R2 bucket as event flyers, under
// orgs/{orgId}/point-requests/, through the shared putImageBytes -- but the
// key never leaves the server. Clients get a path to the photo route, which
// checks the caller is the requester or on the org's team. A proof photo is
// often of a person, at a place, and was shared with officers only.
//
// SEVERAL PHOTOS (migration 0046). Up to MAX_POINT_REQUEST_PHOTOS, sent as
// repeated multipart `photos` parts (an older build's single `photo` part is
// still read). Stored in org_point_request_photos in the order sent;
// photo_key keeps the first one so has_photo, photo_url and the /photo route
// mean what they meant to a pre-0046 client. Clients never send an R2 key or
// a photo id here -- every photo on a request was uploaded in that request
// by its requester -- so there is nothing to forge.

import { Hono } from 'hono';
import { parseStoredAvatarConfig } from '../../../shared/avatar';
import {
  isPointRequestStatus,
  MAX_POINT_REQUEST_PHOTO_BYTES,
  MAX_POINT_REQUEST_REASON,
  type PointRequestKind,
} from '../../../shared/orgPoints';
import {
  MAX_POINT_REQUEST_PHOTOS,
  photoCountProblem,
  type PhotoRef,
} from '../../../shared/orgPhotos';
import { SQL_NOW_ISO } from '../lib/eventDatetime';
import {
  deletePhotoObjects,
  formPhotos,
  photoIdsByOwner,
  photoKeyById,
  photosUploadProblem,
  presentedPhotoIds,
  putPhotos,
  replacePhotoRows,
  REQUEST_PHOTOS,
} from '../lib/photoSets';
import { insertNotifications } from '../lib/notifications';
import { pointsEnabled } from '../lib/orgPoints';
import type { Env } from '../worker';
import { resolveMembership } from './orgs.worker';
import { resolveOrgMember } from './points.worker';

export const pointRequestRoutes = new Hono<{ Bindings: Env }>();

export const POINT_REQUEST_DECIDED_NOTIFICATION = 'org_point_request_decided';
export const POINT_REQUEST_NEW_NOTIFICATION = 'org_point_request';

/**
 * Tell the org's officers -- admins AND editors, because the review queue is
 * the team's (any officer but the requester may decide) -- that a request is
 * waiting (LOOP-373). Never the requester: an officer can hold points too
 * (LOOP-359 brief) and can't review their own request, so pinging them about
 * it would be noise. Not gated by org_notification_settings: none of its
 * toggles is about this, and a queue nobody hears about is one nobody works.
 * One row per officer, through the batched insert.
 */
export async function notifyOfficersOfPointRequest(
  db: D1Database,
  orgId: number,
  requesterId: number,
  eventId: number,
  eventTitle: string,
): Promise<number> {
  const org = await db
    .prepare('SELECT name, profile_picture FROM organizations WHERE id = ?')
    .bind(orgId)
    .first<{ name: string; profile_picture: string | null }>();
  if (!org) return 0;
  const requester = await db
    .prepare('SELECT first_name, last_name FROM users WHERE id = ?')
    .bind(requesterId)
    .first<{ first_name: string | null; last_name: string | null }>();
  const name =
    [requester?.first_name, requester?.last_name].filter(Boolean).join(' ').trim() || 'Someone';
  const { results } = await db
    .prepare(
      `SELECT user_id FROM org_members
        WHERE org_id = ? AND role IN ('admin', 'editor') AND user_id <> ?
        ORDER BY user_id`,
    )
    .bind(orgId, requesterId)
    .all<{ user_id: number }>();
  return insertNotifications(
    db,
    (results ?? []).map((r) => ({
      userId: Number(r.user_id),
      type: POINT_REQUEST_NEW_NOTIFICATION,
      title: org.name,
      subtitle: `${name} requested points for ${eventTitle}`,
      avatarUrl: org.profile_picture,
      thumbnailUrl: null,
      eventId,
      orgId,
    })),
  );
}

type RequestableRow = {
  id: number;
  title: string;
  start_datetime: string | null;
  end_datetime: string | null;
  image_url: string | null;
  category_id: number;
  category_name: string;
  points: number;
  rule: 'auto_checkin' | 'photo_proof';
};

/**
 * Requestable events for one member (see the header), or just `eventId`.
 * Binds: userId x4, orgId, then eventId when given.
 */
async function requestableEvents(
  db: D1Database,
  orgId: number,
  userId: number,
  eventId: number | null = null,
): Promise<RequestableRow[]> {
  const { results } = await db
    .prepare(
      `SELECT e.id, e.title, e.start_datetime, e.end_datetime, e.image_url,
              c.id AS category_id, c.name AS category_name, c.points, c.rule
         FROM events e
         JOIN org_point_categories c
           ON c.id = e.point_category_id AND c.org_id = e.host_organization_id
        WHERE e.host_organization_id = ?
          AND e.status = 'active'
          AND COALESCE(NULLIF(e.end_datetime, ''), NULLIF(e.start_datetime, '')) < ${SQL_NOW_ISO}
          AND NOT EXISTS (SELECT 1 FROM org_point_ledger l
                           WHERE l.org_id = e.host_organization_id AND l.user_id = ?
                             AND l.event_id = e.id)
          AND NOT EXISTS (SELECT 1 FROM org_point_requests q
                           WHERE q.org_id = e.host_organization_id AND q.user_id = ?
                             AND q.event_id = e.id)
          AND (c.rule = 'photo_proof'
               OR (c.rule = 'auto_checkin'
                   AND EXISTS (SELECT 1 FROM event_rsvps r
                                WHERE r.event_id = e.id AND r.user_id = ?)
                   AND NOT EXISTS (SELECT 1 FROM event_attendance a
                                    WHERE a.event_id = e.id AND a.user_id = ?)))
          ${eventId === null ? '' : 'AND e.id = ?'}
        ORDER BY COALESCE(NULLIF(e.end_datetime, ''), e.start_datetime) DESC, e.id DESC
        LIMIT 100`,
    )
    .bind(orgId, userId, userId, userId, userId, ...(eventId === null ? [] : [eventId]))
    .all<RequestableRow>();
  return results ?? [];
}

const kindFor = (rule: string): PointRequestKind =>
  rule === 'photo_proof' ? 'photo_proof' : 'missed_checkin';

const REQUEST_SELECT = `
  SELECT q.id, q.org_id, q.user_id, q.event_id, q.kind, q.points, q.reason,
         q.photo_key IS NOT NULL AS has_photo, q.status, q.reviewed_by, q.reviewed_at,
         q.created_at,
         e.title AS event_title, e.start_datetime AS event_start,
         c.id AS category_id, c.name AS category_name, c.rule AS category_rule,
         u.first_name, u.last_name, u.email, u.avatar, u.avatar_config, u.profile_photo_url
    FROM org_point_requests q
    JOIN events e ON e.id = q.event_id
    JOIN users u ON u.id = q.user_id
    LEFT JOIN org_point_categories c ON c.id = q.category_id`;

/**
 * A request for the API. `withUser` for the team queue; a member's own list
 * omits it. `photoIds` is the request's child rows in order (photoIdsByOwner).
 */
function presentRequest(r: Record<string, unknown>, withUser: boolean, photoIds?: number[]) {
  const id = Number(r.id);
  const hasPhoto = Number(r.has_photo) === 1;
  const photos: PhotoRef[] = presentedPhotoIds(photoIds, hasPhoto).map((photoId) => ({
    id: photoId,
    url: `/orgs/${r.org_id}/point-requests/${id}/photos/${photoId}`,
  }));
  const base = {
    id,
    event: {
      id: Number(r.event_id),
      title: String(r.event_title ?? ''),
      start_datetime: (r.event_start as string | null) || null,
    },
    category: r.category_id
      ? { id: Number(r.category_id), name: String(r.category_name), rule: r.category_rule }
      : null,
    kind: r.kind as PointRequestKind,
    points: Number(r.points),
    reason: (r.reason as string | null) ?? null,
    has_photo: hasPhoto,
    // A path on this API, fetched with the Authorization header. Never the
    // R2 key or a public URL (see header). The first photo, for pre-0046
    // clients; `photos` is the whole set.
    photo_url: hasPhoto ? `/orgs/${r.org_id}/point-requests/${id}/photo` : null,
    photos,
    status: r.status as string,
    created_at: r.created_at as string,
    reviewed_at: (r.reviewed_at as string | null) ?? null,
    reviewed_by: r.reviewed_by === null ? null : Number(r.reviewed_by),
  };
  if (!withUser) return base;
  return {
    ...base,
    user: {
      id: Number(r.user_id),
      first_name: String(r.first_name ?? ''),
      last_name: String(r.last_name ?? ''),
      email: String(r.email ?? ''),
      avatar: (r.avatar as number | null) ?? null,
      avatar_config: parseStoredAvatarConfig(r.avatar_config),
      profile_photo_url: (r.profile_photo_url as string | null) ?? null,
    },
  };
}

/** presentRequest over many rows, with one photo query for all of them. */
async function presentRequests(db: D1Database, rows: Record<string, unknown>[], withUser: boolean) {
  const ids = await photoIdsByOwner(
    db,
    REQUEST_PHOTOS,
    rows.map((r) => Number(r.id)),
  );
  return rows.map((r) => presentRequest(r, withUser, ids.get(Number(r.id))));
}

// GET /orgs/:orgId/me/point-requestable
//
// { enabled, events: [{event, category, kind, photo_required}], requests }
// `requests` is the member's own history in this org, newest first, so Your
// Points can show "Pending" / "Declined" without a second call.
pointRequestRoutes.get('/:orgId/me/point-requestable', async (c) => {
  const me = await resolveOrgMember(c);
  if (!me.ok) return c.json({ error: me.error }, me.status);
  if (!(await pointsEnabled(c.env.DB, me.orgId))) {
    return c.json({ enabled: false, events: [], requests: [] });
  }

  const rows = await requestableEvents(c.env.DB, me.orgId, me.userId);
  const { results: mine } = await c.env.DB.prepare(
    `${REQUEST_SELECT} WHERE q.org_id = ? AND q.user_id = ? ORDER BY q.created_at DESC, q.id DESC`,
  )
    .bind(me.orgId, me.userId)
    .all<Record<string, unknown>>();

  return c.json({
    enabled: true,
    events: rows.map((r) => ({
      event: {
        id: Number(r.id),
        title: r.title,
        start_datetime: r.start_datetime || null,
        end_datetime: r.end_datetime,
        image_url: r.image_url,
      },
      category: {
        id: Number(r.category_id),
        name: r.category_name,
        points: Number(r.points),
        rule: r.rule,
      },
      kind: kindFor(r.rule),
      photo_required: r.rule === 'photo_proof',
    })),
    requests: await presentRequests(c.env.DB, mine ?? [], false),
  });
});

/** event_id, reason and the photos (see the header), from multipart or JSON. */
async function readSubmission(request: Request): Promise<{
  eventId: unknown;
  reason: unknown;
  photos: File[];
} | null> {
  const type = request.headers.get('Content-Type') ?? '';
  if (type.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    if (!form) return null;
    return {
      eventId: form.get('event_id'),
      reason: form.get('reason'),
      photos: formPhotos(form, ['photos', 'photo']),
    };
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  return { eventId: b.event_id, reason: b.reason, photos: [] };
}

// POST /orgs/:orgId/point-requests  (multipart: event_id, reason?, photos*)
//
// 201 { request }. JSON is accepted too, for a missed check-in with no photo.
// Errors: 409 POINTS_DISABLED, 409 ALREADY_REQUESTED, 409 NOT_REQUESTABLE,
// 400 VALIDATION_ERROR { fields: { event_id | reason | photo | photos } } --
// `photo` for a missing or unstorable photo (the pre-0046 key), `photos` for
// more than MAX_POINT_REQUEST_PHOTOS. The count is checked with the other
// fields, before any lookup or upload, so an oversized request costs nothing.
pointRequestRoutes.post('/:orgId/point-requests', async (c) => {
  const me = await resolveOrgMember(c);
  if (!me.ok) return c.json({ error: me.error }, me.status);
  const db = c.env.DB;
  if (!(await pointsEnabled(db, me.orgId))) return c.json({ error: 'POINTS_DISABLED' }, 409);

  const sub = await readSubmission(c.req.raw);
  if (!sub) return c.json({ error: 'INVALID_BODY' }, 400);
  const fields: Record<string, string> = {};

  const eventId = Number(sub.eventId);
  if (!Number.isSafeInteger(eventId) || eventId <= 0) fields.event_id = 'Required';
  let reason: string | null = null;
  if (sub.reason !== null && sub.reason !== undefined) {
    if (typeof sub.reason !== 'string') fields.reason = 'Must be text';
    else {
      reason = sub.reason.trim() || null;
      if (reason && reason.length > MAX_POINT_REQUEST_REASON) {
        fields.reason = `Must be ${MAX_POINT_REQUEST_REASON} characters or fewer`;
      }
    }
  }
  const countProblem = photoCountProblem(sub.photos.length, MAX_POINT_REQUEST_PHOTOS);
  if (countProblem) fields.photos = countProblem;
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  const existing = await db
    .prepare('SELECT id FROM org_point_requests WHERE org_id = ? AND user_id = ? AND event_id = ?')
    .bind(me.orgId, me.userId, eventId)
    .first();
  if (existing) return c.json({ error: 'ALREADY_REQUESTED' }, 409);

  const [target] = await requestableEvents(db, me.orgId, me.userId, eventId);
  if (!target) return c.json({ error: 'NOT_REQUESTABLE' }, 409);

  if (target.rule === 'photo_proof' && sub.photos.length === 0) {
    return c.json({ error: 'VALIDATION_ERROR', fields: { photo: 'A photo is required' } }, 400);
  }
  // Every file is checked before any is stored: one bad file fails the
  // request without leaving the good ones behind in R2.
  const problem = photosUploadProblem(
    c.env.EVENT_IMAGES,
    sub.photos,
    MAX_POINT_REQUEST_PHOTO_BYTES,
  );
  if (problem) return c.json({ error: 'VALIDATION_ERROR', fields: { photo: problem } }, 400);

  const photoKeys =
    sub.photos.length > 0
      ? await putPhotos(c.env.EVENT_IMAGES!, `orgs/${me.orgId}/point-requests`, sub.photos, {
          orgId: String(me.orgId),
          userId: String(me.userId),
        })
      : [];
  // Mirrors position 0 (see the header).
  const photoKey = photoKeys[0] ?? null;

  let insertedId: number;
  try {
    const res = await db
      .prepare(
        `INSERT INTO org_point_requests
           (org_id, user_id, event_id, category_id, kind, points, reason, photo_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        me.orgId,
        me.userId,
        eventId,
        target.category_id,
        kindFor(target.rule),
        Number(target.points),
        reason,
        photoKey,
      )
      .run();
    insertedId = Number(res.meta.last_row_id);
    // After the parent (the rows need its id). Not one batch with it for
    // the reason createOrgPost gives: last_row_id is needed first.
    if (photoKeys.length > 0) {
      await db.batch(replacePhotoRows(db, REQUEST_PHOTOS, insertedId, photoKeys));
    }
  } catch (err) {
    // A double tap: the UNIQUE (org, user, event) caught the second insert.
    // Drop the photos it uploaded so they aren't orphaned in the bucket.
    await deletePhotoObjects(c.env.EVENT_IMAGES, photoKeys);
    if (String(err).includes('UNIQUE')) return c.json({ error: 'ALREADY_REQUESTED' }, 409);
    throw err;
  }

  // After the request is committed, and never failing it: the request is
  // recorded, and a 500 here would make the member submit (and upload) again.
  try {
    await notifyOfficersOfPointRequest(db, me.orgId, me.userId, eventId, target.title);
  } catch (err) {
    console.error(`[points] new-request notification failed for request ${insertedId}:`, err);
  }

  const row = await db
    .prepare(`${REQUEST_SELECT} WHERE q.id = ?`)
    .bind(insertedId)
    .first<Record<string, unknown>>();
  const [request] = await presentRequests(db, [row!], false);
  return c.json({ request }, 201);
});

// GET /orgs/:orgId/point-requests?status=pending|approved|declined|all
//
// The review queue (default pending), oldest first for pending -- first come,
// first reviewed -- and newest first otherwise. counts ignore the filter.
pointRequestRoutes.get('/:orgId/point-requests', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);

  const raw = c.req.query('status') ?? 'pending';
  if (raw !== 'all' && !isPointRequestStatus(raw)) {
    return c.json(
      { error: 'INVALID_STATUS', valid: ['pending', 'approved', 'declined', 'all'] },
      400,
    );
  }
  const filter = raw === 'all' ? '' : 'AND q.status = ?';
  const order = raw === 'pending' ? 'q.created_at ASC, q.id ASC' : 'q.created_at DESC, q.id DESC';
  const { results } = await c.env.DB.prepare(
    `${REQUEST_SELECT} WHERE q.org_id = ? ${filter} ORDER BY ${order} LIMIT 500`,
  )
    .bind(team.orgId, ...(raw === 'all' ? [] : [raw]))
    .all<Record<string, unknown>>();

  const counts = await c.env.DB.prepare(
    `SELECT status, COUNT(*) AS n FROM org_point_requests WHERE org_id = ? GROUP BY status`,
  )
    .bind(team.orgId)
    .all<{ status: string; n: number }>();
  const byStatus = { pending: 0, approved: 0, declined: 0 } as Record<string, number>;
  for (const r of counts.results ?? []) byStatus[r.status] = Number(r.n);

  return c.json({
    requests: await presentRequests(c.env.DB, results ?? [], true),
    counts: byStatus,
    viewer_user_id: team.userId,
  });
});

// PATCH /orgs/:orgId/point-requests/:id { status: 'approved' | 'declined' }
//
// One decision per request: 409 ALREADY_REVIEWED after the first. Approval
// writes the ledger (source 'request', the snapshot points) in the SAME batch
// as the status change, each conditioned on status = 'pending', so two
// officers approving at once award once. If the member already holds an award
// for the event (an officer checked them in after all), the ledger's UNIQUE
// keeps that one and points_awarded is 0.
pointRequestRoutes.patch('/:orgId/point-requests/:requestId', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const db = c.env.DB;

  const requestId = Number(c.req.param('requestId'));
  if (!Number.isSafeInteger(requestId) || requestId <= 0) {
    return c.json({ error: 'INVALID_REQUEST_ID' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const status = body && typeof body === 'object' ? (body as { status?: unknown }).status : null;
  if (status !== 'approved' && status !== 'declined') {
    return c.json(
      { error: 'VALIDATION_ERROR', fields: { status: "Must be 'approved' or 'declined'" } },
      400,
    );
  }

  const request = await db
    .prepare(
      `SELECT q.user_id, q.status, q.points, e.title, o.name AS org_name, o.profile_picture,
              q.event_id
         FROM org_point_requests q
         JOIN events e ON e.id = q.event_id
         JOIN organizations o ON o.id = q.org_id
        WHERE q.id = ? AND q.org_id = ?`,
    )
    .bind(requestId, team.orgId)
    .first<Record<string, unknown>>();
  if (!request) return c.json({ error: 'REQUEST_NOT_FOUND' }, 404);
  if (Number(request.user_id) === team.userId) {
    return c.json({ error: 'CANNOT_REVIEW_OWN_REQUEST' }, 403);
  }
  if (request.status !== 'pending') return c.json({ error: 'ALREADY_REVIEWED' }, 409);
  if (status === 'approved' && !(await pointsEnabled(db, team.orgId))) {
    return c.json({ error: 'POINTS_DISABLED' }, 409);
  }

  const statements: D1PreparedStatement[] = [];
  if (status === 'approved') {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO org_point_ledger
             (org_id, user_id, event_id, category_id, points, source, awarded_by)
           SELECT org_id, user_id, event_id, category_id, points, 'request', ?
             FROM org_point_requests WHERE id = ? AND status = 'pending'`,
        )
        .bind(team.userId, requestId),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE org_point_requests SET status = ?, reviewed_by = ?, reviewed_at = ${SQL_NOW_ISO}
          WHERE id = ? AND status = 'pending'`,
      )
      .bind(status, team.userId, requestId),
  );
  const results = (await db.batch(statements)) as { meta: { changes?: number } }[];
  const updated = results[results.length - 1];
  if ((updated?.meta?.changes ?? 0) === 0) return c.json({ error: 'ALREADY_REVIEWED' }, 409);
  const pointsAwarded = status === 'approved' && (results[0]?.meta?.changes ?? 0) > 0;

  // Tell the member. After the decision is committed and never able to undo
  // it: a failed notification costs the ping, not the points.
  try {
    const points = Number(request.points);
    await insertNotifications(db, [
      {
        userId: Number(request.user_id),
        type: POINT_REQUEST_DECIDED_NOTIFICATION,
        title: String(request.org_name ?? ''),
        subtitle:
          status === 'approved'
            ? `Your points request for ${request.title} was approved (+${points} pts)`
            : `Your points request for ${request.title} was declined`,
        avatarUrl: (request.profile_picture as string | null) ?? null,
        thumbnailUrl: null,
        eventId: Number(request.event_id),
        orgId: team.orgId,
      },
    ]);
  } catch (err) {
    console.error(`[points] decision notification failed for request ${requestId}:`, err);
  }

  const row = await db
    .prepare(`${REQUEST_SELECT} WHERE q.id = ?`)
    .bind(requestId)
    .first<Record<string, unknown>>();
  const [presented] = await presentRequests(db, [row!], true);
  return c.json({
    request: presented,
    points_awarded: pointsAwarded ? Number(request.points) : 0,
  });
});

/**
 * The R2 key of one photo on a request, if the caller may see it: the
 * requester or the org's team. `photoId` null = the first photo (the pre-0046
 * /photo route). Otherwise the refusal to send -- 404 (not 403) for anyone
 * else, so a request id says nothing about whether it exists.
 */
async function requestPhotoKey(
  c: Parameters<typeof resolveMembership>[0],
  photoId: number | null,
): Promise<{ key: string } | { status: 400 | 401 | 404; error: string }> {
  const member = await resolveOrgMember(c);
  const team = await resolveMembership(c);
  if (!member.ok && !team.ok) {
    const failure = !team.ok ? team : member;
    if (failure.status === 401 || failure.status === 400) {
      return { status: failure.status, error: failure.error };
    }
  }
  const viewerId = team.ok ? team.userId : member.ok ? member.userId : null;
  const orgId = team.ok ? team.orgId : member.ok ? member.orgId : null;
  const requestId = Number(c.req.param('requestId'));
  const notFound = { status: 404 as const, error: 'NOT_FOUND' };
  if (viewerId === null || orgId === null || !Number.isSafeInteger(requestId)) return notFound;

  const row = await c.env.DB.prepare(
    'SELECT user_id, photo_key FROM org_point_requests WHERE id = ? AND org_id = ?',
  )
    .bind(requestId, orgId)
    .first<{ user_id: number; photo_key: string | null }>();
  const allowed = row && (team.ok || Number(row.user_id) === viewerId);
  if (!row || !allowed) return notFound;
  // Scoped to THIS request: a photo id from another request (even the
  // caller's own) is not found here.
  const key =
    photoId === null
      ? row.photo_key
      : await photoKeyById(c.env.DB, REQUEST_PHOTOS, requestId, photoId, row.photo_key);
  return key ? { key } : notFound;
}

async function serveRequestPhoto(bucket: R2Bucket | undefined, key: string): Promise<Response> {
  if (!bucket) return Response.json({ error: 'STORAGE_UNAVAILABLE' }, { status: 503 });
  const object = await bucket.get(key);
  if (!object) return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
      'Cache-Control': 'private, max-age=300',
    },
  });
}

// GET /orgs/:orgId/point-requests/:id/photo -- the first photo (pre-0046).
//
// The requester or the org's team; anyone else is 404. private caching only.
pointRequestRoutes.get('/:orgId/point-requests/:requestId/photo', async (c) => {
  const found = await requestPhotoKey(c, null);
  if (!('key' in found)) return c.json({ error: found.error }, found.status);
  return serveRequestPhoto(c.env.EVENT_IMAGES, found.key);
});

// GET /orgs/:orgId/point-requests/:id/photos/:photoId -- any photo, by the id
// in the request's `photos` list. Same audience as above.
pointRequestRoutes.get('/:orgId/point-requests/:requestId/photos/:photoId', async (c) => {
  const photoId = Number(c.req.param('photoId'));
  if (!Number.isSafeInteger(photoId) || photoId < 0) return c.json({ error: 'NOT_FOUND' }, 404);
  const found = await requestPhotoKey(c, photoId);
  if (!('key' in found)) return c.json({ error: found.error }, found.status);
  return serveRequestPhoto(c.env.EVENT_IMAGES, found.key);
});
