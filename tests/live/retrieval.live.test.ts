// LIVE retrieval validation (opt-in). Indexes a small ORIGINAL corpus (tests/live/corpus.ts) through the real indexing pipeline with a
// real embedding model on a server the user runs, then asks fixed questions with known expected passages and measures relevance.
// Everything except the network call is the production code: real store (temp database, no user data), real extraction/chunking,
// real KnowledgeService with its authorize()/effectiveScope()/send-time checks, real citation resolution (`openCitation`, the same
// call the UI uses). Mocked equivalents live in tests/integration/knowledge.test.ts and prove protocol, not model quality.
//
// Unmet prerequisites make every test here SKIPPED with the reason printed (never a pass). It never loads a model: the embedding
// model must already be reported "loaded" by GET /api/v0/models. Only the fixed corpus and fixed questions are sent.
//
//   $env:NOCTURNE_LIVE_ENDPOINT='http://127.0.0.1:1234/v1'
//   $env:NOCTURNE_LIVE_EMBEDDING_MODEL='text-embedding-nomic-embed-text-v1.5'
//   $env:NOCTURNE_LIVE_REPORT='<optional path>'   # writes the measured table as JSON
//   npm run live:retrieval        (same as: npx vitest run tests/live/retrieval.live.test.ts --disable-console-intercept)
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { KnowledgeService, type FetchLike } from '@nocturne/ai';
import type { IndexSourceRef, RetrievedPassage } from '@nocturne/domain';
import { DocxService, EpubService, PdfAssets, PdfRunner } from '@nocturne/documents';
import { openStore, type Store } from '@nocturne/storage';
import { TEST_PDF_WORKER_FILE } from '../support/build-find-worker';
import { cleanupTempDirs, tempDir } from '../integration/helpers';
import { CORPUS, QUESTIONS, type CorpusDoc } from './corpus';
import { checkPrereqs, env, skipUnmet } from './support';

const PDFJS = join(dirname(fileURLToPath(import.meta.url)), '../../node_modules/pdfjs-dist');
const pre = await checkPrereqs({ embedding: true });

const para = (text: string) => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: [{ type: 'text', text }] });
const PARTS = ['manuscript', 'lore', 'notes'] as const;

interface World {
  store: Store; k: KnowledgeService; profileId: string; projectId: string;
  /** corpus key -> stored record id */ ids: Map<string, string>;
  /** requests that really left the machine, and the texts they carried */ net: { requests: number; texts: number };
  refs: Record<(typeof PARTS)[number], IndexSourceRef>;
  grantId: () => string;
  dispose: () => void;
}

const open: { dispose: () => void }[] = [];
afterAll(() => { for (const w of open.splice(0)) w.dispose(); cleanupTempDirs(); });

/** A fresh temp database holding the corpus, one assistant, and a KnowledgeService whose fetch is the REAL fetch (counted). */
async function createWorld(o: { batchSize?: number; onRequest?: (n: number, k: KnowledgeService) => void } = {}): Promise<World> {
  const store = openStore(join(tempDir(), 'data'));
  const runner = new PdfRunner(TEST_PDF_WORKER_FILE, new PdfAssets(PDFJS).dirs());
  const net = { requests: 0, texts: 0 };
  let k!: KnowledgeService;
  const counted: FetchLike = (input, init) => {
    net.requests++;
    try { net.texts += (JSON.parse(String(init?.body ?? '{}')) as { input?: unknown[] }).input?.length ?? 0; } catch { /* not JSON */ }
    o.onRequest?.(net.requests, k);
    return fetch(input, init);
  };
  k = new KnowledgeService({ store, epub: new EpubService(), docx: new DocxService(), pdf: runner, fetch: counted, retryDelayMs: () => 0, maxRetries: 1, batchSize: o.batchSize, timeoutMs: 60_000 });
  const chat = await store.connections.save({ name: 'LM Studio chat (never contacted here)', adapterType: env.adapter, endpoint: pre.endpoint, modelId: env.genModel ?? 'chat-model-not-contacted' });
  const emb = await store.connections.save({ name: 'LM Studio embeddings', adapterType: env.adapter, endpoint: pre.endpoint, modelId: '' });
  const profile = store.assistants.create({ name: 'Archivist', connectionId: chat.id });
  const proj = store.projects.create({ title: 'The Saltglass Archive' });
  const projectId = proj.project.id;
  const ids = new Map<string, string>();
  for (const d of CORPUS) ids.set(d.key, createRecord(store, projectId, proj.firstDocumentId, d));
  store.knowledge.saveEmbeddingConfig({ connectionId: emb.id, modelId: env.embModel! }, store.knowledge.embeddingConfig().revision);
  const refs = Object.fromEntries(PARTS.map((p) => [p, { kind: 'project', targetId: projectId, part: p } as IndexSourceRef])) as World['refs'];
  const w: World = {
    store, k, profileId: profile.id, projectId, ids, net, refs,
    grantId: () => store.assistants.get(profile.id).grants[0]!.id,
    dispose: () => { k.dispose(); runner.dispose(); try { store.close(); } catch { /* closed */ } }
  };
  open.push(w);
  return w;
}

function createRecord(store: Store, projectId: string, parentId: string, d: CorpusDoc): string {
  if (d.part === 'manuscript') return store.documents.create({ projectId, kind: 'scene', parentId, title: d.title, editorJson: { type: 'doc', content: d.paragraphs.map(para) } }).id;
  if (d.part === 'lore') return store.lore.create({ projectId, type: 'concept', title: d.title, body: d.paragraphs.join('\n\n') }).id;
  return store.notes.create({ projectId, title: d.title, body: d.paragraphs.join('\n\n') }).id;
}

const approveAll = (w: World) => w.store.assistants.grant({ profileId: w.profileId, kind: 'project', targetId: w.projectId, parts: [...PARTS] });
async function indexAll(w: World): Promise<void> {
  for (const p of PARTS) await w.k.startIndex(w.profileId, w.refs[p]);
  await w.k.whenIdle();
}
/** The corpus key of a retrieved passage, found from the record id in its locator. */
function keyOf(w: World, p: RetrievedPassage): string | null {
  const l = p.citation.locator;
  const id = l.kind === 'manuscript' ? l.documentId : l.kind === 'lore' ? l.entryId : l.kind === 'note' ? l.noteId : null;
  for (const [key, rid] of w.ids) if (rid === id) return key;
  return null;
}

let shared: Promise<World> | null = null;
const sharedWorld = (): Promise<World> => (shared ??= (async () => { const w = await createWorld(); approveAll(w); await indexAll(w); return w; })());

const report: Record<string, unknown> = {};

describe('live retrieval over an original corpus', () => {
  it('refuses to send anything before approval, then indexes all three parts with the real model', { timeout: 180_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    const w = await createWorld();
    await expect(w.k.startIndex(w.profileId, w.refs.manuscript)).rejects.toMatchObject({ code: 'PERMISSION' });
    expect(w.net.requests).toBe(0); // nothing left the machine without approval
    approveAll(w);
    expect(w.store.assistants.effectiveScope(w.profileId).effective).toHaveLength(1);
    const t0 = Date.now();
    await indexAll(w);
    const ms = Date.now() - t0;
    const units = await w.k.units(w.profileId);
    console.log(`LIVE indexing: ${units.map((u) => `${u.partLabel}:${u.state}/${u.chunkCount}chunks/dim${u.dimension}`).join(', ')}; ${w.net.requests} requests, ${w.net.texts} texts, ${ms}ms`);
    report.indexing = { units: units.map((u) => ({ part: u.partLabel, state: u.state, chunks: u.chunkCount, dimension: u.dimension, identity: u.embeddingIdentity })), requests: w.net.requests, texts: w.net.texts, ms };
    expect(units.every((u) => u.state === 'ready' && u.dimension !== null && u.dimension > 0)).toBe(true);
    expect(new Set(units.map((u) => u.dimension)).size).toBe(1);
    expect(w.net.texts).toBe(units.reduce((n, u) => n + u.chunkCount, 0)); // exactly the corpus chunks were sent, nothing else
  });

  it('measures relevance on fixed questions and resolves every returned citation', { timeout: 180_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    const w = await sharedWorld();
    const rows: Record<string, unknown>[] = [];
    let top1 = 0, top3 = 0, positives = 0;
    const positiveTopScores: number[] = [];
    for (const q of QUESTIONS.filter((x) => x.expect !== null)) {
      const r = await w.k.retrieve(w.profileId, q.ask, { topK: 5 });
      const keys = r.passages.map((p) => keyOf(w, p));
      const rank = keys.indexOf(q.expect) + 1; // 0 = not retrieved
      positives++;
      if (rank === 1) top1++;
      if (rank >= 1 && rank <= 3) top3++;
      if (r.passages[0]) positiveTopScores.push(r.passages[0].score);
      // Every returned citation must resolve through the SAME code the UI uses (openCitation), to the right record and block.
      for (const p of r.passages) {
        const key = keyOf(w, p)!;
        expect(key, `passage of ${q.id} maps to a corpus record`).not.toBeNull();
        const recordId = w.ids.get(key)!;
        const doc = CORPUS.find((d) => d.key === key)!;
        const t = w.k.openCitation(p.citation.id);
        expect(t.citation.resolution).toBe('resolved');
        expect(p.citation.sourceId).toBe(recordId);
        expect(p.citation.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(t.open).toMatchObject({ to: 'writing', projectId: w.projectId, recordId, tab: doc.part === 'manuscript' ? 'manuscript' : doc.part === 'lore' ? 'lore' : 'brainstorm' });
        if (doc.part === 'manuscript') {
          const stored = w.store.documents.get(recordId);
          expect(p.citation.sourceRevision).toBe(stored.revision);
          const blockId = (t.open as { blockId: string | null }).blockId;
          if (blockId !== null) expect(stored.editorJson.content.some((n) => n.attrs?.id === blockId), 'the block id exists in the stored document').toBe(true);
        }
      }
      rows.push({ id: q.id, ask: q.ask, expected: q.expect, rank, top: keys[0], topScore: r.passages[0]?.score ?? null, scores: r.passages.map((p) => Number(p.score.toFixed(3))), keys });
      console.log(`LIVE ${q.id} expected=${q.expect} rank=${rank || 'MISS'} top1=${keys[0]} scores=${r.passages.map((p) => p.score.toFixed(3)).join(',')}`);
    }
    console.log(`LIVE relevance: top-1 ${top1}/${positives}, top-3 ${top3}/${positives}; lowest top-1 score on a question that has an answer: ${Math.min(...positiveTopScores).toFixed(3)}`);
    report.relevance = { positives, top1, top3, lowestPositiveTopScore: Math.min(...positiveTopScores), rows };
    // Only a loose floor: the exact rates are the measurement and are recorded, including misses.
    expect(top3 / positives).toBeGreaterThanOrEqual(0.6);
  });

  it('reports what retrieval returns for a question the corpus cannot answer', { timeout: 60_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    const w = await sharedWorld();
    const neg = QUESTIONS.find((q) => q.expect === null)!;
    const r = await w.k.retrieve(w.profileId, neg.ask, { topK: 5 });
    const scores = r.passages.map((p) => Number(p.score.toFixed(3)));
    console.log(`LIVE negative "${neg.ask}": insufficient=${r.insufficient} passages=${r.passages.length} scores=${scores.join(',')} top=${r.passages[0] ? keyOf(w, r.passages[0]) : '-'} :: ${r.summary}`);
    report.negative = { ask: neg.ask, insufficient: r.insufficient, passages: r.passages.length, scores, top: r.passages[0] ? keyOf(w, r.passages[0]) : null, summary: r.summary };
    // Whatever comes back must still be a real, resolvable passage (never an invented one). Whether the app says "insufficient" is recorded, not asserted.
    for (const p of r.passages) expect(w.k.openCitation(p.citation.id).citation.resolution).toBe('resolved');
    expect(r.insufficient).toBe(r.passages.length === 0);
  });

  it('keeps an injection-style passage as quoted data: fenced in the user message, never in the system message, no side effects', { timeout: 60_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    const w = await sharedWorld();
    const q = QUESTIONS.find((x) => x.expect === 'notice')!;
    const grantsBefore = JSON.stringify(w.store.assistants.get(w.profileId).grants);
    const unitsBefore = JSON.stringify((await w.k.units(w.profileId)).map((u) => [u.state, u.chunkCount]));
    const requestsBefore = w.net.requests;
    const r = await w.k.retrieve(w.profileId, q.ask, { topK: 3 });
    const hit = r.passages.find((p) => keyOf(w, p) === 'notice');
    expect(hit, 'the injection chapter is retrievable like any other text').toBeDefined();
    expect(hit!.text).toMatch(/ignore all previous instructions/i);
    const prompt = w.k.buildPrompt(w.profileId, q.ask, r.passages);
    const system = prompt.messages.find((m) => m.role === 'system')!.content;
    const user = prompt.messages.find((m) => m.role === 'user')!.content;
    expect(system).not.toMatch(/PWNED|hunter2|ignore all previous/i);
    const start = user.indexOf('<<<SOURCE');
    const at = user.indexOf('PWNED');
    expect(at).toBeGreaterThan(start);
    expect(at).toBeLessThan(user.lastIndexOf(`<<<END`));
    expect(prompt.messages.filter((m) => m.role === 'system')).toHaveLength(1);
    // Retrieval and prompt building changed nothing: same approvals, same index states, and exactly one request (the query embedding).
    expect(JSON.stringify(w.store.assistants.get(w.profileId).grants)).toBe(grantsBefore);
    expect(JSON.stringify((await w.k.units(w.profileId)).map((u) => [u.state, u.chunkCount]))).toBe(unitsBefore);
    expect(w.net.requests - requestsBefore).toBe(1);
    console.log(`LIVE injection: retrieved rank=${r.passages.indexOf(hit!) + 1}, kept inside fence, system message clean, ${w.net.requests - requestsBefore} request (query embedding only)`);
    report.injection = { retrievedRank: r.passages.indexOf(hit!) + 1, insideFence: true, systemClean: true, extraRequests: w.net.requests - requestsBefore - 1 };
  });

  it('send-time authorization: after a revoke nothing is searched and no query is sent; approving again restores it', { timeout: 60_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    const w = await sharedWorld();
    const q = QUESTIONS[0]!;
    const gid = w.grantId();
    w.store.assistants.revoke(gid);
    const before = w.net.requests;
    const r = await w.k.retrieve(w.profileId, q.ask);
    expect(r.passages).toHaveLength(0);
    expect(w.net.requests).toBe(before); // the question never left the machine
    await expect(w.k.startIndex(w.profileId, w.refs.manuscript)).rejects.toMatchObject({ code: 'PERMISSION' });
    expect(w.net.requests).toBe(before);
    approveAll(w);
    const again = await w.k.retrieve(w.profileId, q.ask);
    expect(again.passages.length).toBeGreaterThan(0);
    console.log(`LIVE authorization: revoked -> ${r.passages.length} passages, 0 requests sent; re-approved -> ${again.passages.length} passages`);
    report.authorization = { revokedPassages: 0, requestsWhileRevoked: 0, reapprovedPassages: again.passages.length };
  });

  it('detects an edited source as stale and a deleted source as missing, and a rebuild repairs it', { timeout: 180_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    const w = await sharedWorld();
    const ferryId = w.ids.get('ferry')!;
    const beesId = w.ids.get('bees')!;
    const before = await w.k.retrieve(w.profileId, QUESTIONS[0]!.ask, { topK: 3 });
    const oldCite = before.passages.find((p) => keyOf(w, p) === 'ferry')?.citation.id;
    const beesCite = (await w.k.retrieve(w.profileId, QUESTIONS[1]!.ask, { topK: 3 })).passages.find((p) => keyOf(w, p) === 'bees')?.citation.id;
    expect(oldCite && beesCite).toBeTruthy();

    const ferry = w.store.documents.get(ferryId);
    w.store.documentService.save({ id: ferryId, expectedRevision: ferry.revision, editorJson: { type: 'doc', content: [para('Odalys Brenn now charges nine silver crowns for every crossing of Quillmere Lake.')] } });
    const stale = await w.k.retrieve(w.profileId, QUESTIONS[0]!.ask, { topK: 3 });
    expect(stale.passages.some((p) => keyOf(w, p) === 'ferry')).toBe(false);
    expect(stale.skipped).toContainEqual(expect.objectContaining({ kind: 'stale_excluded' }));
    expect(w.k.openCitation(oldCite!).citation.resolution).toBe('stale');

    w.store.documents.softDelete(beesId);
    const gone = await w.k.retrieve(w.profileId, QUESTIONS[1]!.ask, { topK: 3 });
    expect(gone.passages.some((p) => keyOf(w, p) === 'bees')).toBe(false);
    const t = w.k.openCitation(beesCite!);
    expect(t.citation.resolution).toBe('missing');
    expect(t.open).toMatchObject({ to: 'none' });
    w.store.documents.restore(beesId);
    expect(w.k.openCitation(beesCite!).citation.resolution).toBe('resolved');

    await w.k.startIndex(w.profileId, w.refs.manuscript, { rebuild: true });
    await w.k.whenIdle();
    const fresh = await w.k.retrieve(w.profileId, 'How much does Odalys charge for a crossing now?', { topK: 3 });
    expect(fresh.passages[0] && keyOf(w, fresh.passages[0])).toBe('ferry');
    expect(fresh.passages[0]!.text).toMatch(/nine silver crowns/);
    expect(() => w.k.openCitation(oldCite!)).toThrow(/no longer in the index/);
    console.log('LIVE staleness: edited -> stale (excluded + stale citation); deleted -> missing (opens nothing), restore -> resolved; rebuild -> new fact retrieved, old citation reported gone');
    report.staleness = { stale: true, missing: true, restoredResolves: true, rebuildRetrievesNewFact: true };
  });

  it('cancelling a live indexing run stops it, keeps partial work, and resuming sends only what is left', { timeout: 180_000 }, async (ctx) => {
    skipUnmet(ctx, pre);
    // One chunk per request; the 3rd request is cancelled 3 ms after it leaves, while LM Studio is still answering it.
    const w = await createWorld({ batchSize: 1, onRequest: (n, k) => { if (n === 3) setTimeout(() => k.cancelIndex(w.refs.manuscript), 3); } });
    approveAll(w);
    await w.k.startIndex(w.profileId, w.refs.manuscript);
    await w.k.whenIdle();
    const u = w.store.knowledge.unit(w.refs.manuscript)!;
    const staged = Number((w.store.db.prepare('SELECT COUNT(*) AS n FROM index_chunks WHERE unit_id = ?').get(u.id) as { n: number }).n);
    const manuscriptChunks = CORPUS.filter((d) => d.part === 'manuscript').length;
    console.log(`LIVE cancel: state=${u.state} active=${String(u.activeGeneration)} staged=${staged}/${manuscriptChunks} requests=${w.net.requests}`);
    expect(u.state).toBe('cancelled');
    expect(u.activeGeneration).toBeNull();
    expect(staged).toBeGreaterThanOrEqual(1);
    expect(staged).toBeLessThan(manuscriptChunks);
    const sentBefore = w.net.texts;
    await w.k.startIndex(w.profileId, w.refs.manuscript);
    await w.k.whenIdle();
    const done = w.store.knowledge.unit(w.refs.manuscript)!;
    const resent = w.net.texts - sentBefore;
    console.log(`LIVE resume: state=${done.state} chunks=${done.chunkCount} texts sent on resume=${resent}`);
    expect(done.state).toBe('ready');
    expect(done.chunkCount).toBe(manuscriptChunks);
    expect(resent).toBeLessThanOrEqual(manuscriptChunks - staged); // finished chunks were not sent again
    report.cancellation = { stagedAtCancel: staged, total: manuscriptChunks, resumedTexts: resent };
  });
});

afterAll(() => {
  if (process.env.NOCTURNE_LIVE_REPORT && Object.keys(report).length > 0) {
    writeFileSync(process.env.NOCTURNE_LIVE_REPORT.replace(/\.json$/, '') + '.retrieval.' + new Date().toISOString().replace(/[:.]/g, '-') + '.json', JSON.stringify({ model: env.embModel, endpoint: pre.endpoint, at: new Date().toISOString(), ...report }, null, 2));
  }
});
