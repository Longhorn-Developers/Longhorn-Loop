// A minimal PDF table writer for the roster export (LOOP-384).
//
// US Letter landscape (a roster runs to 10 columns), the standard Helvetica
// and Helvetica-Bold fonts, uncompressed content streams. Each page repeats
// the org name, the export line and the column header, and carries
// "Page i of n" at the foot, so a printed page on its own still says what it
// is.
//
// Calls that are not obvious:
//
// 1. STANDARD 14 FONTS, NOT EMBEDDED. Every PDF reader ships Helvetica, so
//    the file needs no font program (which is what makes a PDF library big).
//    The cost: text must be in the font's single-byte encoding. We declare
//    WinAnsiEncoding, which covers ASCII, Latin-1 (José, Muñoz) and the
//    curly quotes / dashes people paste; anything else (CJK, emoji) becomes
//    "?". Embedding a Unicode font would add hundreds of KB per file.
//
// 2. WIDTHS. Without an embedded font we can't ask how wide a string is,
//    so the Helvetica AFM advance widths for ASCII are inlined below. They
//    size the columns and truncate overflowing cells with "...". Bold is
//    approximated as regular + 10%, which errs wide, so a header never
//    overruns its column.
//
// 3. THE FILE IS BUILT AS A LATIN-1 "BINARY STRING" (one char per byte), so
//    string lengths are byte offsets: the xref table and stream /Length
//    values are plain .length arithmetic, converted to bytes once at the end.

export type Cell = string | number | null | undefined;

const PAGE_W = 792; // 11in landscape
const PAGE_H = 612; // 8.5in
const MARGIN = 36;
const FONT_SIZE = 9;
const ROW_H = 15;
const CELL_PAD = 6; // left padding inside a column, and the gap to the next
const TITLE_SIZE = 14;
const SUB_SIZE = 9;

// Helvetica advance widths (1/1000 em) for 0x20..0x7E, from the Adobe AFM.
// prettier-ignore
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const DEFAULT_WIDTH = 556; // accented Latin-1 letters: close to their base letter

// The WinAnsi (cp1252) bytes 0x80-0x9F that differ from Latin-1: the
// characters people actually paste into names and majors.
const WIN_ANSI_EXTRA: Record<string, number> = {
  '€': 0x80,
  '…': 0x85,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
};

/** Unicode -> WinAnsi bytes as a Latin-1 string (note 1). Control chars dropped. */
export function toWinAnsi(value: string): string {
  let out = '';
  for (const ch of value.normalize('NFC')) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) continue;
    if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) out += ch;
    else if (WIN_ANSI_EXTRA[ch] !== undefined) out += String.fromCharCode(WIN_ANSI_EXTRA[ch]);
    else out += '?';
  }
  return out;
}

/** Width in points of a WinAnsi string at `size` (note 2). */
export function textWidth(winAnsi: string, size: number, bold = false): number {
  let units = 0;
  for (let i = 0; i < winAnsi.length; i++) {
    const c = winAnsi.charCodeAt(i);
    units += c >= 0x20 && c <= 0x7e ? HELVETICA_WIDTHS[c - 0x20] : DEFAULT_WIDTH;
  }
  return ((units * size) / 1000) * (bold ? 1.1 : 1);
}

/**
 * Cut to `max` points with a trailing "...". The 0.01pt tolerance: a column
 * sized to its widest cell gives back exactly that width after subtracting
 * the padding, and float rounding would otherwise truncate the very cell the
 * column was sized for.
 */
function fit(winAnsi: string, max: number, size: number, bold: boolean): string {
  if (textWidth(winAnsi, size, bold) <= max + 0.01) return winAnsi;
  const ellipsis = '...';
  let s = winAnsi;
  while (s.length > 0 && textWidth(s + ellipsis, size, bold) > max) s = s.slice(0, -1);
  return s.length > 0 ? s.trimEnd() + ellipsis : '';
}

/** A PDF literal string: backslash, parens escaped. */
function pdfString(winAnsi: string): string {
  return `(${winAnsi.replace(/[\\()]/g, (m) => `\\${m}`)})`;
}

/**
 * Column widths: each column's natural width (its widest cell), then, when
 * the total won't fit, water-filling -- narrow columns (role, year, counts)
 * keep their natural width and the wide ones (email, major) share what's
 * left equally. Better than scaling everything down, which would truncate
 * "Admin" to fit a long major.
 */
export function layoutColumns(
  rows: readonly (readonly string[])[],
  available: number,
  size: number,
): number[] {
  const columns = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const natural = new Array<number>(columns).fill(0);
  rows.forEach((row, r) =>
    row.forEach((v, i) => {
      natural[i] = Math.max(natural[i], textWidth(v, size, r === 0) + CELL_PAD * 2);
    }),
  );
  const total = natural.reduce((a, b) => a + b, 0);
  if (total <= available) return natural;

  const widths = new Array<number>(columns).fill(0);
  let remaining = available;
  let open = natural.map((w, i) => ({ w, i })).sort((a, b) => a.w - b.w);
  while (open.length > 0) {
    const share = remaining / open.length;
    const fits = open.filter((c) => c.w <= share);
    if (fits.length === 0) {
      for (const c of open) widths[c.i] = share;
      break;
    }
    for (const c of fits) {
      widths[c.i] = c.w;
      remaining -= c.w;
    }
    open = open.filter((c) => c.w > share);
  }
  return widths;
}

export interface PdfTableOptions {
  /** Bold first line of every page, e.g. the org name. */
  title: string;
  /** Second line, e.g. "Roster export · 2026-12-10 · 42 members". */
  subtitle: string;
  modified?: Date;
}

/** PDF date: D:YYYYMMDDHHmmSSZ */
function pdfDate(d: Date): string {
  return `D:${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
}

/** Rows per page after the title block and the column header. */
const TABLE_TOP = PAGE_H - MARGIN - TITLE_SIZE - 6 - SUB_SIZE - 16;
const TABLE_BOTTOM = MARGIN + 18; // room for the page footer
export const ROWS_PER_PAGE = Math.floor((TABLE_TOP - TABLE_BOTTOM) / ROW_H) - 1;

/**
 * The whole PDF. `rows[0]` is the column header, repeated on every page.
 * Always at least one page, so an empty roster still yields a valid file
 * that says who it was for.
 */
export function buildPdf(
  rows: readonly (readonly Cell[])[],
  options: PdfTableOptions,
): Uint8Array<ArrayBuffer> {
  const text = rows.map((row) =>
    row.map((v) => (v === null || v === undefined ? '' : toWinAnsi(String(v)))),
  );
  const [header = [], ...body] = text;
  const available = PAGE_W - MARGIN * 2;
  const widths = layoutColumns(text, available, FONT_SIZE);
  const xs = widths.reduce<number[]>((acc, _w, i) => {
    acc.push(i === 0 ? MARGIN : acc[i - 1] + widths[i - 1]);
    return acc;
  }, []);
  const tableWidth = widths.reduce((a, b) => a + b, 0);

  const pages: string[][][] = [];
  for (let i = 0; i < body.length; i += ROWS_PER_PAGE) pages.push(body.slice(i, i + ROWS_PER_PAGE));
  if (pages.length === 0) pages.push([]);

  const title = toWinAnsi(options.title);
  const subtitle = toWinAnsi(options.subtitle);
  const n = (v: number) => (Math.round(v * 100) / 100).toString();

  const rowText = (cells: string[], baseline: number, bold: boolean): string =>
    cells
      .map((cell, i) => {
        const shown = fit(cell, widths[i] - CELL_PAD * 2, FONT_SIZE, bold);
        if (!shown) return '';
        return `BT /${bold ? 'F2' : 'F1'} ${FONT_SIZE} Tf ${n(xs[i] + CELL_PAD)} ${n(baseline)} Td ${pdfString(shown)} Tj ET\n`;
      })
      .join('');

  const contents = pages.map((pageRows, p) => {
    let s = '';
    let y = PAGE_H - MARGIN - TITLE_SIZE;
    s += `0 g BT /F2 ${TITLE_SIZE} Tf ${MARGIN} ${n(y)} Td ${pdfString(fit(title, available, TITLE_SIZE, true))} Tj ET\n`;
    y -= SUB_SIZE + 6;
    s += `0.4 g BT /F1 ${SUB_SIZE} Tf ${MARGIN} ${n(y)} Td ${pdfString(fit(subtitle, available, SUB_SIZE, false))} Tj ET\n`;

    // Header band: a light fill behind the bold column names, then a rule.
    const headTop = TABLE_TOP;
    s += `0.93 g ${MARGIN} ${n(headTop - ROW_H)} ${n(tableWidth)} ${ROW_H} re f\n`;
    s += `0 g ${rowText(header, headTop - ROW_H + 4.5, true)}`;
    s += `0.6 G 0.5 w ${MARGIN} ${n(headTop - ROW_H)} m ${n(MARGIN + tableWidth)} ${n(headTop - ROW_H)} l S\n`;

    pageRows.forEach((cells, r) => {
      const top = headTop - ROW_H * (r + 1);
      // Zebra stripes: easier to follow a row across ten columns on paper.
      if (r % 2 === 1) s += `0.97 g ${MARGIN} ${n(top - ROW_H)} ${n(tableWidth)} ${ROW_H} re f\n`;
      s += `0 g ${rowText(cells, top - ROW_H + 4.5, false)}`;
    });

    const footer = `Page ${p + 1} of ${pages.length}`;
    s += `0.4 g BT /F1 8 Tf ${n(PAGE_W - MARGIN - textWidth(footer, 8))} ${MARGIN} Td ${pdfString(footer)} Tj ET\n`;
    return s;
  });

  // Objects: 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, 5 info,
  // then a (page, content) pair per page.
  const objects: string[] = [];
  const pageIds = contents.map((_c, i) => 6 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = `<< /Title ${pdfString(title)} /Producer (Longhorn Loop) /CreationDate (${pdfDate(options.modified ?? new Date())}) >>`;
  contents.forEach((content, i) => {
    const pageId = pageIds[i];
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  // The binary comment line marks the file as binary for transfer tools that
  // sniff (all bytes >= 0x80), per the PDF spec's recommendation.
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = out.length;
  // Each xref entry is exactly 20 bytes: 10-digit offset, space, 5-digit
  // generation, space, n|f, then a two-byte EOL (" \n").
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;

  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i);
  return bytes;
}
