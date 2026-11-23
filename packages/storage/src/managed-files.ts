import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, existsSync, readdirSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { open as openAsync } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AppError } from '@nocturne/domain';

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Strips directories and characters Windows rejects. Never trusts names from archives or users. */
export function sanitizeFilename(name: string): string {
  let n = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '');
  if (!n || n === '.' || n === '..') n = 'file';
  if (RESERVED.test(n)) n = `_${n}`;
  if (n.length > 120) {
    const dot = n.lastIndexOf('.');
    const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : '';
    n = n.slice(0, 120 - ext.length) + ext;
  }
  return n;
}

export const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

export const MANAGED_DIRS = ['originals', 'derived', 'backups', 'recovery', 'trash'] as const;

export interface CopyInOptions {
  maxBytes: number;
  chunkSize?: number;
  signal?: AbortSignal;
  /** Called after each chunk with the number of bytes copied so far. */
  onProgress?: (bytesDone: number, bytesTotal: number) => void;
  /** Awaited before each chunk is read. A test seam: lets tests pause or cancel at an exact point. */
  beforeChunk?: (bytesDone: number) => Promise<void> | void;
}
export interface CopyInResult {
  contentHash: string;
  size: number;
  modifiedAt: string | null;
}

const errno = (e: unknown): string => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');

/** All app-owned files live under one root. Paths are always resolved through this class. */
export class ManagedFiles {
  readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }

  init(): void {
    mkdirSync(this.root, { recursive: true });
    for (const d of MANAGED_DIRS) mkdirSync(join(this.root, d), { recursive: true });
  }

  /** Resolve a root-relative path; rejects absolute paths, traversal, drive letters and NUL. */
  resolve(rel: string): string {
    if (typeof rel !== 'string' || rel === '' || rel.includes('\0') || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\')) {
      throw new AppError('VALIDATION', 'Invalid managed path');
    }
    const full = resolve(this.root, rel);
    const r = relative(this.root, full);
    if (r === '' || r.startsWith('..') || isAbsolute(r)) throw new AppError('VALIDATION', 'Path escapes the data directory');
    return full;
  }

  exists(rel: string): boolean {
    return existsSync(this.resolve(rel));
  }

  /** Temp file + fsync + atomic rename. A crash leaves either the old file or the new one. */
  writeAtomic(rel: string, data: Uint8Array | string): void {
    const target = this.resolve(rel);
    mkdirSync(dirname(target), { recursive: true });
    const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      const fd = openSync(tmp, 'wx');
      try {
        writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, target);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw new AppError('STORAGE', 'Could not write file', { cause: String(err) });
    }
  }

  /** Stores original bytes at originals/<hash>/<safe-name>. Identical content reuses the existing file. */
  storeOriginal(bytes: Uint8Array, originalName: string): { contentHash: string; managedPath: string } {
    const contentHash = sha256(bytes);
    const managedPath = `originals/${contentHash}/${sanitizeFilename(originalName)}`;
    if (!(existsSync(this.resolve(managedPath)) && statSync(this.resolve(managedPath)).size === bytes.byteLength)) {
      this.writeAtomic(managedPath, bytes);
    }
    return { contentHash, managedPath };
  }


  /**
   * Copies a file the user chose into a temp file under the data directory while hashing it. The source is only
   * opened for reading. Read problems are reported as `missing_file`, write problems as `storage_failure`, and the
   * partial temp file is removed on every failure.
   */
  async copyIn(sourcePath: string, tempRel: string, o: CopyInOptions): Promise<CopyInResult> {
    const dest = this.resolve(tempRel);
    mkdirSync(dirname(dest), { recursive: true });
    const unreadable = (e: unknown): AppError => {
      const code = errno(e);
      return new AppError('NOT_FOUND', code === 'ENOENT' ? 'The file does not exist' : 'The file could not be opened for reading',
        { kind: 'missing_file', reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable', errno: code });
    };
    let src;
    try {
      src = await openAsync(sourcePath, 'r');
    } catch (e) {
      throw unreadable(e);
    }
    let out: number | null = null;
    try {
      const st = await src.stat();
      if (!st.isFile()) throw new AppError('UNSUPPORTED_FORMAT', 'Only files can be imported', { kind: 'unsupported_format', reason: 'not_a_file' });
      if (st.size === 0) throw new AppError('PARSE', 'The file is empty', { kind: 'parse_error', reason: 'empty' });
      if (st.size > o.maxBytes) throw new AppError('UNSUPPORTED_FORMAT', 'The file is too large', { kind: 'too_large', bytes: st.size, limit: o.maxBytes });
      try {
        out = openSync(dest, 'wx');
      } catch (e) {
        throw new AppError('STORAGE', 'Could not create a temporary file in Library storage', { kind: 'storage_failure', errno: errno(e) });
      }
      const hash = createHash('sha256');
      const buf = Buffer.allocUnsafe(o.chunkSize ?? 1024 * 1024);
      let done = 0;
      for (;;) {
        if (o.signal?.aborted) throw new AppError('CANCELLED', 'Import cancelled');
        await o.beforeChunk?.(done);
        if (o.signal?.aborted) throw new AppError('CANCELLED', 'Import cancelled');
        let n: number;
        try {
          n = (await src.read(buf, 0, buf.length, null)).bytesRead;
        } catch (e) {
          throw unreadable(e);
        }
        if (n === 0) break;
        done += n;
        if (done > o.maxBytes) throw new AppError('UNSUPPORTED_FORMAT', 'The file is too large', { kind: 'too_large', limit: o.maxBytes });
        hash.update(buf.subarray(0, n));
        try {
          writeSync(out, buf, 0, n);
        } catch (e) {
          throw new AppError('STORAGE', 'Could not write to Library storage', { kind: 'storage_failure', errno: errno(e) });
        }
        o.onProgress?.(done, st.size);
      }
      if (done !== st.size) throw new AppError('PARSE', 'The file changed while it was being imported', { kind: 'parse_error', reason: 'changed' });
      try {
        fsyncSync(out);
      } catch (e) {
        throw new AppError('STORAGE', 'Could not flush Library storage', { kind: 'storage_failure', errno: errno(e) });
      }
      return { contentHash: hash.digest('hex'), size: done, modifiedAt: Number.isFinite(st.mtimeMs) ? st.mtime.toISOString() : null };
    } catch (err) {
      if (out !== null) {
        try { closeSync(out); } catch { /* already closed */ }
        out = null;
      }
      rmSync(dest, { force: true });
      throw err;
    } finally {
      if (out !== null) closeSync(out);
      await src.close();
    }
  }

  /** Atomic rename inside the data directory. Refuses to replace an existing file. */
  commit(fromRel: string, toRel: string): void {
    const from = this.resolve(fromRel);
    const to = this.resolve(toRel);
    if (existsSync(to)) throw new AppError('STORAGE', 'Target file already exists', { kind: 'storage_failure', reason: 'exists' });
    try {
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
    } catch (e) {
      throw new AppError('STORAGE', 'Could not move the file into place', { kind: 'storage_failure', errno: errno(e) });
    }
  }

  /** Moves a managed file to `trash/<id>/<name>` (recoverable). Returns the trash path. */
  moveToTrash(rel: string, id: string): string {
    const trashRel = `trash/${id}/${basename(rel)}`;
    this.commit(rel, trashRel);
    this.removeEmptyParents(rel);
    return trashRel;
  }

  /** Moves a file back from trash. If `toRel` is taken, picks `<dir>/<id>/<name>` instead and returns the path used. */
  restoreFromTrash(trashRel: string, toRel: string, id: string): string {
    let target = toRel;
    if (this.exists(target)) target = `${dirname(toRel)}/${id}/${basename(toRel)}`;
    this.commit(trashRel, target);
    this.removeEmptyParents(trashRel);
    return target;
  }

  /** Deletes a managed file for good and any directories it leaves empty. */
  deleteFile(rel: string): void {
    rmSync(this.resolve(rel), { force: true });
    this.removeEmptyParents(rel);
  }

  /** Removes now-empty directories above a file, never the top-level managed folders themselves. */
  private removeEmptyParents(rel: string): void {
    let dir = dirname(this.resolve(rel));
    const tops = new Set(MANAGED_DIRS.map((d) => join(this.root, d)));
    while (!tops.has(dir) && dir.startsWith(this.root) && dir !== this.root) {
      try {
        if (readdirSync(dir).length > 0) return;
        rmdirSync(dir);
      } catch {
        return;
      }
      dir = dirname(dir);
    }
  }
  /** Removes leftover temp files from interrupted writes. Returns the number removed. */
  cleanupTemps(): number {
    let removed = 0;
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.startsWith('.') && e.name.endsWith('.tmp')) {
          rmSync(p, { force: true });
          removed++;
        }
      }
    };
    for (const d of MANAGED_DIRS) if (existsSync(join(this.root, d))) walk(join(this.root, d));
    return removed;
  }
}

export const toPosix = (p: string): string => p.split(sep).join('/');