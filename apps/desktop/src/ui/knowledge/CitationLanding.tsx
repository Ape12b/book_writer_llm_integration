import { useEffect, useRef, useState } from 'react';
import { jumpRecordFor } from './jump';

/**
 * Shown where a cited passage was opened in the Writing Hall. For manuscript text it scrolls to the cited block (found by its stored
 * block id) and highlights it briefly; if the block is gone it says so instead of guessing. Lore entries and notes have no blocks, so the
 * cited words are shown. Nothing here edits anything.
 */
export function CitationLanding({ recordId, kind }: { recordId: string; kind: 'manuscript' | 'lore' | 'note' }) {
  const jump = useRef(jumpRecordFor(recordId));
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const j = jump.current;
    if (!j) return;
    if (kind !== 'manuscript') { setNote(`Cited passage: “${j.quote ?? ''}”`); return; }
    // Evidence from the Astronomy Tower (NF-02): the editor highlights the exact words (DocEditor). Without a block there is nothing to highlight and the note says why.
    if (j.start !== undefined && j.end !== undefined && j.blockId) {
      const words = `Mention “${(j.quote ?? '').slice(0, 120)}”`;
      setNote(j.notice ? `${words}. ${j.notice}` : `${words} found in this paragraph.`);
      return;
    }
    if (j.notice) { setNote(j.notice); return; }
    if (!j.blockId) { setNote('The cited paragraph could not be pinned to one block, so the document is open at its start.'); return; }
    let tries = 0;
    const timer = window.setInterval(() => {
      tries++;
      const el = document.querySelector<HTMLElement>(`.editor-column [data-id="${CSS.escape(j.blockId!)}"]`);
      if (el) {
        window.clearInterval(timer);
        el.scrollIntoView({ block: 'center' });
        // A style rule instead of a class on the element: the editor owns that element's attributes and may rewrite them.
        const style = document.createElement('style');
        style.dataset.citedStyle = 'true';
        style.textContent = `.editor-column [data-id="${CSS.escape(j.blockId!)}"] { outline: 2px solid var(--gold); outline-offset: 3px; background: #ffd98a22; }`;
        document.head.appendChild(style);
        window.setTimeout(() => style.remove(), 4000);
        setNote(`Cited passage: “${(j.quote ?? '').slice(0, 120)}”`);
      } else if (tries > 30) {
        window.clearInterval(timer);
        setNote('The cited paragraph is no longer in this document (it was changed or removed after indexing). The document is open at its start.');
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [kind]);
  if (!note) return null;
  return <p role="status" className="citation-landing" data-testid="citation-landing">{note}</p>;
}
