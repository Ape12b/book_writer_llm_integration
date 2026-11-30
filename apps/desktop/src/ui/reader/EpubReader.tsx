// EPUB reader: loads the book through typed commands, shows one sanitized section at a time in a sandboxed frame,
// lays it out as a scrolling page or as columns ("pages"), and keeps a logical reading position (section + element
// anchor + text offset) that survives reflow, mode changes, route changes and restarts.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  READER_WIDTH_PX, overallProgress, resolveEpubLocator,
  type Bookmark, type EpubBookInfo, type EpubChapter, type EpubFindResult, type EpubLocator, type LibraryEntry, type ReaderMode, type ReadingStatus
} from '@nocturne/domain';
import { call, CommandError } from '../app/api';
import { jumpLocatorFor } from '../knowledge/jump';
import { useApp } from '../app/AppState';
import {
  PAGE_GAP, boxOf, capturePosition, clampPage, clearHits, frameDocument, markHits, pageCount, pageForX, rangeAt, readerCss
} from './epubDocument';
import { BookmarksPanel, ContentsPanel, FindPanel, type BookmarkRow, type ContentsRow } from './ReaderPanels';
import { readerFlush } from './registry';
import { ReaderShell, type PanelName } from './ReaderShell';
import { quoteProblem, type SelectionResult } from '../capture/captureLogic';
import { clamp01, closestEl, selectionParts } from '../capture/selectionContext';

type Target =
  | { kind: 'locator'; locator: EpubLocator }
  | { kind: 'fragment'; fragment: string }
  | { kind: 'edge'; edge: 'start' | 'end' }
  | { kind: 'hit'; query: string; index: number };

interface Place { anchor: number | null; offset: number; quote: string; progression: number; page: number; pages: number }

const TOP_INSET = 4;
const msg = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));

export function EpubReader({ entry, go }: { entry: LibraryEntry; go(path: string): void }) {
  const app = useApp();
  const itemId = entry.id;
  // Text settings are held here (optimistic) and written to the application settings in order, so quick changes cannot overwrite each other.
  const [prefs, setPrefs] = useState(app.settings['reader.prefs']);
  const [book, setBook] = useState<EpubBookInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<ReaderMode>('scroll');
  const [section, setSection] = useState(0);
  const [chapter, setChapter] = useState<EpubChapter | null>(null);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [removedMark, setRemovedMark] = useState<{ id: string; text: string } | null>(null);
  const [status, setStatus] = useState<ReadingStatus>(entry.readingStatus);
  const [place, setPlace] = useState<Place>({ anchor: null, offset: 0, quote: '', progression: 0, page: 0, pages: 1 });
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null);
  const [live, setLive] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [openPanel, setOpenPanel] = useState<{ name: PanelName } | null>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [findQuery, setFindQuery] = useState('');
  const [findBusy, setFindBusy] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [findResult, setFindResult] = useState<EpubFindResult | null>(null);

  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const problemRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const prefsRef = useRef(prefs);
  const modeRef = useRef(mode);
  const bookRef = useRef<EpubBookInfo | null>(null);
  const sectionRef = useRef(0);
  const pending = useRef<Target | null>(null);
  const readyRef = useRef(false);
  const lastPlace = useRef<Place | null>(null);
  const pagesRef = useRef(1);
  const focusFrameNext = useRef(false);
  prefsRef.current = prefs;
  modeRef.current = mode;
  bookRef.current = book;
  sectionRef.current = section;

  // ---- saving the reading position ----------------------------------------------------------------------------------------
  const saver = useRef<{ timer: number | null; dirty: boolean; inflight: Promise<void> | null }>({ timer: null, dirty: false, inflight: null });
  const flushSave = useCallback(async (): Promise<void> => {
    const s = saver.current;
    if (s.timer !== null) { window.clearTimeout(s.timer); s.timer = null; }
    if (s.inflight) await s.inflight.catch(() => undefined);
    const b = bookRef.current;
    if (!s.dirty || !b) return;
    s.dirty = false;
    const p = lastPlace.current;
    const sec = sectionRef.current;
    const locator: EpubLocator | null = p && b.spine[sec]
      ? { v: 1, kind: 'epub', sourceId: b.sourceId, sourceRevision: b.sourceRevision, spineIndex: sec, spineId: b.spine[sec]!.id, anchor: p.anchor, offset: p.offset, progression: p.progression, quote: p.quote }
      : null;
    const progress = p ? overallProgress(sec, b.spine.length, p.progression) : 0;
    s.inflight = call('reader:saveState', { itemId, sourceId: b.sourceId, locator, mode: modeRef.current, progress })
      .then((st) => { setSaveError(null); setStatus(st.readingStatus); })
      .catch((e: unknown) => { s.dirty = true; setSaveError(msg(e)); })
      .finally(() => { s.inflight = null; });
    await s.inflight;
  }, [itemId]);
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

  // ---- loading the book -----------------------------------------------------------------------------------------------------
  useEffect(() => {
    let alive = true;
    setBook(null); setLoadError(null); setChapter(null);
    void (async () => {
      try {
        const b = await call('epub:open', { itemId });
        const [st, marks] = await Promise.all([call('reader:getState', { itemId }), call('bookmark:list', { itemId })]);
        if (!alive) return;
        setBookmarks(marks);
        setMode(st?.mode ?? 'scroll');
        modeRef.current = st?.mode ?? 'scroll';
        let start = 0;
        pending.current = { kind: 'edge', edge: 'start' };
        const want = jumpLocatorFor(itemId, 'epub') ?? st?.locator ?? null; // a just-opened citation wins over the saved place
        if (want?.kind === 'epub') {
          const res = resolveEpubLocator(want, b);
          start = res.spineIndex;
          if (res.status === 'stale') setMessage({ kind: 'status', text: `${res.reason}` });
          else pending.current = { kind: 'locator', locator: res.status === 'moved' ? { ...want, spineIndex: res.spineIndex } : want };
        } else start = Math.max(0, b.spine.findIndex((s) => !s.problem));
        sectionRef.current = start;
        bookRef.current = b;
        setSection(start);
        setBook(b);
      } catch (e) {
        if (alive) setLoadError(msg(e));
      }
    })();
    return () => { alive = false; };
  }, [itemId]);

  useEffect(() => {
    if (!book) return;
    let alive = true;
    readyRef.current = false;
    setChapter(null);
    setChapterError(null);
    call('epub:chapter', { itemId, spineIndex: section })
      .then((c) => { if (alive) setChapter(c); })
      .catch((e: unknown) => { if (alive) setChapterError(msg(e)); });
    return () => { alive = false; };
  }, [book, itemId, section]);

  // Removing a focused frame leaves the page with no focus at all (keys stop working until the user clicks). Before the
  // frame goes away (section change or leaving the reader), park focus on an element that stays.
  const parkFocus = useCallback((target: HTMLElement | null) => {
    if (frameRef.current && document.activeElement === frameRef.current) target?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => () => parkFocus(document.getElementById('workspace-heading')), [parkFocus]);

  // When a section cannot be shown the book frame goes away. If it had focus, focus would be lost with it (the window
  // keeps OS focus but the page reports none, and keys stop working), so move it to the explanation instead.
  useEffect(() => {
    if (!(chapter?.problem || chapterError)) return;
    const a = document.activeElement;
    if (!a || a === document.body || a.tagName === 'IFRAME' || focusFrameNext.current || !document.hasFocus()) {
      focusFrameNext.current = false;
      problemRef.current?.focus();
    }
  }, [chapter, chapterError]);

  const srcDoc = useMemo(
    () => (chapter && !chapter.problem && book ? frameDocument(chapter, book.language, readerCss(prefsRef.current, modeRef.current)) : null),
    // The document is rebuilt only when the section changes; preferences are applied in place afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chapter]
  );

  const frameDoc = (): Document | null => (readyRef.current ? frameRef.current?.contentDocument ?? null : null);

  // ---- reading and placing positions ----------------------------------------------------------------------------------------
  const readPlace = useCallback((doc: Document): Place => {
    const se = doc.scrollingElement as HTMLElement;
    if (modeRef.current === 'paged') {
      const stride = doc.documentElement.clientWidth;
      const pages = pagesRef.current;
      const page = clampPage(Math.round(se.scrollLeft / Math.max(1, stride)), pages);
      const vw = doc.defaultView?.innerWidth ?? stride;
      const p = capturePosition(doc, { atOrAfterStart: (r) => r.left >= -1, inside: (r) => r.left >= -1 && r.left < vw });
      return { anchor: p?.anchor ?? null, offset: p?.offset ?? 0, quote: p?.quote ?? '', progression: pages > 1 ? page / (pages - 1) : 0, page, pages };
    }
    const max = Math.max(0, se.scrollHeight - se.clientHeight);
    const vh = doc.defaultView?.innerHeight ?? se.clientHeight;
    const p = capturePosition(doc, { atOrAfterStart: (r) => r.top >= TOP_INSET - 1, inside: (r) => r.top >= TOP_INSET - 1 && r.top < vh });
    return { anchor: p?.anchor ?? null, offset: p?.offset ?? 0, quote: p?.quote ?? '', progression: max > 0 ? Math.min(1, se.scrollTop / max) : 0, page: 0, pages: 1 };
  }, []);

  /**
   * Reads where the view is. keep holds the logical place the reader was asked to show (after a reflow or a restore):
   * the display (page, progress) follows the view, but the remembered place stays the one that was asked for, so repeated
   * reflows do not drift back to the start of each page.
   */
  const refreshPlace = useCallback((opts: { save?: boolean; keep?: { anchor: number | null; offset: number; quote: string } | null } = {}) => {
    const doc = frameDoc();
    if (!doc) return;
    const p = readPlace(doc);
    const merged = opts.keep ? { ...p, anchor: opts.keep.anchor, offset: opts.keep.offset, quote: opts.keep.quote } : p;
    lastPlace.current = merged;
    setPlace(merged);
    if (opts.save !== false) scheduleSave();
  }, [readPlace, scheduleSave]);

  const layout = useCallback((doc: Document) => {
    const se = doc.scrollingElement as HTMLElement;
    pagesRef.current = modeRef.current === 'paged' ? pageCount(se.scrollWidth, doc.documentElement.clientWidth) : 1;
  }, []);

  /** Puts a box (or the start/end/progression) at the top of the view. Returns true when the exact spot was found. */
  const scrollToBox = useCallback((doc: Document, box: DOMRect): void => {
    const se = doc.scrollingElement as HTMLElement;
    if (modeRef.current === 'paged') {
      const stride = doc.documentElement.clientWidth;
      se.scrollLeft = pageForX(box.left + se.scrollLeft, stride, pagesRef.current) * stride;
    } else {
      se.scrollTop = Math.max(0, box.top + se.scrollTop - TOP_INSET);
    }
  }, []);

  const placeProgression = useCallback((doc: Document, progression: number) => {
    const se = doc.scrollingElement as HTMLElement;
    if (modeRef.current === 'paged') {
      const stride = doc.documentElement.clientWidth;
      se.scrollLeft = clampPage(Math.round(progression * (pagesRef.current - 1)), pagesRef.current) * stride;
    } else se.scrollTop = progression * Math.max(0, se.scrollHeight - se.clientHeight);
  }, []);

  const placeLogical = useCallback((doc: Document, p: { anchor: number | null; offset: number; progression: number }): boolean => {
    if (p.anchor !== null) {
      const r = rangeAt(doc, p.anchor, p.offset);
      if (r) { scrollToBox(doc, boxOf(r)); return true; }
    }
    placeProgression(doc, p.progression);
    return p.anchor === null;
  }, [placeProgression, scrollToBox]);

  const applyPending = useCallback((doc: Document) => {
    const t = pending.current ?? { kind: 'edge', edge: 'start' } as Target;
    pending.current = null;
    let keepPlace: { anchor: number | null; offset: number; quote: string } | null = null;
    const se = doc.scrollingElement as HTMLElement;
    if (t.kind === 'edge') {
      if (t.edge === 'start') { se.scrollTop = 0; se.scrollLeft = 0; }
      else if (modeRef.current === 'paged') se.scrollLeft = (pagesRef.current - 1) * doc.documentElement.clientWidth;
      else se.scrollTop = se.scrollHeight;
    } else if (t.kind === 'locator') {
      const exact = placeLogical(doc, t.locator);
      if (!exact) setMessage({ kind: 'status', text: 'The exact spot could not be found any more, so the reader opened the same part of the section instead.' });
      keepPlace = exact ? { anchor: t.locator.anchor, offset: t.locator.offset, quote: t.locator.quote } : null;
    } else if (t.kind === 'fragment') {
      const el = doc.getElementById(t.fragment);
      if (el) scrollToBox(doc, el.getBoundingClientRect());
      else setMessage({ kind: 'status', text: 'That link points to a place the book does not contain. Showing the start of the section.' });
    } else {
      const marks = markHits(doc, t.query);
      const m = marks[Math.min(t.index, marks.length - 1)];
      if (m) { m.classList.add('nct-current'); scrollToBox(doc, m.getBoundingClientRect()); }
    }
    refreshPlace({ keep: keepPlace, save: keepPlace === null });
  }, [placeLogical, refreshPlace, scrollToBox]);

  // ---- navigation ---------------------------------------------------------------------------------------------------------
  const focusFrame = useCallback(() => { frameRef.current?.focus(); }, []);

  const goToSection = useCallback((index: number, target: Target) => {
    const b = bookRef.current;
    if (!b || index < 0 || index >= b.spine.length) return;
    focusFrameNext.current = true;
    pending.current = target;
    if (index === sectionRef.current && readyRef.current) {
      const doc = frameRef.current?.contentDocument;
      if (doc) { applyPending(doc); focusFrame(); }
      return;
    }
    // A flush of the old place happens through the normal save timer; the new place is stored once it is shown.
    parkFocus(stageRef.current);
    sectionRef.current = index;
    setSection(index);
  }, [applyPending, focusFrame, parkFocus]);

  const setPage = useCallback((page: number) => {
    const doc = frameDoc();
    if (!doc) return;
    const se = doc.scrollingElement as HTMLElement;
    const p = clampPage(page, pagesRef.current);
    se.scrollLeft = p * doc.documentElement.clientWidth;
    refreshPlace();
    setLive(`Page ${p + 1} of ${pagesRef.current}`);
  }, [refreshPlace]);

  const nextStep = useCallback(() => {
    const b = bookRef.current;
    if (!b) return;
    const doc = frameDoc();
    if (doc && modeRef.current === 'paged') {
      const cur = readPlace(doc).page;
      if (cur < pagesRef.current - 1) { setPage(cur + 1); return; }
    }
    if (sectionRef.current < b.spine.length - 1) goToSection(sectionRef.current + 1, { kind: 'edge', edge: 'start' });
    else setLive('This is the end of the book.');
  }, [goToSection, readPlace, setPage]);

  const prevStep = useCallback(() => {
    const doc = frameDoc();
    if (doc && modeRef.current === 'paged') {
      const cur = readPlace(doc).page;
      if (cur > 0) { setPage(cur - 1); return; }
    }
    if (sectionRef.current > 0) goToSection(sectionRef.current - 1, { kind: 'edge', edge: modeRef.current === 'paged' ? 'end' : 'start' });
    else setLive('This is the start of the book.');
  }, [goToSection, readPlace, setPage]);

  // ---- the frame ------------------------------------------------------------------------------------------------------------
  const scrollTimer = useRef<number | null>(null);
  const wheelLock = useRef(0);
  const handlers = useRef({
    key: (_e: KeyboardEvent) => undefined as void,
    click: (_e: MouseEvent) => undefined as void,
    scroll: () => undefined as void,
    wheel: (_e: WheelEvent) => undefined as void
  });

  handlers.current.key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { if (focusMode) { setFocusMode(false); e.preventDefault(); } return; }
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    const paged = modeRef.current === 'paged';
    const doc = frameDoc();
    const se = doc?.scrollingElement as HTMLElement | undefined;
    const atBottom = !!se && se.scrollTop >= se.scrollHeight - se.clientHeight - 2;
    const atTop = !!se && se.scrollTop <= 1;
    let act: (() => void) | null = null;
    if (paged) {
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) act = nextStep;
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) act = prevStep;
      else if (e.key === 'Home') act = () => setPage(0);
      else if (e.key === 'End') act = () => setPage(pagesRef.current - 1);
    } else if ((e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) && atBottom) act = nextStep;
    else if ((e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) && atTop) act = prevStep;
    if (act) { e.preventDefault(); act(); }
  };

  handlers.current.click = (e: MouseEvent) => {
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a) return;
    e.preventDefault();
    const spine = a.getAttribute('data-nct-spine');
    const frag = a.getAttribute('data-nct-frag');
    const ext = a.getAttribute('data-nct-external');
    if (spine !== null) goToSection(Number(spine), frag ? { kind: 'fragment', fragment: frag } : { kind: 'edge', edge: 'start' });
    else if (frag) goToSection(sectionRef.current, { kind: 'fragment', fragment: frag });
    else if (ext) setMessage({ kind: 'status', text: `This link goes to the web (${ext}). Links to websites are not opened from a book.` });
  };

  handlers.current.scroll = () => {
    if (modeRef.current !== 'scroll') return;
    if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current);
    scrollTimer.current = window.setTimeout(() => refreshPlace(), 180);
  };
  handlers.current.wheel = (e: WheelEvent) => {
    if (modeRef.current !== 'paged' || e.ctrlKey || Math.abs(e.deltaY) < 8) return;
    e.preventDefault();
    const t = Date.now();
    if (t - wheelLock.current < 280) return;
    wheelLock.current = t;
    if (e.deltaY > 0) nextStep(); else prevStep();
  };

  const onFrameLoad = (): void => {
    const doc = frameRef.current?.contentDocument;
    if (!doc || !chapter) return;
    doc.addEventListener('keydown', (e) => handlers.current.key(e));
    doc.addEventListener('click', (e) => handlers.current.click(e));
    doc.addEventListener('scroll', () => handlers.current.scroll());
    doc.addEventListener('wheel', (e) => handlers.current.wheel(e), { passive: false });
    readyRef.current = true;
    layout(doc);
    applyPending(doc);
    const b = bookRef.current;
    if (b) setLive(`Section ${chapter.spineIndex + 1} of ${b.spine.length}: ${chapter.title}`);
    if (focusFrameNext.current) { focusFrameNext.current = false; focusFrame(); }
  };

  // Re-layout in place when text settings, the mode or the window size change, keeping the logical position.
  const stagePx = `${stage.w}x${stage.h}`;
  useEffect(() => {
    const doc = frameDoc();
    if (!doc) return;
    const keep = lastPlace.current ? { ...lastPlace.current } : null;
    const style = doc.getElementById('nct-reader');
    if (style) style.textContent = readerCss(prefs, mode);
    layout(doc);
    let cancelled = false;
    void (async () => {
      await nextFrame(); await nextFrame();
      if (cancelled) return;
      layout(doc);
      const exact = keep ? placeLogical(doc, keep) : false;
      refreshPlace({ keep: keep && exact ? { anchor: keep.anchor, offset: keep.offset, quote: keep.quote } : null, save: false });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs, mode, stagePx]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStage({ w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [book]);

  // ---- controls -----------------------------------------------------------------------------------------------------------
  // Changes are merged into the latest requested value, not the last rendered one, so quick successive changes all apply.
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
    setMode(m);
    scheduleSave(50);
  }, [scheduleSave]);

  const currentLocator = (): EpubLocator | null => {
    const b = bookRef.current;
    const doc = frameDoc();
    if (!b || !doc) return null;
    const p = readPlace(doc);
    lastPlace.current = p;
    const item = b.spine[sectionRef.current];
    if (!item) return null;
    return { v: 1, kind: 'epub', sourceId: b.sourceId, sourceRevision: b.sourceRevision, spineIndex: sectionRef.current, spineId: item.id, anchor: p.anchor, offset: p.offset, progression: p.progression, quote: p.quote };
  };

  /** NF-10: the passage selected in the section frame, as a place in the book (element number and offset, like a bookmark) plus its words. */
  const describeSelection = (): SelectionResult => {
    const b = bookRef.current;
    const doc = frameDoc();
    const item = b?.spine[sectionRef.current];
    if (!b || !doc || !item) return { ok: false, reason: 'Open a section first.' };
    const sel = doc.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { ok: false, reason: 'Select some text in the book first.' };
    const parts = selectionParts(sel.getRangeAt(0), doc, (n) => closestEl(n, '.nct-book [data-nb]'), sel.toString());
    if (!parts) return { ok: false, reason: 'This selection is not inside the book text. Select a passage in a paragraph.' };
    const problem = quoteProblem(parts.quote);
    if (problem) return { ok: false, reason: problem };
    const se = doc.scrollingElement ?? doc.documentElement;
    const paged = modeRef.current === 'paged';
    const total = paged ? se.scrollWidth : se.scrollHeight;
    const progression = clamp01(total > 0 ? (paged ? parts.rect.left + se.scrollLeft : parts.rect.top + se.scrollTop) / total : 0);
    const locator: EpubLocator = {
      v: 1, kind: 'epub', sourceId: b.sourceId, sourceRevision: b.sourceRevision, spineIndex: sectionRef.current, spineId: item.id,
      anchor: Number(parts.startBlock.getAttribute('data-nb')), offset: parts.startOffset, progression, quote: parts.quote.slice(0, 60)
    };
    return {
      ok: true,
      selection: {
        bookTitle: b.title || entry.title,
        locationLabel: `${item.title || 'Section ' + (sectionRef.current + 1)} · ${Math.round(overallProgress(sectionRef.current, b.spine.length, progression) * 100)}%`,
        reading: { bookId: itemId, bookRevision: b.sourceRevision, locator, quote: parts.quote, prefix: parts.prefix, suffix: parts.suffix }
      }
    };
  };

  const addBookmark = useCallback(async () => {
    const loc = currentLocator();
    const b = bookRef.current;
    if (!loc || !b) { setMessage({ kind: 'status', text: 'Open a section before adding a bookmark.' }); return; }
    try {
      const mark = await call('bookmark:add', { itemId, locator: loc, progress: overallProgress(loc.spineIndex, b.spine.length, loc.progression) });
      setBookmarks((cur) => [...cur, mark].sort((x, y) => x.progress - y.progress || x.createdAt.localeCompare(y.createdAt)));
      setOpenPanel({ name: 'bookmarks' });
      setLive('Bookmark added.');
      setMessage(null);
    } catch (e) {
      setMessage({ kind: 'alert', text: `The bookmark could not be saved: ${msg(e)}` });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  const bookmarkRows: BookmarkRow[] = useMemo(() => bookmarks.flatMap((m) => (m.locator.kind === 'epub' ? [{ ...m, locator: m.locator }] : [])).map((m) => {
    const sec = book?.spine[m.locator.spineIndex];
    const res = book ? resolveEpubLocator(m.locator, book) : null;
    const sectionTitle = (res && res.status !== 'stale' ? book?.spine[res.spineIndex]?.title : sec?.title) ?? 'Section';
    return {
      id: m.id,
      text: m.label || (m.locator.quote ? `“${m.locator.quote}”` : sectionTitle),
      detail: `${sectionTitle} · ${Math.round(m.progress * 100)}%`,
      warning: res && res.status === 'stale' ? res.reason : undefined
    };
  }), [bookmarks, book]);

  const openBookmark = useCallback((id: string) => {
    const m = bookmarks.find((x) => x.id === id);
    const b = bookRef.current;
    if (!m || !b || m.locator.kind !== 'epub') return;
    const res = resolveEpubLocator(m.locator, b);
    if (res.status === 'stale') {
      setMessage({ kind: 'status', text: `${res.reason} Opened the nearest section: ${b.spine[res.spineIndex]?.title ?? 'start'}.` });
      goToSection(res.spineIndex, { kind: 'edge', edge: 'start' });
      return;
    }
    setMessage(null);
    goToSection(res.spineIndex, { kind: 'locator', locator: { ...m.locator, spineIndex: res.spineIndex } });
  }, [bookmarks, goToSection]);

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
    try {
      const m = await call('bookmark:rename', { id, label });
      setBookmarks((cur) => cur.map((x) => (x.id === id ? m : x)));
    } catch (e) { setMessage({ kind: 'alert', text: `The label could not be saved: ${msg(e)}` }); }
  }, []);

  const changeStatus = useCallback(async (s: ReadingStatus) => {
    try {
      const st = await call('reader:setStatus', { itemId, status: s });
      setStatus(st?.readingStatus ?? s);
    } catch (e) { setMessage({ kind: 'alert', text: `The reading status could not be saved: ${msg(e)}` }); }
  }, [itemId]);

  // Searches run in a worker thread in the main process. A newer search replaces the one before it, and leaving the
  // reader stops the running one; only the latest request may touch the screen.
  const findSeq = useRef(0);
  useEffect(() => () => { findSeq.current++; void call('epub:findCancel').catch(() => undefined); }, []);
  const runFind = useCallback(async () => {
    const q = findQuery.trim();
    const mine = ++findSeq.current;
    setFindBusy(true); setFindError(null);
    try {
      const r = await call('epub:find', { itemId, query: q });
      if (mine === findSeq.current) setFindResult(r);
    } catch (e) {
      if (mine !== findSeq.current) return;
      if (e instanceof CommandError && e.safe.code === 'CANCELLED') { setFindBusy(false); setFindError('The search was cancelled.'); return; }
      setFindError(msg(e)); setFindResult(null);
    }
    if (mine === findSeq.current) setFindBusy(false);
  }, [findQuery, itemId]);
  const cancelFind = useCallback(() => { void call('epub:findCancel').catch(() => undefined); }, []);

  const openHit = useCallback((i: number) => {
    const h = findResult?.hits[i];
    if (!h || !findResult) return;
    goToSection(h.spineIndex, { kind: 'hit', query: findResult.query, index: h.index });
  }, [findResult, goToSection]);

  // ---- derived display -------------------------------------------------------------------------------------------------------
  const contentsRows: ContentsRow[] = useMemo(() => {
    if (!book) return [];
    const currentToc = book.toc.find((e) => e.spineIndex === section && e.fragment === null) ?? book.toc.find((e) => e.spineIndex === section);
    return book.toc.map((e) => ({
      id: e.id, title: e.title, level: e.level, current: e === currentToc,
      heading: !e.linked,
      unavailable: !e.linked ? undefined : e.spineIndex === null ? 'not in reading order' : book.spine[e.spineIndex]?.problem ? 'cannot be shown' : undefined
    }));
  }, [book, section]);

  const openContents = useCallback((id: string) => {
    const e = book?.toc.find((x) => x.id === id);
    if (!e || e.spineIndex === null) return;
    goToSection(e.spineIndex, e.fragment ? { kind: 'fragment', fragment: e.fragment } : { kind: 'edge', edge: 'start' });
  }, [book, goToSection]);

  const total = book?.spine.length ?? 1;
  const progression = place.progression;
  const overall = overallProgress(section, total, progression);
  const progressText = !book ? 'Opening…'
    : `Section ${section + 1} of ${total}${mode === 'paged' && chapter && !chapter.problem ? ` · page ${place.page + 1} of ${place.pages}` : ` · ${Math.round(progression * 100)}% of section`} · about ${Math.round(overall * 100)}% of the book`;

  if (loadError) {
    return (
      <div role="alert" className="empty" data-testid="reader-load-error">
        <h2>This book cannot be opened</h2>
        <p className="error">{loadError}</p>
        <button type="button" onClick={() => go('/library')}>Back to Library</button>
      </div>
    );
  }
  if (!book) return <p role="status" className="muted">Opening “{entry.title}”…</p>;

  const paged = mode === 'paged';
  const frameWidth = paged ? `min(100%, ${READER_WIDTH_PX[prefs.width] + PAGE_GAP}px)` : '100%';
  const sectionMeta = book.spine[section];

  return (
    <ReaderShell
      itemId={itemId} title={book.title || entry.title} author={book.author} formatLabel="EPUB" onBack={() => go('/library')}
      modes={['scroll', 'paged']} mode={mode} onMode={changeMode}
      prefs={prefs} onPrefs={changePrefs}
      readingStatus={status} onReadingStatus={(s) => void changeStatus(s)}
      onBookmark={() => void addBookmark()} captureSelection={describeSelection}
      progress={overall} progressText={progressText}
      notices={book.notices} message={message} onDismissMessage={() => setMessage(null)} saveError={saveError} live={live}
      openPanel={openPanel} focusMode={focusMode} onFocusMode={setFocusMode}
      panels={{
        contents: <ContentsPanel rows={contentsRows} hint={book.tocSource === 'spine' ? 'Showing the reading order.' : undefined} onOpen={openContents} />,
        bookmarks: <BookmarksPanel rows={bookmarkRows} removed={removedMark} onAdd={() => void addBookmark()} onOpen={openBookmark}
          onRename={(id, l) => void renameBookmark(id, l)} onRemove={(id) => void removeBookmark(id)} onUndo={(id) => void undoRemove(id)} />,
        find: <FindPanel query={findQuery} onQuery={(q) => { setFindQuery(q); if (!q.trim()) { setFindResult(null); const d = frameDoc(); if (d) clearHits(d); } }}
          busy={findBusy} error={findError} result={findResult} onSearch={() => void runFind()} onCancel={cancelFind} onOpen={openHit} />
      }}
    >
      <div className="reader-stage" ref={stageRef} tabIndex={-1} data-testid="reader-stage" data-mode={mode} data-section={section}>
        <button type="button" className="reader-turn reader-turn-prev" data-action="prev" aria-label={paged ? 'Previous page' : 'Previous section'} disabled={section === 0 && (!paged || place.page === 0)} onClick={prevStep}>‹</button>
        {chapterError && (
          <div role="alert" className="reader-problem" data-testid="reader-chapter-error" tabIndex={-1} ref={problemRef}>
            <h3>This section cannot be opened</h3><p className="error">{chapterError}</p>
            <button type="button" onClick={() => goToSection(Math.min(total - 1, section + 1), { kind: 'edge', edge: 'start' })}>Next section</button>
          </div>
        )}
        {chapter?.problem && (
          <div role="alert" className="reader-problem" data-testid="reader-problem" data-problem={chapter.problem.kind} tabIndex={-1} ref={problemRef}>
            <h3>“{sectionMeta?.title ?? 'This section'}” cannot be shown</h3>
            <p>{chapter.problem.message}</p>
            <div className="dialog-actions">
              <button type="button" disabled={section === 0} onClick={() => goToSection(section - 1, { kind: 'edge', edge: 'start' })}>Previous section</button>
              <button type="button" disabled={section >= total - 1} onClick={() => goToSection(section + 1, { kind: 'edge', edge: 'start' })}>Next section</button>
            </div>
          </div>
        )}
        {srcDoc && (
          <iframe key={`${itemId}:${section}`} ref={frameRef} className="reader-frame" title={`Book text: ${chapter?.title ?? ''}`} sandbox="allow-same-origin"
            srcDoc={srcDoc} onLoad={onFrameLoad} style={{ width: frameWidth }} data-testid="reader-frame" />
        )}
        {!chapter && !chapterError && <p role="status" className="muted reader-loading">Opening section…</p>}
        <button type="button" className="reader-turn reader-turn-next" data-action="next" aria-label={paged ? 'Next page' : 'Next section'} disabled={section >= total - 1 && (!paged || place.page >= place.pages - 1)} onClick={nextStep}>›</button>
        {chapter && !chapter.problem && (chapter.stats.blockedRemote > 0 || chapter.stats.missingImages > 0 || chapter.stats.strippedActive > 0) && (
          <p className="reader-safety small muted" data-testid="reader-safety">
            Safety: {chapter.stats.strippedActive > 0 ? `${chapter.stats.strippedActive} script or active item${chapter.stats.strippedActive === 1 ? '' : 's'} removed. ` : ''}
            {chapter.stats.blockedRemote > 0 ? `${chapter.stats.blockedRemote} outside resource${chapter.stats.blockedRemote === 1 ? '' : 's'} blocked. ` : ''}
            {chapter.stats.missingImages > 0 ? `${chapter.stats.missingImages} image${chapter.stats.missingImages === 1 ? '' : 's'} could not be shown.` : ''}
          </p>
        )}
      </div>
    </ReaderShell>
  );
}
