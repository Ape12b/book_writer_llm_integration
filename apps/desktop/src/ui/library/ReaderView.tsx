import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { mentionSurfaceText, type AuthoredPreview, type EditorNode, type LibraryEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { saves } from '../manuscript/registry';
import { DocxReader } from '../reader/DocxReader';
import { EpubReader } from '../reader/EpubReader';
import { PdfReader } from '../reader/PdfReader';
import { PageToneField, usePageTone } from '../reader/PageTone';
import { Popover } from '../components/Primitives';
import { CaptureContextMenu, type Capturable } from '../capture/CaptureContextMenu';
import { openCapture } from '../capture/captureStore';
import { closestEl, selectionParts } from '../capture/selectionContext';
import { quoteProblem } from '../capture/captureLogic';
import { formatLabel, formatSize } from './LibraryDetails';
import { openBanshee, registerBansheeContext, type BansheeContext } from '../assistant/bansheeStore';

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
      case 'paragraph': return <p key={i} data-block-id={typeof n.attrs?.id === 'string' ? n.attrs.id : undefined}>{renderInline(n.content)}</p>;
      case 'heading': {
        const level = Math.min(6, Math.max(3, Number(n.attrs?.level ?? 1) + 2));
        const H = `h${level}` as 'h3';
        return <H key={i} data-block-id={typeof n.attrs?.id === 'string' ? n.attrs.id : undefined}>{renderInline(n.content)}</H>;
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
  const { theme, setTheme, error: toneError } = usePageTone();
  const [preview, setPreview] = useState<AuthoredPreview | null>(null);
  const [imported, setImported] = useState<LibraryEntry | null>(null);
  const opened = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const snap = useSyncExternalStore(saves.subscribe, saves.getSnapshot);
  const authoredRoot = useRef<HTMLElement>(null);
  const authoredCapture = useRef<Capturable | null>(null);
  const [captureMessage, setCaptureMessage] = useState('');
  const describeAuthored = useCallback((): Capturable | null => {
    if (!preview) return null;
    const selected = document.getSelection();
    if (!selected || selected.isCollapsed || !selected.rangeCount || !authoredRoot.current?.contains(selected.getRangeAt(0).commonAncestorContainer)) return null;
    const range = selected.getRangeAt(0);
    const from = closestEl(range.startContainer, '[data-document-id]');
    const to = closestEl(range.endContainer, '[data-document-id]');
    if (!from || !to || from !== to) { setCaptureMessage('Select a passage within one chapter or scene.'); return null; }
    const parts = selectionParts(range, document, node => closestEl(node, '[data-block-id]'), selected.toString());
    if (!parts) return null;
    const section = parts.startBlock.closest<HTMLElement>('[data-document-id]');
    const source = preview.sections.find(item => item.documentId === section?.dataset.documentId);
    const blockId = parts.startBlock.dataset.blockId;
    if (!source || !blockId) return null;
    const problem = quoteProblem(parts.quote);
    if (problem) { setCaptureMessage(problem); return null; }
    const sameBlock=closestEl(range.endContainer,'[data-block-id]')===parts.startBlock;
    return { text: parts.quote, ...(sameBlock?{selection:{kind:'manuscript' as const,documentId:source.documentId,blockId,start:parts.startOffset,end:parts.startOffset+parts.quote.length,text:parts.quote}}:{}), seed: { kind: 'manuscript', sourceTitle: preview.item.title, locationLabel: source.title,
      source: { kind: 'manuscript', documentId: source.documentId, documentRevision: source.revision, blockId,
        quote: parts.quote, prefix: parts.prefix, suffix: parts.suffix } } };
  }, [preview]);
  const captureAuthored = useCallback(() => {
    if (document.querySelector('dialog[open]')) return;
    const active = document.getSelection();
    const hasLiveSelection = !!active && !active.isCollapsed && !!active.rangeCount;
    const selection = describeAuthored() ?? (hasLiveSelection ? null : authoredCapture.current);
    if (!selection) { if (!hasLiveSelection) setCaptureMessage('Select a passage in the manuscript, then add it to Brainstorming.'); return; }
    setCaptureMessage(''); openCapture(selection.seed);
  }, [describeAuthored]);
  useEffect(() => {
    authoredCapture.current = null;
    const onSelection = () => {
      const next = describeAuthored();
      if (next) { authoredCapture.current = next; setCaptureMessage(''); }
      else { const active = document.getSelection(); if (active && !active.isCollapsed && active.rangeCount) authoredCapture.current = null; }
    };
    const onKey = (event: KeyboardEvent) => {
      if (preview && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'b') { event.preventDefault(); captureAuthored(); }
    };
    document.addEventListener('selectionchange', onSelection); window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('selectionchange', onSelection); window.removeEventListener('keydown', onKey); };
  }, [preview, describeAuthored, captureAuthored]);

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
  const spiritContext=useRef<BansheeContext|null>(null);
  spiritContext.current=preview?{place:{kind:'project',projectId:preview.project.id},placeTitle:preview.project.title,host:'writer',go,
    selection:null,onClearSelection:()=>undefined,returnPath:`/library/read/${itemId}`,prepare:async(documentId)=>{
      const shown=preview.sections.find(section=>section.documentId===documentId);
      const current=await call('document:get',{id:documentId});
      return shown&&current.revision===shown.revision?{ok:true,revision:shown.revision}:{ok:false,reason:'This manuscript changed. Reopen it before asking about the passage.'};
    }} : null;
  useEffect(()=>preview?registerBansheeContext(()=>spiritContext.current!):undefined,[preview?.project.id,itemId]);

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
      <article className="reader pp-page-tone" data-page-tone={theme} aria-label={imported.title} data-item-id={imported.id} data-imported="true">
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
    <article ref={authoredRoot} className="reader pp-page-tone" data-page-tone={theme} aria-label={preview.item.title} data-item-id={preview.item.id}>
      <CaptureContextMenu root={authoredRoot} describe={describeAuthored} onExplain={passage=>{
        if(!preview||!passage.selection){setCaptureMessage('Select a passage within one paragraph to explain it.');return;}
        openBanshee({place:{kind:'project',projectId:preview.project.id},placeTitle:preview.project.title,mode:'discuss',action:'explain',selection:passage.selection});
      }}/>
      <div className="reader-bar">
        <button type="button" data-action="edit" onClick={() => { app.selectProject(preview.project.id); go(`/writing/${preview.project.id}/manuscript`); }}>Edit in Captain’s Quarters</button>
        <button type="button" data-action="refresh" onClick={() => void load()}>Refresh preview</button>
        <button type="button" className="secondary" onClick={() => go('/library')}>Back to Library</button>
        <button type="button" data-action="capture" aria-keyshortcuts="Control+Shift+B" onMouseDown={event => event.preventDefault()} onClick={captureAuthored}>Add to story</button>
        <Popover label="Typography" action="text-settings" className="reader-authored-tone">
          <div className="reader-page-tone-panel"><PageToneField theme={theme} onChange={value => void setTheme(value)} id="authored-reader-theme" /></div>
        </Popover>
      </div>
      {toneError && <p className="error" role="alert">{toneError}</p>}
      {captureMessage && <p role="status" className="muted">{captureMessage}</p>}
      {(pending.length > 0 || stale) && (
        <p role="status" className={failed ? 'save-alert' : 'muted'} data-testid="reader-pending">
          {failed
            ? `${failed} edit${failed === 1 ? ' is' : 's are'} not saved (save failed). This preview shows the last saved revision. Retry in Captain’s Quarters.`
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
