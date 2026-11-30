import type { Store } from '@nocturne/storage';
import type { StagingExistingData } from './duplicates';

/**
 * Read-only view of a project and the Library for duplicate detection. Only SELECT-based repository reads are used
 * (`library.findDuplicates`, `documents.outline`, `lore.list`, `notes.list`, `staging.provenanceOfProject`).
 *
 * Records that an earlier staging apply created carry the hash (and section) of the file they came from, so importing the same
 * file again into the project is reported as the same content, not only as a similar title. A record the user deleted is not
 * listed, so its file can be imported again.
 */
export function stagingExistingFromStore(store: Store, projectId: string): StagingExistingData {
  const from = new Map<string, { hash: string; section: number | null }>();
  for (const p of store.staging.provenanceOfProject(projectId)) if (p.sourceHash !== null) from.set(`${p.recordKind}:${p.recordId}`, { hash: p.sourceHash, section: p.sectionIndex });
  const origin = (kind: string, id: string): { sourceHash?: string; sourceSection?: number | null } => {
    const o = from.get(`${kind}:${id}`);
    return o ? { sourceHash: o.hash, sourceSection: o.section } : {};
  };
  return {
    libraryByHash: (hash) => store.library.findDuplicates(hash),
    projectRecords: [
      ...store.documents.outline(projectId).map((d) => ({ recordKind: 'document' as const, id: d.id, title: d.title, documentKind: d.kind, ...origin('document', d.id) })),
      ...store.lore.list(projectId).map((l) => ({ recordKind: 'lore' as const, id: l.id, title: l.title, aliases: l.aliases, ...origin('lore', l.id) })),
      ...store.notes.list(projectId).map((n) => ({ recordKind: 'note' as const, id: n.id, title: n.title, ...origin('note', n.id) }))
    ]
  };
}
