// Roster export (LOOP-374). Frame: Export Roster 10463:41064.
//
//   GET /orgs/:orgId/export?who=all|active|officers&cols=...&format=csv|xlsx|pdf
//
// Admin only: it is the one place a whole roster's names and emails leave the
// app, and people management is the admins' (LOOP-359 brief). Editors get
// 403 FORBIDDEN.
//
// Responds with the file itself -- text/csv, .xlsx or PDF with a
// Content-Disposition -- so the client can hand the response straight to a
// share sheet or download. All three formats carry the same header row and
// cells (LOOP-384): the rows are built once and only the encoding differs.
// The xlsx and PDF writers are our own (lib/export/), so the Worker bundle
// gains no dependency.
// Every export writes an org_export_log row (migration 0037) first; if the
// log can't be written the export fails rather than happening unrecorded.
//
// WHO. 'all' is every active org_memberships row (officers included, since
// officers hold memberships too); 'active' is the Active activity bucket, the
// same 3+ check-ins in 60 days as the People tab; 'officers' is org_members.
// The same rows and derivations as GET /orgs/:orgId/memberships, so the
// sheet's "Export N members" count and the file agree.
//
// FORMAT IS NOT LOGGED. org_export_log (0037) has no format column, and the
// who / cols / row_count it does record are what matter for "who pulled a
// copy of whom". Adding one is a migration this ticket deliberately skips.

import { Hono } from 'hono';
import { chicagoYmd } from '../../../shared/orgInsights';
import { activityLevel } from '../../../shared/orgMembership';
import { tierProgress } from '../../../shared/orgPoints';
import {
  EXPORT_COLUMN_HEADERS,
  EXPORT_COLUMNS,
  EXPORT_FORMATS,
  EXPORT_MIME,
  EXPORT_WHO,
  exportFileName,
  isExportFormat,
  isExportWho,
  parseExportColumns,
  toCsv,
  type ExportColumn,
} from '../../../shared/rosterExport';
import { buildPdf } from '../lib/export/pdf';
import { buildXlsx, type Cell } from '../lib/export/xlsx';
import { MEMBER_CHECKINS_SQL } from '../lib/orgMemberships';
import { listTiers, memberPointTotals, pointsEnabled } from '../lib/orgPoints';
import type { Env } from '../worker';
import { contentDisposition } from './orgFiles.worker';
import { resolveMembership } from './orgs.worker';

export const orgExportRoutes = new Hono<{ Bindings: Env }>();

const ROLE_LABEL: Record<string, string> = { admin: 'Admin', editor: 'Editor' };
const ACTIVITY_LABEL = { active: 'Active', casual: 'Casual', inactive: 'Inactive' } as const;

/** D1 text columns as a cell: null stays empty rather than "null". */
const str = (v: unknown): Cell => (v === null || v === undefined ? null : String(v));

orgExportRoutes.get('/:orgId/export', async (c) => {
  const team = await resolveMembership(c);
  if (!team.ok) return c.json({ error: team.error }, team.status);
  if (team.role !== 'admin') return c.json({ error: 'FORBIDDEN' }, 403);

  const who = c.req.query('who') ?? 'all';
  if (!isExportWho(who)) return c.json({ error: 'INVALID_WHO', valid: EXPORT_WHO }, 400);
  const cols = parseExportColumns(c.req.query('cols'));
  if (!cols) return c.json({ error: 'INVALID_COLUMNS', valid: EXPORT_COLUMNS }, 400);
  const format = c.req.query('format') ?? 'csv';
  if (!isExportFormat(format)) {
    return c.json({ error: 'INVALID_FORMAT', valid: EXPORT_FORMATS }, 400);
  }

  const db = c.env.DB;
  const org = await db
    .prepare('SELECT name FROM organizations WHERE id = ?')
    .bind(team.orgId)
    .first<{ name: string }>();

  // Officers come from org_members; LEFT JOIN memberships only for the
  // check-in subquery's alias. Everyone else from active memberships.
  const from =
    who === 'officers'
      ? `FROM org_members om
           JOIN users u ON u.id = om.user_id
           LEFT JOIN org_memberships m ON m.org_id = om.org_id AND m.user_id = om.user_id
          WHERE om.org_id = ?`
      : `FROM org_memberships m
           JOIN users u ON u.id = m.user_id
           LEFT JOIN org_members om ON om.org_id = m.org_id AND om.user_id = m.user_id
          WHERE m.org_id = ? AND m.status = 'active'`;
  // MEMBER_CHECKINS_SQL reads m.user_id / m.org_id; an officer without a
  // membership row (pre-0030 data) would read NULL, so feed it om's ids.
  const checkins60 =
    who === 'officers'
      ? MEMBER_CHECKINS_SQL.replace(/m\.user_id/g, 'om.user_id').replace(/m\.org_id/g, 'om.org_id')
      : MEMBER_CHECKINS_SQL;
  const { results } = await db
    .prepare(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.year_classification, om.role,
              (SELECT GROUP_CONCAT(major, '; ') FROM
                 (SELECT major FROM user_majors WHERE user_id = u.id ORDER BY id)) AS majors,
              ${checkins60} AS checkins_60d,
              (SELECT COUNT(*) FROM event_attendance a JOIN events e ON e.id = a.event_id
                WHERE a.user_id = u.id AND e.host_organization_id = ?) AS attended
         ${from}
        ORDER BY u.first_name COLLATE NOCASE ASC, u.last_name COLLATE NOCASE ASC, u.id ASC`,
    )
    .bind(team.orgId, team.orgId)
    .all<Record<string, unknown>>();

  let people = results ?? [];
  if (who === 'active') {
    people = people.filter((r) => activityLevel(Number(r.checkins_60d ?? 0)) === 'active');
  }

  const programOn = cols.includes('points_tier') && (await pointsEnabled(db, team.orgId));
  const totals = programOn ? await memberPointTotals(db, team.orgId) : null;
  const tiers = programOn ? await listTiers(db, team.orgId) : [];

  const cells = (r: Record<string, unknown>, col: ExportColumn): Cell[] => {
    switch (col) {
      case 'name':
        return [str(r.first_name), str(r.last_name)];
      case 'email':
        return [str(r.email)];
      case 'major_year':
        return [str(r.majors), str(r.year_classification)];
      case 'status':
        return [
          ROLE_LABEL[String(r.role)] ?? 'Member',
          ACTIVITY_LABEL[activityLevel(Number(r.checkins_60d ?? 0))],
        ];
      case 'points_tier': {
        // Blank, not 0, when the org doesn't run points: 0 would claim a
        // member has earned nothing in a program that doesn't exist.
        if (!totals) return ['', ''];
        const points = totals.get(Number(r.id)) ?? 0;
        return [points, tierProgress(points, tiers).current?.name ?? ''];
      }
      case 'events_attended':
        return [Number(r.attended ?? 0)];
    }
  };

  const header: Cell[] = cols.flatMap((col) => EXPORT_COLUMN_HEADERS[col]);
  const rows = [header, ...people.map((r) => cols.flatMap((col) => cells(r, col)))];
  const now = new Date();
  const orgName = org?.name ?? 'org';

  let body: string | Uint8Array<ArrayBuffer>;
  if (format === 'xlsx') {
    body = buildXlsx(rows, { sheetName: 'Roster', modified: now });
  } else if (format === 'pdf') {
    const noun = who === 'officers' ? 'officer' : 'member';
    const scope =
      who === 'active' ? 'Active members' : who === 'officers' ? 'Officers' : 'All members';
    body = buildPdf(rows, {
      title: org?.name ?? 'Roster',
      // The Austin date, like the client's file name: an export at 8pm
      // Central should not be stamped tomorrow.
      subtitle: `Roster export · ${scope} · ${people.length} ${noun}${
        people.length === 1 ? '' : 's'
      } · Exported ${chicagoYmd(now)}`,
      modified: now,
    });
  } else {
    body = toCsv(rows);
  }

  await db
    .prepare(
      `INSERT INTO org_export_log (org_id, user_id, who, cols, row_count) VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(team.orgId, team.userId, who, cols.join(','), people.length)
    .run();

  return new Response(body, {
    headers: {
      'Content-Type': format === 'csv' ? `${EXPORT_MIME.csv}; charset=utf-8` : EXPORT_MIME[format],
      'Content-Disposition': contentDisposition(exportFileName(orgName, now.toISOString(), format)),
      'Cache-Control': 'private, no-store',
      'X-Row-Count': String(people.length),
    },
  });
});
