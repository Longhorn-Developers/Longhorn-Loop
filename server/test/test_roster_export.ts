/**
 * Roster CSV rules (LOOP-374, shared/rosterExport.ts): RFC 4180 quoting, the
 * formula-injection guard, the BOM + CRLF file shape, column parsing and the
 * download filename.
 */

import { describe, expect, it } from 'vitest';
import { csvCell, exportFileName, parseExportColumns, toCsv } from '../../shared/rosterExport';

describe('csvCell', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('Smith, Jr.')).toBe('"Smith, Jr."');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(' padded ')).toBe('" padded "');
    expect(csvCell(null)).toBe('');
    expect(csvCell(12)).toBe('12');
  });

  it('defuses cells a spreadsheet would run as a formula', () => {
    expect(csvCell('=HYPERLINK("http://x","click")')).toBe(`"'=HYPERLINK(""http://x"",""click"")"`);
    expect(csvCell('+1 555')).toBe("'+1 555");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\t=1')).toBe("'\t=1");
    expect(csvCell('a=b')).toBe('a=b');
  });

  it('builds a BOM-prefixed CRLF file', () => {
    expect(
      toCsv([
        ['a', 'b'],
        ['1', 'x,y'],
      ]),
    ).toBe('\uFEFFa,b\r\n1,"x,y"\r\n');
  });
});

describe('parseExportColumns', () => {
  it('defaults to every column and keeps file order', () => {
    expect(parseExportColumns(undefined)).toHaveLength(6);
    expect(parseExportColumns('email, name,email')).toEqual(['name', 'email']);
    expect(parseExportColumns('name,eid')).toBeNull();
  });

  it('names the file after the org', () => {
    expect(exportFileName('Texas Robotics & AI!', '2026-12-09T10:00:00Z')).toBe(
      'texas-robotics-ai-roster-2026-12-09.csv',
    );
    expect(exportFileName('???', '2026-12-09')).toBe('org-roster-2026-12-09.csv');
  });

  it('uses the format as the extension (LOOP-384)', () => {
    expect(exportFileName('Texas Robotics', '2026-12-09', 'xlsx')).toBe(
      'texas-robotics-roster-2026-12-09.xlsx',
    );
    expect(exportFileName('Texas Robotics', '2026-12-09', 'pdf')).toBe(
      'texas-robotics-roster-2026-12-09.pdf',
    );
  });
});
