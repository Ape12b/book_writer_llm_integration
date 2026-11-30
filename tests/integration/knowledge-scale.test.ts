// Scale check for the bounded exact vector search (see docs/TECH_DECISIONS.md, "Knowledge: indexing and retrieval"). It stores the
// largest index the app allows (20,000 passages of 384 numbers) and measures a real retrieval. The time is printed and only a loose
// bound is asserted, so a pathological regression fails while normal machine variation does not.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { KnowledgeService, encodeVector, normalizeVector, type FetchLike } from '@nocturne/ai';
import { INDEX_LIMITS, embeddingIdentity, type IndexSourceRef } from '@nocturne/domain';
import { DocxService, EpubService } from '@nocturne/documents';
import { openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, tempDir } from './helpers';

const opened: Store[] = [];
afterEach(() => { for (const s of opened.splice(0)) { try { s.close(); } catch { /* closed */ } } cleanupTempDirs(); });

it('searches the largest allowed index (20,000 x 384) in a bounded time', async () => {
  const DIM = 384;
  const store = openStore(join(tempDir(), 'data'));
  opened.push(store);
  const chat = await store.connections.save({ name: 'Chat', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:9/v1', modelId: 'm' });
  const emb = await store.connections.save({ name: 'Embed', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:10/v1', modelId: '' });
  store.knowledge.saveEmbeddingConfig({ connectionId: emb.id, modelId: 'big' }, 1);
  const profile = store.assistants.create({ name: 'H', connectionId: chat.id });
  const p = store.projects.create({ title: 'Big' });
  store.assistants.grant({ profileId: profile.id, kind: 'project', targetId: p.project.id, parts: ['manuscript'] });
  const doc = store.documents.get(p.firstDocumentId);
  const ref: IndexSourceRef = { kind: 'project', targetId: p.project.id, part: 'manuscript' };
  const identity = embeddingIdentity('openai-compatible', emb.endpoint, 'big');
  const unit = store.knowledge.ensureUnit(ref);
  const { generation } = store.knowledge.beginStaging(unit.id, 'fp', identity);

  let seed = 12345;
  const rnd = (): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32 - 0.5; };
  const N = INDEX_LIMITS.maxChunksPerUnit;
  const locator = { v: 1 as const, kind: 'manuscript' as const, projectId: p.project.id, documentId: doc.id, revision: doc.revision, blockId: 'b', offset: 0, quote: 'q' };
  for (let i = 0; i < N; i += 500) {
    store.knowledge.stageChunks(unit.id, generation, Array.from({ length: Math.min(500, N - i) }, (_, k) => ({
      ordinal: i + k, ref: { kind: 'document' as const, id: doc.id, revision: doc.revision }, sectionTitle: 'S', text: `passage ${i + k}`, textHash: randomUUID().replace(/-/g, ''),
      locator, vector: encodeVector(normalizeVector(Array.from({ length: DIM }, rnd)))
    })));
  }
  store.knowledge.commitStaging(unit.id, generation, { identity, dimension: DIM, fingerprint: 'fp', chunkCount: N, limitation: null, limitationCount: null });

  const queryVec = Array.from({ length: DIM }, rnd);
  const fetch: FetchLike = async () => new Response(JSON.stringify({ data: [{ index: 0, embedding: queryVec }] }), { status: 200 });
  const k = new KnowledgeService({ store, epub: new EpubService(), docx: new DocxService(), pdf: {} as never, fetch, minScore: -1 });
  const t0 = performance.now();
  const r = await k.retrieve(profile.id, 'any question');
  const ms = performance.now() - t0;
  console.log(`SCALE retrieve over ${N} chunks x ${DIM} dims: ${ms.toFixed(0)} ms (includes loading every vector from SQLite)`);
  expect(r.passages).toHaveLength(INDEX_LIMITS.topK);
  expect(r.passages[0]!.score).toBeGreaterThanOrEqual(r.passages[1]!.score);
  expect(ms).toBeLessThan(15_000);
}, 60_000);
