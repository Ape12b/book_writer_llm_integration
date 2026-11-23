// Production ZIP writer for DOCX and EPUB export. Names are checked with the same rules the safe reader applies, sizes are
// bounded, timestamps are fixed so the same input gives the same bytes, and ZIP64 is refused rather than written wrongly.
import { crc32, deflateRawSync } from 'node:zlib';
import { AppError } from '@nocturne/domain';
import { normalizeArchivePath } from './zip';

export interface ZipFile {
  name: string;
  data: string | Buffer;
  /** Store without compression (the EPUB `mimetype` entry must be stored). */
  store?: boolean;
}

const MAX_ENTRIES = 60_000;
const MAX_TOTAL = 0xf000_0000; // stays below the 4 GiB ZIP limit with room for headers
// 2000-01-01 00:00:00 in DOS date/time format.
const DOS_DATE = ((2000 - 1980) << 9) | (1 << 5) | 1;

export function zipBuffer(files: readonly ZipFile[], signal?: AbortSignal): Buffer {
  if (files.length > MAX_ENTRIES) throw new AppError('VALIDATION', 'Too many files for one archive');
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (const f of files) {
    if (signal?.aborted) throw new AppError('CANCELLED', 'The export was cancelled');
    const name = normalizeArchivePath(f.name);
    if (!name || name !== f.name || seen.has(name.toLowerCase())) throw new AppError('VALIDATION', 'Invalid or repeated file name in the export');
    seen.add(name.toLowerCase());
    const raw = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data;
    const method = f.store || raw.length < 64 ? 0 : 8;
    const body = method === 0 ? raw : deflateRawSync(raw, { level: 6 });
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8); cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12); cen.writeUInt16LE(DOS_DATE, 14);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    parts.push(local, nameBuf, body);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + body.length;
    if (offset > MAX_TOTAL) throw new AppError('VALIDATION', 'The export is too large for one file');
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}
