/**
 * The PDF roster export (LOOP-384, server/src/lib/export/pdf.ts): file
 * structure, that every xref offset lands on its "N 0 obj", that startxref
 * lands on the xref table, stream lengths, pagination and text encoding.
 */

import { describe, expect, it } from 'vitest';
import { buildPdf, layoutColumns, ROWS_PER_PAGE, toWinAnsi } from '../src/lib/export/pdf';

/** Bytes back to the Latin-1 string they were built from. */
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

function checkStructure(pdf: string) {
  expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
  expect(pdf.endsWith('%%EOF\n')).toBe(true);

  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)?.[1]);
  expect(pdf.slice(startxref, startxref + 5)).toBe('xref\n');

  const head = /^xref\n0 (\d+)\n/.exec(pdf.slice(startxref));
  expect(head).not.toBeNull();
  const size = Number(head![1]);
  const entriesAt = startxref + head![0].length;
  const entries = pdf.slice(entriesAt, entriesAt + size * 20);
  expect(entries.slice(0, 20)).toBe('0000000000 65535 f \n');
  for (let id = 1; id < size; id++) {
    const entry = entries.slice(id * 20, id * 20 + 20);
    expect(entry).toMatch(/^\d{10} 00000 n \n$/);
    const offset = Number(entry.slice(0, 10));
    expect(pdf.slice(offset, offset + `${id} 0 obj\n`.length)).toBe(`${id} 0 obj\n`);
  }
  expect(pdf).toContain(`trailer\n<< /Size ${size} /Root 1 0 R /Info 5 0 R >>`);

  // Every stream's /Length is its exact byte count up to the EOL before endstream.
  const streams = [...pdf.matchAll(/<< \/Length (\d+) >>\nstream\n/g)];
  expect(streams.length).toBeGreaterThan(0);
  for (const m of streams) {
    const start = m.index! + m[0].length;
    expect(pdf.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe('\nendstream');
  }
  return { size, streams: streams.length };
}

const header = ['First name', 'Last name', 'UT email', 'Role'];
const person = (i: number) => [`Name${i}`, 'Smith', `n${i}@utexas.edu`, 'Member'];
const options = { title: 'Texas Robotics', subtitle: 'Roster export · Exported 2026-12-10' };

describe('buildPdf', () => {
  it('writes a valid one-page file with the header text', () => {
    const pdf = latin1(buildPdf([header, person(1), ['(Paren)', 'Back\\slash', null, 3]], options));
    const { streams } = checkStructure(pdf);
    expect(streams).toBe(1);
    expect(pdf).toContain('/Count 1');
    expect(pdf).toContain('/BaseFont /Helvetica /Encoding /WinAnsiEncoding');
    expect(pdf).toContain('/BaseFont /Helvetica-Bold');
    expect(pdf).toContain('(Texas Robotics) Tj');
    expect(pdf).toContain('(Roster export · Exported 2026-12-10) Tj');
    expect(pdf).toContain('(First name) Tj');
    expect(pdf).toContain('(n1@utexas.edu) Tj');
    expect(pdf).toContain('(\\(Paren\\)) Tj');
    expect(pdf).toContain('(Back\\\\slash) Tj');
    expect(pdf).toContain('(Page 1 of 1) Tj');
  });

  it('paginates, repeating the title and column header on every page', () => {
    const rows = [header, ...Array.from({ length: ROWS_PER_PAGE * 2 + 1 }, (_, i) => person(i))];
    const pdf = latin1(buildPdf(rows, options));
    const { streams } = checkStructure(pdf);
    expect(streams).toBe(3);
    expect(pdf).toContain('/Count 3');
    expect(pdf.match(/\(Texas Robotics\) Tj/g)).toHaveLength(3);
    expect(pdf.match(/\(First name\) Tj/g)).toHaveLength(3);
    expect(pdf).toContain('(Page 3 of 3) Tj');
    // Every person exactly once.
    for (let i = 0; i < rows.length - 1; i++) {
      expect(pdf.match(new RegExp(`\\(n${i}@utexas\\.edu\\) Tj`, 'g'))).toHaveLength(1);
    }
  });

  it('still makes a page for an empty roster', () => {
    const pdf = latin1(buildPdf([header], options));
    checkStructure(pdf);
    expect(pdf).toContain('/Count 1');
    expect(pdf).toContain('(Page 1 of 1) Tj');
  });

  it('truncates cells wider than their column', () => {
    const long = 'Electrical and Computer Engineering; '.repeat(20);
    const pdf = latin1(
      buildPdf(
        [
          ['Major', 'Year'],
          [long, 'Senior'],
        ],
        options,
      ),
    );
    checkStructure(pdf);
    expect(pdf).toMatch(/\(Electrical and Computer[^)]*\.\.\.\) Tj/);
    expect(pdf).toContain('(Senior) Tj');
  });
});

describe('toWinAnsi', () => {
  it('keeps Latin-1, maps curly quotes and dashes, replaces the rest', () => {
    expect(toWinAnsi('José Muñoz')).toBe('José Muñoz');
    expect(toWinAnsi('José')).toBe('José'); // NFC first
    expect(toWinAnsi('O’Neil – x')).toBe('O\x92Neil \x96 x');
    expect(toWinAnsi('李 🤘')).toBe('? ?');
    expect(toWinAnsi('a\nb\tc')).toBe('abc');
  });
});

describe('layoutColumns', () => {
  it('keeps natural widths when they fit', () => {
    const w = layoutColumns([['a', 'b']], 500, 9);
    expect(w.reduce((a, b) => a + b, 0)).toBeLessThan(500);
  });

  it('keeps narrow columns whole and shares the rest among wide ones', () => {
    const wide = 'x'.repeat(200);
    const w = layoutColumns([['Role', wide, wide]], 400, 9);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(400);
    expect(w[0]).toBeLessThan(50);
    expect(w[1]).toBeCloseTo(w[2]);
  });
});
