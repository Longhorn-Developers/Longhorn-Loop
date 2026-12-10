// A minimal .xlsx (SpreadsheetML) writer for the roster export (LOOP-384).
//
// One worksheet, a bold frozen header row, column widths sized to the
// content, and nothing else. Six parts in a STORED zip (./zip.ts):
//
//   [Content_Types].xml          what each part is
//   _rels/.rels                  package -> workbook
//   xl/workbook.xml              the one sheet's name
//   xl/_rels/workbook.xml.rels   workbook -> sheet, styles
//   xl/styles.xml                style 0 normal, style 1 bold (the header)
//   xl/worksheets/sheet1.xml     the cells
//
// Calls that are not obvious:
//
// 1. INLINE STRINGS (t="inlineStr"), not a shared-strings table. Excel
//    reads them fine and they save a part plus an index pass; a roster has
//    few repeated strings worth sharing anyway. Excel rewrites them into
//    sharedStrings on its first save, which is harmless.
//
// 2. NO FORMULA GUARD. The CSV prefixes "=..." with an apostrophe because a
//    spreadsheet re-parses CSV text. An inline-string cell is typed text --
//    there is no <f> element -- so "=HYPERLINK(...)" shows as itself and
//    the apostrophe would only be visible noise.
//
// 3. NUMBERS stay numbers (points, events attended), so the officer can
//    sort and SUM them without "number stored as text" warnings.
//
// 4. XML 1.0 forbids most C0 control characters even escaped; a name with
//    one would make Excel refuse the whole file ("we found a problem with
//    some content"). They're dropped.

import { zipStored } from './zip';

export type Cell = string | number | null | undefined;

/** Excel's hard limit on a cell's characters. */
const MAX_CELL_CHARS = 32767;

/** XML-escape and strip the control characters XML 1.0 can't carry (note 4). */
export function xmlText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 0 -> "A", 25 -> "Z", 26 -> "AA". */
export function columnLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Sheet names: max 31 chars, none of : \ / ? * [ ]. */
function sheetName(name: string): string {
  return (
    name
      .replace(/[:\\/?*[\]]/g, ' ')
      .trim()
      .slice(0, 31) || 'Sheet1'
  );
}

function cellXml(ref: string, value: Cell, style: number): string {
  if (value === null || value === undefined || value === '') return '';
  const s = style ? ` s="${style}"` : '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${s}><v>${value}</v></c>`;
  }
  const text = xmlText(String(value).slice(0, MAX_CELL_CHARS));
  // preserve: Excel otherwise trims leading/trailing spaces from <t>.
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

/**
 * Character-count column widths, clamped: wide enough for an email, never
 * so wide that one long major pushes the rest off the screen.
 */
function columnWidths(rows: readonly (readonly Cell[])[], columns: number): number[] {
  const widths = new Array<number>(columns).fill(8);
  for (const row of rows) {
    row.forEach((v, i) => {
      if (v === null || v === undefined) return;
      widths[i] = Math.max(widths[i], String(v).length + 2);
    });
  }
  return widths.map((w) => Math.min(w, 50));
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** The worksheet part alone; exported for tests. */
export function worksheetXml(rows: readonly (readonly Cell[])[]): string {
  const columns = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const widths = columnWidths(rows, columns);
  const cols = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');
  const body = rows
    .map((row, r) => {
      const style = r === 0 ? 1 : 0;
      const cells = row.map((v, c) => cellXml(`${columnLetter(c)}${r + 1}`, v, style)).join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  // Frozen first row: the header stays put while the officer scrolls.
  const views =
    rows.length > 1
      ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      : '';
  return (
    `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    `${views}${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body}</sheetData></worksheet>`
  );
}

/**
 * The whole workbook. `rows[0]` is the header (bold, frozen). Every row
 * should have the same length; short rows just leave cells empty.
 */
export function buildXlsx(
  rows: readonly (readonly Cell[])[],
  options: { sheetName?: string; modified?: Date } = {},
): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const name = xmlText(sheetName(options.sheetName ?? 'Roster'));

  const contentTypes =
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>';
  const rootRels =
    `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
    `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
    '</Relationships>';
  const workbook =
    `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels =
    `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
    `<Relationship Id="rId1" Type="${NS_REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="${NS_REL}/styles" Target="styles.xml"/>` +
    '</Relationships>';
  // The two fills are mandatory placeholders (none, gray125): Excel reserves
  // fill ids 0 and 1 and reports the file as damaged without them.
  const styles =
    `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  return zipStored(
    [
      { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
      { name: '_rels/.rels', data: enc.encode(rootRels) },
      { name: 'xl/workbook.xml', data: enc.encode(workbook) },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(workbookRels) },
      { name: 'xl/styles.xml', data: enc.encode(styles) },
      { name: 'xl/worksheets/sheet1.xml', data: enc.encode(worksheetXml(rows)) },
    ],
    options.modified,
  );
}
