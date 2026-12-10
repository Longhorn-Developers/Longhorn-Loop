// Org files library (LOOP-364). Frame: Files 10463:42321, and the Files
// section on the org page (LOOP-359 brief: "Files show in a Files section on
// the org page, filtered by audience").
//
//   POST   /orgs/:orgId/files                 team: upload (multipart)
//   GET    /orgs/:orgId/files?kind=&q=        anyone: list, filtered to the
//                                             caller's audience
//   PATCH  /orgs/:orgId/files/:fileId         team: { name?, audience?, kind? }
//   DELETE /orgs/:orgId/files/:fileId         team
//   GET    /orgs/:orgId/files/:fileId/download  anyone allowed by audience
//
// Mounted at /orgs beside orgRoutes (worker.ts); every path is
// /:orgId/files..., so nothing here can shadow an orgRoutes path.
//
// WHO MANAGES. The officer team, admins AND editors: the brief's fixed
// permissions give editors "Events, check-in, updates, files".
//
// ONE LIST ENDPOINT FOR EVERYONE. The console and the org page read the same
// route; what differs is which audiences the caller can see
// (shared/orgFiles.ts visibleAudiences). Signed-out callers are allowed and
// see public files only -- the org page itself is public.
//
// NEVER A PUBLIC URL. Files go to the EVENT_IMAGES bucket under
// orgs/{orgId}/files/{uuid}, but unlike flyers the key never leaves the
// server. download_url is a path on this API, and the download route looks the
// audience up again on every request, so a member who leaves, or a file moved
// from Members to Officers, stops being downloadable at once -- a URL handed
// out earlier keeps no access. Anything the caller may not see is a 404, not
// a 403, so a file id says nothing about whether the file exists.

import { Hono } from 'hono';
import {
  cleanFileName,
  defaultFileKind,
  FILE_AUDIENCES,
  FILE_KINDS,
  isFileAudience,
  isFileKind,
  MAX_ORG_FILE_BYTES,
  resolveOrgFileMime,
  visibleAudiences,
  type FileAudience,
} from '../../../shared/orgFiles';
import { SQL_NOW_ISO } from '../lib/eventDatetime';
import { isFileLike } from '../lib/images';
import { getAuthUser, getUserId } from '../lib/utils';
import type { Env } from '../worker';
import { resolveMembership } from './orgs.worker';

export const orgFileRoutes = new Hono<{ Bindings: Env }>();

type Ctx = {
  req: { header: (k: string) => string | undefined; param: (k: string) => string };
  env: Env;
};

export type FileViewer = {
  orgId: number;
  userId: number | null;
  level: 'officer' | 'member' | 'public';
};

/**
 * Who is looking, for audience checks. Auth is optional: a missing or bad
 * token is a public viewer, not a 401, because public files are for anyone
 * who can see the org page. 404 when the org doesn't exist.
 *
 * Exported for the post routes (LOOP-372), which attach a file to an update
 * and must not let an update leak a file its readers can't open.
 */
export async function resolveFileViewer(
  c: Ctx,
): Promise<{ ok: true; viewer: FileViewer } | { ok: false; status: 400 | 404; error: string }> {
  const orgId = Number(c.req.param('orgId'));
  if (!Number.isSafeInteger(orgId) || orgId <= 0) {
    return { ok: false, status: 400, error: 'INVALID_ORG_ID' };
  }
  const db = c.env.DB;
  const org = await db.prepare('SELECT id FROM organizations WHERE id = ?').bind(orgId).first();
  if (!org) return { ok: false, status: 404, error: 'ORG_NOT_FOUND' };

  const auth = await getAuthUser(c.req.header('Authorization'), c.env.JWT_SECRET);
  const userId = auth ? await getUserId(db, auth.email) : null;
  if (!userId) return { ok: true, viewer: { orgId, userId: null, level: 'public' } };

  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM org_members WHERE org_id = ? AND user_id = ?) AS officer,
              EXISTS (SELECT 1 FROM org_memberships
                       WHERE org_id = ? AND user_id = ? AND status = 'active') AS member`,
    )
    .bind(orgId, userId, orgId, userId)
    .first<{ officer: number; member: number }>();
  const level =
    Number(row?.officer) === 1 ? 'officer' : Number(row?.member) === 1 ? 'member' : 'public';
  return { ok: true, viewer: { orgId, userId, level } };
}

const FILE_SELECT = `
  SELECT f.id, f.org_id, f.name, f.mime, f.size_bytes, f.kind, f.audience, f.uploaded_by,
         f.created_at, f.updated_at, u.first_name, u.last_name
    FROM org_files f
    LEFT JOIN users u ON u.id = f.uploaded_by`;

/**
 * A file for the API. The R2 key is never included. The uploader's name is
 * for the team only: on the org page a file is the org's, not a person's.
 */
export function presentFile(r: Record<string, unknown>, forTeam: boolean) {
  const id = Number(r.id);
  return {
    id,
    name: String(r.name),
    mime: String(r.mime),
    size_bytes: Number(r.size_bytes),
    kind: r.kind as string,
    audience: r.audience as FileAudience,
    created_at: r.created_at as string,
    updated_at: r.updated_at as string,
    // A path on this API, fetched with the Authorization header (if any).
    download_url: `/orgs/${r.org_id}/files/${id}/download`,
    ...(forTeam
      ? {
          uploaded_by:
            r.uploaded_by === null
              ? null
              : {
                  id: Number(r.uploaded_by),
                  name: [r.first_name, r.last_name].filter(Boolean).join(' ').trim() || null,
                },
        }
      : {}),
  };
}

/** One file, if the viewer may see it; otherwise null (callers answer 404). */
export async function visibleFile(
  db: D1Database,
  viewer: FileViewer,
  fileId: number,
): Promise<Record<string, unknown> | null> {
  const audiences = visibleAudiences(viewer.level);
  return db
    .prepare(
      `SELECT f.*, u.first_name, u.last_name FROM org_files f
         LEFT JOIN users u ON u.id = f.uploaded_by
        WHERE f.id = ? AND f.org_id = ?
          AND f.audience IN (${audiences.map(() => '?').join(', ')})`,
    )
    .bind(fileId, viewer.orgId, ...audiences)
    .first<Record<string, unknown>>();
}

const parseFileId = (raw: string): number | null => {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

// GET /orgs/:orgId/files?kind=slides|pdf|form|other&q=
//
// { files, counts: {all, slides, pdf, form, other}, viewer_audience, can_manage }
// Newest first, capped at 200. counts are over what the viewer can see and
// ignore kind / q, for the chip badges.
orgFileRoutes.get('/:orgId/files', async (c) => {
  const resolved = await resolveFileViewer(c);
  if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
  const { viewer } = resolved;

  const kind = c.req.query('kind');
  if (kind !== undefined && kind !== 'all' && !isFileKind(kind)) {
    return c.json({ error: 'INVALID_KIND', valid: ['all', ...FILE_KINDS] }, 400);
  }
  const q = (c.req.query('q') ?? '').trim();
  const audiences = visibleAudiences(viewer.level);
  const audienceSql = `f.audience IN (${audiences.map(() => '?').join(', ')})`;

  const binds: unknown[] = [viewer.orgId, ...audiences];
  let extra = '';
  if (kind && kind !== 'all') {
    extra += ' AND f.kind = ?';
    binds.push(kind);
  }
  if (q) {
    extra += ` AND f.name LIKE ? ESCAPE '\\'`;
    binds.push(`%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
  }

  const db = c.env.DB;
  const { results } = await db
    .prepare(
      `${FILE_SELECT} WHERE f.org_id = ? AND ${audienceSql} ${extra}
        ORDER BY f.created_at DESC, f.id DESC LIMIT 200`,
    )
    .bind(...binds)
    .all<Record<string, unknown>>();

  const { results: kindCounts } = await db
    .prepare(
      `SELECT f.kind, COUNT(*) AS n FROM org_files f
        WHERE f.org_id = ? AND ${audienceSql} GROUP BY f.kind`,
    )
    .bind(viewer.orgId, ...audiences)
    .all<{ kind: string; n: number }>();
  const counts: Record<string, number> = { all: 0, slides: 0, pdf: 0, form: 0, other: 0 };
  for (const r of kindCounts ?? []) {
    counts[r.kind] = Number(r.n);
    counts.all += Number(r.n);
  }

  const team = viewer.level === 'officer';
  return c.json({
    files: (results ?? []).map((r) => presentFile(r, team)),
    counts,
    viewer_audience: viewer.level,
    can_manage: team,
  });
});

// POST /orgs/:orgId/files  (multipart: file, name?, audience?, kind?)
//
// 201 { file }. audience defaults to 'members' -- the safer of the two
// non-officer options for something uploaded without a choice. kind defaults
// from the MIME type (shared/orgFiles.ts defaultFileKind).
// Errors: 400 VALIDATION_ERROR { fields: { file | name | audience | kind } },
// 503 STORAGE_UNAVAILABLE when the bucket isn't bound.
orgFileRoutes.post('/:orgId/files', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);

  const type = c.req.header('Content-Type') ?? '';
  if (!type.includes('multipart/form-data')) {
    return c.json({ error: 'VALIDATION_ERROR', fields: { file: 'Send multipart/form-data' } }, 400);
  }
  const form = await c.req.raw.formData().catch(() => null);
  if (!form) return c.json({ error: 'INVALID_BODY' }, 400);

  const fields: Record<string, string> = {};
  const upload = form.get('file');
  const file = upload && isFileLike(upload) && upload.size > 0 ? upload : null;
  let mime: string | null = null;
  if (!file) fields.file = 'A file is required';
  else {
    mime = resolveOrgFileMime(file.type, file.name);
    if (!mime) fields.file = 'Must be a PDF, slides, document, spreadsheet, CSV, PNG or JPEG';
    else if (file.size > MAX_ORG_FILE_BYTES) {
      fields.file = `Must be ${MAX_ORG_FILE_BYTES / (1024 * 1024)} MB or smaller`;
    }
  }

  const rawName = form.get('name');
  const name = cleanFileName(typeof rawName === 'string' && rawName.trim() ? rawName : file?.name);
  if (!name && file) fields.name = 'A name is required';

  const rawAudience = form.get('audience') ?? 'members';
  if (!isFileAudience(rawAudience)) fields.audience = `Must be one of ${FILE_AUDIENCES.join(', ')}`;
  const rawKind = form.get('kind');
  if (rawKind !== null && rawKind !== '' && !isFileKind(rawKind)) {
    fields.kind = `Must be one of ${FILE_KINDS.join(', ')}`;
  }
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);

  const bucket = c.env.EVENT_IMAGES;
  if (!bucket) return c.json({ error: 'STORAGE_UNAVAILABLE' }, 503);

  const key = `orgs/${team.orgId}/files/${crypto.randomUUID()}`;
  await bucket.put(key, await file!.arrayBuffer(), {
    httpMetadata: { contentType: mime! },
    customMetadata: { orgId: String(team.orgId), userId: String(team.userId) },
  });

  const kind = isFileKind(rawKind) ? rawKind : defaultFileKind(mime!);
  let id: number;
  try {
    const res = await c.env.DB.prepare(
      `INSERT INTO org_files (org_id, r2_key, name, mime, size_bytes, kind, audience, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(team.orgId, key, name, mime, file!.size, kind, rawAudience, team.userId)
      .run();
    id = Number(res.meta.last_row_id);
  } catch (err) {
    // The row is the only thing pointing at the object; without it the bytes
    // are unreachable, so don't leave them in the bucket.
    await bucket.delete(key).catch(() => undefined);
    throw err;
  }

  const row = await c.env.DB.prepare(`${FILE_SELECT} WHERE f.id = ?`)
    .bind(id)
    .first<Record<string, unknown>>();
  return c.json({ file: presentFile(row!, true) }, 201);
});

// PATCH /orgs/:orgId/files/:fileId { name?, audience?, kind? }  -> { file }
orgFileRoutes.patch('/:orgId/files/:fileId', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const fileId = parseFileId(c.req.param('fileId'));
  if (!fileId) return c.json({ error: 'FILE_NOT_FOUND' }, 404);

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') return c.json({ error: 'INVALID_BODY' }, 400);
  const b = body as Record<string, unknown>;

  const sets: string[] = [];
  const binds: unknown[] = [];
  const fields: Record<string, string> = {};
  if (b.name !== undefined) {
    const name = cleanFileName(b.name);
    if (!name) fields.name = 'A name is required';
    else {
      sets.push('name = ?');
      binds.push(name);
    }
  }
  if (b.audience !== undefined) {
    if (!isFileAudience(b.audience)) {
      fields.audience = `Must be one of ${FILE_AUDIENCES.join(', ')}`;
    } else {
      sets.push('audience = ?');
      binds.push(b.audience);
    }
  }
  if (b.kind !== undefined) {
    if (!isFileKind(b.kind)) fields.kind = `Must be one of ${FILE_KINDS.join(', ')}`;
    else {
      sets.push('kind = ?');
      binds.push(b.kind);
    }
  }
  if (Object.keys(fields).length) return c.json({ error: 'VALIDATION_ERROR', fields }, 400);
  if (sets.length === 0) return c.json({ error: 'NOTHING_TO_UPDATE' }, 400);

  const res = await c.env.DB.prepare(
    `UPDATE org_files SET ${sets.join(', ')}, updated_at = ${SQL_NOW_ISO}
      WHERE id = ? AND org_id = ?`,
  )
    .bind(...binds, fileId, team.orgId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return c.json({ error: 'FILE_NOT_FOUND' }, 404);

  const row = await c.env.DB.prepare(`${FILE_SELECT} WHERE f.id = ?`)
    .bind(fileId)
    .first<Record<string, unknown>>();
  return c.json({ file: presentFile(row!, true) });
});

// DELETE /orgs/:orgId/files/:fileId  -> { removed: true }
//
// Row first, then the object: if the R2 delete fails the file is already
// gone from every list and unreachable through download, which is what the
// officer asked for; an orphaned object costs storage, not privacy. Posts
// that attached it (LOOP-372) keep their row with file_id cleared -- the
// column's ON DELETE SET NULL, restated because D1 doesn't promise the
// foreign_keys pragma is on.
orgFileRoutes.delete('/:orgId/files/:fileId', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  const fileId = parseFileId(c.req.param('fileId'));
  if (!fileId) return c.json({ error: 'FILE_NOT_FOUND' }, 404);

  const db = c.env.DB;
  const row = await db
    .prepare('SELECT r2_key FROM org_files WHERE id = ? AND org_id = ?')
    .bind(fileId, team.orgId)
    .first<{ r2_key: string }>();
  if (!row) return c.json({ error: 'FILE_NOT_FOUND' }, 404);

  await db.batch([
    db.prepare('UPDATE org_posts SET file_id = NULL WHERE file_id = ?').bind(fileId),
    db.prepare('DELETE FROM org_files WHERE id = ?').bind(fileId),
  ]);
  await c.env.EVENT_IMAGES?.delete(row.r2_key).catch((err) =>
    console.error(`[files] R2 delete failed for ${row.r2_key}:`, err),
  );
  return c.json({ removed: true });
});

/** An RFC 6266 Content-Disposition with an ASCII fallback and the UTF-8 name. */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// GET /orgs/:orgId/files/:fileId/download
//
// Streams the object through the Worker after checking the audience (see the
// header). 404 for anything the caller can't see. no-store: a shared device's
// cache should not keep a members-only file after the member signs out.
orgFileRoutes.get('/:orgId/files/:fileId/download', async (c) => {
  const resolved = await resolveFileViewer(c);
  if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
  const fileId = parseFileId(c.req.param('fileId'));
  if (!fileId) return c.json({ error: 'FILE_NOT_FOUND' }, 404);

  const row = await visibleFile(c.env.DB, resolved.viewer, fileId);
  if (!row) return c.json({ error: 'FILE_NOT_FOUND' }, 404);
  if (!c.env.EVENT_IMAGES) return c.json({ error: 'STORAGE_UNAVAILABLE' }, 503);

  const object = await c.env.EVENT_IMAGES.get(String(row.r2_key));
  if (!object) return c.json({ error: 'FILE_NOT_FOUND' }, 404);
  return new Response(object.body, {
    headers: {
      'Content-Type': String(row.mime),
      'Content-Disposition': contentDisposition(String(row.name)),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});
