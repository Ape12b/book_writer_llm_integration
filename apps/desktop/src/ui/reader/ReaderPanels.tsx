import { useState, type FormEvent } from 'react';
import { MAX_BOOKMARK_LABEL, MAX_FIND, MIN_FIND, type EpubFindResult, type PdfFindResult } from '@nocturne/domain';

export interface ContentsRow {
  id: string;
  title: string;
  level: number;
  current: boolean;
  /** A grouping label without a link. */
  heading?: boolean;
  /** Why the entry cannot be opened, if it cannot. */
  unavailable?: string;
}

export function ContentsPanel({ rows, hint, onOpen }: { rows: ContentsRow[]; hint?: string; onOpen(id: string): void }) {
  return (
    <nav aria-label="Contents" className="reader-contents" data-testid="reader-contents">
      <h2>Contents</h2>
      {hint && <p className="muted small">{hint}</p>}
      <ol>
        {rows.map((r) => (
          <li key={r.id} style={{ paddingLeft: `${Math.min(r.level, 5) * 14}px` }}>
            {r.heading ? <span className="toc-heading">{r.title}</span> : (
              <button type="button" data-toc-id={r.id} aria-current={r.current ? 'location' : undefined} disabled={!!r.unavailable}
                title={r.unavailable} onClick={() => onOpen(r.id)}>
                {r.title}{r.unavailable ? ` (${r.unavailable})` : ''}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export interface BookmarkRow {
  id: string;
  /** What to show: the label, or the section and the words at the place. */
  text: string;
  detail: string;
  /** Set when the saved place no longer resolves exactly. */
  warning?: string;
}

export function BookmarksPanel({ rows, removed, onAdd, onOpen, onRename, onRemove, onUndo }: {
  rows: BookmarkRow[];
  removed: { id: string; text: string } | null;
  onAdd(): void;
  onOpen(id: string): void;
  onRename(id: string, label: string): void;
  onRemove(id: string): void;
  onUndo(id: string): void;
}) {
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  return (
    <section aria-label="Bookmarks" className="reader-bookmarks" data-testid="reader-bookmarks">
      <h2>Bookmarks</h2>
      <button type="button" data-action="bookmark-add-panel" onClick={onAdd}>Bookmark this place</button>
      {removed && (
        <p role="status" className="small" data-testid="bookmark-removed">
          Bookmark removed. <button type="button" data-action="bookmark-undo" onClick={() => onUndo(removed.id)}>Undo</button>
        </p>
      )}
      {rows.length === 0 && <p className="muted">No bookmarks yet. Use “Bookmark this place” to keep your spot.</p>}
      <ul>
        {rows.map((r) => (
          <li key={r.id} data-bookmark-id={r.id}>
            {editing?.id === r.id ? (
              <form onSubmit={(e: FormEvent) => { e.preventDefault(); onRename(r.id, editing.value); setEditing(null); }}>
                <label htmlFor={`bm-label-${r.id}`} className="sr-only">Bookmark label</label>
                <input id={`bm-label-${r.id}`} autoFocus value={editing.value} maxLength={MAX_BOOKMARK_LABEL}
                  onChange={(e) => setEditing({ id: r.id, value: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }} />
                <button type="submit">Save label</button>
                <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <button type="button" className="bookmark-open" data-action="bookmark-open" onClick={() => onOpen(r.id)}>
                  <strong>{r.text}</strong>
                  <span className="muted small">{r.detail}</span>
                </button>
                {r.warning && <p className="small bookmark-warning">{r.warning}</p>}
                <span className="bookmark-actions">
                  <button type="button" className="secondary" data-action="bookmark-rename" onClick={() => setEditing({ id: r.id, value: r.text })}>Rename</button>
                  <button type="button" className="secondary" data-action="bookmark-remove" onClick={() => onRemove(r.id)}>Remove</button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function FindPanel({ query, onQuery, busy, error, result, onSearch, onCancel, onOpen }: {
  query: string;
  onQuery(q: string): void;
  busy: boolean;
  error: string | null;
  result: EpubFindResult | null;
  onSearch(): void;
  onCancel(): void;
  onOpen(i: number): void;
}) {
  const sections = result ? new Set(result.hits.map((h) => h.spineIndex)).size : 0;
  return (
    <section aria-label="Find in book" className="reader-find" data-testid="reader-find">
      <h2>Find</h2>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSearch(); }}>
        <label htmlFor="reader-find-input">Find in this book</label>
        <input id="reader-find-input" type="search" value={query} maxLength={MAX_FIND} onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') e.stopPropagation(); }} />
        <button type="submit" disabled={busy || query.trim().length < MIN_FIND} data-action="find-run">Search</button>
      </form>
      {busy && (
        <p role="status">Searching… <button type="button" data-action="find-cancel" onClick={onCancel}>Cancel search</button></p>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      {result && !busy && (
        <p role="status" data-testid="find-summary">
          {result.hits.length === 0 ? `No matches for “${result.query}”.` : `${result.hits.length}${result.truncated ? '+' : ''} match${result.hits.length === 1 ? '' : 'es'} in ${sections} section${sections === 1 ? '' : 's'}.`}
          {result.truncated && result.hits.length > 0 && ' Showing the first results only.'}
          {result.skipped > 0 && ` ${result.skipped} section${result.skipped === 1 ? ' was' : 's were'} not searched because ${result.skipped === 1 ? 'it' : 'they'} cannot be shown.`}
        </p>
      )}
      {result && result.hits.length > 0 && (
        <ol className="find-results">
          {result.hits.map((h, i) => (
            <li key={`${h.spineIndex}-${h.index}`}>
              <button type="button" data-find-hit={i} onClick={() => onOpen(i)}>
                <span className="small muted">{h.title}</span>
                <span>…{h.before} <mark>{h.match}</mark>{h.after}…</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Find for a PDF: hits are pages. It says plainly when pages could not be searched (no text layer, or too slow to read). */
export function PdfFindPanel({ query, onQuery, busy, error, result, onSearch, onCancel, onOpen }: {
  query: string;
  onQuery(q: string): void;
  busy: boolean;
  error: string | null;
  result: PdfFindResult | null;
  onSearch(): void;
  onCancel(): void;
  onOpen(i: number): void;
}) {
  const pages = result ? new Set(result.hits.map((h) => h.pageIndex)).size : 0;
  return (
    <section aria-label="Find in document" className="reader-find" data-testid="reader-find">
      <h2>Find</h2>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSearch(); }}>
        <label htmlFor="reader-find-input">Find in this document</label>
        <input id="reader-find-input" type="search" value={query} maxLength={MAX_FIND} onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') e.stopPropagation(); }} />
        <button type="submit" disabled={busy || query.trim().length < MIN_FIND} data-action="find-run">Search</button>
      </form>
      {busy && (
        <p role="status">Searching… <button type="button" data-action="find-cancel" onClick={onCancel}>Cancel search</button></p>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      {result && !busy && (
        <div data-testid="find-summary">
          <p role="status">
            {result.hits.length === 0 ? `No matches for “${result.query}”.` : `${result.hits.length}${result.truncated ? '+' : ''} match${result.hits.length === 1 ? '' : 'es'} on ${pages} page${pages === 1 ? '' : 's'}.`}
            {result.truncated && result.hits.length > 0 && ' Showing the first results only.'}
          </p>
          {result.pagesWithoutText > 0 && (
            <p className="small muted" data-testid="find-no-text">
              {result.pagesWithoutText} page{result.pagesWithoutText === 1 ? ' has' : 's have'} no text layer (scanned or image-only), so {result.pagesWithoutText === 1 ? 'it' : 'they'} could not be searched. Prose &amp; Plunder does not provide OCR.
            </p>
          )}
          {result.skipped > 0 && (
            <p className="small muted">{result.skipped} page{result.skipped === 1 ? ' was' : 's were'} not searched because {result.skipped === 1 ? 'it' : 'they'} could not be read{result.slow > 0 ? ' in time' : ''}.</p>
          )}
        </div>
      )}
      {result && result.hits.length > 0 && (
        <ol className="find-results">
          {result.hits.map((h, i) => (
            <li key={`${h.pageIndex}-${h.index}`}>
              <button type="button" data-find-hit={i} onClick={() => onOpen(i)}>
                <span className="small muted">Page {h.pageIndex + 1}</span>
                <span>…{h.before} <mark>{h.match}</mark>{h.after}…</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
