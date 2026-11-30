// What the Tower remembers (NF-03, refinement task 19): the selected tab, the filters and sorting of each view and the open evidence list, per project.
// Saved as workspace state `tower:<projectId>` so it survives a restart. This file is the pure part (types, defaults, sanitizing of saved values); the
// hook that keeps it in memory and saves it is towerState.ts. The selected PROJECT is not stored here: it is the app's active project, the same
// choice the Writing Hall uses.
import { EVIDENCE_KINDS, type EvidenceKind, type EvidenceScope } from '@nocturne/domain';
import { DEFAULT_LORE_FILTERS, sanitizeLoreFilters, sanitizeLoreSort, type LoreFilters, type LoreSort } from './loreModel';
import { DEFAULT_WORDS_FILTERS, sanitizeWordsFilters, sanitizeWordsSort, type WordsFilters, type WordsSort } from './wordsModel';

/** The evidence list that is open: one entry's count, one kind of match, optionally one part of the manuscript. */
export interface DrillState { loreId: string; title: string; kind: EvidenceKind; scope: EvidenceScope | null }

export interface TowerViewState {
  tab: string;
  words: { filters: WordsFilters; sort: WordsSort };
  lore: { filters: LoreFilters; sort: LoreSort };
  drill: DrillState | null;
}

export const DEFAULT_TOWER_STATE: TowerViewState = {
  tab: 'words',
  words: { filters: DEFAULT_WORDS_FILTERS, sort: 'order' },
  lore: { filters: DEFAULT_LORE_FILTERS, sort: 'name' },
  drill: null
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function sanitizeScope(raw: unknown): EvidenceScope | null {
  const s = obj(raw);
  return (s.kind === 'document' || s.kind === 'chapter' || s.kind === 'act') && typeof s.id === 'string' && UUID.test(s.id) ? { kind: s.kind, id: s.id } : null;
}

export function sanitizeDrill(raw: unknown): DrillState | null {
  if (raw === null || raw === undefined) return null;
  const d = obj(raw);
  if (typeof d.loreId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(d.loreId)) return null;
  const kind = (EVIDENCE_KINDS as readonly unknown[]).includes(d.kind) ? (d.kind as EvidenceKind) : 'all';
  return { loreId: d.loreId, title: typeof d.title === 'string' ? d.title.slice(0, 300) : '', kind, scope: sanitizeScope(d.scope) };
}

/** Anything read from storage is untrusted: unusable parts fall back to the defaults so a bad saved value never breaks the Tower. */
export function sanitizeTowerState(raw: unknown): TowerViewState {
  const r = obj(raw);
  const words = obj(r.words), lore = obj(r.lore);
  return {
    tab: typeof r.tab === 'string' && /^[a-z][a-z0-9-]{1,31}$/.test(r.tab) ? r.tab : DEFAULT_TOWER_STATE.tab,
    words: { filters: sanitizeWordsFilters(words.filters), sort: sanitizeWordsSort(words.sort) },
    lore: { filters: sanitizeLoreFilters(lore.filters), sort: sanitizeLoreSort(lore.sort) },
    drill: sanitizeDrill(r.drill)
  };
}

