// DOCX reader: shows the reading conversion of a preserved Word file (headings, text, lists, tables, pictures) in the shared
// reader shell. Scroll shows the document as one continuous page; Pages lays it out in columns sized by the window, so page
// numbers come from this layout and do not match Word. The reading place is (stable block id, text offset) and survives
// resizes, font changes, mode changes, route changes and restarts. The conversion report and the explicit "Create editable
// project from DOCX" action live in the toolbar row.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  DOCX_NOT_PRINT_LAYOUT, MAX_FIND, MIN_FIND, READER_WIDTH_PX, blockText, flatTextBlocks, resolveDocxLocator,
  type Bookmark, type CreatedFromDocx, type DocxDocument, type DocxLocator, type LibraryEntry, type ReaderMode, type ReadingStatus
} from '@nocturne/domain';
import { call, CommandError } from '../app/api';
import { jumpLocatorFor } from '../knowledge/jump';
import { useApp } from '../app/AppState';
import { quoteProblem, type SelectionResult } from '../capture/captureLogic';
import { clamp01, closestEl, selectionParts } from '../capture/selectionContext';
import { PAGE_GAP, PAGE_PAD_Y, THEME_COLORS, clampPage, pageCount } from './epubDocument';
import { DocxBlocks } from './docxView';
import { BookmarksPanel, ContentsPanel, type BookmarkRow, type ContentsRow } from './ReaderPanels';
import { readerFlush } from './registry';
import { ReaderShell, type PanelName } from './ReaderShell';

interface Place { blockId: string | null; offset: number; quote: string; progression: number; page: number; pages: number }
interface Hit { blockId: string; offset: number; index: number; before: string; match: string; after: string; heading: string }

const msg = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
const FONTS = { serif: "Georgia, 'Times New Roman', serif", sans: "'Segoe UI', system-ui, sans-serif", mono: "Consolas, 'Cascadia Mono', monospace" } as const;
const TOP_INSET = 6;
const MAX_HITS = 200;

const byId = (root: ParentNode, id: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`);

/** Character offset of (node, offset) inside the text of `block`, counting text nodes in document order. */
function offsetIn(block: HTMLElement, node: Node, offset: number): number {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let total = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n === node) return total + offset;
    total += (n.textContent ?? '').length;
  }
  return 0;
}
/** A collapsed or spanning range at `offset` characters into the block's text. */
function rangeIn(block: HTMLElement, offset: number, length = 0): Range | null {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let total = 0;
  const r = document.createRange();
  let started = false;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = (n.textContent ?? '').length;
    if (!started && offset <= total + len) { r.setStart(n, Math.max(0, offset - total)); started = true; if (length === 0) { r.collapse(true); return r; } }
    if (started && offset + length <= total + len) { r.setEnd(n, Math.max(0, offset + length - total)); return r; }
    total += len;
  }
  return started ? r : null;
}

export function DocxReader({ entry, go }: { entry: LibraryEntry; go(path: string): void }) {
  const app = useApp();
  const itemId = entry.id;
  const [prefs, setPrefs] = useState(app.settings['reader.prefs']);
  const [doc, setDoc] = useState<DocxDocument | null>(null);
  const [loadError, setLoadError] = useState<{ text: string; cancelled: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<ReaderMode>('scroll');
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [removedMark, setRemovedMark] = useState<{ id: string; text: string } | null>(null);
  const [status, setStatus] = useState<ReadingStatus>(entry.readingStatus);
  const [place, setPlace] = useState<Place>({ blockId: null, offset: 0, quote: '', progression: 0, page: 0, pages: 1 });
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null);
  const [live, setLive] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [openPanel, setOpenPanel] = useState<{ name: PanelName } | null>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [reportOpen, setReportOpen] = useState(false);
  const [create, setCreate] = useState<{ state: 'idle' | 'confirm' | 'busy'; done: CreatedFromDocx | null }>({ state: 'idle', done: null });
  const [findQuery, setFindQuery] = useState('');
  const [hits, setHits] = useState<{ query: string; hits: Hit[]; truncated: boolean } | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const docRef = useRef<DocxDocument | null>(null);
  const modeRef = useRef(mode);
  const lastPlace = useRef<Place | null>(null);
  const pagesRef = useRef(1);
  const pendingPlace = useRef<{ blockId: string; offset: number } | null>(null);
  const requestId = useRef<string>('');
  modeRef.current = mode;
  docRef.current = doc;

  const flat = useMemo(() => (doc ? flatTextBlocks(doc.blocks) : []), [doc]);
  const indexOf = useMemo(() => new Map(flat.map((f) => [f.block.id, f.index])), [flat]);

  // ---- saving the reading position -------------------------------------------------------------------------------------------
  const saver = useRef<{ timer: number | null; dirty: boolean; inflight: Promise<void> | null }>({ timer: null, dirty: false, inflight: null });
  const locatorFor = useCallback((p: Place): DocxLocator | null => {
    const d = docRef.current;
    if (!d || !p.blockId) return null;
    return { v: 1, kind: 'docx', sourceId: d.sourceId, sourceRevision: d.sourceRevision, blockId: p.blockId, blockIndex: indexOf.get(p.blockId) ?? 0, offset: p.offset, progression: p.progression, quote: p.quote };
  }, [indexOf]);
  const flushSave = useCallback(async (): Promise<void> => {
    const s = saver.current;
    if (s.timer !== null) { window.clearTimeout(s.timer); s.timer = null; }
    if (s.inflight) await s.inflight.catch(() => undefined);
    const d = docRef.current;
    if (!s.dirty || !d) return;
    s.dirty = false;
    const p = lastPlace.current;
    s.inflight = call('reader:saveState', { itemId, sourceId: d.sourceId, locator: p ? locatorFor(p) : null, mode: modeRef.current, progress: p?.progression ?? 0 })
      .then((st) => { setSaveError(null); setStatus(st.readingStatus); })
      .catch((e: unknown) => { s.dirty = true; setSaveError(msg(e)); })
      .finally(() => { s.inflight = null; });
    await s.inflight;
  }, [itemId, locatorFor]);
  const scheduleSave = useCallback((delay = 500) => {
    const s = saver.current;
    s.dirty = true;
    if (s.timer !== null) window.clearTimeout(s.timer);
    s.timer = window.setTimeout(() => { void flushSave(); }, delay);
  }, [flushSave]);
  useEffect(() => {
    const off = readerFlush.register(flushSave);
    const onHide = () => { if (document.visibilityState === 'hidden') void flushSave(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { off(); document.removeEventListener('visibilitychange', onHide); void flushSave(); };
  }, [flushSave]);

  // ---- loading ----------------------------------------------------------------------------------------------------------------
  useEffect(() => {
    let alive = true;
    setDoc(null); setLoadError(null);
    void (async () => {
      try {
        const d = await call('docx:open', { itemId });
        const [st, marks] = await Promise.all([call('reader:getState', { itemId }), call('bookmark:list', { itemId })]);
        if (!alive) return;
        setBookmarks(marks);
        const m = st?.mode ?? 'scroll';
        setMode(m);
        modeRef.current = m;
        const want = jumpLocatorFor(itemId, 'docx') ?? st?.locator ?? null; // a just-opened citation wins over the saved place
        if (want?.kind === 'docx') {
          const res = resolveDocxLocator(want, d);
          if (res.blockId) pendingPlace.current = { blockId: res.blockId, offset: res.status === 'stale' ? 0 : res.offset };
          if (res.status !== 'ok') setMessage({ kind: 'status', text: res.reason });
        }
        docRef.current = d;
        setDoc(d);
      } catch (e) {
        if (alive) setLoadError({ text: msg(e), cancelled: e instanceof CommandError && e.safe.code === 'CANCELLED' });
      }
    })();
    return () => { alive = false; void call('docx:cancel', { itemId }).catch(() => undefined); };
  }, [itemId, attempt]);

  // ---- layout ------------------------------------------------------------------------------------------------------------------
  const paged = mode === 'paged';
  const textWidth = READER_WIDTH_PX[prefs.width];
  const pageW = paged ? Math.max(320, Math.min(stage.w, textWidth + PAGE_GAP)) : stage.w;
  const colors = THEME_COLORS[prefs.theme];

  const measure = useCallback((): number => {
    const sc = scrollerRef.current;
    if (!sc) return 1;
    pagesRef.current = modeRef.current === 'paged' ? pageCount(sc.scrollWidth, sc.clientWidth) : 1;
    return pagesRef.current;
  }, []);

  /** The first text block whose box reaches into the view, found by binary search over document order. */
  const readPlace = useCallback((): Place | null => {
    const sc = scrollerRef.current;
    const view = viewRef.current;
    const d = docRef.current;
    if (!sc || !view || !d) return null;
    const els = Array.from(view.querySelectorAll<HTMLElement>('[data-block-id]')).filter((e) => e.dataset.kind !== 'image' && e.dataset.kind !== 'table');
    if (els.length === 0) return null;
    const box = sc.getBoundingClientRect();
    const isPaged = modeRef.current === 'paged';
    const reaches = (e: HTMLElement): boolean => {
      const rs = e.getClientRects();
      const last = rs[rs.length - 1];
      if (!last) return false;
      return isPaged ? last.right > box.left + 2 : last.bottom > box.top + TOP_INSET - 1;
    };
    let lo = 0, hi = els.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (reaches(els[mid]!)) hi = mid; else lo = mid + 1; }
    let target = els[lo]!;
    let offset = 0;
    const probe = (document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint;
    const caret = probe?.call(document, box.left + (isPaged ? PAGE_GAP / 2 + 8 : 24 + (box.width - Math.min(box.width, textWidth + 56)) / 2), box.top + TOP_INSET + 4);
    const host = caret?.startContainer.parentElement?.closest<HTMLElement>('[data-block-id]');
    if (caret && host && host.dataset.kind !== 'image' && host.dataset.kind !== 'table' && view.contains(host)) {
      target = host;
      offset = offsetIn(host, caret.startContainer, caret.startOffset);
    }
    const text = (target.textContent ?? '').slice(offset, offset + 80).replace(/\s+/g, ' ').trim();
    const max = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const pages = pagesRef.current;
    const page = isPaged ? clampPage(Math.round(sc.scrollLeft / Math.max(1, sc.clientWidth)), pages) : 0;
    return {
      blockId: target.dataset.blockId ?? null, offset, quote: text,
      progression: isPaged ? (pages > 1 ? page / (pages - 1) : 0) : max > 0 ? Math.min(1, sc.scrollTop / max) : 0, page, pages
    };
  }, [textWidth]);

  const refreshPlace = useCallback((opts: { save?: boolean; keep?: Place | null } = {}) => {
    const p = readPlace();
    if (!p) return;
    const merged = opts.keep ? { ...p, blockId: opts.keep.blockId, offset: opts.keep.offset, quote: opts.keep.quote } : p;
    lastPlace.current = merged;
    setPlace(merged);
    if (opts.save !== false) scheduleSave();
  }, [readPlace, scheduleSave]);

  /** Scrolls so that the given place is at the top of the view. Returns false when the block is not in the document. */
  const placeAt = useCallback((blockId: string, offset: number): boolean => {
    const sc = scrollerRef.current;
    const view = viewRef.current;
    if (!sc || !view) return false;
    const el = byId(view, blockId);
    if (!el) return false;
    const r = (offset > 0 ? rangeIn(el, offset) : null) ?? null;
    const rect = r?.getBoundingClientRect() ?? el.getBoundingClientRect();
    const box = sc.getBoundingClientRect();
    if (modeRef.current === 'paged') {
      const stride = sc.clientWidth;
      const x = rect.left - box.left + sc.scrollLeft;
      sc.scrollLeft = clampPage(Math.floor(x / Math.max(1, stride)), pagesRef.current) * stride;
    } else {
      sc.scrollTop = Math.max(0, rect.top - box.top + sc.scrollTop - TOP_INSET);
    }
    return true;
  }, []);

  // Apply the stored place once the document is on screen, then again whenever layout inputs change.
  useLayoutEffect(() => {
    if (!doc) return;
    measure();
    const p = pendingPlace.current;
    pendingPlace.current = null;
    if (p && placeAt(p.blockId, p.offset)) refreshPlace({ save: false, keep: { blockId: p.blockId, offset: p.offset, quote: '', progression: 0, page: 0, pages: 1 } });
    else refreshPlace({ save: false });
    setLive(`Opened “${doc.title || entry.title}”`);
    scrollerRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const stagePx = `${stage.w}x${stage.h}`;
  const prefKey = `${prefs.fontFamily}${prefs.fontSize}${prefs.lineHeight}${prefs.width}${prefs.theme}`;
  useEffect(() => {
    if (!docRef.current) return;
    const keep = lastPlace.current ? { ...lastPlace.current } : null;
    let cancelled = false;
    void (async () => {
      await nextFrame(); await nextFrame();
      if (cancelled) return;
      measure();
      const ok = keep?.blockId ? placeAt(keep.blockId, keep.offset) : false;
      refreshPlace({ save: false, keep: ok ? keep : null });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, stagePx, prefKey]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStage({ w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  // ---- navigation --------------------------------------------------------------------------------------------------------------
  const goPage = useCallback((page: number) => {
    const sc = scrollerRef.current;
    if (!sc) return;
    const p = clampPage(page, pagesRef.current);
    sc.scrollLeft = p * sc.clientWidth;
    refreshPlace();
    setLive(`Page ${p + 1} of ${pagesRef.current}`);
  }, [refreshPlace]);
  const step = useCallback((dir: 1 | -1) => {
    const sc = scrollerRef.current;
    if (!sc) return;
    if (modeRef.current === 'paged') {
      const cur = clampPage(Math.round(sc.scrollLeft / Math.max(1, sc.clientWidth)), pagesRef.current);
      if ((dir === 1 && cur >= pagesRef.current - 1) || (dir === -1 && cur <= 0)) { setLive(dir === 1 ? 'This is the end of the document.' : 'This is the start of the document.'); return; }
      goPage(cur + dir);
    } else sc.scrollBy({ top: dir * sc.clientHeight * 0.9, behavior: 'auto' });
  }, [goPage]);

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { if (focusMode) { setFocusMode(false); e.preventDefault(); } return; }
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
    if (modeRef.current !== 'paged') return; // scrolling keys are the browser's own in Scroll mode
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); step(-1); }
    else if (e.key === 'Home') { e.preventDefault(); goPage(0); }
    else if (e.key === 'End') { e.preventDefault(); goPage(pagesRef.current - 1); }
  };
  const scrollTimer = useRef<number | null>(null);
  const onScroll = () => {
    if (modeRef.current !== 'scroll') return;
    if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current);
    scrollTimer.current = window.setTimeout(() => refreshPlace(), 180);
  };
  const wheelLock = useRef(0);
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (modeRef.current !== 'paged' || e.ctrlKey || Math.abs(e.deltaY) < 8) return;
    const t = Date.now();
    if (t - wheelLock.current < 280) return;
    wheelLock.current = t;
    step(e.deltaY > 0 ? 1 : -1);
  };

  const goToBlock = useCallback((blockId: string, offset = 0) => {
    if (!placeAt(blockId, offset)) { setMessage({ kind: 'status', text: 'That place is not in the document any more.' }); return; }
    refreshPlace();
    scrollerRef.current?.focus({ preventScroll: true });
  }, [placeAt, refreshPlace]);

  // ---- controls ------------------------------------------------------------------------------------------------------------------
  const wantPrefs = useRef(prefs);
  const prefsChain = useRef<Promise<unknown>>(Promise.resolve());
  const { setSetting } = app;
  const changePrefs = useCallback((patch: Partial<typeof prefs>) => {
    const next = { ...wantPrefs.current, ...patch };
    wantPrefs.current = next;
    setPrefs(next);
    prefsChain.current = prefsChain.current
      .then(() => setSetting('reader.prefs', next))
      .catch((e: unknown) => setMessage({ kind: 'alert', text: `Text settings could not be saved: ${msg(e)}` }));
  }, [setSetting]);
  const changeMode = useCallback((m: ReaderMode) => {
    if (m === modeRef.current) return;
    modeRef.current = m;
    setMode(m);
    scheduleSave(50);
  }, [scheduleSave]);

  const headingBefore = useCallback((index: number): string => {
    const d = docRef.current;
    if (!d) return '';
    let title = '';
    for (const t of d.toc) { if ((indexOf.get(t.blockId) ?? Infinity) <= index) title = t.title; else break; }
    return title;
  }, [indexOf]);

  /** NF-10: the passage selected in the document as a place (the paragraph's stable id and offset) plus its words. */
  const describeSelection = (): SelectionResult => {
    const d = docRef.current;
    const view = viewRef.current;
    if (!d || !view) return { ok: false, reason: 'Open the document first.' };
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { ok: false, reason: 'Select some text in the document first.' };
    const range = sel.getRangeAt(0);
    if (!view.contains(range.commonAncestorContainer)) return { ok: false, reason: 'Select some text in the document first.' };
    const parts = selectionParts(range, document, (n) => closestEl(n, '[data-block-id]'), sel.toString());
    if (!parts) return { ok: false, reason: 'This selection is not inside the document text.' };
    const problem = quoteProblem(parts.quote);
    if (problem) return { ok: false, reason: problem };
    const blockId = parts.startBlock.dataset.blockId ?? '';
    const index = indexOf.get(blockId);
    if (index === undefined) return { ok: false, reason: 'This part of the document cannot be pinned to a place. Select text inside a paragraph.' };
    const locator: DocxLocator = {
      v: 1, kind: 'docx', sourceId: d.sourceId, sourceRevision: d.sourceRevision, blockId, blockIndex: index, offset: parts.startOffset,
      progression: clamp01(flat.length > 1 ? index / (flat.length - 1) : 0), quote: parts.quote.slice(0, 60)
    };
    const where = headingBefore(index);
    return {
      ok: true,
      selection: {
        bookTitle: d.title || entry.title, locationLabel: `${where || 'Start of document'} · paragraph ${index + 1}`,
        reading: { bookId: itemId, bookRevision: d.sourceRevision, locator, quote: parts.quote, prefix: parts.prefix, suffix: parts.suffix }
      }
    };
  };

  const addBookmark = useCallback(async () => {
    const p = readPlace();
    const loc = p ? locatorFor(p) : null;
    if (!p || !loc) { setMessage({ kind: 'status', text: 'There is no text to bookmark yet.' }); return; }
    try {
      const mark = await call('bookmark:add', { itemId, locator: loc, progress: p.progression });
      setBookmarks((cur) => [...cur, mark].sort((x, y) => x.progress - y.progress || x.createdAt.localeCompare(y.createdAt)));
      setOpenPanel({ name: 'bookmarks' });
      setLive('Bookmark added.');
      setMessage(null);
    } catch (e) { setMessage({ kind: 'alert', text: `The bookmark could not be saved: ${msg(e)}` }); }
  }, [itemId, readPlace, locatorFor]);

  const bookmarkRows: BookmarkRow[] = useMemo(() => bookmarks.flatMap((m) => (m.locator.kind === 'docx' ? [{ ...m, locator: m.locator }] : [])).map((m) => {
    const res = doc ? resolveDocxLocator(m.locator, doc) : null;
    const where = headingBefore(res?.blockId ? indexOf.get(res.blockId) ?? 0 : m.locator.blockIndex) || 'Start of document';
    return {
      id: m.id,
      text: m.label || (m.locator.quote ? `“${m.locator.quote}”` : where),
      detail: `${where} · ${Math.round(m.progress * 100)}%`,
      warning: res && res.status === 'stale' ? res.reason : undefined
    };
  }), [bookmarks, doc, headingBefore, indexOf]);

  const openBookmark = useCallback((id: string) => {
    const m = bookmarks.find((x) => x.id === id);
    const d = docRef.current;
    if (!m || !d || m.locator.kind !== 'docx') return;
    const res = resolveDocxLocator(m.locator, d);
    if (!res.blockId) { setMessage({ kind: 'alert', text: res.reason ?? 'This place could not be found.' }); return; }
    setMessage(res.status === 'ok' ? null : { kind: 'status', text: `${res.reason} Opened the nearest paragraph.` });
    goToBlock(res.blockId, res.status === 'stale' ? 0 : res.offset);
  }, [bookmarks, goToBlock]);

  const removeBookmark = useCallback(async (id: string) => {
    const row = bookmarkRows.find((r) => r.id === id);
    try {
      await call('bookmark:remove', { id });
      setBookmarks((cur) => cur.filter((x) => x.id !== id));
      setRemovedMark({ id, text: row?.text ?? 'Bookmark' });
      setLive('Bookmark removed.');
    } catch (e) { setMessage({ kind: 'alert', text: `The bookmark could not be removed: ${msg(e)}` }); }
  }, [bookmarkRows]);
  const undoRemove = useCallback(async (id: string) => {
    try {
      const m = await call('bookmark:restore', { id });
      setBookmarks((cur) => [...cur, m].sort((x, y) => x.progress - y.progress || x.createdAt.localeCompare(y.createdAt)));
      setRemovedMark(null);
    } catch (e) { setMessage({ kind: 'alert', text: `The bookmark could not be restored: ${msg(e)}` }); }
  }, []);
  const renameBookmark = useCallback(async (id: string, label: string) => {
    try { const m = await call('bookmark:rename', { id, label }); setBookmarks((cur) => cur.map((x) => (x.id === id ? m : x))); }
    catch (e) { setMessage({ kind: 'alert', text: `The label could not be saved: ${msg(e)}` }); }
  }, []);
  const changeStatus = useCallback(async (s: ReadingStatus) => {
    try { const st = await call('reader:setStatus', { itemId, status: s }); setStatus(st?.readingStatus ?? s); }
    catch (e) { setMessage({ kind: 'alert', text: `The reading status could not be saved: ${msg(e)}` }); }
  }, [itemId]);

  // ---- find (over the converted text, in this window; the conversion is already in memory) ---------------------------------------
  const clearHighlight = (): void => { (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete('docx-find'); };
  useEffect(() => clearHighlight, []);
  const runFind = useCallback(() => {
    const q = findQuery.replace(/\s+/g, ' ').trim();
    if (q.length < MIN_FIND) return;
    const needle = q.toLowerCase();
    const found: Hit[] = [];
    let truncated = false;
    outer: for (const f of flat) {
      const text = blockText(f.block);
      const lower = text.toLowerCase();
      let n = 0;
      for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
        if (found.length >= MAX_HITS) { truncated = true; break outer; }
        found.push({
          blockId: f.block.id, offset: at, index: n++, heading: headingBefore(f.index),
          before: text.slice(Math.max(0, at - 40), at).replace(/\s+/g, ' '), match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + 50).replace(/\s+/g, ' ')
        });
      }
    }
    setHits({ query: q, hits: found, truncated });
  }, [findQuery, flat, headingBefore]);
  const openHit = useCallback((i: number) => {
    const h = hits?.hits[i];
    const view = viewRef.current;
    if (!h || !view) return;
    goToBlock(h.blockId, h.offset);
    const el = byId(view, h.blockId);
    const r = el ? rangeIn(el, h.offset, h.match.length) : null;
    const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const Hl = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (r && reg && Hl) reg.set('docx-find', new Hl(r));
  }, [hits, goToBlock]);

  // ---- create an editable project (explicit, two steps) --------------------------------------------------------------------------
  const startCreate = (): void => { requestId.current = crypto.randomUUID(); setCreate({ state: 'confirm', done: null }); };
  const confirmCreate = async (): Promise<void> => {
    if (create.state !== 'confirm') return;
    setCreate({ state: 'busy', done: null });
    try {
      const made = await call('docx:createProject', { itemId, clientRequestId: requestId.current });
      // Only the project list is refreshed: bumping the data version would reload this reader and drop the confirmation below.
      await app.reloadProjects();
      setCreate({ state: 'idle', done: made });
      setLive(`Created an editable project with ${made.chapters} chapter${made.chapters === 1 ? '' : 's'}.`);
    } catch (e) {
      setCreate({ state: 'idle', done: null });
      setMessage({ kind: 'alert', text: `The editable project could not be created: ${msg(e)} Nothing was changed; your original file is untouched.` });
    }
  };

  // ---- derived display -----------------------------------------------------------------------------------------------------------
  const currentIndex = place.blockId ? indexOf.get(place.blockId) ?? 0 : 0;
  const contentsRows: ContentsRow[] = useMemo(() => {
    if (!doc) return [];
    let current = -1;
    doc.toc.forEach((t, i) => { if ((indexOf.get(t.blockId) ?? Infinity) <= currentIndex) current = i; });
    return doc.toc.map((t, i) => ({ id: t.blockId, title: t.title || '(untitled heading)', level: t.level - 1, current: i === current }));
  }, [doc, indexOf, currentIndex]);

  const notices = useMemo(() => {
    if (!doc) return [];
    // Two lines only, so the text keeps the room; the full list is in the Conversion report.
    const warn = doc.report.notices.filter((n) => n.severity === 'warning');
    return [
      DOCX_NOT_PRINT_LAYOUT,
      ...(warn.length ? [`Some content is not shown (${warn.length} kind${warn.length === 1 ? '' : 's'}, for example comments, tracked deletions, text boxes or unsupported pictures). Open “Conversion report” for the list.`] : []),
      ...(paged ? ['Page numbers come from this window’s layout and will not match Word.'] : [])
    ];
  }, [doc, paged]);

  const progressText = !doc ? 'Converting…'
    : `${mode === 'paged' ? `Page ${place.page + 1} of ${place.pages} · ` : ''}${Math.round(place.progression * 100)}% of the document${doc.toc.length ? ` · ${headingBefore(currentIndex) || 'before the first heading'}` : ''}`;

  if (loadError) {
    return (
      <div role="alert" className="empty" data-testid="reader-load-error">
        <h2>{loadError.cancelled ? 'Conversion cancelled' : 'This document cannot be opened'}</h2>
        <p className={loadError.cancelled ? 'muted' : 'error'}>{loadError.cancelled ? 'You stopped the conversion. Your original file is unchanged.' : loadError.text}</p>
        <div className="dialog-actions">
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          <button type="button" className="secondary" onClick={() => go('/library')}>Back to Library</button>
        </div>
      </div>
    );
  }
  if (!doc) {
    return (
      <div role="status" className="empty" data-testid="docx-converting">
        <p>Converting “{entry.title}” for reading…</p>
        <p className="muted small">This is a reading conversion; the original Word file is not changed. Long documents can take a few seconds.</p>
        <button type="button" className="secondary" data-action="docx-cancel" onClick={() => void call('docx:cancel', { itemId }).catch(() => undefined)}>Cancel</button>
      </div>
    );
  }

  const cssVars = {
    '--docx-bg': colors.bg, '--docx-fg': colors.fg, '--docx-muted': colors.muted, '--docx-rule': colors.rule, '--docx-link': colors.link,
    '--docx-stage-h': `${stage.h}px`, '--docx-font': FONTS[prefs.fontFamily], '--docx-size': `${prefs.fontSize}px`, '--docx-line': String(prefs.lineHeight)
  } as React.CSSProperties;
  const viewStyle: React.CSSProperties = paged
    ? { height: '100%', boxSizing: 'border-box', padding: `${PAGE_PAD_Y}px ${PAGE_GAP / 2}px`, columnWidth: `${Math.max(120, pageW - PAGE_GAP)}px`, columnGap: `${PAGE_GAP}px`, columnFill: 'auto' }
    : { maxWidth: `${textWidth + 56}px`, margin: '0 auto', padding: '32px 28px 72px' };
  const report = doc.report;

  return (
    <ReaderShell
      itemId={itemId} title={doc.title || entry.title} author={doc.author} formatLabel="DOCX" testId="docx-reader" onBack={() => go('/library')}
      modes={['scroll', 'paged']} mode={mode} onMode={changeMode} scrollNote="Scroll shows the whole document as one continuous page."
      prefs={prefs} onPrefs={changePrefs}
      readingStatus={status} onReadingStatus={(s) => void changeStatus(s)}
      onBookmark={() => void addBookmark()} captureSelection={describeSelection}
      progress={place.progression} progressText={progressText}
      notices={notices} message={message} onDismissMessage={() => setMessage(null)} saveError={saveError} live={live}
      openPanel={openPanel} focusMode={focusMode} onFocusMode={setFocusMode}
      toolbarExtra={(
        <>
          <button type="button" data-action="docx-report" aria-pressed={reportOpen} onClick={() => setReportOpen((v) => !v)}>Conversion report</button>
          {create.state === 'idle' && (
            <button type="button" data-action="docx-create" onClick={startCreate}>Create editable project from DOCX</button>
          )}
          {create.state !== 'idle' && (
            <span role="group" aria-label="Create editable project" className="docx-create-confirm" data-testid="docx-create-confirm">
              <span className="small">Creates a new project in Captain’s Quarters from this document’s text. The original DOCX stays as it is.</span>
              <button type="button" data-action="docx-create-confirm" disabled={create.state === 'busy'} onClick={() => void confirmCreate()}>{create.state === 'busy' ? 'Creating…' : 'Create project'}</button>
              <button type="button" className="secondary" data-action="docx-create-cancel" disabled={create.state === 'busy'} onClick={() => setCreate({ state: 'idle', done: null })}>Cancel</button>
            </span>
          )}
          {create.done && (
            <span role="status" className="small docx-created" data-testid="docx-created">
              Created an editable project with {create.done.chapters} chapter{create.done.chapters === 1 ? '' : 's'}.
              <button type="button" data-action="docx-open-project" onClick={() => { app.selectProject(create.done!.projectId); go(`/writing/${create.done!.projectId}/manuscript`); }}>Open in Captain’s Quarters</button>
            </span>
          )}
        </>
      )}
      panels={{
        contents: <ContentsPanel rows={contentsRows} hint={doc.toc.length === 0 ? 'This document has no headings.' : undefined} onOpen={(id) => goToBlock(id, 0)} />,
        bookmarks: <BookmarksPanel rows={bookmarkRows} removed={removedMark} onAdd={() => void addBookmark()} onOpen={openBookmark}
          onRename={(id, l) => void renameBookmark(id, l)} onRemove={(id) => void removeBookmark(id)} onUndo={(id) => void undoRemove(id)} />,
        find: (
          <section aria-label="Find in document" className="reader-find" data-testid="reader-find">
            <h2>Find</h2>
            <form onSubmit={(e: FormEvent) => { e.preventDefault(); runFind(); }}>
              <label htmlFor="reader-find-input">Find in this document</label>
              <input id="reader-find-input" type="search" value={findQuery} maxLength={MAX_FIND}
                onChange={(e) => { setFindQuery(e.target.value); if (!e.target.value.trim()) { setHits(null); clearHighlight(); } }}
                onKeyDown={(e) => { if (e.key === 'Escape') e.stopPropagation(); }} />
              <button type="submit" disabled={findQuery.trim().length < MIN_FIND} data-action="find-run">Search</button>
            </form>
            {hits && (
              <p role="status" data-testid="find-summary">
                {hits.hits.length === 0 ? `No matches for “${hits.query}”.` : `${hits.hits.length}${hits.truncated ? '+' : ''} match${hits.hits.length === 1 ? '' : 'es'}.${hits.truncated ? ' Showing the first results only.' : ''}`}
                {' '}Pictures and text inside them are not searched.
              </p>
            )}
            {hits && hits.hits.length > 0 && (
              <ol className="find-results">
                {hits.hits.map((h, i) => (
                  <li key={`${h.blockId}-${h.index}`}>
                    <button type="button" data-find-hit={i} onClick={() => openHit(i)}>
                      <span className="small muted">{h.heading || 'Before the first heading'}</span>
                      <span>…{h.before} <mark>{h.match}</mark>{h.after}…</span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )
      }}
    >
      <div className="reader-stage docx-stage" ref={stageRef} data-testid="reader-stage" data-mode={mode} style={cssVars}>
        {paged && (
          <button type="button" className="reader-turn reader-turn-prev" data-action="prev" aria-label="Previous page" disabled={place.page === 0} onClick={() => step(-1)}>‹</button>
        )}
        <div className="docx-scroller" ref={scrollerRef} tabIndex={0} role="document" aria-label={`Document text: ${doc.title || entry.title}`}
          data-testid="docx-scroller" data-mode={mode} data-pages={place.pages}
          style={{ width: paged ? `${pageW}px` : '100%', overflow: paged ? 'hidden' : 'auto' }}
          onKeyDown={onKey} onScroll={onScroll} onWheel={onWheel}>
          <div className="docx-view" ref={viewRef} lang={doc.language || undefined} data-testid="docx-view" style={viewStyle}>
            {doc.blocks.length === 0 && <p className="muted">This document has no text that could be shown.</p>}
            <DocxBlocks blocks={doc.blocks} />
          </div>
        </div>
        {paged && (
          <button type="button" className="reader-turn reader-turn-next" data-action="next" aria-label="Next page" disabled={place.page >= place.pages - 1} onClick={() => step(1)}>›</button>
        )}
        {reportOpen && (
          <section className="docx-report" role="region" aria-label="Conversion report" data-testid="docx-report">
            <h2>Conversion report</h2>
            <p className="small muted">{report.converter} · {report.counts.headings} headings, {report.counts.paragraphs} paragraphs, {report.counts.listItems} list items, {report.counts.tables} tables, {report.counts.images} pictures, {report.counts.words.toLocaleString()} words.</p>
            <ul>
              {report.notices.map((n) => (
                <li key={n.code} data-code={n.code} data-severity={n.severity}><strong>{n.severity === 'warning' ? 'Not shown: ' : 'Note: '}</strong>{n.message}</li>
              ))}
            </ul>
            <button type="button" data-action="docx-report-close" onClick={() => setReportOpen(false)}>Close</button>
          </section>
        )}
      </div>
    </ReaderShell>
  );
}
