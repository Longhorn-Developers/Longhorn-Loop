/**
 * Roster export (LOOP-374), shared by the client's Export Roster sheet (frame
 * 10463:41064) and the Worker's GET /orgs/:orgId/export.
 *
 * CSV, Excel (.xlsx) and PDF (LOOP-384): the same rows and columns in all
 * three; the Worker writes xlsx / pdf itself (server/src/lib/export/). "Name
 * and UT EID" in the design exports name + UT email: Loop never stores an EID.
 *
 * Dependency-free so both sides can import it.
 */

/** Who to export. 'active' is the Active activity bucket (3+ check-ins in 60 days). */
export const EXPORT_WHO = ['all', 'active', 'officers'] as const;
export type ExportWho = (typeof EXPORT_WHO)[number];
export const isExportWho = (v: unknown): v is ExportWho =>
  (EXPORT_WHO as readonly unknown[]).includes(v);

/** File formats GET /orgs/:orgId/export accepts (`format=`). */
export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const isExportFormat = (v: unknown): v is ExportFormat =>
  (EXPORT_FORMATS as readonly unknown[]).includes(v);

/**
 * The Content-Type for each format. The client passes the same value to the
 * share sheet, which is how iOS / Android pick "Open in Numbers / Excel /
 * Preview" rather than a generic file handler.
 */
export const EXPORT_MIME: Record<ExportFormat, string> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

/**
 * The column groups the sheet toggles, in the order they appear in the file
 * (a fixed order, whatever order the request lists them in, so two exports of
 * the same roster line up). Some groups are more than one CSV column.
 */
export const EXPORT_COLUMNS = [
  'name',
  'email',
  'major_year',
  'status',
  'points_tier',
  'events_attended',
] as const;
export type ExportColumn = (typeof EXPORT_COLUMNS)[number];
export const isExportColumn = (v: unknown): v is ExportColumn =>
  (EXPORT_COLUMNS as readonly unknown[]).includes(v);

export const EXPORT_COLUMN_HEADERS: Record<ExportColumn, readonly string[]> = {
  name: ['First name', 'Last name'],
  email: ['UT email'],
  major_year: ['Major', 'Year'],
  status: ['Role', 'Activity'],
  points_tier: ['Points', 'Tier'],
  events_attended: ['Events attended'],
};

/**
 * `cols=` as a list: comma-separated, deduped, put in file order. Absent or
 * empty means every column. Null when any entry is unknown.
 */
export function parseExportColumns(raw: string | null | undefined): ExportColumn[] | null {
  if (raw === null || raw === undefined || raw.trim() === '') return [...EXPORT_COLUMNS];
  const wanted = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (wanted.length === 0) return [...EXPORT_COLUMNS];
  if (!wanted.every(isExportColumn)) return null;
  return EXPORT_COLUMNS.filter((c) => wanted.includes(c));
}

/**
 * One CSV cell, RFC 4180 quoted when it needs to be, with the formula-
 * injection guard: a cell a spreadsheet would run as a formula (starting
 * with = + - @, or a tab or carriage return, which some apps strip before
 * looking) gets a leading apostrophe, so "=HYPERLINK(...)" typed into a
 * first name is shown as text, not executed on an officer's laptop. Numbers
 * we generate (points, counts) are never negative, so the guard never
 * mangles a real value.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The whole file: CRLF line endings (RFC 4180, and what Excel expects) and a
 * UTF-8 byte-order mark, without which Excel on Windows reads "José" as
 * "JosÃ©".
 */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/**
 * "texas-robotics-roster-2026-12-09.csv" (or .xlsx / .pdf): safe in a
 * Content-Disposition. The extension follows the format because the share
 * sheet and the browser both pick the opening app off it.
 */
export function exportFileName(
  orgName: string,
  isoDate: string,
  format: ExportFormat = 'csv',
): string {
  const slug =
    orgName
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'org';
  return `${slug}-roster-${isoDate.slice(0, 10)}.${format}`;
}
