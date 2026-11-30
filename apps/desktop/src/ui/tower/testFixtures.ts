// Fixtures for the Tower view-model tests. Not imported by the app. Original text only; counts are made by the real counting module (`aggregateManuscript`)
// so the fixture has the same ordering, roll-up and ids as a real `analytics:wordCounts` result.
import { COUNT_RULES_VERSION, MENTION_CONTRACT_VERSION, aggregateLoreMentions, aggregateManuscript, type CountedDocument, type DocumentCountFreshness, type LoreMentionsView, type LoreSummary, type MentionGroup, type WordCountsView } from '@nocturne/domain';

export interface FixtureDoc { id: string; kind: 'chapter' | 'scene'; parentId: string | null; orderKey: string; actId?: string | null; title: string; own: number; revision?: number }

/**
 * Prologue (chapter, no act, 10 words, one scene of 7), Act One (chapter "Arrival" own 5 with scenes "Dusk" 30 and "Gate" 20),
 * Act Two (chapter "Return" own 0 with scene "Dawn" 40). Project total 112.
 */
export const FIX = {
  act1: 'a0000000-0000-4000-8000-000000000001', act2: 'a0000000-0000-4000-8000-000000000002',
  prologue: 'c0000000-0000-4000-8000-000000000001', arrival: 'c0000000-0000-4000-8000-000000000002', ret: 'c0000000-0000-4000-8000-000000000003',
  sPro: 'd0000000-0000-4000-8000-000000000001', dusk: 'd0000000-0000-4000-8000-000000000002', gate: 'd0000000-0000-4000-8000-000000000003', dawn: 'd0000000-0000-4000-8000-000000000004'
};

export const FIXTURE_DOCS: FixtureDoc[] = [
  { id: FIX.prologue, kind: 'chapter', parentId: null, orderKey: '0', title: 'Prologue', own: 10 },
  { id: FIX.sPro, kind: 'scene', parentId: FIX.prologue, orderKey: '1', title: 'Cold open', own: 7 },
  { id: FIX.arrival, kind: 'chapter', parentId: null, orderKey: '1', actId: FIX.act1, title: 'Arrival', own: 5 },
  { id: FIX.dusk, kind: 'scene', parentId: FIX.arrival, orderKey: '1', title: 'Dusk', own: 30 },
  { id: FIX.gate, kind: 'scene', parentId: FIX.arrival, orderKey: '2', title: 'Gate', own: 20 },
  { id: FIX.ret, kind: 'chapter', parentId: null, orderKey: '1', actId: FIX.act2, title: 'Return', own: 0 },
  { id: FIX.dawn, kind: 'scene', parentId: FIX.ret, orderKey: '1', title: 'Dawn', own: 40 }
];

export function wordCountsFixture(opts: { stale?: Record<string, 'missing' | 'revision' | 'rules'>; state?: WordCountsView['state']; docs?: FixtureDoc[]; noActs?: boolean } = {}): WordCountsView {
  const docs = opts.docs ?? FIXTURE_DOCS;
  const counted: CountedDocument[] = docs.map((d) => ({ id: d.id, kind: d.kind, parentId: d.parentId, orderKey: d.orderKey, actId: d.actId ?? null, title: d.title, revision: d.revision ?? 1, ownWords: d.own }));
  const acts = opts.noActs ? [] : [
    { id: FIX.act1, position: 1, title: 'Act One', revision: 1 },
    { id: FIX.act2, position: 2, title: 'Act Two', revision: 1 }
  ];
  const counts = aggregateManuscript(counted, acts);
  const documents: DocumentCountFreshness[] = counted.map((d) => {
    const why = opts.stale?.[d.id];
    return { id: d.id, state: why ? 'stale' : 'fresh', reason: why ?? null, countedRevision: why === 'missing' ? null : d.revision, currentRevision: d.revision, computedAt: why === 'missing' ? null : '2026-11-28T10:00:00.000Z' };
  });
  const staleCount = documents.filter((d) => d.state === 'stale').length;
  const state = opts.state ?? (staleCount === 0 ? 'fresh' : staleCount === documents.length ? 'neverComputed' : 'partiallyStale');
  return { projectId: 'p0000000-0000-4000-8000-000000000001', rulesVersion: COUNT_RULES_VERSION, state, counts, documents, staleCount, computedAt: '2026-11-28T10:00:00.000Z', lastRebuildError: null, rebuild: state === 'rebuilding' ? { done: 2, total: 7 } : null };
}

export const LORE = {
  mira: 'e0000000-0000-4000-8000-000000000001', sparrow: 'e0000000-0000-4000-8000-000000000002', harbor: 'e0000000-0000-4000-8000-000000000003', unused: 'e0000000-0000-4000-8000-000000000004',
  deleted: 'e0000000-0000-4000-8000-000000000005', missing: 'e0000000-0000-4000-8000-000000000006'
};

const entry = (id: string, title: string, type: LoreSummary['type']): LoreSummary => ({ id, title, type, customType: '', deletedAt: null });

/**
 * Mira (character): 2 explicit + 3 alias in Dusk, 1 title match in Dawn. Sparrow (character): 1 explicit in Gate. Harbor Light (place): 4 title matches
 * in Cold open. "Unused Relic" (object): nothing. A deleted entry has 2 explicit mentions in Gate, an unknown id has 1 in Dawn. One ambiguous span in Dusk.
 */
export function loreMentionsFixture(opts: { state?: LoreMentionsView['state']; staleReason?: 'lore' | 'revision' } = {}): LoreMentionsView {
  const counts = wordCountsFixture().counts;
  const lore: LoreSummary[] = [
    entry(LORE.mira, 'Mira Vale', 'character'), entry(LORE.sparrow, 'Sparrow the Keeper', 'character'), entry(LORE.harbor, 'Harbor Light', 'place'), entry(LORE.unused, 'Unused Relic', 'object'),
    { id: LORE.deleted, title: 'Old Warden', type: 'character', customType: '', deletedAt: '2026-11-20T00:00:00.000Z' }
  ];
  const g = (documentId: string, loreId: string, kind: MentionGroup['kind'], count: number): MentionGroup => ({ documentId, loreId, kind, count });
  const rollup = aggregateLoreMentions(counts, lore, [
    g(FIX.dusk, LORE.mira, 'explicit', 2), g(FIX.dusk, LORE.mira, 'alias', 3), g(FIX.dawn, LORE.mira, 'name', 1),
    g(FIX.gate, LORE.sparrow, 'explicit', 1), g(FIX.sPro, LORE.harbor, 'name', 4),
    g(FIX.gate, LORE.deleted, 'explicit', 2), g(FIX.dawn, LORE.missing, 'explicit', 1)
  ], [{ documentId: FIX.dusk, candidateIds: [LORE.mira, LORE.sparrow], count: 1 }]);
  const state = opts.state ?? 'fresh';
  const stale = state === 'fresh' ? [] : [FIX.dusk, FIX.gate].map((id) => ({ id, state: 'stale' as const, reason: opts.staleReason ?? 'lore', indexedRevision: 1, currentRevision: 1, computedAt: '2026-11-28T10:00:00.000Z' }));
  return {
    ...rollup, projectId: 'p0000000-0000-4000-8000-000000000001', contractVersion: MENTION_CONTRACT_VERSION, loreFingerprint: 'fp', state, countedDocuments: 7, staleCount: stale.length,
    staleDocuments: stale, computedAt: '2026-11-28T10:00:00.000Z', rebuild: state === 'rebuilding' ? { done: 3, total: 7 } : null, lastRebuildError: null
  };
}
