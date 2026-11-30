// Navigation half of the evidence resolver (NF-02, refinement task 18): from an evidence target to the passage in the Writing Hall, and back.
// It reuses the citation machinery: the jump (what to land on, in memory, with the return bar that offers "Back to ...") and openInTab (which selects the
// document the Writing Hall restores). The Tower table (task 19) only calls `openEvidence` and reads `lastEvidenceBack` to restore its selection.
import type { EvidenceBack, MentionEvidenceItem } from '@nocturne/domain';
import { setJump } from '../knowledge/jump';
import { openInTab } from '../lore/LoreView';

let last: EvidenceBack | null = null;

/** The Tower count the user last opened a passage from, so the Tower can show the same entry, kind and bucket when they come back. */
export const lastEvidenceBack = (): EvidenceBack | null => last;
export const clearEvidenceBack = (): void => { last = null; };

/**
 * Opens the evidence of one mention. `passage`: the document with the words highlighted. `document`: the document at its start with the honest notice
 * (a changed or ambiguous passage is never highlighted). `none` (document deleted): nothing is opened and false is returned; the item says why.
 */
export async function openEvidence(item: MentionEvidenceItem, go: (path: string) => void): Promise<boolean> {
  const t = item.target;
  if (t.kind === 'none' || !t.documentId) return false;
  last = t.back;
  setJump({
    recordId: t.documentId,
    blockId: t.kind === 'passage' ? t.blockId ?? null : null,
    quote: t.kind === 'passage' ? t.quote : undefined,
    start: t.kind === 'passage' ? t.start : undefined,
    end: t.kind === 'passage' ? t.end : undefined,
    notice: t.notice ?? undefined,
    label: t.back.label,
    origin: 'the Astronomy Tower',
    returnTo: t.back.route
  });
  await openInTab(t.projectId, 'manuscript', t.documentId, go);
  return true;
}
