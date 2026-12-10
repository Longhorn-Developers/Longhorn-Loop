// A minimal ZIP writer for the .xlsx roster export (LOOP-384).
//
// WHY HAND-ROLLED. An .xlsx is a ZIP of a handful of small XML parts. The
// zip libraries that run on Workers (fflate, jszip) bring a deflate
// implementation we don't need: a roster is a few hundred rows, so the file
// is tens of KB uncompressed, and STORED entries (method 0) are a valid ZIP
// that Excel, Numbers, Google Sheets and LibreOffice all open. What's left
// is the container format and CRC-32, about a hundred lines, with no
// dependency to audit or keep under the Worker's bundle limit.
//
// Not supported, on purpose: compression, ZIP64 (> 4 GB or > 65535
// entries), encryption, streaming. None apply to a roster.

export interface ZipEntry {
  /** Path inside the archive, forward slashes, no leading slash. */
  name: string;
  data: Uint8Array;
}

// CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320), table-driven. Built
// lazily so importing the module costs nothing on routes that never zip.
let CRC_TABLE: Uint32Array | null = null;
function crcTable(): Uint32Array {
  if (CRC_TABLE) return CRC_TABLE;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  CRC_TABLE = table;
  return table;
}

export function crc32(data: Uint8Array): number {
  const table = crcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * MS-DOS date/time, the only timestamp a basic ZIP header holds. Local
 * fields of the Date (the Worker runs in UTC); 2-second resolution, years
 * from 1980.
 */
function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// General-purpose flag bit 11: names are UTF-8. Ours are ASCII, but setting
// it costs nothing and is correct if a name ever isn't.
const FLAG_UTF8 = 0x0800;
const VERSION = 20; // 2.0: the minimum that understands directories / STORED

/** Build a ZIP of STORED (uncompressed) entries, in the order given. */
export function zipStored(
  entries: readonly ZipEntry[],
  modified: Date = new Date(),
): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const { time, date } = dosDateTime(modified);

  const prepared = entries.map((e) => ({
    name: encoder.encode(e.name),
    data: e.data,
    crc: crc32(e.data),
  }));

  const localSize = prepared.reduce((sum, e) => sum + 30 + e.name.length + e.data.length, 0);
  const centralSize = prepared.reduce((sum, e) => sum + 46 + e.name.length, 0);
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);

  let pos = 0;
  const u16 = (v: number) => {
    view.setUint16(pos, v, true);
    pos += 2;
  };
  const u32 = (v: number) => {
    view.setUint32(pos, v >>> 0, true);
    pos += 4;
  };
  const bytes = (b: Uint8Array) => {
    out.set(b, pos);
    pos += b.length;
  };

  // Local file headers, each followed by its data.
  const offsets: number[] = [];
  for (const e of prepared) {
    offsets.push(pos);
    u32(0x04034b50);
    u16(VERSION);
    u16(FLAG_UTF8);
    u16(0); // method: STORED
    u16(time);
    u16(date);
    u32(e.crc);
    u32(e.data.length); // compressed size == size when STORED
    u32(e.data.length);
    u16(e.name.length);
    u16(0); // extra field length
    bytes(e.name);
    bytes(e.data);
  }

  // Central directory.
  const centralStart = pos;
  prepared.forEach((e, i) => {
    u32(0x02014b50);
    u16(VERSION); // version made by
    u16(VERSION); // version needed
    u16(FLAG_UTF8);
    u16(0);
    u16(time);
    u16(date);
    u32(e.crc);
    u32(e.data.length);
    u32(e.data.length);
    u16(e.name.length);
    u16(0); // extra
    u16(0); // comment
    u16(0); // disk number start
    u16(0); // internal attributes
    u32(0); // external attributes
    u32(offsets[i]);
    bytes(e.name);
  });

  // End of central directory.
  const centralLength = pos - centralStart;
  u32(0x06054b50);
  u16(0); // this disk
  u16(0); // disk with the central directory
  u16(prepared.length);
  u16(prepared.length);
  u32(centralLength);
  u32(centralStart);
  u16(0); // comment length

  return out;
}
