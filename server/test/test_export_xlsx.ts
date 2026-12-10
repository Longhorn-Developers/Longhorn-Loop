/**
 * The .xlsx roster export (LOOP-384, server/src/lib/export/{zip,xlsx}.ts):
 * the STORED zip container is read back by an independent parser here (it
 * walks the central directory, not our writer's bookkeeping), every CRC is
 * re-checked, and the worksheet XML is inspected.
 */

import { describe, expect, it } from 'vitest';
import { buildXlsx, columnLetter, worksheetXml, xmlText } from '../src/lib/export/xlsx';
import { crc32, zipStored } from '../src/lib/export/zip';

interface Unzipped {
  name: string;
  data: Uint8Array;
  crc: number;
  method: number;
}

/** A minimal STORED-only unzip, driven by the end-of-central-directory record. */
function unzip(bytes: Uint8Array): Unzipped[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdStart = view.getUint32(eocd + 16, true);
  expect(cdStart + cdSize).toBe(eocd);

  const dec = new TextDecoder();
  const out: Unzipped[] = [];
  let p = cdStart;
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(p, true)).toBe(0x02014b50);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));

    // The local header must agree with the central one.
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    expect(view.getUint32(local + 14, true)).toBe(crc);
    const localName = view.getUint16(local + 26, true);
    const localExtra = view.getUint16(local + 28, true);
    expect(dec.decode(bytes.subarray(local + 30, local + 30 + localName))).toBe(name);
    const start = local + 30 + localName + localExtra;
    out.push({ name, data: bytes.subarray(start, start + size), crc, method });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe('crc32', () => {
  it('matches the standard check values', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
    expect(crc32(new TextEncoder().encode('The quick brown fox jumps over the lazy dog'))).toBe(
      0x414fa339,
    );
  });
});

describe('zipStored', () => {
  it('round-trips entries with valid CRCs', () => {
    const enc = new TextEncoder();
    const zip = zipStored([
      { name: 'a.txt', data: enc.encode('hello') },
      { name: 'dir/b.xml', data: enc.encode('<x>é</x>') },
      { name: 'empty', data: new Uint8Array(0) },
    ]);
    const entries = unzip(zip);
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'dir/b.xml', 'empty']);
    for (const e of entries) {
      expect(e.method).toBe(0);
      expect(crc32(e.data)).toBe(e.crc);
    }
    expect(text(entries[1].data)).toBe('<x>é</x>');
  });
});

describe('xlsx helpers', () => {
  it('names columns like Excel', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(701)).toBe('ZZ');
    expect(columnLetter(702)).toBe('AAA');
  });

  it('escapes markup and drops XML-illegal control characters', () => {
    expect(xmlText('a<b>&"c"')).toBe('a&lt;b&gt;&amp;&quot;c&quot;');
    expect(xmlText('bell\u0007tab\tnl\n')).toBe('belltab\tnl\n');
  });
});

describe('buildXlsx', () => {
  const rows = [
    ['First name', 'Last name', 'UT email', 'Points'],
    ['José', 'Muñoz', 'jm@utexas.edu', 42],
    ['=HYPERLINK("http://x")', "O'Neil & <Co>", null, 0],
    ['  spaced  ', '', 'x@utexas.edu', ''],
  ];

  it('is a package with the required parts, all STORED with valid CRCs', () => {
    const entries = unzip(buildXlsx(rows));
    expect(entries.map((e) => e.name)).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    for (const e of entries) {
      expect(e.method).toBe(0);
      expect(crc32(e.data)).toBe(e.crc);
      expect(text(e.data).startsWith('<?xml version="1.0" encoding="UTF-8"')).toBe(true);
    }
    const types = text(entries[0].data);
    expect(types).toContain('PartName="/xl/workbook.xml"');
    expect(types).toContain('PartName="/xl/worksheets/sheet1.xml"');
    expect(text(entries[2].data)).toContain('<sheet name="Roster" sheetId="1" r:id="rId1"/>');
    expect(text(entries[3].data)).toContain('Target="worksheets/sheet1.xml"');
  });

  it('writes inline strings, numbers and a bold header row', () => {
    const sheet = text(unzip(buildXlsx(rows))[5].data);
    expect(sheet).toBe(worksheetXml(rows));
    expect(sheet).toContain(
      '<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">First name</t></is></c>',
    );
    expect(sheet).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">José</t></is></c>',
    );
    expect(sheet).toContain('<c r="D2"><v>42</v></c>');
    expect(sheet).toContain('<c r="D3"><v>0</v></c>');
    // Typed text, not a formula, and no CSV-style apostrophe.
    expect(sheet).toContain('<t xml:space="preserve">=HYPERLINK(&quot;http://x&quot;)</t>');
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain("O'Neil &amp; &lt;Co&gt;");
    // Null and '' leave the cell out rather than writing an empty string.
    expect(sheet).not.toContain('r="C3"');
    expect(sheet).not.toContain('r="B4"');
    expect(sheet).toContain('<t xml:space="preserve">  spaced  </t>');
    expect(sheet).toContain('state="frozen"');
    expect(sheet.match(/<row /g)).toHaveLength(4);
  });

  it('cleans the sheet name', () => {
    const wb = text(unzip(buildXlsx(rows, { sheetName: 'A/B: [roster]?' }))[2].data);
    expect(wb).toContain('<sheet name="A B   roster" ');
  });
});
