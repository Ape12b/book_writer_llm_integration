import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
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

export const MANAGED_DIRS = ['originals', 'derived', 'backups', 'recovery'] as const;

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