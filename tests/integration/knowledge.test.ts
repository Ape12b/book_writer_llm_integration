// Task 12: indexing, retrieval, permissions at send time, citations. Real store, real extraction (manuscript, lore, EPUB, PDF, DOCX
// fixtures, real PDF worker), real KnowledgeService. The embedding SERVER is a MOCK (see `embedMock`): an in-process fetch that
// implements /embeddings with a deterministic word-hash embedding, so retrieval results are checkable. It proves protocol, ordering,
// permissions and failure handling; it says nothing about the quality of any real embedding model (see tests/live for that).
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { KnowledgeService, type FetchLike } from '@nocturne/ai';
import { type Connection, type IndexSourceRef, type LibraryEntry } from '@nocturne/domain';
import { DocxService, EpubService, ImportService, PdfAssets, PdfRunner } from '@nocturne/documents';
import { openStore, type Store } from '@nocturne/storage';
import { TEST_PDF_WORKER_FILE } from '../support/build-find-worker';
import { cleanupTempDirs, tempDir } from './helpers';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');
const PDFJS = join(dirname(fileURLToPath(import.meta.url)), '../../node_modules/pdfjs-dist');

// ---- the MOCK embedding server ---------------------------------------------------------------------------------------------

interface Deferred { promise: Promise<void>; resolve(): void }
const defer = (): Deferred => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };

const wordsOf = (t: string): string[] => t.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
function hashWord(w: string, salt: string): number {
  let h = 2166136261;
  for (const c of salt + '|' + w) { h ^= c.codePointAt(0)!; h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/** MOCK. Words hash into `dim` buckets (per model: a different salt and size), so overlapping words mean similar vectors. */
function embedMock(models: Record<string, number> = { 'embed-a': 64 }) {
  const calls: { url: string; model: string; texts: string[]; at: number }[] = [];
  let plan: { arrived: Deferred; release: Deferred } | null = null;
  let failWith: (() => Response | Error) | null = null;
  const vector = (model: string, text: string): number[] => {
    const dim = models[model] ?? 64;
    const v = new Array<number>(dim).fill(0);
    for (const w of wordsOf(text)) v[hashWord(w, model) % dim]! += 1;
    return v;
  };
  const f: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { model: string; input: string[] };
    calls.push({ url, model: body.model, texts: body.input, at: calls.length });
    const p = plan;
    if (p) {
      plan = null;
      p.arrived.resolve();
      await new Promise<void>((resolve, reject) => {
        void p.release.promise.then(resolve);
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    }
    if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (failWith) { const r = failWith(); if (r instanceof Error) throw r; return r; }
    return new Response(JSON.stringify({ data: body.input.map((t, index) => ({ index, embedding: vector(body.model, t) })) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return {
    fetch: f, calls, vector,
    /** The NEXT request is held after it was recorded, until `release.resolve()` or the request is aborted. */
    pauseNext: () => { const p = { arrived: defer(), release: defer() }; plan = p; return p; },
    failAll: (fn: (() => Response | Error) | null) => { failWith = fn; },
    sentText: (): string => calls.flatMap((c) => c.texts).join('\n')
  };
}

// ---- the world ---------------------------------------------------------------------------------------------------------------

const opened: Store[] = [];
const runners: PdfRunner[] = [];
afterEach(() => {
  for (const r of runners.splice(0)) r.dispose();
  for (const s of opened.splice(0)) { try { s.close(); } catch { /* already closed */ } }
  cleanupTempDirs();
});

const para = (text: string) => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: [{ type: 'text', text }] });
const docOf = (...texts: string[]) => ({ type: 'doc' as const, content: texts.map(para) });

const CHAT_URL = 'http://127.0.0.1:9/v1'; // never contacted: chat is Task 13a
const EMB_URL = 'http://127.0.0.1:10/v1'; // never contacted: the mock fetch answers

async function world(models?: Record<string, number>) {
  const dir = join(tempDir(), 'data');
  const store = openStore(dir);
  opened.push(store);
  const mock = embedMock(models);
  const runner = new PdfRunner(TEST_PDF_WORKER_FILE, new PdfAssets(PDFJS).dirs());
  runners.push(runner);
  const k = new KnowledgeService({ store, epub: new EpubService(), docx: new DocxService(), pdf: runner, fetch: mock.fetch, retryDelayMs: () => 0, maxRetries: 2 });
  const chat = await store.connections.save({ name: 'Chat', adapterType: 'openai-compatible', endpoint: CHAT_URL, modelId: 'chat-m' });
  const emb = await store.connections.save({ name: 'Embed', adapterType: 'openai-compatible', endpoint: EMB_URL, modelId: '' });
  const profile = store.assistants.create({ name: 'Helper', connectionId: chat.id });
  const proj = store.projects.create({ title: 'The Observatory' });
  const projectId = proj.project.id;
  const scene = (title: string, ...texts: string[]) => store.documents.create({ projectId, kind: 'scene', parentId: proj.firstDocumentId, title, editorJson: docOf(...texts) });
  const useEmbedding = (c: Connection = emb, model = 'embed-a') => {
    const cfg = store.knowledge.embeddingConfig();
    return store.knowledge.saveEmbeddingConfig({ connectionId: c.id, modelId: model }, cfg.revision);
  };
  const ms: IndexSourceRef = { kind: 'project', targetId: projectId, part: 'manuscript' };
  const lore: IndexSourceRef = { kind: 'project', targetId: projectId, part: 'lore' };
  const approve = (parts: ('manuscript' | 'lore' | 'notes')[] = ['manuscript']) => store.assistants.grant({ profileId: profile.id, kind: 'project', targetId: projectId, parts });
  const grantOf = () => store.assistants.get(profile.id).grants[0]!;
  const importFile = async (path: string): Promise<LibraryEntry> => {
    const svc = new ImportService(store);
    svc.start([path]);
    await svc.whenIdle();
    return store.library.list({ kind: 'imported' }).find((e) => e.source!.originalName === path.split(/[\\/]/).pop())!;
  };
  return { dir, store, mock, k, runner, chat, emb, profile, projectId, firstDocumentId: proj.firstDocumentId, scene, useEmbedding, ms, lore, approve, grantOf, importFile };
}
type World = Awaited<ReturnType<typeof world>>;

describe('structured brainstorming retrieval', () => {
  it('indexes authored adaptations and assignments while withholding immutable source quotations', async () => {
    const w = await world();
    const source = w.scene('Private reference', 'The hidden reference passage stays behind its own source permission.');
    const act = w.store.acts.create(w.projectId, 'The homecoming');
    const captured = w.store.capture.saveIdea({ projectId: w.projectId, title: 'A return after failure', body: 'Interpret the arrival as reconciliation.',
      adaptation: 'Adapt the shipwreck into a hopeful reunion.', tags: ['reconciliation'], idempotencyKey: randomUUID(),
      placements: [{ kind: 'act', id: act.id }], source: { kind: 'manuscript', documentId: source.id, documentRevision: source.revision,
        blockId: String(source.editorJson.content[0]!.attrs!.id), quote: 'The hidden reference passage stays behind its own source permission.', prefix: '', suffix: '' } });
    const character = w.store.lore.create({projectId:w.projectId,type:'character',title:'Lenora the navigator',body:'Her private biography must not be sent under a notes grant.'});
    w.store.links.add({type:'note',id:captured.note.id},{type:'lore',id:character.id},'reunion motivation');
    const ref: IndexSourceRef = { kind: 'project', targetId: w.projectId, part: 'notes' };
    w.useEmbedding();
    await rejects(w.k.startIndex(w.profile.id, ref), 'PERMISSION');
    expect(w.mock.calls).toHaveLength(0);
    w.approve(['notes']);
    await w.k.startIndex(w.profile.id, ref); await w.k.whenIdle();
    expect(w.mock.sentText()).toContain('hopeful reunion');
    expect(w.mock.sentText()).toContain('The homecoming');
    expect(w.mock.sentText()).toContain('Lenora the navigator');
    expect(w.mock.sentText()).toContain('reunion motivation');
    expect(w.mock.sentText()).not.toContain('private biography');
    expect(w.mock.sentText()).not.toContain('hidden reference passage');
    expect(w.store.knowledge.currentText({ kind: 'note', id: captured.note.id, revision: captured.note.revision })).toContain('hopeful reunion');
    const before = w.store.notes.get(captured.note.id).revision;
    w.store.acts.rename(act.id, act.revision, 'The difficult homecoming');
    expect(w.store.knowledge.refState({ kind: 'note', id: captured.note.id, revision: before }).state).toBe('stale');
    expect(w.store.notes.searchText(captured.note.id)).toContain('The difficult homecoming');
    const linkedRevision = w.store.notes.get(captured.note.id).revision;
    w.store.lore.update(character.id,character.revision,{title:'Lenora the cartographer'});
    expect(w.store.knowledge.refState({kind:'note',id:captured.note.id,revision:linkedRevision}).state).toBe('stale');
    expect(w.store.notes.searchText(captured.note.id)).toContain('Lenora the cartographer');
  });
});

const rejects = async (p: Promise<unknown>, code: string, kind?: string): Promise<Record<string, unknown>> => {
  try { await p; } catch (e) {
    const err = e as { code?: string; details?: Record<string, unknown>; message?: string };
    if (err.code !== code || (kind !== undefined && err.details?.kind !== kind)) throw new Error(`expected ${code}/${kind ?? '*'}, got ${err.code}/${String(err.details?.kind)}: ${err.message}`);
    return err.details ?? {};
  }
  throw new Error(`expected ${code} but nothing was thrown`);
};

const chunkRows = (w: World, ref: IndexSourceRef): number => {
  const u = w.store.knowledge.unit(ref);
  return u ? Number((w.store.db.prepare('SELECT COUNT(*) AS n FROM index_chunks WHERE unit_id = ?').get(u.id) as { n: number }).n) : 0;
};

// ---- defaults and permissions ----------------------------------------------------------------------------------------------------

describe('defaults: nothing is sent and nothing is searched', () => {
  it('without an embedding service, indexing and retrieval refuse and make no request', async () => {
    const w = await world();
    w.scene('Scene', 'The clock gate opens at dusk.');
    w.approve();
    await rejects(w.k.startIndex(w.profile.id, w.ms), 'PERMISSION', 'embedding_not_configured');
    await rejects(w.k.retrieve(w.profile.id, 'clock gate'), 'PERMISSION', 'embedding_not_configured');
    expect(w.mock.calls).toHaveLength(0);
    expect(w.store.knowledge.listUnits()).toHaveLength(0);
  });

  it('an unapproved source cannot be indexed, and an imported book stays excluded until it is approved', async () => {
    const w = await world();
    w.useEmbedding();
    w.scene('Scene', 'The clock gate opens at dusk.');
    const book = await w.importFile(join(FIX, 'epub/the-lantern-orchard.epub'));
    await rejects(w.k.startIndex(w.profile.id, w.ms), 'PERMISSION', 'not_approved'); // project not approved yet
    await rejects(w.k.startIndex(w.profile.id, { kind: 'libraryItem', targetId: book.id, part: null }), 'PERMISSION', 'not_approved');
    expect(w.mock.calls).toHaveLength(0);
    // Approving the project does NOT approve the book.
    w.approve();
    await rejects(w.k.startIndex(w.profile.id, { kind: 'libraryItem', targetId: book.id, part: null }), 'PERMISSION', 'not_approved');
    // And a part of the project that was not approved is refused too.
    await rejects(w.k.startIndex(w.profile.id, w.lore), 'PERMISSION', 'part_not_approved');
    expect(w.mock.calls).toHaveLength(0);
  });

  it('an assistant without a chat connection has no effective sources, so nothing is indexed', async () => {
    const w = await world();
    w.useEmbedding();
    w.approve();
    w.store.assistants.update(w.profile.id, w.store.assistants.get(w.profile.id).revision, { name: 'Helper', connectionId: null });
    await rejects(w.k.startIndex(w.profile.id, w.ms), 'PERMISSION');
    expect(w.mock.calls).toHaveLength(0);
  });
});

describe('destination confirmation is enforced in the service, per destination', () => {
  it('never sends source text to an online embedding service until confirmed for that destination', async () => {
    const w = await world();
    w.scene('Scene', 'The clock gate opens at dusk and closes at dawn.');
    const online = await w.store.connections.save({ name: 'Hosted', adapterType: 'openai-compatible', endpoint: 'https://embed.example.com/v1', modelId: '' });
    expect(online.destination).toBe('online');
    w.useEmbedding(online);
    w.approve(); // approved for the LOCAL chat model only
    const d = await rejects(w.k.startIndex(w.profile.id, w.ms), 'PERMISSION', 'embedding_confirmation_required');
    expect(d.destination).toBe('online');
    expect(w.mock.calls).toHaveLength(0);
    // The units list says what is missing instead of offering a button that would fail.
    const [u] = await w.k.units(w.profile.id);
    expect(u).toMatchObject({ needsEmbeddingConfirmation: 'online', state: 'not_indexed' });
    // The confirmation must name the destination the user saw.
    expect(() => w.store.assistants.confirmEmbeddingDestination(w.profile.id, 'lan', 'online')).toThrow(/changed since you looked/);
    w.store.assistants.confirmEmbeddingDestination(w.profile.id, 'online', 'online');
    expect(w.grantOf()).toMatchObject({ embeddingConfirmedDestination: 'online', confirmedDestination: 'loopback' }); // chat approval untouched
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBeGreaterThan(0);
    expect(w.store.knowledge.unit(w.ms)?.state).toBe('ready');
  });

  it('re-approving after a revoke starts from nothing: the embedding confirmation is needed again', async () => {
    const w = await world();
    w.scene('Scene', 'Lanterns hang over the harbour.');
    const online = await w.store.connections.save({ name: 'Hosted', adapterType: 'openai-compatible', endpoint: 'https://embed.example.com/v1', modelId: '' });
    w.useEmbedding(online);
    w.approve();
    w.store.assistants.confirmEmbeddingDestination(w.profile.id, 'online', 'online');
    w.store.assistants.revoke(w.grantOf().id);
    w.approve();
    expect(w.grantOf().embeddingConfirmedDestination).toBe('loopback');
    await rejects(w.k.startIndex(w.profile.id, w.ms), 'PERMISSION', 'embedding_confirmation_required');
    expect(w.mock.calls).toHaveLength(0);
  });

  it('moving the embedding service to a further destination invalidates an earlier confirmation: the query is not even sent', async () => {
    const w = await world();
    w.scene('Scene', 'Lanterns hang over the harbour.');
    w.useEmbedding();
    w.approve();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    const before = w.mock.calls.length;
    const lan = await w.store.connections.save({ name: 'NAS', adapterType: 'openai-compatible', endpoint: 'http://192.168.1.50:1234/v1', modelId: '' });
    w.useEmbedding(lan);
    const r = await w.k.retrieve(w.profile.id, 'lanterns harbour');
    expect(r.passages).toHaveLength(0);
    expect(r.skipped).toContainEqual(expect.objectContaining({ kind: 'needs_confirmation', destination: 'lan' }));
    expect(w.mock.calls.length).toBe(before);
  });
});

// ---- indexing and retrieval with citations -----------------------------------------------------------------------------------------

describe('index only A, ask a known question, cite A and open the passage', () => {
  it('retrieves from the approved source, never sends the unapproved one, and the citation resolves to the real block', async () => {
    const w = await world();
    const s = w.scene('The Clock Gate', 'The clock gate of the observatory opens at dusk for the lamplighters.', 'Nobody remembers who built the gate.');
    w.scene('Harbour', 'Fishing boats carry lanterns into the harbour before the tide turns.');
    // Source B: lore the assistant is NOT approved for. Its words must never be sent.
    w.store.lore.create({ projectId: w.projectId, type: 'concept', title: 'Zebra Protocol', body: 'The secret zebra protocol is never to be shared.' });
    w.useEmbedding();
    w.approve(['manuscript']);
    const view = await w.k.startIndex(w.profile.id, w.ms);
    expect(['queued', 'extracting', 'embedding']).toContain(view.state);
    await w.k.whenIdle();
    const unit = (await w.k.units(w.profile.id))[0]!;
    expect(unit).toMatchObject({ state: 'ready', hasIndex: true });
    expect(unit.chunkCount).toBeGreaterThan(0);
    expect(w.mock.sentText()).toMatch(/clock gate/i);
    expect(w.mock.sentText()).not.toMatch(/zebra/i); // B never left the machine

    const r = await w.k.retrieve(w.profile.id, 'when does the clock gate open for the lamplighters');
    expect(r.insufficient).toBe(false);
    const top = r.passages[0]!;
    expect(top.text).toMatch(/clock gate of the observatory opens at dusk/);
    expect(top.citation).toMatchObject({ resolution: 'resolved', sourceTitle: 'The Observatory', sectionTitle: expect.stringContaining('The Clock Gate'), n: 1 });
    expect(top.citation.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(top.citation.locator).toMatchObject({ kind: 'manuscript', documentId: s.id, revision: s.revision });
    expect(w.mock.sentText()).not.toMatch(/zebra/i); // the query embedding did not carry B either
    // The unapproved lore is not retrievable even when asked for by name.
    const z = await w.k.retrieve(w.profile.id, 'zebra protocol secret');
    expect(z.passages.every((p) => !/zebra/i.test(p.text))).toBe(true);

    const target = w.k.openCitation(top.citation.id);
    expect(target.open).toMatchObject({ to: 'writing', projectId: w.projectId, tab: 'manuscript', recordId: s.id });
    // The block id is a real block of the stored document.
    const stored = w.store.documents.get(s.id);
    const blockId = (target.open as { blockId: string | null }).blockId;
    expect(stored.editorJson.content.some((n) => n.attrs?.id === blockId)).toBe(true);
  });

  it('says so when nothing matches, instead of inventing a passage', async () => {
    const w = await world();
    w.scene('Scene', 'The clock gate opens at dusk.');
    w.useEmbedding();
    w.approve();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    const r = await w.k.retrieve(w.profile.id, 'quantum chromodynamics lattice');
    expect(r.passages).toHaveLength(0);
    expect(r.insufficient).toBe(true);
    expect(r.summary).toMatch(/No passage/);
  });

  it('indexes lore and notes with record locators that open the record', async () => {
    const w = await world();
    const e = w.store.lore.create({ projectId: w.projectId, type: 'place', title: 'Marrow Well', body: 'A crooked well behind the orchard. Its water tastes of copper.\n\nChildren are told not to lean over the rim.' });
    const n = w.store.notes.create({ projectId: w.projectId, title: 'Idea', body: 'What if the lanterns remember the people who lit them?' });
    w.useEmbedding();
    w.approve(['lore', 'notes']);
    const loreRef: IndexSourceRef = { kind: 'project', targetId: w.projectId, part: 'lore' };
    const noteRef: IndexSourceRef = { kind: 'project', targetId: w.projectId, part: 'notes' };
    await w.k.startIndex(w.profile.id, loreRef);
    await w.k.whenIdle(loreRef);
    await w.k.startIndex(w.profile.id, noteRef);
    await w.k.whenIdle(noteRef);
    const r = await w.k.retrieve(w.profile.id, 'what does the crooked well water taste like copper');
    expect(r.passages[0]!.citation.locator).toMatchObject({ kind: 'lore', entryId: e.id, revision: e.revision });
    expect(w.k.openCitation(r.passages[0]!.citation.id).open).toMatchObject({ to: 'writing', tab: 'lore', recordId: e.id });
    const r2 = await w.k.retrieve(w.profile.id, 'do the lanterns remember who lit them');
    expect(r2.passages[0]!.citation.locator).toMatchObject({ kind: 'note', noteId: n.id });
    expect(w.k.openCitation(r2.passages[0]!.citation.id).open).toMatchObject({ to: 'writing', tab: 'brainstorm', recordId: n.id });
  });
});

// ---- changed revisions, missing evidence -------------------------------------------------------------------------------------------

describe('changed revisions and missing evidence', () => {
  async function indexed() {
    const w = await world();
    const s = w.scene('The Clock Gate', 'The clock gate of the observatory opens at dusk for the lamplighters.');
    w.useEmbedding();
    w.approve();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    return { w, s };
  }

  it('an edited document makes the index stale, excludes its chunks, and marks old citations stale; reindex fixes it', async () => {
    const { w, s } = await indexed();
    const before = await w.k.retrieve(w.profile.id, 'clock gate lamplighters dusk');
    const oldId = before.passages[0]!.citation.id;
    w.store.documentService.save({ id: s.id, expectedRevision: s.revision, editorJson: docOf('The clock gate now opens at noon for the astronomers.') });
    expect((await w.k.units(w.profile.id))[0]).toMatchObject({ state: 'stale' });
    const after = await w.k.retrieve(w.profile.id, 'clock gate lamplighters dusk');
    expect(after.passages).toHaveLength(0); // the old passage is no longer true: it is not offered
    expect(after.skipped).toContainEqual(expect.objectContaining({ kind: 'stale_excluded' }));
    const t = w.k.openCitation(oldId);
    expect(t.citation.resolution).toBe('stale');
    expect(t.citation.reason).toMatch(/changed after it was indexed/);
    await w.k.startIndex(w.profile.id, w.ms, { rebuild: true });
    await w.k.whenIdle();
    expect((await w.k.units(w.profile.id))[0]).toMatchObject({ state: 'ready' });
    const fresh = await w.k.retrieve(w.profile.id, 'clock gate astronomers noon');
    expect(fresh.passages[0]!.text).toMatch(/opens at noon/);
    // The old passage was replaced by the rebuild: a citation to it is reported as gone, never silently pointed elsewhere.
    expect(() => w.k.openCitation(oldId)).toThrow(/no longer in the index/);
  });

  it('a deleted document is missing evidence: excluded from retrieval, and its citation says so and opens nothing', async () => {
    const { w, s } = await indexed();
    const r = await w.k.retrieve(w.profile.id, 'clock gate lamplighters dusk');
    const id = r.passages[0]!.citation.id;
    w.store.documents.softDelete(s.id);
    const after = await w.k.retrieve(w.profile.id, 'clock gate lamplighters dusk');
    expect(after.passages).toHaveLength(0);
    const t = w.k.openCitation(id);
    expect(t.citation.resolution).toBe('missing');
    expect(t.open).toMatchObject({ to: 'none' });
    // Restoring the document brings the same revision back, so the citation resolves again (nothing was invented either way).
    w.store.documents.restore(s.id);
    expect(w.k.openCitation(id).citation.resolution).toBe('resolved');
  });

  it('a removed project part is reported missing and a book whose file vanished is not searched', async () => {
    const w = await world();
    w.useEmbedding();
    const book = await w.importFile(join(FIX, 'epub/the-lantern-orchard.epub'));
    w.store.assistants.grant({ profileId: w.profile.id, kind: 'libraryItem', targetId: book.id });
    const ref: IndexSourceRef = { kind: 'libraryItem', targetId: book.id, part: null };
    await w.k.startIndex(w.profile.id, ref);
    await w.k.whenIdle();
    expect(w.store.knowledge.unit(ref)?.state).toBe('ready');
    const r = await w.k.retrieve(w.profile.id, 'lantern orchard');
    const id = r.passages[0]!.citation.id;
    w.store.library.remove(book.id, 'catalog');
    expect(w.k.openCitation(id).citation.resolution).toBe('missing');
    expect((await w.k.retrieve(w.profile.id, 'lantern orchard')).passages).toHaveLength(0);
  });
});

// ---- imported formats ---------------------------------------------------------------------------------------------------------------

describe('extraction per format reuses the real adapters', () => {
  it('EPUB: cites a section with the reader\'s element anchor and the stored source revision', async () => {
    const w = await world();
    w.useEmbedding();
    const book = await w.importFile(join(FIX, 'epub/the-lantern-orchard.epub'));
    w.store.assistants.grant({ profileId: w.profile.id, kind: 'libraryItem', targetId: book.id });
    const ref: IndexSourceRef = { kind: 'libraryItem', targetId: book.id, part: null };
    await w.k.startIndex(w.profile.id, ref);
    await w.k.whenIdle();
    const r = await w.k.retrieve(w.profile.id, 'the crooked tree by the well Marrow');
    expect(r.passages.length).toBeGreaterThan(0);
    const c = r.passages[0]!.citation;
    expect(c).toMatchObject({ resolution: 'resolved', sourceTitle: 'The Lantern Orchard', sourceId: book.source!.id, sourceRevision: w.store.reader.source(book.id).sourceRevision });
    expect(c.locator).toMatchObject({ kind: 'epub', sourceId: book.source!.id, sourceRevision: w.store.reader.source(book.id).sourceRevision });
    const open = w.k.openCitation(c.id).open;
    expect(open).toMatchObject({ to: 'reader', itemId: book.id });
    // Nothing from the book's images or markup reached the index.
    const texts = w.store.db.prepare('SELECT text FROM index_chunks').all() as { text: string }[];
    expect(texts.some((t) => /<\w+|data:image|Image not shown/.test(t.text))).toBe(false);
  });

  it('DOCX: cites a converted block id', async () => {
    const w = await world();
    w.useEmbedding();
    const doc = await w.importFile(join(FIX, 'docx/observatory-notes.docx'));
    w.store.assistants.grant({ profileId: w.profile.id, kind: 'libraryItem', targetId: doc.id });
    const ref: IndexSourceRef = { kind: 'libraryItem', targetId: doc.id, part: null };
    await w.k.startIndex(w.profile.id, ref);
    await w.k.whenIdle();
    expect(w.store.knowledge.unit(ref)?.state).toBe('ready');
    const r = await w.k.retrieve(w.profile.id, 'observatory');
    expect(r.passages.length).toBeGreaterThan(0);
    expect(r.passages[0]!.citation.locator).toMatchObject({ kind: 'docx', sourceId: doc.source!.id });
  });

  it('PDF with a text layer: one passage per page with zero-based page locators', async () => {
    const w = await world();
    w.useEmbedding();
    const pdf = await w.importFile(join(FIX, 'pdf/lantern-almanac-text.pdf'));
    w.store.assistants.grant({ profileId: w.profile.id, kind: 'libraryItem', targetId: pdf.id });
    const ref: IndexSourceRef = { kind: 'libraryItem', targetId: pdf.id, part: null };
    await w.k.startIndex(w.profile.id, ref);
    await w.k.whenIdle();
    expect(w.store.knowledge.unit(ref)).toMatchObject({ state: 'ready', limitation: null });
    const locs = (w.store.db.prepare('SELECT locator_json FROM index_chunks').all() as { locator_json: string }[]).map((r) => JSON.parse(r.locator_json) as { kind: string; pageIndex: number; pageCount: number });
    expect(new Set(locs.map((l) => l.pageIndex))).toEqual(new Set([0, 1, 2, 3, 4, 5]));
    expect(locs.every((l) => l.kind === 'pdf' && l.pageCount === 6)).toBe(true);
  });

  it('scanned PDF: indexing does not perform whole-document OCR and sends nothing', async () => {
    const w = await world();
    w.useEmbedding();
    const pdf = await w.importFile(join(FIX, 'pdf/lantern-almanac-scanned.pdf'));
    w.store.assistants.grant({ profileId: w.profile.id, kind: 'libraryItem', targetId: pdf.id });
    const ref: IndexSourceRef = { kind: 'libraryItem', targetId: pdf.id, part: null };
    await w.k.startIndex(w.profile.id, ref);
    await w.k.whenIdle();
    const [u] = await w.k.units(w.profile.id);
    expect(u).toMatchObject({ state: 'failed', limitation: 'no_text_layer', hasIndex: false });
    expect(u!.limitationMessage).toMatch(/no text layer/);
    expect(u!.limitationMessage).toMatch(/Whole-document OCR is not performed during indexing/);
    expect(w.mock.calls).toHaveLength(0);
    expect(chunkRows(w, ref)).toBe(0);
  });

  it('mixed PDF: the text pages are indexed and the missing pages are named honestly', async () => {
    const w = await world();
    w.useEmbedding();
    const pdf = await w.importFile(join(FIX, 'pdf/lantern-almanac-mixed.pdf'));
    w.store.assistants.grant({ profileId: w.profile.id, kind: 'libraryItem', targetId: pdf.id });
    const ref: IndexSourceRef = { kind: 'libraryItem', targetId: pdf.id, part: null };
    await w.k.startIndex(w.profile.id, ref);
    await w.k.whenIdle();
    const [u] = await w.k.units(w.profile.id);
    expect(u).toMatchObject({ state: 'ready', limitation: 'some_pages_without_text' });
    expect(u!.limitationMessage).toMatch(/2 pages have no text layer/);
  });
});

// ---- revocation and changes while requests are pending -----------------------------------------------------------------------------------

describe('revocation and provider changes while requests are pending', () => {
  async function pending() {
    const w = await world();
    w.scene('Scene', 'The clock gate opens at dusk for the lamplighters.', 'Boats carry lanterns into the harbour.');
    w.useEmbedding();
    w.approve();
    return w;
  }

  it('revoking while an embedding call is in flight aborts it, discards its result and sends nothing more', async () => {
    const w = await pending();
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise; // the request has been sent and is pending
    const sentBefore = w.mock.calls.length;
    w.store.assistants.revoke(w.grantOf().id);
    w.k.reassess();
    pause.release.resolve(); // even if the server answers now, the answer must not be used
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(sentBefore);
    const u = w.store.knowledge.unit(w.ms)!;
    expect(u).toMatchObject({ state: 'failed', activeGeneration: null, errorCode: 'PERMISSION' });
    expect(chunkRows(w, w.ms)).toBe(0); // staged content of a source that is no longer approved is not kept
  });

  it('revoking is enough even if nobody calls reassess: the answer that arrives afterwards is discarded', async () => {
    const w = await pending();
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    const sentBefore = w.mock.calls.length;
    w.store.assistants.revoke(w.grantOf().id); // no reassess()
    pause.release.resolve();
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(sentBefore);
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', activeGeneration: null });
    expect(chunkRows(w, w.ms)).toBe(0);
  });

  it('with several batches, no further batch is sent after a revoke (checked at send time, not only at the start)', async () => {
    const w = await world();
    for (let i = 0; i < 8; i++) w.scene(`Scene ${i}`, `Lantern ${i} over the harbour. `.repeat(60));
    w.useEmbedding();
    w.approve();
    const k = new KnowledgeService({ store: w.store, epub: new EpubService(), docx: new DocxService(), pdf: w.runner, fetch: w.mock.fetch, retryDelayMs: () => 0, batchSize: 2 });
    const pause = w.mock.pauseNext();
    await k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    expect(w.mock.calls).toHaveLength(1);
    w.store.assistants.revoke(w.grantOf().id); // deliberately no reassess(): only the send-time check can stop batch 2
    pause.release.resolve();
    await k.whenIdle();
    expect(w.mock.calls).toHaveLength(1);
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', activeGeneration: null, errorCode: 'PERMISSION' });
    expect(chunkRows(w, w.ms)).toBe(0);
  });

  it('changing the embedding model while a call is pending discards the result and sends nothing more', async () => {
    const w = await pending();
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    const sentBefore = w.mock.calls.length;
    w.useEmbedding(w.emb, 'embed-b');
    w.k.reassess();
    pause.release.resolve();
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(sentBefore);
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', activeGeneration: null });
    expect(w.store.knowledge.unit(w.ms)!.errorMessage).toMatch(/embedding model was changed/);
  });

  it('changing the endpoint of the embedding connection while pending stops the request', async () => {
    const w = await pending();
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    const sentBefore = w.mock.calls.length;
    await w.store.connections.save({ id: w.emb.id, expectedRevision: w.emb.revision, name: 'Embed', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:11/v1', modelId: '' });
    w.k.reassess();
    pause.release.resolve();
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(sentBefore);
    expect(w.store.knowledge.unit(w.ms)!.errorMessage).toMatch(/connection was changed/);
    expect(w.store.knowledge.unit(w.ms)!.activeGeneration).toBeNull();
  });

  it('deleting the embedding connection while pending stops the request', async () => {
    const w = await pending();
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    const sentBefore = w.mock.calls.length;
    await w.store.connections.delete(w.emb.id);
    w.k.reassess();
    pause.release.resolve();
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(sentBefore);
    expect(w.store.knowledge.embeddingConfig().connectionId).toBeNull(); // nothing is configured any more
    expect(w.store.knowledge.unit(w.ms)!.activeGeneration).toBeNull();
  });

  it('switching the assistant to a more distant chat connection while pending stops the request until confirmed', async () => {
    const w = await pending();
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    const sentBefore = w.mock.calls.length;
    const hosted = await w.store.connections.save({ name: 'Hosted chat', adapterType: 'openai-compatible', endpoint: 'https://api.example.com/v1', modelId: 'm' });
    const p = w.store.assistants.get(w.profile.id);
    w.store.assistants.update(p.id, p.revision, { name: p.name, connectionId: hosted.id });
    w.k.reassess();
    pause.release.resolve();
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(sentBefore);
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', activeGeneration: null, errorCode: 'PERMISSION' });
  });

  it('revoking while the QUERY embedding is pending returns nothing and sends no more', async () => {
    const w = await pending();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    const sentBefore = w.mock.calls.length;
    const pause = w.mock.pauseNext();
    const pendingRetrieval = w.k.retrieve(w.profile.id, 'clock gate lamplighters');
    const settled = pendingRetrieval.then(() => 'resolved', (e: { code: string }) => e.code);
    await pause.arrived.promise;
    expect(w.mock.calls.length).toBe(sentBefore + 1); // the query itself, nothing else
    w.store.assistants.revoke(w.grantOf().id);
    w.k.reassess();
    pause.release.resolve();
    expect(await settled).toBe('PERMISSION');
    expect(w.mock.calls.length).toBe(sentBefore + 1);
  });

  it('revoking between retrieval and the model request withholds the passages (send-time gate)', async () => {
    const w = await pending();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    const r = await w.k.retrieve(w.profile.id, 'clock gate lamplighters');
    expect(r.passages.length).toBeGreaterThan(0);
    expect(w.k.gateContext(w.profile.id, r.passages).allowed).toHaveLength(r.passages.length);
    w.store.assistants.revoke(w.grantOf().id);
    const gate = w.k.gateContext(w.profile.id, r.passages);
    expect(gate.allowed).toHaveLength(0);
    expect(gate.withheld.length).toBe(r.passages.length);
    expect(w.k.buildPrompt(w.profile.id, 'q', r.passages).included).toHaveLength(0);
  });

  it('after a revoke the index is swept and retrieval no longer sees it', async () => {
    const w = await pending();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    w.store.assistants.revoke(w.grantOf().id);
    expect((await w.k.retrieve(w.profile.id, 'clock gate lamplighters')).passages).toHaveLength(0); // immediately, before any cleanup
    expect(w.k.sweep()).toBe(1);
    expect(w.store.knowledge.listUnits()).toHaveLength(0);
    expect(chunkRows(w, w.ms)).toBe(0);
  });
});

// ---- embedding model migration ---------------------------------------------------------------------------------------------------------

describe('embedding model changes never mix vectors', () => {
  it.each([
    ['another model of the same size', { 'embed-a': 64, 'embed-b': 64 }],
    ['a model with a different dimension', { 'embed-a': 64, 'embed-b': 48 }]
  ])('%s: the old index needs a rebuild, is not searched, and a rebuild makes it usable', async (_name, models) => {
    const w = await world(models);
    w.scene('Scene', 'The clock gate opens at dusk for the lamplighters.');
    w.useEmbedding(w.emb, 'embed-a');
    w.approve();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    expect((await w.k.retrieve(w.profile.id, 'clock gate lamplighters')).passages.length).toBeGreaterThan(0);
    const dimA = w.store.knowledge.unit(w.ms)!.dimension;

    w.useEmbedding(w.emb, 'embed-b');
    expect((await w.k.units(w.profile.id))[0]).toMatchObject({ state: 'incompatible' });
    const sentBefore = w.mock.calls.length;
    const r = await w.k.retrieve(w.profile.id, 'clock gate lamplighters');
    expect(r.passages).toHaveLength(0); // never compared
    expect(r.skipped).toContainEqual(expect.objectContaining({ kind: 'incompatible' }));
    expect(w.mock.calls.length).toBe(sentBefore); // nothing usable to search, so the query was not even sent

    await w.k.startIndex(w.profile.id, w.ms, { rebuild: true });
    await w.k.whenIdle();
    const u = w.store.knowledge.unit(w.ms)!;
    expect(u).toMatchObject({ state: 'ready' });
    expect(u.embeddingIdentity).toMatch(/embed-b$/);
    if (models['embed-b'] !== dimA) expect(u.dimension).toBe(models['embed-b']);
    expect((await w.k.retrieve(w.profile.id, 'clock gate lamplighters')).passages.length).toBeGreaterThan(0);
    const dims = w.store.db.prepare('SELECT DISTINCT length(vector) AS b FROM index_chunks').all() as { b: number }[];
    expect(dims).toHaveLength(1); // one length only: old vectors were replaced, not kept beside the new ones
  });

  it('a model that answers with a different vector length mid-index stops the job', async () => {
    const w = await world({ 'embed-a': 64 });
    for (let i = 0; i < 40; i++) w.scene(`Scene ${i}`, `Paragraph ${i} about lanterns and harbours. `.repeat(30));
    w.useEmbedding();
    w.approve();
    let n = 0;
    const real = w.mock.fetch;
    const flaky: FetchLike = async (url, init) => {
      const res = await real(url, init);
      if (++n === 3) { // MOCK: a server that silently switches model after two batches
        const j = (await res.json()) as { data: { index: number; embedding: number[] }[] };
        return new Response(JSON.stringify({ data: j.data.map((d) => ({ ...d, embedding: d.embedding.slice(0, 32) })) }), { status: 200 });
      }
      return res;
    };
    const k2 = new KnowledgeService({ store: w.store, epub: new EpubService(), docx: new DocxService(), pdf: w.runner, fetch: flaky, retryDelayMs: () => 0, batchSize: 4 });
    await k2.startIndex(w.profile.id, w.ms);
    await k2.whenIdle();
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', activeGeneration: null });
    expect(w.store.knowledge.unit(w.ms)!.errorMessage).toMatch(/different lengths are never mixed/);
  });
});

// ---- cancellation, resume, offline ----------------------------------------------------------------------------------------------------------

describe('cancellation, resume and offline', () => {
  async function big() {
    const w = await world();
    for (let i = 0; i < 12; i++) w.scene(`Scene ${i}`, `Lantern number ${i} swings over the harbour and the old clock gate. `.repeat(40));
    w.useEmbedding();
    w.approve();
    return w;
  }

  it('cancelling a rebuild keeps the earlier index usable', async () => {
    const w = await big();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    const first = w.store.knowledge.unit(w.ms)!;
    expect(first.state).toBe('ready');
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms, { rebuild: true });
    await pause.arrived.promise;
    w.k.cancelIndex(w.ms);
    await w.k.whenIdle();
    pause.release.resolve();
    const u = w.store.knowledge.unit(w.ms)!;
    expect(u).toMatchObject({ state: 'cancelled', activeGeneration: first.activeGeneration });
    expect((await w.k.units(w.profile.id))[0]).toMatchObject({ jobState: 'cancelled', hasIndex: true, state: 'ready' });
    expect((await w.k.retrieve(w.profile.id, 'lantern harbour clock gate')).passages.length).toBeGreaterThan(0);
  });
  it('a cancelled first index leaves partial staged chunks, and resuming completes without duplicates or re-sending finished chunks', async () => {
    const w = await big();
    const k = new KnowledgeService({ store: w.store, epub: new EpubService(), docx: new DocxService(), pdf: w.runner, fetch: w.mock.fetch, retryDelayMs: () => 0, batchSize: 3 });
    // The mock holds the 2nd batch; batch 1 is stored by then.
    let seen = 0;
    const real = w.mock.fetch;
    const gate = defer();
    const holdSecond: FetchLike = async (url, init) => {
      if (++seen === 2) {
        await new Promise<void>((resolve, reject) => {
          void gate.promise.then(resolve);
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        });
      }
      return real(url, init);
    };
    const k1 = new KnowledgeService({ store: w.store, epub: new EpubService(), docx: new DocxService(), pdf: w.runner, fetch: holdSecond, retryDelayMs: () => 0, batchSize: 3 });
    await k1.startIndex(w.profile.id, w.ms);
    while (seen < 2) await new Promise((r) => setTimeout(r, 5));
    k1.cancelIndex(w.ms);
    await k1.whenIdle();
    const u = w.store.knowledge.unit(w.ms)!;
    expect(u).toMatchObject({ state: 'cancelled', activeGeneration: null });
    const staged = chunkRows(w, w.ms);
    expect(staged).toBe(3); // exactly the first batch survived
    const sentBeforeResume = w.mock.calls.flatMap((c) => c.texts).length;
    await k.startIndex(w.profile.id, w.ms);
    await k.whenIdle();
    const done = w.store.knowledge.unit(w.ms)!;
    expect(done.state).toBe('ready');
    const rows = w.store.db.prepare('SELECT ordinal, COUNT(*) AS n FROM index_chunks WHERE unit_id = ? GROUP BY ordinal').all(done.id) as { ordinal: number; n: number }[];
    expect(rows).toHaveLength(done.chunkCount);
    expect(rows.every((r) => r.n === 1)).toBe(true); // no duplicates
    const sentOnResume = w.mock.calls.flatMap((c) => c.texts).length - sentBeforeResume;
    expect(sentOnResume).toBe(done.chunkCount - staged); // only the missing chunks were embedded again
    // The manuscript itself was never touched.
    expect(w.store.documents.outline(w.projectId).length).toBeGreaterThan(12);
  });

  it('a job that was running when the app stopped is marked failed at startup and can be resumed', async () => {
    const w = await big();
    const k = w.k;
    const pause = w.mock.pauseNext();
    await k.startIndex(w.profile.id, w.ms);
    await pause.arrived.promise;
    // Simulate the app stopping: a new service over the same database (the old process is gone).
    expect(w.store.knowledge.unit(w.ms)!.state).toMatch(/extracting|embedding/);
    expect(new KnowledgeService({ store: w.store, epub: new EpubService(), docx: new DocxService(), pdf: w.runner }).recover()).toBe(1);
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed' });
    pause.release.resolve();
    await k.whenIdle();
  });

  it('offline: a refused connection fails the job with a typed error after bounded retries and changes no manuscript text', async () => {
    const w = await big();
    w.mock.failAll(() => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }));
    const outlineBefore = JSON.stringify(w.store.documents.outline(w.projectId));
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    const u = w.store.knowledge.unit(w.ms)!;
    expect(u).toMatchObject({ state: 'failed', errorCode: 'PROVIDER_UNAVAILABLE', activeGeneration: null });
    expect(u.errorMessage).toMatch(/Nothing is listening/);
    expect(w.mock.calls.length).toBe(1); // a refused connection is not retried
    expect(JSON.stringify(w.store.documents.outline(w.projectId))).toBe(outlineBefore);
  });

  it('a rate limit is retried a bounded number of times, then reported', async () => {
    const w = await big();
    w.mock.failAll(() => new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429 }));
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    expect(w.mock.calls.length).toBe(3); // 1 try + 2 retries
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', errorCode: 'RATE_LIMIT' });
  });

  it('retrieval while the embedding server is offline fails clearly and returns no invented passage', async () => {
    const w = await world();
    w.scene('Scene', 'The clock gate opens at dusk.');
    w.useEmbedding();
    w.approve();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    w.mock.failAll(() => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }));
    await rejects(w.k.retrieve(w.profile.id, 'clock gate'), 'PROVIDER_UNAVAILABLE');
  });
});

// ---- resource limits ------------------------------------------------------------------------------------------------------------------------

describe('resource controls', () => {
  it('does not index anything at startup, and runs one indexing job at a time', async () => {
    const w = await world();
    w.scene('A', 'Alpha beta gamma delta.');
    w.useEmbedding();
    w.approve(['manuscript', 'lore']);
    expect(w.store.knowledge.listUnits()).toHaveLength(0); // nothing indexed on open
    w.store.lore.create({ projectId: w.projectId, type: 'concept', title: 'L', body: 'Lorem ipsum dolor sit amet.' });
    const pause = w.mock.pauseNext();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.startIndex(w.profile.id, w.lore);
    await pause.arrived.promise;
    const states = (await w.k.units(w.profile.id)).map((u) => u.state).sort();
    expect(states).toContain('queued'); // the second waits for the first
    pause.release.resolve();
    await w.k.whenIdle();
    expect((await w.k.units(w.profile.id)).every((u) => u.state === 'ready')).toBe(true);
  });

  it('refuses to index a source above the chunk limit rather than half-indexing it, and sends nothing', async () => {
    const w = await world();
    w.useEmbedding();
    w.approve();
    const k = new KnowledgeService({ store: w.store, epub: new EpubService(), docx: new DocxService(), pdf: w.runner, fetch: w.mock.fetch, retryDelayMs: () => 0, maxChunks: 3 });
    for (let i = 0; i < 6; i++) w.scene(`S${i}`, `Scene ${i} is about lanterns and harbours.`);
    await k.startIndex(w.profile.id, w.ms);
    await k.whenIdle();
    expect(w.store.knowledge.unit(w.ms)).toMatchObject({ state: 'failed', limitation: 'too_many_chunks', activeGeneration: null });
    expect(w.mock.calls).toHaveLength(0);
    expect(chunkRows(w, w.ms)).toBe(0);
  });
});
// ---- migration 7 ---------------------------------------------------------------------------------------------------------------------------------

describe('migration 7', () => {
  it('upgrades a version 6 database in place: grants keep their approval and start with no embedding confirmation', async () => {
    const w = await world();
    w.approve();
    w.store.db.exec('DROP TABLE index_chunks; DROP TABLE index_units; DROP TABLE embedding_settings; ALTER TABLE source_grants DROP COLUMN embedding_confirmed_destination; ALTER TABLE connections DROP COLUMN provider; PRAGMA user_version = 6');
    w.store.close();
    const again = openStore(w.dir);
    opened.push(again);
    expect(again.schemaVersion).toBeGreaterThanOrEqual(7); // later migrations (8: assistance) run after 7 on the same upgrade
    const g = again.assistants.get(w.profile.id).grants[0]!;
    expect(g).toMatchObject({ allowed: true, confirmedDestination: 'loopback', embeddingConfirmedDestination: 'loopback' });
    expect(again.knowledge.embeddingConfig()).toMatchObject({ connectionId: null, modelId: '' }); // default: nothing configured
    expect(again.knowledge.listUnits()).toEqual([]);
  });
});

// ---- manuscript order and the index (NF-08 ordering amendment, retrieval verification) -----------------------------------------------

describe('manuscript order and the index', () => {
  it('reorders, act renames, deletes and restores change no passage, citation or fingerprint; the index is stale only when content changes', async () => {
    const w = await world();
    const pid = w.projectId;
    const mk = (title: string, text: string, actId: string | null = null) =>
      w.store.documents.create({ projectId: pid, kind: 'chapter', parentId: null, actId, title, editorJson: docOf(text) });
    w.store.documents.rename(w.firstDocumentId, 'Prologue');
    w.store.documentService.save({ id: w.firstDocumentId, expectedRevision: 1, editorJson: docOf('The lamplighters guild keeps the prologue lanterns lit.') });
    const one = w.store.acts.create(pid, 'Act I');
    const two = w.store.acts.create(pid, 'Act II');
    const gate = mk('The Gate', 'The clock gate of the observatory opens at dusk for the lamplighters.', one.id);
    const road = mk('The Road', 'A salt road winds from the harbour to the observatory hill.', one.id);
    const inter = mk('Interlude', 'Fishing boats carry lanterns into the harbour before the tide turns.');
    const tower = mk('The Tower', 'Astronomers chart the comet from the highest tower room.', two.id);
    w.useEmbedding();
    w.approve();
    await w.k.startIndex(w.profile.id, w.ms);
    await w.k.whenIdle();
    expect((await w.k.units(w.profile.id))[0]).toMatchObject({ state: 'ready' });

    // What an index of this manuscript stores, without the one order-dependent column.
    const stored = (): string => JSON.stringify(w.store.db.prepare(
      'SELECT id, ref_kind, ref_id, ref_revision, section_title, text, text_hash, locator_json, length(vector) AS v FROM index_chunks ORDER BY id').all());
    const fp = (): string | null => w.store.knowledge.fingerprint(w.ms);
    const order = (): string[] => (w.store.db.prepare('SELECT ref_id FROM index_chunks ORDER BY ordinal').all() as { ref_id: string }[]).map((r) => r.ref_id);
    // Passage text, section titles and locators carry no act name, act position or chapter position at all.
    const all = JSON.parse(stored()) as { section_title: string; text: string; locator_json: string }[];
    for (const c of all) expect(`${c.section_title}\n${c.text}\n${c.locator_json}`).not.toMatch(/Act I|Act II/);

    const queries = ['clock gate lamplighters dusk', 'salt road harbour hill', 'astronomers comet tower room'];
    const cited = new Map<string, { id: string; text: string; recordId: string; blockId: string | null }>();
    for (const q of queries) {
      const r = await w.k.retrieve(w.profile.id, q);
      const p = r.passages[0]!;
      const open = w.k.openCitation(p.citation.id).open as { recordId: string; blockId: string | null };
      cited.set(q, { id: p.citation.id, text: p.text, recordId: open.recordId, blockId: open.blockId });
    }
    expect(new Set([...cited.values()].map((c) => c.recordId))).toEqual(new Set([gate.id, road.id, tower.id]));

    const baseStored = stored();
    const baseFp = fp();
    let calls = w.mock.calls.length; // queries embed one text each; the structural changes themselves must add none
    const docIds = (): string[] => w.store.documents.outline(pid).map((o) => o.id).sort();
    const baseIds = docIds();
    const outlineIds = (): string[] => w.store.documents.outline(pid).map((o) => o.id);

    const unchanged = async (what: string): Promise<void> => {
      expect(docIds(), `${what}: document ids`).toEqual(baseIds);
      expect(stored(), `${what}: passages, hashes, locators and vectors`).toBe(baseStored);
      expect(fp(), `${what}: fingerprint`).toBe(baseFp);
      expect((await w.k.units(w.profile.id))[0], `${what}: index state`).toMatchObject({ state: 'ready' });
      expect(w.mock.calls.length, `${what}: no embedding request`).toBe(calls);
      for (const q of queries) {
        const c = cited.get(q)!;
        const t = w.k.openCitation(c.id);
        expect(t.citation.resolution, `${what}: citation resolves`).toBe('resolved');
        expect(t.open, what).toMatchObject({ to: 'writing', recordId: c.recordId, blockId: c.blockId });
        const again = (await w.k.retrieve(w.profile.id, q)).passages[0]!;
        expect([again.citation.id, again.text], `${what}: same passage`).toEqual([c.id, c.text]);
      }
      // The only order-dependent stored value follows the manuscript order, without any re-embedding.
      calls = w.mock.calls.length;
      const rank = new Map(outlineIds().map((id, i) => [id, i]));
      const ranks = order().map((id) => rank.get(id)!);
      expect(ranks, `${what}: chunk order follows the manuscript`).toEqual([...ranks].sort((a, b) => a - b));
    };

    await unchanged('before any change');
    w.store.acts.reorder(two.id, two.revision, 0); // Act II to the front
    await unchanged('act reordered');
    w.store.documents.move(inter.id, null, 0); // Interlude to the very front
    await unchanged('chapter in no act reordered');
    expect(outlineIds()[0]).toBe(inter.id);
    w.store.acts.rename(one.id, w.store.acts.get(one.id).revision, 'The First Act');
    await unchanged('act renamed');
    const del = w.store.acts.delete(one.id, w.store.acts.get(one.id).revision);
    await unchanged('act deleted');
    w.store.acts.restore(one.id, del.act.revision);
    await unchanged('act restored');

    // The incremental renumbering equals what a full rebuild produces, passage for passage.
    const sequence = (): string[] => (w.store.db.prepare('SELECT ref_id, text_hash FROM index_chunks ORDER BY ordinal').all() as { ref_id: string; text_hash: string }[]).map((r) => `${r.ref_id}:${r.text_hash}`);
    const incremental = sequence();
    await w.k.startIndex(w.profile.id, w.ms, { rebuild: true });
    await w.k.whenIdle();
    expect(sequence()).toEqual(incremental);

    // Control: a content edit really does make it stale, so "not stale" above was a finding, not an inability to detect change.
    const cur = w.store.documents.get(gate.id);
    w.store.documentService.save({ id: gate.id, expectedRevision: cur.revision, editorJson: docOf('The clock gate now opens at noon.') });
    expect((await w.k.units(w.profile.id))[0]).toMatchObject({ state: 'stale' });
  });
});
