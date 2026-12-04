import { join } from 'node:path';
import { type Db, openDb } from './db';
import { CollectionRepository } from './collections';
import { CredentialVault, unavailableCipher, type SecretCipher } from './credentials';
import { AssistantRepository, ConnectionService } from './grove';
import { ChatRepository } from './chat';
import { CountRepository } from './counts';
import { HauntingRepository } from './haunting';
import { MentionRepository } from './mention-index';
import { MentionEvidenceResolver } from './mention-evidence';
import { EvidenceRepository } from './evidence';
import { CaptureRepository } from './capture';
import { NotePlacementRepository } from './note-placements';
import { JournalRepository } from './journal';
import { ReplaceRepository } from './replace';
import { ProposalRepository } from './proposals';
import { ActRepository } from './acts';
import { ConversionRepository } from './conversion';
import { DocumentRepository } from './documents';
import { ImportJobRepository } from './import-jobs';
import { KnowledgeRepository } from './knowledge';
import { LibraryRepository } from './library';
import { LinkRepository, LoreRepository, NoteRepository, PromotionService, SceneNoteRepository } from './lore';
import { ManagedFiles } from './managed-files';
import { LATEST_SCHEMA_VERSION, migrate } from './migrations';
import { ProjectRepository } from './projects';
import { DocumentService, RecoveryJournal } from './recovery';
import { RecordDraftService, RecordJournal } from './record-recovery';
import { ReaderRepository } from './reader';
import { StagingRepository } from './staging';
import { SettingsRepository } from './settings';
import { type BackupManifest, createBackup } from './backup';

export interface Store {
  readonly dataDir: string;
  readonly db: Db;
  readonly files: ManagedFiles;
  readonly projects: ProjectRepository;
  readonly documents: DocumentRepository;
  /** Optional acts above chapters (NF-08). */
  readonly acts: ActRepository;
  readonly library: LibraryRepository;
  readonly collections: CollectionRepository;
  /** Reading position, reading status and bookmarks of imported books. */
  readonly reader: ReaderRepository;
  readonly importJobs: ImportJobRepository;
  /** Projects created from a DOCX original, with their conversion reports. */
  readonly conversions: ConversionRepository;
  /** Import staging runs and the provenance of imported records (NF-07). */
  readonly staging: StagingRepository;
  readonly lore: LoreRepository;
  readonly notes: NoteRepository;
  readonly notePlacements: NotePlacementRepository;
  readonly authorJournal: JournalRepository;
  readonly sceneNotes: SceneNoteRepository;
  readonly links: LinkRepository;
  /** Quotes that lore entries were created from or extended with (NF-09 selection actions). */
  readonly evidence: EvidenceRepository;
  /** Replace-all across the manuscript with preview and one Undo (NF-09). */
  readonly replace: ReplaceRepository;
  /** Brainstorming notes saved from reading or an assistant answer, with provenance (NF-10). Sends nothing. */
  readonly capture: CaptureRepository;
  readonly promotions: PromotionService;
  readonly documentService: DocumentService;
  readonly journal: RecoveryJournal;
  /** Recovery files and save protocol for lore entries, brainstorming notes and scene notes. */
  readonly recordJournal: RecordJournal;
  readonly recordDrafts: RecordDraftService;
  readonly settings: SettingsRepository;
  /** Operating-system-protected API key files. Only the main process reads keys. */
  readonly credentials: CredentialVault;
  /** Model connections (rows in the catalog, API keys in the credential vault). */
  readonly connections: ConnectionService;
  /** Assistant profiles and their source approvals. */
  readonly assistants: AssistantRepository;
  /** Embedding choice, source indexes and their chunks. */
  readonly knowledge: KnowledgeRepository;
  /** Stored conversations with assistants and what was sent with each answer. */
  readonly chat: ChatRepository;
  /** Suggested manuscript replacements: stored, reviewed, accepted or rejected. */
  readonly proposals: ProposalRepository;
  /** Persisted per-document word counts (derived data) for Tower analytics, with freshness and rebuild (NF-01). */
  readonly counts: CountRepository;
  /** Persisted lore mention index (derived data) for Tower analytics, with freshness, reindex and rebuild (NF-02). */
  readonly mentions: MentionRepository;
  /** Count-to-passage drill-down for mentions (NF-02 task 18): re-finds each mention in the CURRENT document. Read-only. */
  readonly mentionEvidence: MentionEvidenceResolver;
  /** Scheduled goals, per-project hold and meaningful activity; decay stage is computed from them (Plunder & Prose, docs/HAUNTING_MODEL.md). */
  readonly haunting: HauntingRepository;
  readonly schemaVersion: number;
  backup(destDir: string): BackupManifest;
  close(): void;
}

const sqlQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** Opens (creating if needed) the data directory, runs migrations and returns repositories. */
export interface OpenStoreOptions {
  /** Protects API keys with the operating system. Without it no key can be stored. */
  cipher?: SecretCipher;
}

export function openStore(dataDir: string, options: OpenStoreOptions = {}): Store {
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
    const notePlacements = new NotePlacementRepository(db);
    const sceneNotes = new SceneNoteRepository(db);
    const links = new LinkRepository(db);
    const recordJournal = new RecordJournal(files);
    const vault = new CredentialVault(files, options.cipher ?? unavailableCipher);
    const connections = new ConnectionService(db, vault);
    connections.sweepSecrets();
    const counts = new CountRepository(db);
    const mentions = new MentionRepository(db);
    lore.onChange = (projectId) => mentions.scheduleReindex(projectId);
    return {
      dataDir: files.root,
      db,
      files,
      projects,
      documents,
      acts: new ActRepository(db),
      library: new LibraryRepository(db, projects, documents, files),
      collections: new CollectionRepository(db),
      reader: new ReaderRepository(db),
      importJobs: new ImportJobRepository(db),
      conversions: new ConversionRepository(db, projects, documents),
      staging: new StagingRepository(db, projects, documents, lore, notes, files),
      lore,
      notes,
      notePlacements,
      authorJournal:new JournalRepository(db,notes,lore,notePlacements),
      sceneNotes,
      links,
      evidence: new EvidenceRepository(db, lore, links),
      replace: new ReplaceRepository(db, documents, lore),
      capture: new CaptureRepository(db, notes, files, notePlacements),
      promotions: new PromotionService(db, lore, notes),
      documentService: new DocumentService(documents, journal),
      journal,
      recordJournal,
      recordDrafts: new RecordDraftService(db, recordJournal, lore, notes, sceneNotes, documents),
      settings: new SettingsRepository(db),
      credentials: vault,
      connections,
      assistants: new AssistantRepository(db),
      knowledge: new KnowledgeRepository(db, files),
      chat: new ChatRepository(db),
      proposals: new ProposalRepository(db, documents),
      counts,
      mentions,
      mentionEvidence: new MentionEvidenceResolver(db, mentions),
      haunting: new HauntingRepository(db),
      schemaVersion: schemaVersion === LATEST_SCHEMA_VERSION ? schemaVersion : schemaVersion,
      backup: (dest) => createBackup(db, files, dest),
      close: () => {
        counts.dispose();
        mentions.dispose();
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
