// Duplicate detection for staging plans (NF-07): by content hash against the Library and the project, by normalized title
// against the project, and by hash inside the plan. Read-only: it only looks things up through `StagingExistingData`.
import type { DocumentKind, DuplicateRef, StagingDuplicate, StagingItem, StagingRecordKind } from '@nocturne/domain';

/** What already exists, supplied by the caller so the builder has no database dependency of its own. */
export interface StagingExistingData {
  /** Library items (live or removed) whose preserved original has exactly these bytes. */
  libraryByHash(hash: string): readonly DuplicateRef[];
  /** Live records of the target project. `sourceHash` is the hash of the file a record was imported from, when recorded. */
  projectRecords: readonly {
    recordKind: StagingRecordKind; id: string; title: string; aliases?: readonly string[];
    /** Hash of the source file the record was imported from, when recorded (import provenance). */
    sourceHash?: string | null;
    /** Which split-out section of that file; null for a whole file. Only records from the same section count as the same content. */
    sourceSection?: number | null;
    /** Only for documents. */
    documentKind?: DocumentKind;
  }[];
}

/** Case, accents' compatibility forms, punctuation and spacing are ignored: "The  Storm!" matches "the storm". */
export function normalizeTitle(s: string): string {
  return s.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Fills `duplicateOf` of every included-able item. Items must be in plan order (parents first). Mutates `items`. */
export function attachDuplicates(items: StagingItem[], existing: StagingExistingData | undefined): void {
  const firstByHash = new Map<string, StagingItem>();
  const projectByTitle = new Map<string, { recordKind: StagingRecordKind; id: string; title: string; via: 'title' | 'alias'; documentKind?: DocumentKind }[]>();
  for (const r of existing?.projectRecords ?? []) {
    const add = (name: string, via: 'title' | 'alias'): void => {
      const k = normalizeTitle(name);
      if (!k) return;
      const list = projectByTitle.get(k) ?? [];
      list.push({ recordKind: r.recordKind, id: r.id, title: r.title, via, ...(r.documentKind ? { documentKind: r.documentKind } : {}) });
      projectByTitle.set(k, list);
    };
    add(r.title, 'title');
    for (const a of r.aliases ?? []) add(a, 'alias');
  }

  for (const item of items) {
    // A folder that becomes a chapter is compared by title (it has no bytes); other folders only organise and are never duplicates.
    if ((item.kind === 'folder' && item.target !== 'chapter') || item.exclusion) continue;
    const dups: StagingDuplicate[] = [];
    const hash = item.sourceHash;
    if (hash) {
      for (const d of existing?.libraryByHash(hash) ?? []) dups.push({ kind: 'library-original', itemId: d.itemId, title: d.title, removed: d.removed });
      for (const r of existing?.projectRecords ?? []) {
        if (r.sourceHash === hash && (r.sourceSection ?? null) === item.sectionIndex) {
          dups.push({ kind: 'project-content', recordKind: r.recordKind, recordId: r.id, title: r.title, ...(r.documentKind ? { documentKind: r.documentKind } : {}) });
        }
      }
      // The whole file repeats an earlier file of this plan; the first one is the original, later ones are the copies.
      // A file and its own sections share a hash and are never duplicates of each other.
      const first = firstByHash.get(hash);
      if (!first) firstByHash.set(hash, item.kind === 'section' ? (items.find((i) => i.id === item.parentId) ?? item) : item);
      else if (first.id !== item.id && first.id !== item.parentId) dups.push({ kind: 'in-plan', itemId: first.id, title: first.title });
    }
    if (item.target !== 'group') {
      const seen = new Set(dups.filter((d) => d.kind === 'project-content').map((d) => (d as { recordId: string }).recordId));
      for (const m of projectByTitle.get(normalizeTitle(item.title)) ?? []) {
        if (seen.has(m.id)) continue;
        dups.push({ kind: 'project-title', recordKind: m.recordKind, recordId: m.id, title: m.title, via: m.via, ...(m.documentKind ? { documentKind: m.documentKind } : {}) });
      }
    }
    item.duplicateOf = dups;
  }
}
