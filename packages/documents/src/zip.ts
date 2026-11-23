import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';
import { importError } from './errors';

/**
 * Bounds applied to every archive before anything is read from it. EPUB and DOCX are ZIP files from untrusted
 * sources. Declared sizes are checked first, then inflation is capped, then the CRC is verified.
 */
export const ZIP_LIMITS = {
  /** Entries in the central directory. */
  maxEntries: 20_000,
  /** Size of the central directory itself. */
  maxDirectoryBytes: 32 * 1024 * 1024,
  /** Sum of declared uncompressed sizes. */
  maxTotalUncompressed: 4 * 1024 * 1024 * 1024,
  /** Largest single declared uncompressed entry. */
  maxEntryUncompressed: 1024 * 1024 * 1024,
  /** Entries bigger than this that expand by more than `maxRatio` are treated as decompression bombs. */
  ratioFloorBytes: 1024 * 1024,
  maxRatio: 1000,
  /** Default cap for reading one entry into memory (XML metadata files). */
  maxReadBytes: 4 * 1024 * 1024
} as const;

export type ZipLimits = { -readonly [K in keyof typeof ZIP_LIMITS]: number };

export interface ZipEntry {
  /** Normalized, safe, POSIX-style path without a trailing slash. */
  path: string;
  isDirectory: boolean;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  localOffset: number;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Returns a safe relative POSIX path for an archive entry name, or null when the name could escape a target folder
 * or means something special on Windows: absolute paths, drive letters, UNC prefixes, `..` or `.` segments, empty
 * segments, backslashes, colons (drive letters and alternate data streams), control characters, reserved device
 * names and segments ending in a dot or space. A trailing slash (directory entry) is accepted and removed.
 */
export function normalizeArchivePath(name: string): string | null {
  if (typeof name !== 'string' || name.length === 0 || name.length > 1024) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\:*?"<>|]/.test(name)) return null;
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name;
  if (trimmed.length === 0 || trimmed.startsWith('/')) return null;
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return null;
    if (/[. ]$/.test(part) || WINDOWS_RESERVED.test(part)) return null;
  }
  return parts.join('/');
}

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

/**
 * Read-only ZIP reader that works on a file path without loading the archive. Supports stored and deflated entries
 * (what EPUB and DOCX use), rejects ZIP64, multi-disk and encrypted archives with distinct error kinds.
 */
export class ZipArchive {
  readonly entries: readonly ZipEntry[];
  private readonly byPath = new Map<string, ZipEntry>();

  private constructor(private fd: number, private readonly size: number, entries: ZipEntry[], private readonly limits: ZipLimits) {
    this.entries = entries;
    for (const e of entries) this.byPath.set(e.path, e);
  }

  static open(path: string, overrides: Partial<ZipLimits> = {}): ZipArchive {
    const limits: ZipLimits = { ...ZIP_LIMITS, ...overrides };
    let fd: number;
    try {
      fd = openSync(path, 'r');
    } catch {
      throw importError('missing_file', 'The file could not be opened', { reason: 'unreadable' });
    }
    try {
      const size = fstatSync(fd).size;
      return new ZipArchive(fd, size, ZipArchive.readDirectory(fd, size, limits), limits);
    } catch (err) {
      closeSync(fd);
      throw err;
    }
  }

  private static readAt(fd: number, position: number, length: number): Buffer {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, position + got);
      if (n === 0) throw importError('parse_error', 'The archive ends unexpectedly', { reason: 'truncated' });
      got += n;
    }
    return buf;
  }

  private static readDirectory(fd: number, size: number, limits: ZipLimits): ZipEntry[] {
    if (size < 22) throw importError('parse_error', 'The file is too small to be a ZIP archive', { reason: 'truncated' });
    const tailLen = Math.min(size, 22 + 65535);
    const tail = ZipArchive.readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_EOCD && i + 22 + tail.readUInt16LE(i + 20) <= tail.length) { eocd = i; break; }
    }
    if (eocd < 0) throw importError('parse_error', 'The ZIP directory was not found (the file may be cut off)', { reason: 'no_eocd' });
    const disk = tail.readUInt16LE(eocd + 4);
    const cdDisk = tail.readUInt16LE(eocd + 6);
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (disk !== 0 || cdDisk !== 0) throw importError('unsupported_format', 'Multi-part ZIP archives are not supported', { reason: 'multi_disk' });
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw importError('unsupported_format', 'ZIP64 archives are not supported', { reason: 'zip64' });
    }
    if (total > limits.maxEntries) throw importError('unsafe_archive', 'The archive has too many entries', { entries: total, limit: limits.maxEntries });
    if (cdSize > limits.maxDirectoryBytes) throw importError('unsafe_archive', 'The archive directory is too large', { limit: limits.maxDirectoryBytes });
    if (cdOffset + cdSize > size - tailLen + eocd) throw importError('parse_error', 'The ZIP directory points outside the file', { reason: 'bad_directory' });
    const dir = ZipArchive.readAt(fd, cdOffset, cdSize);

    const entries: ZipEntry[] = [];
    const seen = new Set<string>();
    let totalUncompressed = 0;
    let pos = 0;
    for (let i = 0; i < total; i++) {
      if (pos + 46 > dir.length || dir.readUInt32LE(pos) !== SIG_CEN) throw importError('parse_error', 'The ZIP directory is damaged', { reason: 'bad_entry' });
      const flags = dir.readUInt16LE(pos + 8);
      const method = dir.readUInt16LE(pos + 10);
      const crc = dir.readUInt32LE(pos + 16);
      const csize = dir.readUInt32LE(pos + 20);
      const usize = dir.readUInt32LE(pos + 24);
      const nameLen = dir.readUInt16LE(pos + 28);
      const extraLen = dir.readUInt16LE(pos + 30);
      const commentLen = dir.readUInt16LE(pos + 32);
      const localOffset = dir.readUInt32LE(pos + 42);
      const next = pos + 46 + nameLen + extraLen + commentLen;
      if (next > dir.length) throw importError('parse_error', 'The ZIP directory is damaged', { reason: 'bad_entry' });
      const rawName = dir.toString((flags & 0x800) !== 0 ? 'utf8' : 'latin1', pos + 46, pos + 46 + nameLen);
      pos = next;
      if ((flags & 0x1) !== 0) throw importError('encrypted', 'The archive contains encrypted entries', { reason: 'zip_encrypted' });
      if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff) {
        throw importError('unsupported_format', 'ZIP64 archives are not supported', { reason: 'zip64' });
      }
      const path = normalizeArchivePath(rawName);
      if (path === null) throw importError('unsafe_archive', 'The archive contains an unsafe file path', { reason: 'unsafe_path' });
      const key = path.toLowerCase();
      if (seen.has(key)) throw importError('unsafe_archive', 'The archive lists the same path twice', { reason: 'duplicate_path' });
      seen.add(key);
      if (usize > limits.maxEntryUncompressed) throw importError('unsafe_archive', 'An archive entry is too large', { limit: limits.maxEntryUncompressed });
      if (usize > limits.ratioFloorBytes && usize > Math.max(csize, 1) * limits.maxRatio) {
        throw importError('unsafe_archive', 'An archive entry expands suspiciously (possible decompression bomb)', { reason: 'ratio' });
      }
      totalUncompressed += usize;
      if (totalUncompressed > limits.maxTotalUncompressed) throw importError('unsafe_archive', 'The archive expands to too much data', { limit: limits.maxTotalUncompressed });
      if (localOffset + 30 + csize > size) throw importError('parse_error', 'An archive entry points outside the file', { reason: 'bad_offset' });
      entries.push({
        path, isDirectory: rawName.endsWith('/'), method, compressedSize: csize, uncompressedSize: usize, crc32: crc, localOffset
      });
    }
    return entries;
  }

  has(path: string): boolean {
    return this.byPath.has(path);
  }

  entry(path: string): ZipEntry | undefined {
    return this.byPath.get(path);
  }

  /**
   * Reads one entry into memory, never more than `maxBytes` after inflation, and verifies the size and CRC-32 the
   * directory declared. Unsafe or damaged data raises an import error; nothing is written to disk.
   */
  read(path: string, maxBytes: number = this.limits.maxReadBytes): Buffer {
    const e = this.byPath.get(path);
    if (!e || e.isDirectory) throw importError('parse_error', 'A required file is missing from the archive', { reason: 'missing_entry' });
    if (e.uncompressedSize > maxBytes) throw importError('unsafe_archive', 'An archive entry is larger than allowed', { reason: 'entry_too_large', limit: maxBytes });
    const loc = ZipArchive.readAt(this.fd, e.localOffset, 30);
    if (loc.readUInt32LE(0) !== SIG_LOC) throw importError('parse_error', 'The archive is damaged', { reason: 'bad_local_header' });
    const start = e.localOffset + 30 + loc.readUInt16LE(26) + loc.readUInt16LE(28);
    if (start + e.compressedSize > this.size) throw importError('parse_error', 'The archive is damaged', { reason: 'bad_offset' });
    const raw = ZipArchive.readAt(this.fd, start, e.compressedSize);
    let data: Buffer;
    if (e.method === 0) data = raw;
    else if (e.method === 8) {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.min(maxBytes, e.uncompressedSize) + 1 });
      } catch (err) {
        if (err instanceof RangeError) throw importError('unsafe_archive', 'An archive entry expands beyond its declared size', { reason: 'bomb' });
        throw importError('parse_error', 'An archive entry could not be decompressed', { reason: 'inflate' });
      }
    } else throw importError('unsupported_format', 'The archive uses an unsupported compression method', { reason: 'method', method: e.method });
    if (data.length !== e.uncompressedSize) throw importError('parse_error', 'An archive entry has the wrong size', { reason: 'size_mismatch' });
    if (crc32(data) !== e.crc32) throw importError('parse_error', 'An archive entry failed its checksum', { reason: 'crc' });
    return data;
  }

  readText(path: string, maxBytes?: number): string {
    return this.read(path, maxBytes).toString('utf8').replace(/^\uFEFF/, '');
  }

  close(): void {
    if (this.fd >= 0) {
      closeSync(this.fd);
      this.fd = -1;
    }
  }
}
