import type { ReactNode } from 'react';
import { toSafeBlocks, type Inline } from '@nocturne/domain';

/**
 * Shows model output as text. There is no HTML here: the domain parser returns a small tree (paragraphs, lists, bold, italic, code,
 * citation markers, and inert link/image records), and every node is rendered as a React element with the text as a child. A link is
 * shown as its words plus its address in plain text (nothing to click, nothing fetched); an image is shown as a note that it was not
 * loaded. A citation marker is a button only for a passage that was really sent.
 */
export function SafeText({ text, citations, onCite }: { text: string; citations: ReadonlySet<number>; onCite?(n: number): void }) {
  const blocks = toSafeBlocks(text, citations);
  const inline = (parts: Inline[]): ReactNode =>
    parts.map((p, i) => {
      switch (p.t) {
        case 'text': return <span key={i}>{p.text}</span>;
        case 'b': return <strong key={i}>{p.text}</strong>;
        case 'i': return <em key={i}>{p.text}</em>;
        case 'code': return <code key={i}>{p.text}</code>;
        case 'cite': return (
          <button key={i} type="button" className="cite-chip" data-action="cite" data-cite={p.n} aria-label={`Source ${p.n}`} onClick={() => onCite?.(p.n)}>[{p.n}]</button>
        );
        case 'link': return (
          <span key={i} className="inert-link" data-inert-link title="Links in answers are not opened. The address is shown so you can judge it.">
            {p.text} <span className="muted small">(link not opened: {p.url})</span>
          </span>
        );
        case 'image': return (
          <span key={i} className="inert-image" data-inert-image>[image not loaded{p.alt ? `: ${p.alt}` : ''}]</span>
        );
      }
    });
  return (
    <div className="safe-text">
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'p': return <p key={i}>{inline(b.inline)}</p>;
          case 'h': return <p key={i}><strong>{inline(b.inline)}</strong></p>;
          case 'ul': return <ul key={i}>{b.items.map((it, k) => <li key={k}>{inline(it)}</li>)}</ul>;
          case 'ol': return <ol key={i}>{b.items.map((it, k) => <li key={k}>{inline(it)}</li>)}</ol>;
          case 'code': return <pre key={i}><code>{b.text}</code></pre>;
        }
      })}
    </div>
  );
}
