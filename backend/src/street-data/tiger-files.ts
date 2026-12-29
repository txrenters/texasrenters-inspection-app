import { inflateRawSync } from 'node:zlib';

/**
 * Reading the Census Bureau's TIGER/Line files without a library: a ZIP
 * holding a dBASE table (`.dbf`) and a shapefile (`.shp`), both formats decades
 * old and fixed. Three small readers, each trusting nothing about lengths:
 * anything that does not fit throws, and the caller writes nothing.
 */

interface ZipEntry {
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
/** The most one file is allowed to unpack to: Harris County's table is about 55 MB. */
export const MOST_UNPACKED_BYTES = 200 * 1024 * 1024;

/** The files in a ZIP, by name, from its central directory. */
export function zipEntries(zip: Buffer): Map<string, ZipEntry> {
  const end = zip.lastIndexOf(END_OF_DIRECTORY);
  if (end < 0 || end + 22 > zip.length) throw new Error('Not a ZIP file.');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = new Map<string, ZipEntry>();
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new Error('The ZIP directory is damaged.');
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    entries.set(name, {
      method: zip.readUInt16LE(at + 10),
      compressedSize: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      localOffset: zip.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

/** One file of a ZIP, unpacked. Stored or deflated, which is all these files use. */
export function unzipEntry(zip: Buffer, entry: ZipEntry): Buffer {
  if (entry.size > MOST_UNPACKED_BYTES) throw new Error('A file in the ZIP is larger than expected.');
  const at = entry.localOffset;
  if (at + 30 > zip.length || zip.readUInt32LE(at) !== 0x04034b50) throw new Error('The ZIP is damaged.');
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  const packed = zip.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(packed);
  if (entry.method !== 8) throw new Error('A file in the ZIP is packed in a way this does not read.');
  return inflateRawSync(packed, { maxOutputLength: MOST_UNPACKED_BYTES });
}

/** The one file of the ZIP with this ending, unpacked. */
export function unzipByEnding(zip: Buffer, ending: string): Buffer {
  for (const [name, entry] of zipEntries(zip)) if (name.toLowerCase().endsWith(ending)) return unzipEntry(zip, entry);
  throw new Error(`The ZIP holds no ${ending} file.`);
}

/** A dBASE table: how many records, and a reader of one record's named fields, trimmed. */
export function dbfTable(dbf: Buffer): { count: number; row: (index: number) => Record<string, string> } {
  if (dbf.length < 33) throw new Error('Not a dBASE table.');
  const count = dbf.readUInt32LE(4);
  const headerLength = dbf.readUInt16LE(8);
  const recordLength = dbf.readUInt16LE(10);
  const fields: { name: string; length: number }[] = [];
  for (let at = 32; at + 32 <= headerLength && dbf[at] !== 0x0d; at += 32)
    fields.push({ name: dbf.subarray(at, at + 11).toString('latin1').replace(/\0.*$/, ''), length: dbf[at + 16]! });
  if (!fields.length || headerLength + count * recordLength > dbf.length + 1) throw new Error('The dBASE table is cut short.');
  return {
    count,
    row: (index) => {
      const out: Record<string, string> = {};
      let at = headerLength + index * recordLength + 1;
      for (const field of fields) {
        out[field.name] = dbf.subarray(at, at + field.length).toString('latin1').trim();
        at += field.length;
      }
      return out;
    },
  };
}

export interface LineEnds {
  fromLatitude: number;
  fromLongitude: number;
  toLatitude: number;
  toLongitude: number;
}

/**
 * Where each line of a shapefile starts and ends, in the order of its records
 * (which is the order of the table's). Null for a record that is no line. A
 * shapefile writes x before y: the longitude first.
 */
export function shpLineEnds(shp: Buffer): (LineEnds | null)[] {
  if (shp.length < 100 || shp.readInt32BE(0) !== 9994) throw new Error('Not a shapefile.');
  const ends: (LineEnds | null)[] = [];
  let at = 100;
  while (at + 8 <= shp.length) {
    const contentBytes = shp.readInt32BE(at + 4) * 2;
    const content = at + 8;
    if (content + contentBytes > shp.length) throw new Error('The shapefile is cut short.');
    const type = contentBytes >= 4 ? shp.readInt32LE(content) : 0;
    if ((type === 3 || type === 13 || type === 23) && contentBytes >= 44) {
      const parts = shp.readInt32LE(content + 36);
      const points = shp.readInt32LE(content + 40);
      const first = content + 44 + parts * 4;
      const last = first + (points - 1) * 16;
      if (points < 1 || last + 16 > content + contentBytes) throw new Error('A line of the shapefile is damaged.');
      ends.push({
        fromLongitude: shp.readDoubleLE(first),
        fromLatitude: shp.readDoubleLE(first + 8),
        toLongitude: shp.readDoubleLE(last),
        toLatitude: shp.readDoubleLE(last + 8),
      });
    } else ends.push(null);
    at = content + contentBytes;
  }
  return ends;
}
