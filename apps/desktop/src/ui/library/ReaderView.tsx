import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { mentionSurfaceText, type AuthoredPreview, type EditorNode, type LibraryEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { saves } from '../manuscript/registry';
import { DocxReader } from '../reader/DocxReader';
import { EpubReader } from '../reader/EpubReader';
import { PdfReader } from '../reader/PdfReader';
import { formatLabel, formatSize } from './LibraryDetails';

function renderInline(nodes: EditorNode[] | undefined): ReactNode {
  return (nodes ?? []).map((n, i) => {
    if (n.type === 'hardBreak') return <br key={i} />;
    let el: ReactNode = mentionSurfaceText(n) ?? n.text ?? renderInline(n.content);
    for (const m of n.marks ?? []) {
      if (m.type === 'bold') el = <strong>{el}</strong>;
      else if (m.type === 'italic') el = <em>{el}</em>;
    }
    return <Fragment key={i}>{el}</Fragment>;
  });
}

/** Renders stored editor JSON as plain React elements (no HTML strings are ever injected). */
function renderBlocks(nodes: EditorNode[] | undefined): ReactNode {
  return (nodes ?? []).map((n, i) => {
    switch (n.type) {
      case 'paragraph': return <p key={i}>{renderInline(n.content)}</p>;
      case 'heading': {
        const level = Math.min(6, Math.max(3, Number(n.attrs?.level ?? 1) + 2));
        const H = `h${level}` as 'h3';
        return <H key={i}>{renderInline(n.content)}</H>;
      }
      case 'bulletList': return <ul key={i}>{renderBlocks(n.content)}</ul>;
      case 'orderedList': return <ol key={i}>{renderBlocks(n.content)}</ol>;
      case 'listItem': return <li key={i}>{renderBlocks(n.content)}</li>;
      case 'blockquote': return <blockquote key={i}>{renderBlocks(n.content)}</blockquote>;
      default: return null;
    }
  });
}

const firstHeadingText = (nodes: EditorNode[]): string => {
  const h = nodes[0];
  return h?.type === 'heading' ? (h.content ?? []).map((c) => mentionSurfaceText(c) ?? c.text ?? '').join('') : '';
};

export function ReaderView({ itemId, go }: { itemId: string; go(path: string): void }) {
  const app = useApp();
  const [preview, setPreview] = useState<AuthoredPreview | null>(null);
  const [imported, setImported] = useState<LibraryEntry | null>(null);
  const opened = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const snap = useSyncExternalStore(saves.subscribe, saves.getSnapshot);

  const load = useCallback(async () => {
    try {
      await saves.flushAll(); // Read shows the newest saved revision; pending edits are saved first
      const entry = await call('library:get', { itemId });
      if (entry.kind === 'imported') setImported(entry);
      else setPreview(await call('library:authoredPreview', { itemId }));
      if (!opened.current) { opened.current = true; void call('library:markOpened', { itemId }).catch(() => undefined); }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this item');
    }
  }, [itemId]);

  useEffect(() => { setPreview(null); setImported(null); void load(); }, [load, app.dataVersion]);

  if (error) {
    return (
      <div role="alert" className="empty">
        <h2>This item cannot be shown</h2>
        <p className="error">{error}</p>
        <button type="button" onClick={() => go('/library')}>Back to Library</button>
      </div>
    );
  }
  if (imported && imported.format === 'epub') return <EpubReader entry={imported} go={go} />;
  if (imported && imported.format === 'pdf') return <PdfReader entry={imported} go={go} />;
  if (imported && imported.format === 'docx') return <DocxReader entry={imported} go={go} />;
  if (imported) {
    const src = imported.source;
    return (
      <article className="reader" aria-label={imported.title} data-item-id={imported.id} data-imported="true">
        <div className="reader-bar">
          <button type="button" className="secondary" onClick={() => go('/library')}>Back to Library</button>
        </div>
        <h2 className="reader-title">{imported.title}</h2>
        {imported.author && <p className="muted">by {imported.author}</p>}
        <p role="status" data-testid="reader-unavailable">
          This {formatLabel(imported)} book is safely stored in your Library, but this format has no reader yet.
        </p>
        {src && <p className="muted">Original file: {src.originalName} · {formatSize(src.byteSize)}</p>}
        {src?.metadata.notices.map((n) => <p key={n} className="muted">{n}</p>)}
      </article>
    );
  }
  if (!preview) return <p role="status" className="muted">Opening…</p>;

  const pending = saves.unresolvedFor(preview.project.id);
  const failed = pending.filter((c) => c.state === 'failed').length;
  void snap; // re-render when save state changes
  const stale = preview.sections.some((s) => {
    const c = saves.get(s.documentId);
    return c && c.receipt && c.receipt.revision !== s.revision;
  });

  return (
    <article className="reader" aria-label={preview.item.title} data-item-id={preview.item.id}>
      <div className="reader-bar">
        <button type="button" data-action="edit" onClick={() => { app.selectProject(preview.project.id); go(`/writing/${preview.project.id}/manuscript`); }}>Edit in Writing Hall</button>
        <button type="button" data-action="refresh" onClick={() => void load()}>Refresh preview</button>
        <button type="button" className="secondary" onClick={() => go('/library')}>Back to Library</button>
      </div>
      {(pending.length > 0 || stale) && (
        <p role="status" className={failed ? 'save-alert' : 'muted'} data-testid="reader-pending">
          {failed
            ? `${failed} edit${failed === 1 ? ' is' : 's are'} not saved (save failed). This preview shows the last saved revision. Retry in the Writing Hall.`
            : pending.length > 0
              ? 'A draft save is pending. This preview shows the last saved revision; refresh once it has saved.'
              : 'Newer saved text exists. Refresh to see it.'}
        </p>
      )}
      <h2 className="reader-title">{preview.item.title}</h2>
      {preview.item.author && <p className="muted">by {preview.item.author}</p>}
      <p className="muted">{preview.wordCount.toLocaleString()} words · read from the saved project, not a separate copy.</p>
      {preview.sections.length === 0 && <p>This work has no text yet.</p>}
      {preview.sections.map((s, i) => (
        <section key={s.documentId} data-document-id={s.documentId} className={`reader-section ${s.kind}`}>
          {s.kind === 'chapter' && s.actId && s.actId !== preview.sections.slice(0, i).reverse().find((x) => x.kind === "chapter")?.actId && (
            <h2 className="act-title" data-testid="act-title">{s.actTitle}</h2>
          )}
          {firstHeadingText(s.editorJson.content) !== s.title && (s.kind === 'chapter' ? <h3 className="chapter-title">{s.title}</h3> : <h4 className="scene-title">{s.title}</h4>)}
          {renderBlocks(s.editorJson.content)}
        </section>
      ))}
    </article>
  );
}
