import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { LibraryEntry } from '@nocturne/domain';
import { DocxService, ExportService, ImportService, ZipArchive, convertDocx, docxToManuscript } from '@nocturne/documents';
import { MIGRATIONS, loadExportManuscript, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, expectAppError, tempDir } from './helpers';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/docx/observatory-notes.docx');
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

const opened: Store[] = [];
function open(dir: string): Store {
  const s = openStore(dir);
  opened.push(s);
  return s;
}
afterEach(() => {
  for (const s of opened.splice(0)) { try { s.close(); } catch { /* already closed */ } }
  cleanupTempDirs();
});

async function setup(): Promise<{ dir: string; store: Store; entry: LibraryEntry; managed: string }> {
  const dir = join(tempDir(), 'data');
  const store = open(dir);
  const svc = new ImportService(store);
  svc.start([FIXTURE]);
  await svc.whenIdle();
  const entry = store.library.list({ kind: 'imported' })[0]!;
  const managed = store.files.resolve(store.reader.source(entry.id).managedPath);
  return { dir, store, entry, managed };
}

async function createFrom(store: Store, entry: LibraryEntry, managed: string, clientRequestId?: string) {
  const conv = await new DocxService().convert(managed, { itemId: entry.id, sourceId: entry.source!.id, sourceRevision: 1, title: entry.title, author: entry.author });
  const plan = docxToManuscript(conv, entry.title);
  return store.conversions.createProject({
    itemId: entry.id, title: plan.title, author: plan.author,
    chapters: plan.chapters.map((c) => ({ title: c.title, editorJson: c.doc })),
    report: conv.report, editableNotices: plan.notices, clientRequestId
  });
}

describe('migration 5 (conversion reports)', () => {
  it('upgrades a version 4 database in place and keeps the library', async () => {
    const { dir, store, entry } = await setup();
    store.db.exec('DROP TABLE index_chunks; DROP TABLE index_units; DROP TABLE embedding_settings; DROP TABLE source_grants; DROP TABLE assistant_profiles; DROP TABLE connections; DROP TABLE conversion_reports; PRAGMA user_version = 4');
    store.close();
    const upgraded = open(dir);
    expect(upgraded.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(upgraded.library.getEntry(entry.id).format).toBe('docx');
    expect(upgraded.conversions.forItem(entry.id)).toEqual([]);
    expect(readdirSync(join(dir, 'backups')).some((f) => f.startsWith('pre-migration-v4-'))).toBe(true);
  });
});

describe('Create editable project from DOCX (L11)', () => {
  it('creates a separate project with chapters and the stored report, and never touches the original', async () => {
    const { store, entry, managed } = await setup();
    const before = sha(managed);
    expect(before).toBe(sha(FIXTURE));
    const made = await createFrom(store, entry, managed);
    expect(sha(managed)).toBe(before);
    expect(made.chapters).toBe(3);
    const project = store.projects.get(made.projectId);
    expect(project).toMatchObject({ title: 'Notes from the Observatory', author: 'Ines Marrow', origin: 'user' });
    const outline = store.documents.outline(made.projectId);
    expect(outline.map((d) => d.title)).toEqual(['Beginning', 'Chapter One: The Long Night', 'Chapter Two: Morning']);
    expect(store.documents.get(outline[1]!.id).derivedText).toContain('The telescope was already warm');
    // Persisted counts (NF-01 task 16) follow the create-editable-project path (save + inserts) in the same transaction: fresh, equal to the stored word counts.
    const counted = store.counts.wordCounts(made.projectId);
    expect(counted.state).toBe('fresh');
    expect(counted.counts.items.map((i) => i.ownWords)).toEqual(outline.map((d) => d.wordCount));
    // The Library now has the imported item AND a separate authored one.
    const items = store.library.list();
    expect(items.map((i) => i.kind).sort()).toEqual(['authored', 'imported']);
    expect(store.library.getEntry(entry.id).source!.contentHash).toBe(entry.source!.contentHash);
    // The report is stored with the project and names what was left out.
    const stored = store.conversions.reportFor(made.projectId)!;
    expect(stored).toMatchObject({ libraryItemId: entry.id, sourceId: entry.source!.id, originalName: 'observatory-notes.docx' });
    expect(stored.report.notices.map((n) => n.code)).toEqual(expect.arrayContaining(['comments', 'track_changes', 'text_boxes']));
    expect(stored.editableNotices.map((n) => n.code)).toEqual(expect.arrayContaining(['editable_tables', 'editable_images']));
  });

  it('survives a restart, and a repeated click with the same request id returns the same project', async () => {
    const { dir, store, entry, managed } = await setup();
    const a = await createFrom(store, entry, managed, 'click-1');
    const b = await createFrom(store, entry, managed, 'click-1');
    expect(b.projectId).toBe(a.projectId);
    expect(store.projects.list()).toHaveLength(1);
    expect(store.documents.outline(a.projectId)).toHaveLength(3);
    store.close();
    const again = open(dir);
    expect(again.conversions.reportFor(a.projectId)).toMatchObject({ originalName: 'observatory-notes.docx' });
    expect(again.documents.outline(a.projectId)).toHaveLength(3);
    // A deliberate second conversion is a second, separate project.
    const c = await createFrom(again, again.library.list({ kind: 'imported' })[0]!, managed);
    expect(c.projectId).not.toBe(a.projectId);
    expect(again.conversions.forItem(entry.id)).toHaveLength(2);
  });

  it('is atomic: a failure while storing the report leaves no half-made project', async () => {
    const { store, entry, managed } = await setup();
    store.db.exec(`CREATE TRIGGER fail_report BEFORE INSERT ON conversion_reports BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;`);
    await expect(createFrom(store, entry, managed)).rejects.toThrow();
    expect(store.projects.list()).toHaveLength(0);
    expect(store.library.list().map((i) => i.kind)).toEqual(['imported']);
    store.db.exec('DROP TRIGGER fail_report');
    expect((await createFrom(store, entry, managed)).chapters).toBe(3);
  });

  it('refuses an item that is not a DOCX or not in the Library', async () => {
    const { store, entry } = await setup();
    const input = { title: 'x', author: '', chapters: [{ title: 'a', editorJson: { type: 'doc' as const, content: [] } }], report: { v: 1 as const, converter: 'x', counts: { headings: 0, paragraphs: 0, listItems: 0, tables: 0, images: 0, words: 0 }, notices: [] }, editableNotices: [] };
    await expectAppError(() => store.conversions.createProject({ ...input, itemId: '11111111-2222-4333-8444-555555555555' }), 'NOT_FOUND');
    const authored = store.projects.create({ title: 'Mine' });
    await expectAppError(() => store.conversions.createProject({ ...input, itemId: authored.libraryItemId }), 'NOT_FOUND');
    store.db.prepare("UPDATE library_items SET format = 'epub' WHERE id = ?").run(entry.id);
    await expectAppError(() => store.conversions.createProject({ ...input, itemId: entry.id }), 'UNSUPPORTED_FORMAT');
  });
});

describe('Export written work (L12, W07)', () => {
  it('exports a project made from the DOCX to DOCX and EPUB that reopen with the same chapter order', async () => {
    const { store, entry, managed } = await setup();
    const made = await createFrom(store, entry, managed);
    const folder = tempDir();
    const svc = new ExportService({ load: (id) => loadExportManuscript(store.projects, store.documents, id, store.acts) });
    const settle = async (id: string) => { for (let i = 0; i < 400; i++) { const j = svc.get(id); if (j.state !== 'running') return j; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timeout'); };

    const docxPath = join(folder, 'out.docx');
    const j1 = await settle(svc.start(made.projectId, 'docx', docxPath).id);
    expect(j1.state).toBe('succeeded');
    const re = await convertDocx(docxPath);
    expect(re.toc.map((t) => [t.level, t.title])).toEqual([[1, 'Beginning'], [1, 'Chapter One: The Long Night'], [3, 'Instruments'], [1, 'Chapter Two: Morning']]);

    const epubPath = join(folder, 'out.epub');
    const j2 = await settle(svc.start(made.projectId, 'epub', epubPath).id);
    expect(j2).toMatchObject({ state: 'succeeded', report: { format: 'epub', chapters: 3 } });
    const zip = ZipArchive.open(epubPath);
    try {
      const nav = zip.readText('OEBPS/nav.xhtml');
      const order = ['Beginning', 'Chapter One: The Long Night', 'Chapter Two: Morning'].map((s) => nav.indexOf(s));
      expect(order.every((x) => x > 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    } finally {
      zip.close();
    }
    expect(readdirSync(folder).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(existsSync(managed)).toBe(true);
  });

  it('reads the newest saved revision of every chapter, in manuscript order', async () => {
    const { store, entry, managed } = await setup();
    const made = await createFrom(store, entry, managed);
    const second = store.documents.outline(made.projectId)[1]!;
    const cur = store.documents.get(second.id);
    store.documents.save({
      id: second.id, expectedRevision: cur.revision, title: 'Renamed chapter',
      editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, content: [{ type: 'text', text: 'Newest saved words.' }] }] }
    });
    const m = loadExportManuscript(store.projects, store.documents, made.projectId, store.acts);
    expect(m.chapters.map((c) => c.title)).toEqual(['Beginning', 'Renamed chapter', 'Chapter Two: Morning']);
    expect(JSON.stringify(m.chapters[1]!.doc)).toContain('Newest saved words.');
    expect(JSON.stringify(m.chapters[1]!.doc)).not.toContain('telescope');
  });
});