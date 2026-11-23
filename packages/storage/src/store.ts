import { join } from 'node:path';
import { type Db, openDb } from './db';
import { CollectionRepository } from './collections';
import { ConversionRepository } from './conversion';
import { DocumentRepository } from './documents';
import { ImportJobRepository } from './import-jobs';
import { LibraryRepository } from './library';
import { LinkRepository, LoreRepository, NoteRepository, PromotionService, SceneNoteRepository } from './lore';
import { ManagedFiles } from './managed-files';
import { LATEST_SCHEMA_VERSION, migrate } from './migrations';
import { ProjectRepository } from './projects';
import { DocumentService, RecoveryJournal } from './recovery';
import { RecordDraftService, RecordJournal } from './record-recovery';
import { ReaderRepository } from './reader';
import { SettingsRepository } from './settings';
import { type BackupManifest, createBackup } from './backup';

export interface Store {
  readonly dataDir: string;
  readonly db: Db;
  readonly files: ManagedFiles;
  readonly projects: ProjectRepository;
  readonly documents: DocumentRepository;
  readonly library: LibraryRepository;
  readonly collections: CollectionRepository;
  /** Reading position, reading status and bookmarks of imported books. */
  readonly reader: ReaderRepository;
  readonly importJobs: ImportJobRepository;
  /** Projects created from a DOCX original, with their conversion reports. */
  readonly conversions: ConversionRepository;
  readonly lore: LoreRepository;
  readonly notes: NoteRepository;
  readonly sceneNotes: SceneNoteRepository;
  readonly links: LinkRepository;
  readonly promotions: PromotionService;
  readonly documentService: DocumentService;
  readonly journal: RecoveryJournal;
  /** Recovery files and save protocol for lore entries, brainstorming notes and scene notes. */
  readonly recordJournal: RecordJournal;
  readonly recordDrafts: RecordDraftService;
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
    const projects = new ProjectRepository(db);
    const lore = new LoreRepository(db);
    const notes = new NoteRepository(db);
    const sceneNotes = new SceneNoteRepository(db);
    const recordJournal = new RecordJournal(files);
    return {
      dataDir: files.root,
      db,
      files,
      projects,
      documents,
      library: new LibraryRepository(db, projects, documents, files),
      collections: new CollectionRepository(db),
      reader: new ReaderRepository(db),
      importJobs: new ImportJobRepository(db),
      conversions: new ConversionRepository(db, projects, documents),
      lore,
      notes,
      sceneNotes,
      links: new LinkRepository(db),
      promotions: new PromotionService(db, lore, notes),
      documentService: new DocumentService(documents, journal),
      journal,
      recordJournal,
      recordDrafts: new RecordDraftService(db, recordJournal, lore, notes, sceneNotes, documents),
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