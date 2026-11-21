import { join } from 'node:path';
import { type Db, openDb } from './db';
import { DocumentRepository } from './documents';
import { ManagedFiles } from './managed-files';
import { LATEST_SCHEMA_VERSION, migrate } from './migrations';
import { ProjectRepository } from './projects';
import { DocumentService, RecoveryJournal } from './recovery';
import { SettingsRepository } from './settings';
import { type BackupManifest, createBackup } from './backup';

export interface Store {
  readonly dataDir: string;
  readonly db: Db;
  readonly files: ManagedFiles;
  readonly projects: ProjectRepository;
  readonly documents: DocumentRepository;
  readonly documentService: DocumentService;
  readonly journal: RecoveryJournal;
  readonly settings: SettingsRepository;
  readonly schemaVersion: number;
  backup(destDir: string): BackupManifest;
  close(): void;
}

const sqlQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** Opens (creating if needed) the data directory, runs migrations and returns repositories. */
export function openStore(dataDir: string): Store {
  const files = new ManagedFiles(dataDir);
  files.init();
  files.cleanupTemps();
  const db = openDb(join(files.root, 'catalog.sqlite'));
  try {
    const schemaVersion = migrate(db, (from) => {
      // Safety copy before changing an existing database's schema.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      db.exec(`VACUUM INTO ${sqlQuote(join(files.root, 'backups', `pre-migration-v${from}-${stamp}.sqlite`))}`);
    });
    const documents = new DocumentRepository(db);
    const journal = new RecoveryJournal(files);
    return {
      dataDir: files.root,
      db,
      files,
      projects: new ProjectRepository(db),
      documents,
      documentService: new DocumentService(documents, journal),
      journal,
      settings: new SettingsRepository(db),
      schemaVersion: schemaVersion === LATEST_SCHEMA_VERSION ? schemaVersion : schemaVersion,
      backup: (dest) => createBackup(db, files, dest),
      close: () => {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } finally {
          db.close();
        }
      }
    };
  } catch (err) {
    db.close();
    throw err;
  }
}