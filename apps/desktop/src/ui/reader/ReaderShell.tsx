// The reader chrome shared by every imported-book reader (EPUB in Task 7, PDF in Task 8; DOCX in Task 9 plugs its own
// surface into `children`): back to Library, contents / bookmarks / find panels, scroll or paged mode, text settings,
// reading status, focus mode, native full screen and a progress indicator. The Academy button stays in the app's top bar.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  READER_FONTS, READER_FONT_SIZE, READER_LINE_HEIGHT, READER_WIDTHS, SCROLL_MODE_NOTE, clampFontSize, clampLineHeight,
  type ReaderMode, type ReaderPrefs, type ReadingStatus
} from '@nocturne/domain';
import { call } from '../app/api';
import { requestNavigation } from '../app/navGuard';
import { AssistantSidebar } from '../assistant/AssistantSidebar';
import { openBanshee, registerBansheeContext, type BansheeContext } from '../assistant/bansheeStore';
import type { ReadingSelection, SelectionResult } from '../capture/captureLogic';
import { openCapture } from '../capture/captureStore';
import { CaptureContextMenu } from '../capture/CaptureContextMenu';
import { BellAtmosphere, BellButton, BellPanel, useReadChallenge } from '../pp/ReadBeforeBell';
import { Popover } from '../components/Primitives';
import { PageToneField } from './PageTone';
import './reader-workspace-polish.css';

export type PanelName = 'contents' | 'bookmarks' | 'find';

export interface ReaderShellProps {
  itemId: string;
  title: string;
  author: string;
  formatLabel: string;
  onBack(): void;
  /** Modes the adapter supports (an adapter with fixed pages passes fewer). */
  modes: readonly ReaderMode[];
  mode: ReaderMode;
  onMode(m: ReaderMode): void;
  prefs: ReaderPrefs;
  /** Receives only what changed, so two quick changes cannot overwrite each other. */
  onPrefs(patch: Partial<ReaderPrefs>): void;
  prefsError?: string | null;
  readingStatus: ReadingStatus;
  onReadingStatus(s: ReadingStatus): void;
  onBookmark(): void;
  /** NF-10: describes the passage selected right now as a place in this book (or says why it cannot). Used by "Save to brainstorm" and to tell an assistant answer where its question came from. */
  captureSelection?(): SelectionResult;
  progress: number;
  progressText: string;
  /** Facts the reader must say (fixed layout, no contents, broken sections). */
  notices: string[];
  /** A transient explanation (a bookmark that could not be placed exactly, a link that was not opened). */
  message: { kind: 'status' | 'alert'; text: string } | null;
  onDismissMessage(): void;
  /** Reading position could not be stored. */
  saveError: string | null;
  /** Spoken announcement for screen readers (page and section changes). */
  live: string;
  panels: Record<PanelName, ReactNode>;
  /** Asked to open a panel from outside (for example after a bookmark was added). A new object asks again, even for the same panel. */
  openPanel?: { name: PanelName } | null;
  focusMode: boolean;
  onFocusMode(on: boolean): void;
  /** Extra reader-specific controls shown in a second toolbar row (the PDF reader puts zoom and the page box here). Hidden in focus mode. */
  toolbarExtra?: ReactNode;
  /** An explicit PDF region action stays visible beside the reading controls. */
  regionCapture?: ReactNode;
  /** False for fixed-layout formats: hides font/spacing controls. Page tone still adjusts the surrounding workspace. Default true. */
  textControls?: boolean;
  /** The sentence shown for Scroll mode (tooltip and footer). 
ull shows none. Default: the EPUB note that Scroll shows one section at a time. */
  scrollNote?: string | null;
  /** data-testid of the reader element. Default pub-reader (the existing EPUB tests rely on it). */
  testId?: string;
  children: ReactNode;
}

const FONT_LABEL: Record<ReaderPrefs['fontFamily'], string> = { serif: 'Serif (Georgia)', sans: 'Sans (Segoe UI)', mono: 'Monospace' };
const WIDTH_LABEL: Record<ReaderPrefs['width'], string> = { narrow: 'Narrow', medium: 'Medium', wide: 'Wide' };
const STATUS_LABEL: Record<ReadingStatus, string> = { unread: 'Not started', reading: 'Reading', finished: 'Finished' };

export function ReaderShell(p: ReaderShellProps) {
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const [fsError, setFsError] = useState<string | null>(null);
  const { prefs, focusMode } = p;
  // The assistant sidebar (Task 13a). It is optional: reading never depends on it, and it sends nothing until the user asks.
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const assistantKey = `assistopen:${p.itemId}`;
  useEffect(() => {
    let live = true;
    void call('workspace:get', { workspace: assistantKey }).then((s) => { if (live && s?.open === true) setAssistantOpen(true); }).catch(() => undefined);
    return () => { live = false; };
  }, [assistantKey]);
  const setAssistant = (open: boolean): void => {
    setAssistantOpen(open);
    void call('workspace:set', { workspace: assistantKey, state: { open } }).catch(() => undefined);
    requestAnimationFrame(() => document.getElementById(open ? 'reader-assistant' : 'assistant-toggle')?.focus({ preventScroll: true }));
  };
  // NF-10: the selection described as a place in the book (the reader says where it is), kept with the text so that saving it to
  // brainstorm, or asking the assistant about it, can name the place. Same lifetime as `selected`.
  const captureRef = useRef(p.captureSelection);
  captureRef.current = p.captureSelection;
  const snapRef = useRef<{ key: string; result: SelectionResult } | null>(null);
  const [selectedSnap, setSelectedSnap] = useState<ReadingSelection | null>(null);
  const [captureNote, setCaptureNote] = useState<string | null>(null);
  const forgetSelection = (): void => { setSelected(null); setSelectedSnap(null); snapRef.current = null; };
  const spiritContext=useRef<BansheeContext|null>(null);
  spiritContext.current={place:{kind:'book',itemId:p.itemId},placeTitle:p.title,host:'reader',go:requestNavigation,
    selection:selected?{kind:'book',text:selected,reading:selectedSnap??undefined}:null,onClearSelection:forgetSelection,
    returnPath:window.location.hash.replace(/^#/,'')||'/academy',openLocal:()=>{p.onFocusMode(false);setAssistant(true);}};
  useEffect(()=>registerBansheeContext(()=>spiritContext.current!),[p.itemId]);
  // The text the reader selected (in the page or inside the EPUB frame). The last selection is kept until the user forgets it, because clicking into the sidebar clears a selection in the page.
  const readSelection = useCallback((): void => {
    const root = mainRef.current;
    if (!root) return;
    let text = '';
    const s = window.getSelection();
    if (s && !s.isCollapsed && s.anchorNode && root.contains(s.anchorNode)) text = s.toString();
    if (!text) {
      const frame = root.querySelector('iframe');
      const cs = frame?.contentDocument?.getSelection();
      if (cs && !cs.isCollapsed) text = cs.toString();
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) return;
    setSelected((prev) => (prev === text ? prev : text));
    const result = captureRef.current?.();
    if (result) {
      const key = result.ok ? JSON.stringify([result.selection.reading.locator, result.selection.reading.quote]) : result.reason;
      if (snapRef.current?.key !== key) {
        snapRef.current = { key, result };
        setSelectedSnap(result.ok ? result.selection : null);
        setCaptureNote(null);
      }
    }
  }, []);
  /** Opens the confirm dialog for the current (or last) selection, or says why it cannot. */
  const startCapture = useCallback((): void => {
    if (document.querySelector('dialog[open]')) return;
    readSelection();
    const snap = snapRef.current;
    if (!snap) { setCaptureNote('Select some text in the book first, then add it to a story’s journal.'); return; }
    if (!snap.result.ok) { setCaptureNote(snap.result.reason); return; }
    setCaptureNote(null);
    openCapture({ kind: 'reading', selection: snap.result.selection });
  }, [readSelection]);
  useEffect(() => {
    const frames = new Map<Document, () => void>();
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'b') { e.preventDefault(); startCapture(); }
    };
    const tick = (): void => {
      readSelection();
      // Key presses inside the book frame do not reach this window, so the shortcut is attached to each section's document once.
      const d = mainRef.current?.querySelector('iframe')?.contentDocument;
      if (d && !frames.has(d)) { d.addEventListener('keydown', onKey); frames.set(d, () => d.removeEventListener('keydown', onKey)); }
      for (const [old, remove] of frames) if (old !== d) { remove(); frames.delete(old); }
    };
    const timer = setInterval(tick, 400);
    document.addEventListener('selectionchange', readSelection);
    window.addEventListener('keydown', onKey, true);
    return () => { clearInterval(timer); for (const remove of frames.values()) remove(); document.removeEventListener('selectionchange', readSelection); window.removeEventListener('keydown', onKey, true); };
  }, [readSelection, startCapture]);
  useEffect(() => { forgetSelection(); setCaptureNote(null); }, [p.itemId]);
  // Optional challenge (explicitly started): idle it adds no timers or listeners and does not touch the reader.
  const bell = useReadChallenge(p.progress, p.progressText);
  const textControls = p.textControls !== false;
  const scrollNote = p.scrollNote === undefined ? SCROLL_MODE_NOTE : p.scrollNote;

  useEffect(() => { if (p.openPanel) setPanel(p.openPanel.name); }, [p.openPanel]);
  useEffect(() => {
    if (panel === null) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]') || document.fullscreenElement) return;
      setPanel(null);
      document.querySelector<HTMLButtonElement>('[data-action="contents"]')?.focus();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [panel]);
  useEffect(() => {
    const on = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  // Escape leaves focus mode (full screen is left by the browser first), but never while a dialog is open.
  useEffect(() => {
    if (!focusMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]') || document.fullscreenElement) return;
      p.onFocusMode(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [focusMode, p]);

  const toggle = (name: PanelName) => setPanel((cur) => (cur === name ? null : name));
  const set = (patch: Partial<ReaderPrefs>) => p.onPrefs(patch);
  const showPanel = !focusMode && panel !== null;

  return (
    <article className="reader-shell pp-page-tone" data-page-tone={prefs.theme} aria-label={p.title} data-testid={p.testId ?? 'epub-reader'} data-format={p.formatLabel.toLowerCase()} data-item-id={p.itemId} data-mode={p.mode} data-focus={focusMode ? 'true' : 'false'}
      data-theme={prefs.theme} data-status={p.readingStatus}>
      {p.captureSelection && <CaptureContextMenu root={mainRef} onExplain={passage=>{
        if(passage.seed.kind!=='reading')return;
        const selection={kind:'book' as const,text:passage.text,reading:passage.seed.selection};
        setSelected(passage.text);setSelectedSnap(passage.seed.selection);
        openBanshee({place:{kind:'book',itemId:p.itemId},placeTitle:p.title,mode:'discuss',action:'explain',selection});
      }} describe={() => {
        const result = captureRef.current?.();
        return result?.ok ? { seed: { kind: 'reading', selection: result.selection }, text: result.selection.reading.quote } : null;
      }} />}
      <div className="reader-toolbar" role="toolbar" aria-label="Reader controls" hidden={focusMode}>
        <button type="button" className="secondary" data-action="back" aria-label="Back to The Hold library" onClick={p.onBack}>← The Hold</button>
        <span className="reader-book" title={p.author ? `${p.title} by ${p.author}` : p.title}>
          <strong>{p.title}</strong>{p.author ? <span className="muted"> · {p.author}</span> : null}
        </span>
        <div className="reader-tools">
          <button type="button" data-action="contents" aria-pressed={panel === 'contents'} aria-controls="reader-panel" onClick={() => toggle('contents')}>Contents</button>
          <button type="button" data-action="find" aria-pressed={panel === 'find'} aria-controls="reader-panel" onClick={() => toggle('find')}>Find</button>
          {p.modes.length > 1 && <div role="group" aria-label="Reading mode" className="view-toggle reader-mode-switch">
            <button type="button" data-action="mode-scroll" aria-pressed={p.mode === 'scroll'} title={scrollNote ?? undefined} onClick={() => p.onMode('scroll')}>Scroll</button>
            <button type="button" data-action="mode-paged" aria-pressed={p.mode === 'paged'} title="Read one page at a time" onClick={() => p.onMode('paged')}>Pages</button>
          </div>}
          {p.regionCapture}
          <Popover label="Typography" action="text-settings" className="reader-text-menu">
            <div className="reader-text-form">
              {textControls && <>
              <div className="reader-font-stepper" role="group" aria-label="Text size">
                <button type="button" data-action="font-smaller" aria-label="Smaller text" disabled={prefs.fontSize <= READER_FONT_SIZE.min} onClick={() => set({ fontSize: clampFontSize(prefs.fontSize - READER_FONT_SIZE.step) })}>A−</button>
                <output>{prefs.fontSize}px</output>
                <button type="button" data-action="font-larger" aria-label="Larger text" disabled={prefs.fontSize >= READER_FONT_SIZE.max} onClick={() => set({ fontSize: clampFontSize(prefs.fontSize + READER_FONT_SIZE.step) })}>A+</button>
              </div>
              <label htmlFor="reader-font-family">Font</label>
              <select id="reader-font-family" value={prefs.fontFamily} onChange={(e) => set({ fontFamily: e.target.value as ReaderPrefs['fontFamily'] })}>
                {READER_FONTS.map((f) => <option key={f} value={f}>{FONT_LABEL[f]}</option>)}
              </select>
              <label htmlFor="reader-font-size">Text size: <output id="reader-font-size-value">{prefs.fontSize}px</output></label>
              <input id="reader-font-size" type="range" min={READER_FONT_SIZE.min} max={READER_FONT_SIZE.max} step={READER_FONT_SIZE.step} value={prefs.fontSize}
                onChange={(e) => set({ fontSize: clampFontSize(Number(e.target.value)) })} />
              <label htmlFor="reader-line-height">Line spacing: <output id="reader-line-height-value">{prefs.lineHeight.toFixed(1)}</output></label>
              <input id="reader-line-height" type="range" min={READER_LINE_HEIGHT.min} max={READER_LINE_HEIGHT.max} step={READER_LINE_HEIGHT.step} value={prefs.lineHeight}
                onChange={(e) => set({ lineHeight: clampLineHeight(Number(e.target.value)) })} />
              <label htmlFor="reader-width">Text width</label>
              <select id="reader-width" value={prefs.width} onChange={(e) => set({ width: e.target.value as ReaderPrefs['width'] })}>
                {READER_WIDTHS.map((w) => <option key={w} value={w}>{WIDTH_LABEL[w]}</option>)}
              </select>
              </>}
              <PageToneField id="reader-theme" theme={prefs.theme} onChange={theme => set({ theme })} />
              {p.prefsError && <p role="alert" className="error small">{p.prefsError}</p>}
              {!textControls && <p className="small muted">PDF pages keep their original colors and layout. Page tone changes the surrounding workspace.</p>}
            </div>
          </Popover>
          {p.toolbarExtra && <Popover label={p.formatLabel.toLowerCase().includes('pdf') ? 'Page & zoom' : 'Document'} className="reader-page-menu"><div className="reader-page-tools" role="group" aria-label={p.formatLabel.toLowerCase().includes('pdf') ? 'Page and zoom controls' : 'Document actions'}>{p.toolbarExtra}</div></Popover>}
          <Popover label="Actions" className="reader-actions-menu">
          <div className="reader-action-list" onClick={event => {
            if (!(event.target as Element).closest('button')) return;
            const menu = event.currentTarget.closest('details');
            if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
          }}>
          <button type="button" data-action="bookmarks" aria-pressed={panel === 'bookmarks'} onClick={() => toggle('bookmarks')}>Bookmarks</button>
          <button type="button" data-action="bookmark-add" onClick={p.onBookmark}>Bookmark this place</button>
          {p.captureSelection && <button type="button" data-action="capture" title="Add the selected passage to a story’s journal (Ctrl+Shift+B)" aria-keyshortcuts="Control+Shift+B" onClick={startCapture}>Add to story… <kbd>Ctrl⇧B</kbd></button>}
          <button type="button" data-action="finished" aria-pressed={p.readingStatus === 'finished'}
            onClick={() => p.onReadingStatus(p.readingStatus === 'finished' ? 'reading' : 'finished')}>
            {p.readingStatus === 'finished' ? 'Finished ✓' : 'Mark as finished'}
          </button>
          <BellButton bell={bell} />
          <button type="button" data-action="fullscreen" aria-pressed={fullscreen} onClick={() => {
            setFsError(null);
            if (document.fullscreenElement) void document.exitFullscreen();
            else void document.documentElement.requestFullscreen().catch(() => setFsError('Full screen is not available here.'));
          }}>{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
          </div>
          </Popover>
          <button type="button" id="assistant-toggle" data-action="assistant" aria-pressed={assistantOpen} aria-controls="reader-assistant" onClick={() => setAssistant(!assistantOpen)}>Banshee</button>
          <button type="button" data-action="focus" aria-pressed={focusMode} onClick={() => p.onFocusMode(true)}>Focus</button>
        </div>
      </div>
      {focusMode && (
        <div className="reader-focus-bar">
          <button type="button" data-action="focus-exit" onClick={() => p.onFocusMode(false)}>Exit focus mode</button>
          <span className="muted small">{p.progressText}</span>
        </div>
      )}
      <BellPanel bell={bell} />
      {fsError && <p role="alert" className="error small">{fsError}</p>}
      {p.saveError && <p role="alert" className="save-alert small" data-testid="reader-save-error">Your reading position could not be saved ({p.saveError}). It will be tried again as you read.</p>}
      {p.notices.length > 0 && !focusMode && (
        <ul className="reader-notices" aria-label="About this book" data-testid="reader-notices">{p.notices.map((n) => <li key={n}>{n}</li>)}</ul>
      )}
      {captureNote && (
        <p role="status" className="reader-message small" data-testid="capture-note">
          {captureNote} <button type="button" className="secondary" data-action="dismiss-capture-note" onClick={() => setCaptureNote(null)}>Dismiss</button>
        </p>
      )}
      {p.message && (
        <p role={p.message.kind === 'alert' ? 'alert' : 'status'} className="reader-message small" data-testid="reader-message">
          {p.message.text} <button type="button" className="secondary" data-action="dismiss-message" onClick={p.onDismissMessage}>Dismiss</button>
        </p>
      )}
      <div className="reader-body">
        {showPanel && <aside className="reader-side" id="reader-panel" aria-label={panel === 'contents' ? 'Contents' : panel === 'bookmarks' ? 'Bookmarks' : 'Find'} data-panel={panel}><button type="button" className="reader-panel-close" aria-label="Close reader panel" onClick={() => { setPanel(null); document.querySelector<HTMLButtonElement>('[data-action="contents"]')?.focus(); }}>Close ×</button>{p.panels[panel]}</aside>}
        <div className="reader-main" ref={mainRef}>
          {p.children}
        </div>
        <BellAtmosphere bell={bell} />
        {assistantOpen && !focusMode && (
          <div className="reader-assistant" id="reader-assistant" role="region" aria-label="Banshee reading guide" tabIndex={-1} onKeyDown={event => {
            if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) { event.preventDefault(); event.stopPropagation(); setAssistant(false); }
          }}>
            <AssistantSidebar place={{ kind: 'book', itemId: p.itemId }} placeTitle={p.title} host="reader" go={requestNavigation} onClose={() => setAssistant(false)}
              selection={selected ? { kind: 'book', text: selected, reading: selectedSnap ?? undefined } : null} onClearSelection={forgetSelection} returnPath={window.location.hash.replace(/^#/, '') || '/academy'} />
          </div>
        )}
      </div>
      <footer className="reader-footer">
        <div className="reader-progress" role="progressbar" aria-label="Reading progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p.progress * 100)} data-testid="reader-progressbar">
          <span style={{ width: `${Math.round(p.progress * 100)}%` }} />
        </div>
        <span id="reader-progress" data-testid="reader-progress">{p.progressText}</span>
        {p.mode === 'scroll' && scrollNote && <span className="muted small" data-testid="scroll-note">{scrollNote}</span>}
        <span className="muted small" data-testid="reader-status">{STATUS_LABEL[p.readingStatus]} · {p.formatLabel}</span>
      </footer>
      <p className="sr-only" role="status" aria-live="polite" id="reader-live">{p.live}</p>
    </article>
  );
}
