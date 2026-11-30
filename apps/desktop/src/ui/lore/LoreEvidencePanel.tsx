// "Quotes from the manuscript" on a lore entry (NF-09, refinement task 12): every confirmed Create/Append from a selection, with the stored
// quote and where it is now. "Open passage" lands on the exact paragraph (the same landing as an opened citation) with a way back. A quote
// whose passage changed or occurs more than once is shown as it was stored and is never guessed at.
import { useEffect, useState } from 'react';
import { formatRoute, type LoreEvidenceView } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { setJump } from '../knowledge/jump';

const STATE_TEXT: Record<string, string> = {
  ok: 'The passage is where it was.',
  moved: 'The passage moved; it was found again.',
  stale: 'The passage changed or appears more than once, so it cannot be located exactly.',
  missing: 'The document is deleted or gone.'
};

export function LoreEvidencePanel({ loreId, projectId, openDocument }: {
  loreId: string;
  projectId: string;
  openDocument(documentId: string): Promise<void>;
}) {
  const app = useApp();
  const [items, setItems] = useState<LoreEvidenceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void call('lore:evidence', { loreId }).then((l) => { if (alive) { setItems(l); setError(null); } }).catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : 'Could not read the quotes.'); });
    return () => { alive = false; };
  }, [loreId, app.dataVersion]);

  if (error) return <p role="alert" className="error">{error}</p>;
  if (!items || items.length === 0) return null;

  const open = async (e: LoreEvidenceView, exact: boolean): Promise<void> => {
    try {
      if (exact && e.location) {
        setJump({ recordId: e.anchor.documentId, blockId: e.location.blockId, quote: e.anchor.quote, label: 'the lore entry', returnTo: formatRoute({ name: 'writing', projectId, tab: 'lore' }) });
      }
      await openDocument(e.anchor.documentId);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not open the document.'); }
  };

  return (
    <section className="lore-evidence" aria-label="Quotes from the manuscript" data-testid="lore-evidence">
      <h3>Quotes from the manuscript</h3>
      <ul>
        {items.map((e) => (
          <li key={e.id} data-evidence-id={e.id} data-state={e.state}>
            <blockquote>{e.anchor.quote}</blockquote>
            <p className="muted small">
              {e.action === 'create' ? 'Created from' : 'Added from'} “{e.documentTitle}”{e.documentDeleted ? ' (deleted)' : ''}, at revision {e.anchor.documentRevision}. {STATE_TEXT[e.state]}
            </p>
            <div className="dialog-actions">
              {(e.state === 'ok' || e.state === 'moved') && <button type="button" data-action="open-passage" onClick={() => void open(e, true)}>Open passage</button>}
              {e.state === 'stale' && !e.documentDeleted && <button type="button" className="secondary" data-action="open-document" onClick={() => void open(e, false)}>Open document</button>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
