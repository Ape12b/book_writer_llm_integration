import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { AppError } from '@nocturne/domain';
import type { Db } from './db';
import { LATEST_SCHEMA_VERSION } from './migrations';
import { ManagedFiles, sha256, toPosix } from './managed-files';

export const BACKUP_FORMAT = 1;

export interface BackupManifest {
  format: number;
  createdAt: string;
  schemaVersion: number;
  files: { path: string; sha256: string; bytes: number }[];
  note: string;
}

const sqlQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else out.push(toPosix(relative(base, p)));
  }
  return out;
}

function assertEmptyOrMissing(dir: string): void {
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length > 0)) {
    throw new AppError('VALIDATION', 'Destination must be an empty folder');
  }
}

/** Consistent snapshot of the catalog (VACUUM INTO) plus managed originals. Credentials are never included. */
export function createBackup(db: Db, files: ManagedFiles, destDir: string): BackupManifest {
  const dest = resolve(destDir);
  assertEmptyOrMissing(dest);
  try {
    mkdirSync(dest, { recursive: true });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec(`VACUUM INTO ${sqlQuote(join(dest, 'catalog.sqlite'))}`);
    const originals = files.resolve('originals');
    if (existsSync(originals)) cpSync(originals, join(dest, 'originals'), { recursive: true });
    const trash = files.resolve('trash');
    if (existsSync(trash) && readdirSync(trash).length > 0) cpSync(trash, join(dest, 'trash'), { recursive: true });
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      createdAt: new Date().toISOString(),
      schemaVersion: (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      files: listFiles(dest).map((p) => {
        const bytes = readFileSync(join(dest, p));
        return { path: p, sha256: sha256(bytes), bytes: bytes.byteLength };
      }),
      note: 'Contains catalog and original files. Credentials are not included.'
    };
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('STORAGE', 'Backup failed', { cause: String(err) });
  }
}

export interface RestoreReport {
  schemaVersion: number;
  restoredFiles: number;
  missingFiles: string[];
}

/**
 * Restores a backup into a new data directory (never over existing data). Only files listed in the
 * manifest are copied; unlisted files cause rejection. Checksums, the restored database's actual
 * schema version, integrity and foreign keys are verified before the result replaces the target.
 */
export function restoreBackup(backupDir: string, targetDir: string): RestoreReport {
  const src = resolve(backupDir);
  const target = resolve(targetDir);
  assertEmptyOrMissing(target);
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8')) as BackupManifest;
  } catch {
    throw new AppError('VALIDATION', 'Backup manifest is missing or unreadable');
  }
  if (manifest.format !== BACKUP_FORMAT || !Array.isArray(manifest.files)) throw new AppError('VALIDATION', 'Unsupported backup format');
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1 || manifest.schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new AppError('VALIDATION', 'Backup schema version is not supported by this version of Nocturne', { found: manifest.schemaVersion, supported: LATEST_SCHEMA_VERSION });
  }

  // 1. Validate the manifest itself: only the catalog and originals/** may appear, no duplicates.
  const listed = new Set<string>();
  for (const f of manifest.files) {
    const p = resolve(src, String(f.path));
    const rel = toPosix(relative(src, p));
    if (rel.startsWith('..') || isAbsolute(rel) || rel !== f.path) throw new AppError('VALIDATION', 'Backup contains an unsafe path');
    if (rel !== 'catalog.sqlite' && !rel.startsWith('originals/') && !rel.startsWith('trash/')) throw new AppError('VALIDATION', 'Backup lists an unexpected file', { path: rel });
    if (listed.has(rel.toLowerCase())) throw new AppError('VALIDATION', 'Backup lists a file twice', { path: rel });
    listed.add(rel.toLowerCase());
    if (!existsSync(p) || sha256(readFileSync(p)) !== f.sha256) {
      throw new AppError('VALIDATION', 'Backup file failed checksum verification', { path: f.path });
    }
  }
  if (!listed.has('catalog.sqlite')) throw new AppError('VALIDATION', 'Backup has no catalog');

  // 2. Reject files that are present but not covered by the manifest.
  for (const p of listFiles(src)) {
    if (p !== 'manifest.json' && !listed.has(p.toLowerCase())) {
      throw new AppError('VALIDATION', 'Backup contains a file that is not in its manifest', { path: p });
    }
  }

  // 3. Build in a unique staging directory created (and only cleaned up) by this call.
  mkdirSync(dirname(target), { recursive: true });
  const staging = mkdtempSync(join(dirname(target), `.${basename(target)}.restoring-`));
  try {
    const files = new ManagedFiles(staging);
    files.init();
    for (const f of manifest.files) {
      const dest = join(staging, f.path);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(src, f.path), dest);
    }

    const db = new DatabaseSync(join(staging, 'catalog.sqlite'));
    let missing: string[] = [];
    try {
      const actual = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (actual !== manifest.schemaVersion) {
        throw new AppError('VALIDATION', 'Backup catalog version does not match its manifest', { manifest: manifest.schemaVersion, actual });
      }
      if (actual < 1 || actual > LATEST_SCHEMA_VERSION) {
        throw new AppError('VALIDATION', 'Backup catalog version is not supported by this version of Nocturne', { actual, supported: LATEST_SCHEMA_VERSION });
      }
      const ic = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
      if (ic.length !== 1 || ic[0]!.integrity_check !== 'ok') throw new AppError('VALIDATION', 'Restored catalog failed integrity check');
      const fk = db.prepare('PRAGMA foreign_key_check').all();
      if (fk.length > 0) throw new AppError('VALIDATION', 'Restored catalog has broken relations', { count: fk.length });
      const rows = db.prepare('SELECT managed_path FROM source_files WHERE deleted_at IS NULL').all() as { managed_path: string }[];
      missing = rows.map((r) => r.managed_path).filter((p) => {
        try {
          return !files.exists(p);
        } catch {
          return true;
        }
      });
    } finally {
      db.close();
    }
    if (existsSync(target)) rmdirSync(target); // verified empty above
    renameSync(staging, target);
    return { schemaVersion: manifest.schemaVersion, restoredFiles: manifest.files.length, missingFiles: missing };
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    if (err instanceof AppError) throw err;
    throw new AppError('STORAGE', 'Restore failed', { cause: String(err) });
  }
}