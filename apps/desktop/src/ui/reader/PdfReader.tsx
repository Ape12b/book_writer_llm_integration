// PDF reader: fixed pages drawn by PDF.js (no reflow), Scroll (continuous) and Pages (one page at a time) modes, zoom (fit
// width, fit page, percentages), a validated page box, contents from the PDF outline, bookmarks, find with cancellation
// and a clear scanned-page notice. Only the pages near the viewport are drawn; pages that leave it cancel their render and
// free their canvas. The reading place is (page index, relative offset down the page) and survives zoom, mode changes,
// route changes and restarts. PDFs are untrusted: see pdfjs.ts for what is switched off.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import {
  NO_TEXT_PAGE_NOTE, PDF_ZOOM, parsePageInput, pdfProgress, pdfTextNotices, resolvePdfLocator, scalePercent, stepPercent, zoomScale,
  type Bookmark, type LibraryEntry, type PdfBookInfo, type PdfFindResult, type PdfLocator, type PdfZoom, type ReaderMode, type ReadingStatus
} from '@nocturne/domain';
import { call, CommandError } from '../app/api';
import { jumpLocatorFor } from '../knowledge/jump';
import { useApp } from '../app/AppState';
import { BookmarksPanel, ContentsPanel, PdfFindPanel, type BookmarkRow, type ContentsRow } from './ReaderPanels';
import { ReaderShell, type PanelName } from './ReaderShell';
import { usePageTone } from './PageTone';
import { PAGE_MARGIN, layoutPages, locateTop, scrollTopFor, visiblePages, type PageBox } from './pdfLayout';
import { openPdfDocument, pdfjs, type OpenedPdf, type PDFDocumentProxy } from './pdfjs';
import { clearFindHighlights, findRanges, quoteAtTop, setFindHighlights } from './pdfText';
import { readerFlush } from './registry';
import { quoteProblem, type SelectionResult } from '../capture/captureLogic';
import { clamp01, closestEl, selectionParts } from '../capture/selectionContext';
import { openCapture } from '../capture/captureStore';
import { PdfRegionCoordinates, PdfRegionOverlay, PdfRegionPreview, type SelectedPdfRegion } from './PdfRegionCapture';
import { cropGeometry, pngDataBytes, REGION_LIMITS, type RegionRect } from './pdfRegion';

interface Place { pageIndex: number; offset: number }
interface Highlight { query: string; nth: number; pageIndex: number; token: number }

const msg = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
const MAX_CANVAS_PIXELS = 16_000_000;
/** Counts of pages drawn and of draws cancelled before they finished (a page left the window or the zoom changed). Read by the smoke test and the manual checklist; it holds no document data. */
const stats = ((window as unknown as { __nocturnePdfStats?: { drawn: number; cancelled: number } }).__nocturnePdfStats ??= { drawn: 0, cancelled: 0 });
const isCancel = (e: unknown): boolean => {
  const n = (e as { name?: string } | null)?.name;
  return n === 'RenderingCancelledException' || n === 'AbortException';
};

/** One drawn page: a canvas (what the PDF looks like) under a transparent text layer (selection and search). */
function PdfPage({ doc, box, left, scale, textState, highlight, onReveal, regionMode, onRegion }: {
  doc: PDFDocumentProxy;
  box: PageBox;
  left: number;
  scale: number;
  /** 'T' has a text layer, 'N' has none, '?' was not checked. */
  textState: string;
  highlight: Highlight | null;
  onReveal(range: Range): void;
  regionMode:boolean;
  onRegion(pageIndex:number,rect:RegionRect):void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<'drawing' | 'drawn' | 'error'>('drawing');
  const [textReady, setTextReady] = useState(false);
  const [rotation, setRotation] = useState(0);
  const hasText = textState !== 'N';

  useEffect(() => {
    let cancelled = false;
    let finished = false;
    const live: { task: { cancel(): void; promise: Promise<unknown> } | null; layer: { cancel(): void; render(): Promise<void> } | null } = { task: null, layer: null };
    let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
    setState('drawing');
    setTextReady(false);
    const canvas = canvasRef.current;
    const textDiv = textRef.current;
    textDiv?.replaceChildren();
    void (async () => {
      page = await doc.getPage(box.index + 1);
      if (cancelled || !canvas) return;
      setRotation(((page.rotate%360)+360)%360);
      const css = page.getViewport({ scale });
      let out = scale * Math.min(window.devicePixelRatio || 1, 2);
      let vp = page.getViewport({ scale: out });
      while (vp.width * vp.height > MAX_CANVAS_PIXELS && out > 0.25) { out *= 0.8; vp = page.getViewport({ scale: out }); }
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      // Annotation appearances are not drawn: nothing interactive (links, forms, actions) is shown or can be activated.
      live.task = page.render({ canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.DISABLE });
      await live.task.promise;
      if (cancelled) return;
      finished = true;
      stats.drawn++;
      setState('drawn');
      if (hasText && textDiv) {
        live.layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport: css });
        await live.layer.render();
        if (!cancelled) setTextReady(true);
      }
    })().catch((e: unknown) => { if (!cancelled && !isCancel(e)) setState('error'); });
    return () => {
      cancelled = true;
      if (live.task && !finished) stats.cancelled++;
      try { live.task?.cancel(); } catch { /* already finished */ }
      try { live.layer?.cancel(); } catch { /* already finished */ }
      page?.cleanup();
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    };
  }, [doc, box.index, scale, hasText]);

  useEffect(() => {
    if (!highlight || !textReady || !textRef.current) return;
    const ranges = findRanges(textRef.current, highlight.query);
    const cur = setFindHighlights(ranges, highlight.nth);
    if (cur) onReveal(cur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, textReady]);

  return (
    <div className="pdf-page" data-page={box.index + 1} data-state={state} data-rotation={rotation} data-text={textState === 'N' ? 'none' : textState === 'T' ? 'yes' : 'unknown'} data-text-ready={textReady ? 'true' : 'false'}
      style={{ top: box.top, left, width: box.width, height: box.height, '--total-scale-factor': scale } as CSSProperties}>
      <canvas ref={canvasRef} className="pdf-canvas" style={{ width: box.width, height: box.height }} aria-label={`Page ${box.index + 1}`} role="img" />
      <div ref={textRef} className="textLayer" />
      {regionMode && state==='drawn' && <PdfRegionOverlay pageIndex={box.index} onSelect={onRegion}/>}
      {textState === 'N' && <p className="pdf-page-note small" role="note" data-testid="pdf-no-text">{NO_TEXT_PAGE_NOTE}</p>}
      {state === 'error' && <p className="pdf-page-error small" role="alert" data-testid="pdf-page-error">This page could not be drawn.</p>}
    </div>
  );
}

export function PdfReader({ entry, go }: { entry: LibraryEntry; go(path: string): void }) {
  const app = useApp();
  const pageTone = usePageTone();
  const itemId = entry.id;
  const [info, setInfo] = useState<PdfBookInfo | null>(null);
  const [opened, setOpened] = useState<OpenedPdf | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<ReaderMode>('scroll');
  const [zoom, setZoom] = useState<PdfZoom>(app.settings['reader.pdfZoom']);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [place, setPlace] = useState<Place>({ pageIndex: 0, offset: 0 });
  const [tick, setTick] = useState(0);
  const [visible, setVisible] = useState<number[]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [removedMark, setRemovedMark] = useState<{ id: string; text: string } | null>(null);
  const [status, setStatus] = useState<ReadingStatus>(entry.readingStatus);
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null);
  const [live, setLive] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [openPanel, setOpenPanel] = useState<{ name: PanelName } | null>(null);
  const [pageText, setPageText] = useState('1');
  const [pageError, setPageError] = useState<string | null>(null);
  const [findQuery, setFindQuery] = useState('');
  const [findBusy, setFindBusy] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [findResult, setFindResult] = useState<PdfFindResult | null>(null);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [regionMode,setRegionMode]=useState(false);
  const [regionBusy,setRegionBusy]=useState(false);
  const [region,setRegion]=useState<SelectedPdfRegion|null>(null);
  const regionTicket=useRef(0);
  useEffect(()=>{
    regionTicket.current++;setRegion(null);setRegionMode(false);setRegionBusy(false);
    return()=>{regionTicket.current++;};
  },[itemId]);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const placeRef = useRef<Place>({ pageIndex: 0, offset: 0 });
  const modeRef = useRef(mode);
  const infoRef = useRef<PdfBookInfo | null>(null);
  const programmaticTop = useRef(Number.NaN);
  const editingPage = useRef(false);
  const raf = useRef(0);
  modeRef.current = mode;
  infoRef.current = info;

  // ---- derived layout ---------------------------------------------------------------------------------------------------------
  const sizes = info?.sizes;
  const scale = useMemo(() => (sizes ? zoomScale(zoom, sizes, stage) : 1), [zoom, sizes, stage]);
  const onlyPage = mode === 'paged' ? place.pageIndex : null;
  const layout = useMemo(() => layoutPages(sizes ?? [], scale, onlyPage), [sizes, scale, onlyPage]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const innerW = Math.max(stage.w, layout.width + 2 * PAGE_MARGIN);

  const updateVisible = useCallback(() => {
    const sc = scrollerRef.current;
    if (!sc) return;
    const next = visiblePages(layoutRef.current, sc.scrollTop, sc.clientHeight, sc.clientHeight);
    setVisible((cur) => (cur.length === next.length && cur.every((v, i) => v === next[i]) ? cur : next));
  }, []);

  // ---- saving the reading position -----------------------------------------------------------------------------------------
  const saver = useRef<{ timer: number | null; dirty: boolean; inflight: Promise<void> | null }>({ timer: null, dirty: false, inflight: null });
  const currentLocator = useCallback((): PdfLocator | null => {
    const b = infoRef.current;
    if (!b || b.pageCount < 1) return null;
    const p = placeRef.current;
    const sc = scrollerRef.current;
    const quote = sc ? quoteAtTop(sc, sc.querySelector<HTMLElement>(`.pdf-page[data-page="${p.pageIndex + 1}"]`)) : '';
    return { v: 1, kind: 'pdf', sourceId: b.sourceId, sourceRevision: b.sourceRevision, pageIndex: p.pageIndex, pageCount: b.pageCount, offset: p.offset, quote };
  }, []);
  const flushSave = useCallback(async (): Promise<void> => {
    const s = saver.current;
    if (s.timer !== null) { window.clearTimeout(s.timer); s.timer = null; }
    if (s.inflight) await s.inflight.catch(() => undefined);
    const b = infoRef.current;
    if (!s.dirty || !b) return;
    s.dirty = false;
    const locator = currentLocator();
    const progress = pdfProgress(placeRef.current.pageIndex, b.pageCount, placeRef.current.offset);
    s.inflight = call('reader:saveState', { itemId, sourceId: b.sourceId, locator, mode: modeRef.current, progress })
      .then((st) => { setSaveError(null); setStatus(st.readingStatus); })
      .catch((e: unknown) => { s.dirty = true; setSaveError(msg(e)); })
      .finally(() => { s.inflight = null; });
    await s.inflight;
  }, [itemId, currentLocator]);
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

  // ---- loading ------------------------------------------------------------------------------------------------------------------
  useEffect(() => {
    let alive = true;
    let doc: OpenedPdf | null = null;
    setInfo(null); setOpened(null); setLoadError(null);
    void (async () => {
      try {
        const b = await call('pdf:open', { itemId });
        const [st, marks] = await Promise.all([call('reader:getState', { itemId }), call('bookmark:list', { itemId })]);
        const d = await openPdfDocument(itemId, b.sourceRevision);
        doc = d;
        if (!alive) { void d.destroy(); return; }
        if (d.doc.numPages !== b.pageCount) throw new Error('The document reported a different page count than the analysis. Reopen it.');
        let start: Place = { pageIndex: 0, offset: 0 };
        const jumped = jumpLocatorFor(itemId, 'pdf');
        const want = jumped ?? st?.locator ?? null; // a just-opened citation wins over the saved place
        if (want && want.kind === 'pdf') {
          const res = resolvePdfLocator(want, b);
          if (res.status === 'ok') start = { pageIndex: res.pageIndex, offset: res.offset };
          else { start = { pageIndex: res.pageIndex, offset: 0 }; setMessage({ kind: 'status', text: res.reason }); }
        }
        const m = st?.mode ?? 'scroll';
        modeRef.current = m;
        placeRef.current = start;
        infoRef.current = b;
        setBookmarks(marks);
        setMode(m);
        setPlace(start);
        setPageText(String(start.pageIndex + 1));
        setInfo(b);
        setOpened(d);
        // Task 14 fix: the place was only saved after the reader scrolled. A PDF opened and never scrolled had no stored place (so
        // the assistant's "Back to where you were reading" after a citation jump was missing), and a citation jump itself was not
        // stored. Save the starting place when there was none or when it came from a jump, like the EPUB and DOCX readers do.
        if (jumped || !st?.locator) scheduleSave();
      } catch (e) {
        if (alive) setLoadError(msg(e));
      }
    })();
    return () => {
      alive = false;
      void call('pdf:openCancel').catch(() => undefined);
      if (doc) void doc.destroy();
    };
  }, [itemId]);

  // ---- size of the reading area -----------------------------------------------------------------------------------------------
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () => setStage({ w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [info]);

  // Whenever the layout changes (zoom, mode, window size, page turn) put the remembered place back at the top.
  useLayoutEffect(() => {
    const sc = scrollerRef.current;
    if (!sc || !info) return;
    const p = placeRef.current;
    const top = modeRef.current === 'paged' && p.offset === 0 ? 0 : scrollTopFor(layout, p.pageIndex, p.offset);
    sc.scrollTop = top;
    sc.scrollLeft = Math.max(0, (sc.scrollWidth - sc.clientWidth) / 2);
    programmaticTop.current = sc.scrollTop;
    updateVisible();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, tick, info, stage.w, stage.h]);

  const setPlaceBoth = useCallback((p: Place) => {
    placeRef.current = p;
    setPlace((cur) => (cur.pageIndex === p.pageIndex && cur.offset === p.offset ? cur : p));
    if (!editingPage.current) setPageText(String(p.pageIndex + 1));
  }, []);

  const lastAnnounced = useRef(-1);
  useEffect(() => {
    if (!info || lastAnnounced.current === place.pageIndex) return;
    lastAnnounced.current = place.pageIndex;
    setLive(`Page ${place.pageIndex + 1} of ${info.pageCount}`);
  }, [place.pageIndex, info]);

  const onScroll = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const sc = scrollerRef.current;
      if (!sc) return;
      updateVisible();
      if (Math.abs(sc.scrollTop - programmaticTop.current) <= 2) return; // our own placement, not the reader moving
      programmaticTop.current = Number.NaN;
      setPlaceBoth(locateTop(layoutRef.current, sc.scrollTop));
      scheduleSave();
    });
  }, [scheduleSave, setPlaceBoth, updateVisible]);
  useEffect(() => () => { if (raf.current) cancelAnimationFrame(raf.current); }, []);

  // ---- navigation ---------------------------------------------------------------------------------------------------------------
  const goTo = useCallback((pageIndex: number, offset = 0, focus = false) => {
    const b = infoRef.current;
    if (!b) return;
    const p = { pageIndex: Math.min(Math.max(0, pageIndex), b.pageCount - 1), offset: Math.min(1, Math.max(0, offset)) };
    setPlaceBoth(p);
    setTick((t) => t + 1);
    setPageError(null);
    scheduleSave();
    if (focus) scrollerRef.current?.focus({ preventScroll: true });
  }, [scheduleSave, setPlaceBoth]);

  const turn = useCallback((dir: 1 | -1) => {
    const b = infoRef.current;
    if (!b) return;
    const cur = placeRef.current;
    // In Scroll mode a page that is only partly above the top counts as the current page, so "next" goes to the following one.
    const target = cur.pageIndex + dir;
    if (target < 0) { setLive('This is the first page.'); return; }
    if (target >= b.pageCount) { setLive('This is the last page.'); return; }
    goTo(target, 0);
  }, [goTo]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    const b = infoRef.current;
    if (!b) return;
    if (modeRef.current === 'paged') {
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) { e.preventDefault(); turn(1); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); turn(-1); }
      else if (e.key === 'Home') { e.preventDefault(); goTo(0); }
      else if (e.key === 'End') { e.preventDefault(); goTo(b.pageCount - 1); }
    } else if (e.key === 'Home') { e.preventDefault(); goTo(0); }
    else if (e.key === 'End') { e.preventDefault(); goTo(b.pageCount - 1, 0); }
  };

  const submitPage = (e: FormEvent) => {
    e.preventDefault();
    const b = infoRef.current;
    if (!b) return;
    const r = parsePageInput(pageText, b.pageCount);
    if (!r.ok) { setPageError(r.message); return; }
    editingPage.current = false;
    goTo(r.pageIndex, 0);
    setPageText(String(r.pageIndex + 1));
  };

  // ---- zoom and mode -------------------------------------------------------------------------------------------------------------
  const wantZoom = useRef(zoom);
  const zoomChain = useRef<Promise<unknown>>(Promise.resolve());
  const { setSetting } = app;
  const changeZoom = useCallback((z: PdfZoom) => {
    wantZoom.current = z;
    setZoom(z);
    zoomChain.current = zoomChain.current
      .then(() => setSetting('reader.pdfZoom', wantZoom.current))
      .catch((e: unknown) => setMessage({ kind: 'alert', text: `The zoom setting could not be saved: ${msg(e)}` }));
  }, [setSetting]);
  const percent = scalePercent(scale);
  const zoomBy = (dir: 1 | -1) => changeZoom({ mode: 'percent', percent: stepPercent(percent, dir) });
  const zoomValue = zoom.mode === 'percent' ? String(zoom.percent) : zoom.mode;
  const onZoomSelect = (v: string) => {
    if (v === 'fitWidth' || v === 'fitPage') changeZoom({ mode: v, percent: zoom.percent });
    else changeZoom({ mode: 'percent', percent: Number(v) });
  };
  const changeMode = useCallback((m: ReaderMode) => {
    if (m === modeRef.current) return;
    modeRef.current = m;
    setMode(m);
    scheduleSave(50);
  }, [scheduleSave]);

  // ---- NF-10: save a selection to brainstorm ------------------------------------------------------------------------------------
  /** The passage selected in a page's text layer as a place in the PDF (page and how far down it) plus its words. */
  const describeSelection = (): SelectionResult => {
    const b = infoRef.current;
    const sc = scrollerRef.current;
    if (!b || !sc || b.pageCount < 1) return { ok: false, reason: 'Open the document first.' };
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { ok: false, reason: 'Select some text in the document first.' };
    const range = sel.getRangeAt(0);
    if (!sc.contains(range.commonAncestorContainer)) return { ok: false, reason: 'Select some text in the document first.' };
    const parts = selectionParts(range, document, (n) => closestEl(n, '.textLayer'), sel.toString());
    const page = closestEl(range.startContainer, '.pdf-page');
    if (!parts || !page) return { ok: false, reason: 'This selection is not in the page text. Select words on a page that has a text layer.' };
    const problem = quoteProblem(parts.quote);
    if (problem) return { ok: false, reason: problem };
    const pageIndex = Number(page.dataset.page) - 1;
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= b.pageCount) return { ok: false, reason: 'The page of this selection could not be determined.' };
    const box = page.getBoundingClientRect();
    const offset = clamp01(box.height > 0 ? (parts.rect.top - box.top) / box.height : 0);
    const locator: PdfLocator = { v: 1, kind: 'pdf', sourceId: b.sourceId, sourceRevision: b.sourceRevision, pageIndex, pageCount: b.pageCount, offset, quote: parts.quote.slice(0, 60) };
    return {
      ok: true,
      selection: {
        bookTitle: b.title || entry.title, locationLabel: `Page ${pageIndex + 1} of ${b.pageCount}`,
        reading: { bookId: itemId, bookRevision: b.sourceRevision, locator, quote: parts.quote, prefix: parts.prefix, suffix: parts.suffix }
      }
    };
  };

  const captureRegion=useCallback(async(pageIndex:number,rect:RegionRect)=>{
    const book=infoRef.current, scroller=scrollerRef.current;
    if (!book || !scroller || pageIndex<0 || pageIndex>=book.pageCount) return;
    const ticket=++regionTicket.current;
    setRegionBusy(true);setMessage(null);
    try {
      goTo(pageIndex,rect.y,true);
      // A coordinate entry may name a page outside the drawn window. Bring it
      // into the existing lazy renderer instead of allocating another full page.
      let page:HTMLElement|null=null,canvas:HTMLCanvasElement|null=null;
      const deadline=Date.now()+8000;
      while (Date.now()<deadline) {
        if (ticket!==regionTicket.current || infoRef.current!==book) return;
        page=scroller.querySelector<HTMLElement>(`.pdf-page[data-page="${pageIndex+1}"][data-state="drawn"]`);
        canvas=page?.querySelector<HTMLCanvasElement>('canvas.pdf-canvas')??null;
        if (canvas && canvas.width>0 && canvas.height>0) break;
        await new Promise(resolve=>setTimeout(resolve,40));
      }
      if (!canvas || !page || canvas.width<1 || canvas.height<1) throw new Error('The page is not ready to capture. Wait for it to draw, then try again.');
      const geometry=cropGeometry(rect,canvas);
      const crop=document.createElement('canvas');
      let width=geometry.outputWidth,height=geometry.outputHeight,dataUrl='';
      try {
        for (let attempt=0;attempt<5;attempt++) {
          crop.width=width;crop.height=height;
          const context=crop.getContext('2d',{alpha:false});
          if (!context) throw new Error('This page region could not be captured.');
          context.fillStyle='#fff';context.fillRect(0,0,width,height);
          context.drawImage(canvas,geometry.x,geometry.y,geometry.width,geometry.height,0,0,width,height);
          dataUrl=crop.toDataURL('image/png');
          const bytes=Math.ceil((dataUrl.length-'data:image/png;base64,'.length)*3/4);
          if (bytes<=REGION_LIMITS.maxImageBytes) break;
          const ratio=Math.min(.8,Math.sqrt(REGION_LIMITS.maxImageBytes/bytes)*.95);
          width=Math.max(1,Math.floor(width*ratio));height=Math.max(1,Math.floor(height*ratio));
        }
        pngDataBytes(dataUrl); // Same local byte/pixel boundary used by OCR.
      } finally {crop.width=0;crop.height=0;}
      if (ticket!==regionTicket.current || infoRef.current!==book) return;
      const rotation=Number(page.dataset.rotation??0);
      if (![0,90,180,270].includes(rotation)) throw new Error('This page rotation could not be recorded.');
      const locator:PdfLocator={v:1,kind:'pdf',sourceId:book.sourceId,sourceRevision:book.sourceRevision,pageIndex,pageCount:book.pageCount,offset:rect.y,quote:''};
      setRegion({
        sourceTitle:book.title||entry.title,locationLabel:`Page ${pageIndex+1} of ${book.pageCount}`,width,height,
        resized:width!==geometry.width||height!==geometry.height,
        source:{kind:'pdf-region',bookId:itemId,bookRevision:book.sourceRevision,locator,rect,rotation:rotation as 0|90|180|270,imageDataUrl:dataUrl,extraction:{status:'pending',rawText:'',correctedText:'',engine:null,language:null}}
      });
    } catch(reason) {if(ticket===regionTicket.current)setMessage({kind:'alert',text:msg(reason)});}
    finally {if(ticket===regionTicket.current)setRegionBusy(false);}
  },[goTo,itemId,entry.title]);

  // ---- bookmarks -----------------------------------------------------------------------------------------------------------------
  const addBookmark = useCallback(async () => {
    const loc = currentLocator();
    const b = infoRef.current;
    if (!loc || !b) { setMessage({ kind: 'status', text: 'Open the document before adding a bookmark.' }); return; }
    try {
      const mark = await call('bookmark:add', { itemId, locator: loc, progress: pdfProgress(loc.pageIndex, b.pageCount, loc.offset) });
      setBookmarks((cur) => [...cur, mark].sort((x, y) => x.progress - y.progress || x.createdAt.localeCompare(y.createdAt)));
      setOpenPanel({ name: 'bookmarks' });
      setLive('Bookmark added.');
      setMessage(null);
    } catch (e) {
      setMessage({ kind: 'alert', text: `The bookmark could not be saved: ${msg(e)}` });
    }
  }, [itemId, currentLocator]);

  const bookmarkRows: BookmarkRow[] = useMemo(() => bookmarks.map((m) => {
    const loc = m.locator.kind === 'pdf' ? m.locator : null;
    const res = loc && info ? resolvePdfLocator(loc, info) : null;
    const pageNo = (res ? res.pageIndex : (loc?.pageIndex ?? 0)) + 1;
    return {
      id: m.id,
      text: m.label || (loc?.quote ? `“${loc.quote}”` : `Page ${loc ? loc.pageIndex + 1 : '?'}`),
      detail: `Page ${loc ? loc.pageIndex + 1 : '?'} · ${Math.round(m.progress * 100)}%`,
      warning: res && res.status === 'stale' ? `${res.reason} (Would open page ${pageNo}.)` : undefined
    };
  }), [bookmarks, info]);

  const openBookmark = useCallback((id: string) => {
    const m = bookmarks.find((x) => x.id === id);
    const b = infoRef.current;
    if (!m || !b || m.locator.kind !== 'pdf') return;
    const res = resolvePdfLocator(m.locator, b);
    if (res.status === 'stale') {
      setMessage({ kind: 'status', text: `${res.reason} Opened page ${res.pageIndex + 1}.` });
      goTo(res.pageIndex, 0, true);
      return;
    }
    setMessage(null);
    goTo(res.pageIndex, res.offset, true);
  }, [bookmarks, goTo]);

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

  // ---- find ------------------------------------------------------------------------------------------------------------------------
  // The search runs in a worker thread in the main process. A newer search replaces the one before it and leaving the
  // reader stops the running one; only the latest request may touch the screen.
  const findSeq = useRef(0);
  const hlToken = useRef(0);
  useEffect(() => () => { findSeq.current++; clearFindHighlights(); void call('pdf:findCancel').catch(() => undefined); }, []);
  const runFind = useCallback(async () => {
    const q = findQuery.trim();
    const mine = ++findSeq.current;
    setFindBusy(true); setFindError(null); setHighlight(null); clearFindHighlights();
    try {
      const r = await call('pdf:find', { itemId, query: q });
      if (mine === findSeq.current) setFindResult(r);
    } catch (e) {
      if (mine !== findSeq.current) return;
      if (e instanceof CommandError && e.safe.code === 'CANCELLED') { setFindBusy(false); setFindError('The search was cancelled.'); return; }
      setFindError(msg(e)); setFindResult(null);
    }
    if (mine === findSeq.current) setFindBusy(false);
  }, [findQuery, itemId]);
  const cancelFind = useCallback(() => { void call('pdf:findCancel').catch(() => undefined); }, []);
  const openHit = useCallback((i: number) => {
    const h = findResult?.hits[i];
    if (!h || !findResult) return;
    setHighlight({ query: findResult.query, nth: h.index, pageIndex: h.pageIndex, token: ++hlToken.current });
    goTo(h.pageIndex, 0, true);
  }, [findResult, goTo]);
  const reveal = useCallback((range: Range) => {
    const sc = scrollerRef.current;
    if (!sc) return;
    const r = range.getBoundingClientRect();
    const v = sc.getBoundingClientRect();
    if (r.height === 0) return;
    if (r.top < v.top + 8 || r.bottom > v.bottom - 8) {
      programmaticTop.current = Number.NaN;
      sc.scrollTop += r.top - v.top - Math.round(v.height / 3);
    }
  }, []);

  // ---- display -----------------------------------------------------------------------------------------------------------------------
  const contentsRows: ContentsRow[] = useMemo(() => {
    if (!info) return [];
    let currentId = '';
    for (const o of info.outline) if (o.pageIndex !== null && o.pageIndex <= place.pageIndex) currentId = o.id;
    return info.outline.map((o) => ({ id: o.id, title: o.title, level: o.level, current: o.id === currentId, unavailable: o.pageIndex === null ? 'no page in this document' : undefined }));
  }, [info, place.pageIndex]);
  const openContents = useCallback((id: string) => {
    const o = infoRef.current?.outline.find((x) => x.id === id);
    if (o && o.pageIndex !== null) goTo(o.pageIndex, 0, true);
  }, [goTo]);

  const notices = useMemo(() => {
    if (!info) return [];
    const n = pdfTextNotices(info.textMap);
    if (info.outlineTruncated) n.push('This document has a very large table of contents; only the first entries are shown.');
    return n;
  }, [info]);

  const overall = info ? pdfProgress(place.pageIndex, info.pageCount, place.offset) : 0;
  const progressText = !info ? 'Opening…' : `Page ${place.pageIndex + 1} of ${info.pageCount} · ${Math.round(overall * 100)}% of the document · ${percent}%`;

  if (loadError) {
    return (
      <div role="alert" className="empty" data-testid="reader-load-error">
        <h2>This document cannot be opened</h2>
        <p className="error">{loadError}</p>
        <button type="button" onClick={() => go('/library')}>Back to Library</button>
      </div>
    );
  }
  if (!info || !opened) return <p role="status" className="muted">Opening “{entry.title}”…</p>;

  const paged = mode === 'paged';
  const zoomOptions = [
    { v: 'fitWidth', t: 'Fit width' }, { v: 'fitPage', t: 'Fit page' },
    ...[...new Set([...PDF_ZOOM.steps, ...(zoom.mode === 'percent' ? [zoom.percent] : [])])].sort((a, b) => a - b).map((p) => ({ v: String(p), t: `${p}%` }))
  ];

  const toolbarExtra = (
    <>
      <button type="button" data-action="prev" aria-label="Previous page" disabled={place.pageIndex === 0} onClick={() => turn(-1)}>‹</button>
      <form className="pdf-page-form" onSubmit={submitPage} noValidate>
        <label htmlFor="pdf-page-input">Page</label>
        <input id="pdf-page-input" type="text" inputMode="numeric" autoComplete="off" value={pageText} data-testid="pdf-page-input"
          aria-invalid={pageError ? true : undefined} aria-describedby={pageError ? 'pdf-page-error' : undefined}
          onFocus={() => { editingPage.current = true; }}
          onBlur={() => { editingPage.current = false; }}
          onChange={(e) => { setPageText(e.target.value); setPageError(null); }} />
        <span data-testid="pdf-page-count">of {info.pageCount}</span>
        <button type="submit" data-action="page-go">Go</button>
      </form>
      <button type="button" data-action="next" aria-label="Next page" disabled={place.pageIndex >= info.pageCount - 1} onClick={() => turn(1)}>›</button>
      <span role="group" aria-label="Zoom" className="pdf-zoom">
        <button type="button" data-action="zoom-out" aria-label="Zoom out" disabled={percent <= PDF_ZOOM.min} onClick={() => zoomBy(-1)}>−</button>
        <label htmlFor="pdf-zoom" className="sr-only">Zoom</label>
        <select id="pdf-zoom" data-testid="pdf-zoom" value={zoomValue} onChange={(e) => onZoomSelect(e.target.value)}>
          {zoomOptions.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
        </select>
        <button type="button" data-action="zoom-in" aria-label="Zoom in" disabled={percent >= PDF_ZOOM.max} onClick={() => zoomBy(1)}>+</button>
        <span className="muted small" data-testid="pdf-zoom-readout" aria-live="off">{percent}%</span>
      </span>
      {pageError && <span id="pdf-page-error" role="alert" className="error small" data-testid="pdf-page-error-text">{pageError}</span>}
    </>
  );

  return (
    <ReaderShell
      itemId={itemId} title={info.title || entry.title} author={info.author} formatLabel="PDF" testId="pdf-reader" onBack={() => go('/library')}
      modes={['scroll', 'paged']} mode={mode} onMode={changeMode}
      prefs={app.settings['reader.prefs']} onPrefs={patch => { if (patch.theme) void pageTone.setTheme(patch.theme); }} textControls={false} prefsError={pageTone.error}
      scrollNote="Scroll shows the pages one after another. Pages keep their original layout; they do not reflow."
      readingStatus={status} onReadingStatus={(s) => void changeStatus(s)}
      onBookmark={() => void addBookmark()} captureSelection={describeSelection}
      progress={overall} progressText={progressText}
      notices={notices} message={message} onDismissMessage={() => setMessage(null)} saveError={saveError} live={live}
      openPanel={openPanel} focusMode={focusMode} onFocusMode={setFocusMode} toolbarExtra={toolbarExtra}
      regionCapture={<button type="button" className="pdf-region-toggle" data-action="pdf-region" aria-pressed={regionMode} onClick={()=>{
        regionTicket.current++;setRegionBusy(false);setRegionMode(current=>!current);
      }}>Select region</button>}
      panels={{
        contents: <ContentsPanel rows={contentsRows} hint={info.outline.length === 0 ? 'This PDF has no table of contents. Use the page box or the arrows.' : undefined} onOpen={openContents} />,
        bookmarks: <BookmarksPanel rows={bookmarkRows} removed={removedMark} onAdd={() => void addBookmark()} onOpen={openBookmark}
          onRename={(id, l) => void renameBookmark(id, l)} onRemove={(id) => void removeBookmark(id)} onUndo={(id) => void undoRemove(id)} />,
        find: <PdfFindPanel query={findQuery} onQuery={(q) => { setFindQuery(q); if (!q.trim()) { setFindResult(null); setHighlight(null); clearFindHighlights(); } }}
          busy={findBusy} error={findError} result={findResult} onSearch={() => void runFind()} onCancel={cancelFind} onOpen={openHit} />
      }}
    >
      {regionMode && <PdfRegionCoordinates pageIndex={place.pageIndex} pageCount={info.pageCount} busy={regionBusy} onPreview={(index,rect)=>void captureRegion(index,rect)} onClose={()=>{
        regionTicket.current++;setRegionBusy(false);setRegionMode(false);
      }}/>}
      <div className="pdf-scroller" ref={scrollerRef} tabIndex={0} role="region" aria-label="Document pages" data-testid="pdf-scroller" data-mode={mode} data-page={place.pageIndex + 1}
        data-scale={scale.toFixed(4)} onScroll={onScroll} onKeyDown={onKeyDown}>
        <div className="pdf-sheet" style={{ width: innerW, height: layout.height }} data-paged={paged ? 'true' : 'false'}>
          {layout.boxes.filter((b) => visible.includes(b.index)).map((b) => (
            <PdfPage key={b.index} doc={opened.doc} box={b} left={Math.round((innerW - b.width) / 2)} scale={scale} textState={info.textMap[b.index] ?? '?'}
              highlight={highlight?.pageIndex === b.index ? highlight : null} onReveal={reveal} regionMode={regionMode} onRegion={(index,rect)=>void captureRegion(index,rect)} />
          ))}
        </div>
      </div>
      {region && <PdfRegionPreview region={region} onClose={()=>setRegion(null)} onCapture={source=>{
        const selected=region;setRegion(null);setRegionMode(false);
        requestAnimationFrame(()=>openCapture({kind:'pdf-region',source,sourceTitle:selected.sourceTitle,locationLabel:selected.locationLabel},document.querySelector<HTMLButtonElement>('[data-action="pdf-region"]')));
      }}/>}
    </ReaderShell>
  );
}
