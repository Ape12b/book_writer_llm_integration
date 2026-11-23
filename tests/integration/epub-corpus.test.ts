// Real-world EPUB corpus (Task 7 follow-up): third-party books from different producers, committed unmodified under
// tests/fixtures/epub/corpus with source, license and SHA-256 in manifest.json. Pagination itself needs a layout engine,
// so it is covered by the smoke phase "c1"; everything that can be checked without one is checked here.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveEpubLocator, type EpubChapter, type EpubLocator, type LibraryEntry } from '@nocturne/domain';
import { EpubSearchRunner, EpubService, ImportService } from '@nocturne/documents';
import { openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, tempDir } from './helpers';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS = join(here, '../fixtures/epub/corpus');
const WORKER = join(here, '../../node_modules/.cache/nocturne-test/epub-find-worker.cjs');
interface Entry {
  file: string; producer: string; sourceUrl: string; license: string; sha256: string; bytes: number;
  expect: { epubVersion: string; tocSource: 'nav' | 'ncx'; ncxPresent: boolean; layout: 'reflowable' | 'fixed'; spine: number; images: number; language: string; internalLinks?: boolean; textless?: boolean };
}
const manifest = JSON.parse(readFileSync(join(CORPUS, 'manifest.json'), 'utf8')) as { files: Entry[] };

const opened: Store[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) { try { s.close(); } catch { /* closed */ } }
  cleanupTempDirs();
});
const open = (dir: string): Store => { const s = openStore(dir); opened.push(s); return s; };

async function importIt(file: string): Promise<{ dir: string; store: Store; entry: LibraryEntry; abs: string }> {
  const dir = join(tempDir(), 'data');
  const store = open(dir);
  const svc = new ImportService(store);
  svc.start([join(CORPUS, file)]);
  await svc.whenIdle();
  const entry = store.library.list({ kind: 'imported' })[0]!;
  const src = store.reader.source(entry.id);
  return { dir, store, entry, abs: store.files.resolve(src.managedPath) };
}
const refOf = (store: Store, entry: LibraryEntry) => {
  const s = store.reader.source(entry.id);
  return { itemId: entry.id, sourceId: s.sourceId, sourceRevision: s.sourceRevision, title: s.title, author: s.author };
};
const idsIn = (html: string): Set<string> => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&')));

describe('corpus manifest', () => {
  it('lists every committed epub, with a source URL, a license and a SHA-256 that matches the bytes', () => {
    const onDisk = new Set(readdirSyncEpubs());
    expect(new Set(manifest.files.map((f) => f.file))).toEqual(onDisk);
    expect(new Set(manifest.files.map((f) => f.producer)).size).toBeGreaterThanOrEqual(3);
    for (const f of manifest.files) {
      const bytes = readFileSync(join(CORPUS, f.file));
      expect(bytes.length, f.file).toBe(f.bytes);
      expect(createHash('sha256').update(bytes).digest('hex'), f.file).toBe(f.sha256);
      expect(f.sourceUrl).toMatch(/^https:\/\//);
      expect(f.license.length).toBeGreaterThan(5);
    }
    const readme = readFileSync(join(CORPUS, '../README.md'), 'utf8');
    for (const f of manifest.files) expect(readme, f.file).toContain(f.file);
  });
  it('covers EPUB 2 contents only, EPUB 3 navigation with and without NCX, images, internal links and fixed layout', () => {
    const e = manifest.files.map((f) => f.expect);
    expect(e.some((x) => x.epubVersion === '2.0' && x.tocSource === 'ncx')).toBe(true);
    expect(e.some((x) => x.epubVersion === '3.0' && x.tocSource === 'nav' && !x.ncxPresent)).toBe(true);
    expect(e.some((x) => x.epubVersion === '3.0' && x.tocSource === 'nav' && x.ncxPresent)).toBe(true);
    expect(e.some((x) => x.images > 0)).toBe(true);
    expect(e.some((x) => x.internalLinks)).toBe(true);
    expect(e.some((x) => x.layout === 'fixed')).toBe(true);
  });
});
function readdirSyncEpubs(): string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('node:fs') as typeof import('node:fs')).readdirSync(CORPUS).filter((n) => n.endsWith('.epub'));
}

describe.each(manifest.files)('corpus book $file', (f) => {
  it('imports, keeps the original bytes, and parses its contents and reading order', async () => {
    const { store, entry, abs } = await importIt(f.file);
    expect(entry.format).toBe('epub');
    expect(createHash('sha256').update(readFileSync(abs)).digest('hex')).toBe(f.sha256);
    const book = new EpubService().openBook(abs, refOf(store, entry));
    expect(book.spine).toHaveLength(f.expect.spine);
    expect(book.tocSource).toBe(f.expect.tocSource);
    expect(book.layout).toBe(f.expect.layout);
    expect(book.language).toBe(f.expect.language);
    expect(book.toc.length).toBeGreaterThan(0);
    expect(book.spine.every((s) => s.problem === null)).toBe(true);
    // Navigation: every linked contents entry leads to a real section, and its fragment exists in that section.
    const svc = new EpubService();
    const cache = new Map<number, EpubChapter>();
    const chapter = (i: number) => { if (!cache.has(i)) cache.set(i, svc.chapter(abs, refOf(store, entry), i)); return cache.get(i)!; };
    for (const t of book.toc.filter((x) => x.linked)) {
      expect(t.spineIndex, `${t.title} should be in the reading order`).not.toBeNull();
      const c = chapter(t.spineIndex!);
      expect(c.problem).toBeNull();
      if (t.fragment) expect(idsIn(c.html).has(t.fragment), `${f.file}: contents entry "${t.title}" -> #${t.fragment}`).toBe(true);
    }
    if (f.expect.layout === 'fixed') expect(book.notices.join(' ')).toMatch(/fixed-layout EPUB.*shown reflowed/);
    else expect(book.notices.join(' ')).not.toMatch(/fixed-layout/);
  });

  it('resolves its images from the archive and every internal link to an element that exists', async () => {
    const { store, entry, abs } = await importIt(f.file);
    const svc = new EpubService();
    const ref = refOf(store, entry);
    const book = svc.openBook(abs, ref);
    const chapters = book.spine.map((_, i) => svc.chapter(abs, ref, i));
    let images = 0;
    let links = 0;
    for (const [i, c] of chapters.entries()) {
      images += (c.html.match(/<img [^>]*src="data:image\//g) ?? []).length;
      expect(c.stats.missingImages, `${f.file} section ${i}`).toBe(0);
      expect(c.stats.blockedRemote, `${f.file} section ${i}`).toBe(0);
      expect(c.html).not.toMatch(/<(script|iframe|object|embed)\b/i);
      const own = idsIn(c.html);
      for (const m of c.html.matchAll(/<a [^>]*>/g)) {
        const tag = m[0];
        const frag = /data-nct-frag="([^"]*)"/.exec(tag)?.[1]?.replace(/&amp;/g, '&');
        const sp = /data-nct-spine="(\d+)"/.exec(tag)?.[1];
        if (sp === undefined && frag === undefined) continue;
        links++;
        const target = sp === undefined ? own : (expect(Number(sp)).toBeLessThan(chapters.length), idsIn(chapters[Number(sp)]!.html));
        if (frag) expect(target.has(frag), `${f.file} section ${i}: link to ${sp ?? 'this section'}#${frag}`).toBe(true);
      }
    }
    expect(images).toBeGreaterThanOrEqual(f.expect.images);
    if (f.expect.internalLinks) expect(links).toBeGreaterThan(0);
  });

  it('keeps the reading position across a restart and a fresh render (same section, same element, same words)', async () => {
    const { dir, store, entry, abs } = await importIt(f.file);
    const ref = refOf(store, entry);
    const svc = new EpubService();
    const book = svc.openBook(abs, ref);
    // Pick the middle-most section that has a paragraph of real text with an element number.
    const candidates = book.spine.map((_, i) => i).sort((a, b) => Math.abs(a - book.spine.length / 2) - Math.abs(b - book.spine.length / 2));
    let chosen: { i: number; nb: number | null; text: string } | null = null;
    for (const i of f.expect.textless ? [] : candidates) {
      const m = [...svc.chapter(abs, ref, i).html.matchAll(/<(p|div|li|h[1-6]|span)\b[^>]*data-nb="(\d+)"[^>]*>([^<]{12,})/g)][0];
      if (m) { chosen = { i, nb: Number(m[2]), text: m[3]!.trim() }; break; }
    }
    // A book made only of page pictures (fixed layout) has no words to anchor to: its place is the section and the progression.
    if (f.expect.textless) chosen = { i: candidates[0]!, nb: null, text: '' };
    expect(chosen, `${f.file} should have a section with text`).not.toBeNull();
    const quote = chosen!.text.slice(0, 40);
    const locator: EpubLocator = { v: 1, kind: 'epub', sourceId: ref.sourceId, sourceRevision: ref.sourceRevision, spineIndex: chosen!.i, spineId: book.spine[chosen!.i]!.id, anchor: chosen!.nb, offset: 3, progression: 0.5, quote };
    store.reader.saveState(entry.id, { sourceId: ref.sourceId, locator, mode: 'paged', progress: (chosen!.i + 0.5) / book.spine.length });
    store.close();

    const again = open(dir);
    const state = again.reader.getState(entry.id)!;
    expect(state.locator).toEqual(locator);
    expect(state.mode).toBe('paged');
    const ref2 = refOf(again, entry);
    const book2 = new EpubService().openBook(again.files.resolve(again.reader.source(entry.id).managedPath), ref2);
    expect(resolveEpubLocator(state.locator as EpubLocator, book2)).toEqual({ status: 'ok', spineIndex: chosen!.i });
    // "Reflow": the section is rendered again from scratch; the element the place points at is still numbered the same and holds the same words.
    const html = new EpubService().chapter(again.files.resolve(again.reader.source(entry.id).managedPath), ref2, chosen!.i).html;
    if (chosen!.nb !== null) {
      const el = new RegExp(`data-nb="${chosen!.nb}"[^>]*>([^<]*)`).exec(html);
      expect(el?.[1]?.trim().startsWith(quote)).toBe(true);
    } else expect(html.length).toBeGreaterThan(0);
    // A different revision of the file must never be trusted blindly.
    expect(resolveEpubLocator(state.locator as EpubLocator, { ...book2, sourceRevision: 2 }).status).not.toBe('ok');
  });

  it.skipIf(f.expect.textless)('can be searched in the worker, with section ids and the revision on every result', async () => {
    const { store, entry, abs } = await importIt(f.file);
    const ref = refOf(store, entry);
    const svc = new EpubService();
    const book = svc.openBook(abs, ref);
    // Search for a word that really is in the book: the first long word of the first section with text.
    let word = '';
    for (let i = 0; i < book.spine.length && !word; i++) {
      const text = svc.chapter(abs, ref, i).html.replace(/<[^>]+>/g, ' ');
      word = /[\p{L}]{5,}/u.exec(text)?.[0] ?? '';
    }
    expect(word.length).toBeGreaterThan(0);
    const runner = new EpubSearchRunner(WORKER);
    try {
      const r = await runner.search(abs, ref, word);
      expect(r.hits.length).toBeGreaterThan(0);
      expect(r.sourceRevision).toBe(ref.sourceRevision);
      for (const h of r.hits) {
        expect(h.spineId).toBe(book.spine[h.spineIndex]!.id);
        expect(h.match.toLowerCase()).toBe(word.toLowerCase());
      }
    } finally { runner.dispose(); }
  });
});
