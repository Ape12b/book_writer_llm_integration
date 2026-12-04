import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { orderManuscript, type ActRecord, type DeletedAct, type LinkEndpointType, type LinkView, type OutlineItem, type Project, type SearchHit } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { LinksPanel, ProvenancePanel } from '../lore/LinksPanel';
import { openInTab } from '../lore/LoreView';
import { SceneNotePanel } from '../lore/SceneNotePanel';
import { DocEditor, loadForEditing, type EditorSelection, type LoadedDoc } from './DocEditor';
import { AssistantSidebar, type HostSelection } from '../assistant/AssistantSidebar';
import { registerBansheeContext, type BansheeContext } from '../assistant/bansheeStore';
import { ProposalPanel } from '../assistant/ProposalPanel';
import { ManuscriptExport } from './ManuscriptExport';
import { ReplaceDialog, ReplaceUndoStrip, type ReplaceTarget } from './ReplaceDialog';
import { saves } from './registry';
import { CitationLanding } from '../knowledge/CitationLanding';
import { buildModel, describeNow } from './outlineDrop';
import { useOutlineDnd, type OkPlan } from './useOutlineDnd';
import { HauntingContext } from '../pp/hauntingContext';

interface Prefs { selectedId: string | null; focus: boolean; outlineOpen: boolean; inspectorOpen: boolean; assistantOpen: boolean }
const DEFAULT_PREFS: Prefs = { selectedId: null, focus: false, outlineOpen: true, inspectorOpen: true, assistantOpen: false };

const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

const INSPECTOR_LINK_KINDS: LinkEndpointType[] = ['lore', 'note'];
export interface ManuscriptPanelControls { visible: boolean; toggle(): void }

export function ManuscriptView({ project, go, projectShelf, rightPanel, rightPanelOpen = true, onRightPanelOpenChange, editorBanner, captainMode = false }: {
  project: Project; go(path: string): void; projectShelf?: ReactNode; rightPanel?: ReactNode; rightPanelOpen?: boolean; onRightPanelOpenChange?(open: boolean): void; editorBanner?: ReactNode | ((controls: ManuscriptPanelControls) => ReactNode); captainMode?: boolean;
}) {
  const app = useApp();
  const haunting = useContext(HauntingContext);
  const refreshHaunting = haunting?.refresh;
  const wsKey = `manuscript:${project.id}`;
  const [outline, setOutline] = useState<OutlineItem[] | null>(null);
  const [deleted, setDeleted] = useState<OutlineItem[]>([]);
  // Acts (NF-08): optional groups of chapters. ctSel is the act whose tools are showing; it is local (not saved) and cleared when a document is picked.
  const [acts, setActs] = useState<ActRecord[]>([]);
  const [deletedActs, setDeletedActs] = useState<DeletedAct[]>([]);
  const [actSel, setActSel] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Polite live region for transient drag/keyboard-move announcements (pick up, arrow, cancel). Results go to `notice`.
  const [live, setLive] = useState('');
  const latest = useRef<{ outline: OutlineItem[]; acts: ActRecord[] }>({ outline: [], acts: [] });
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [loaded, setLoaded] = useState<LoadedDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [liveWords, setLiveWords] = useState<number | null>(null);
  const prefsRef = useRef<Prefs>(DEFAULT_PREFS);
  // Assistant (Task 13a): the text selected in the editor, and a counter that refreshes the suggestions list.
  const [selection, setSelection] = useState<EditorSelection | 'multi' | null>(null);
  const [proposalTick, setProposalTick] = useState(0);
  const assistantRef = useRef<HTMLDivElement | null>(null);
  // Replace-all (NF-09 task 12): the open dialog, and a counter that refreshes the undo line when it closes.
  const [replaceTarget, setReplaceTarget] = useState<ReplaceTarget | null>(null);
  const [replaceTick, setReplaceTick] = useState(0);

  const savePrefs = useCallback((next: Prefs) => {
    prefsRef.current = next;
    setPrefs(next);
    void call('workspace:set', { workspace: wsKey, state: { ...next } }).catch(() => undefined);
  }, [wsKey]);

  // A goal/session chosen from the visible captain strip reveals the existing panel, including when tools were open.
  useEffect(() => {
    if (!captainMode || !prefs || haunting?.pending?.projectId !== project.id) return;
    onRightPanelOpenChange?.(true);
    savePrefs({ ...prefsRef.current, focus: false, inspectorOpen: false, assistantOpen: false });
  }, [captainMode, haunting?.pending, project.id, prefs !== null, savePrefs, onRightPanelOpenChange]);

  const refresh = useCallback(async () => {
    const [o, d, a, da] = await Promise.all([
      call('document:outline', { projectId: project.id }), call('document:listDeleted', { projectId: project.id }),
      call('act:list', { projectId: project.id }), call('act:listDeleted', { projectId: project.id })
    ]);
    latest.current = { outline: o, acts: a };
    setOutline(o);
    setDeleted(d);
    setActs(a);
    setDeletedActs(da);
    setActSel((cur) => (cur && a.some((x) => x.id === cur) ? cur : null));
    return o;
  }, [project.id]);

  // Load outline and pane preferences for this project. Re-runs after recovery changed data (dataVersion).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await saves.settled();
        const [o, saved] = await Promise.all([refresh(), call('workspace:get', { workspace: wsKey })]);
        if (cancelled) return;
        const p: Prefs = { ...DEFAULT_PREFS, ...(captainMode ? { inspectorOpen: false } : {}), ...(saved as Partial<Prefs> | null) };
        if (!o.some((x) => x.id === p.selectedId)) p.selectedId = o[0]?.id ?? null;
        prefsRef.current = p;
        setPrefs(p);
        setError(null);
      } catch (e) {
        if (!cancelled) setError(message(e));
      }
    })();
    return () => { cancelled = true; };
  }, [project.id, wsKey, refresh, app.dataVersion, captainMode]);

  const selectedId = prefs?.selectedId ?? null;
  const selected = outline?.find((o) => o.id === selectedId) ?? null;

  // Open the selected document in the editor.
  useEffect(() => {
    if (!selectedId) { setLoaded(null); return; }
    let cancelled = false;
    setLoaded(null);
    setSelection(null);
    void loadForEditing(selectedId, project.id).then((d) => {
      if (!cancelled) { setLoaded(d); setLiveWords(null); setError(null); }
    }).catch((e) => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; };
  }, [selectedId, project.id, app.dataVersion]);

  // Escape leaves focus mode, but never while a dialog or text field of its own is handling Escape.
  useEffect(() => {
    if (!prefs?.focus) return;
    const onKey = (e: KeyboardEvent) => {
      // Capture phase: the editor handles keys itself, so listening late would miss Escape.
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      if (document.fullscreenElement) return; // the browser leaves fullscreen first
      if (document.querySelector('#editor-body[aria-expanded="true"]')) return; // Escape closes the open @ lore suggestions first
      savePrefs({ ...prefsRef.current, focus: false });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [prefs?.focus, savePrefs]);

  const select = useCallback((id: string) => { setActSel(null); savePrefs({ ...prefsRef.current, selectedId: id }); }, [savePrefs]);

  async function guarded(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await fn(); setError(null); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  const chapters = useMemo(() => (outline ?? []).filter((o) => o.kind === 'chapter'), [outline]);
  const scenesOf = (id: string) => (outline ?? []).filter((o) => o.parentId === id);
  // Siblings share a parent and, for chapters, an act (chapters in no act form their own group).
  const siblings = (o: OutlineItem) => (outline ?? []).filter((x) => x.parentId === o.parentId && x.actId === o.actId);
  // The one manuscript order (acts and chapters in no act interleaved). `topItems` is the top-level sequence move up/down works on.
  const entries = useMemo(() => orderManuscript(outline ?? [], acts), [outline, acts]);
  const topItems = useMemo(
    () => entries.flatMap((e) => (e.type === 'act' ? [{ id: e.act.id, act: true }] : e.doc.kind === 'chapter' && e.act === null ? [{ id: e.doc.id, act: false }] : [])), [entries]);
  const isTopChapter = (o: OutlineItem): boolean => o.kind === 'chapter' && !(o.actId !== null && acts.some((a) => a.id === o.actId));
  const topIndex = (id: string): number => topItems.findIndex((t) => t.id === id);
  const actOf = (o: OutlineItem | null): string | null => (o ? (o.kind === 'chapter' ? o.actId : (outline ?? []).find((x) => x.id === o.parentId)?.actId ?? null) : null);
  const actTitle = (id: string | null): string => (id ? acts.find((a) => a.id === id)?.title ?? 'an act' : 'no act');
  const sel = acts.find((a) => a.id === actSel) ?? null;

  const add = (kind: 'chapter' | 'scene') => guarded(async () => {
    const parentId = kind === 'chapter' ? null : selected ? (selected.kind === 'chapter' ? selected.id : selected.parentId) : chapters[0]?.id ?? null;
    if (kind === 'scene' && !parentId) throw new Error('Add a chapter first; scenes live inside chapters.');
    // A new chapter goes into the act whose tools are open, else into the act of the selected chapter or scene.
    const actId = kind === 'chapter' ? actSel ?? actOf(selected) : null;
    const count = kind === 'chapter' ? chapters.length : scenesOf(parentId!).length;
    const created = await call('document:create', {
      projectId: project.id, kind, parentId, ...(actId ? { actId } : {}), title: kind === 'chapter' ? `Chapter ${count + 1}` : `Scene ${count + 1}`
    });
    await refresh();
    select(created.id);
    setNotice(actId ? `Added “${created.title}” to act “${actTitle(actId)}”.` : null);
  });

  const move = (o: OutlineItem, parentId: string | null, index: number) => guarded(async () => {
    await call('document:move', { id: o.id, parentId, index });
    await refresh(); // moving a chapter in no act renumbers the acts around it
    setNotice(`Moved “${o.title}”.`);
  });

  /** Puts a chapter into an act (or, with null, out of its act) at the end of that group. The chapter keeps its id, its text and its scenes. */
  const moveToAct = (o: OutlineItem, actId: string | null, placement: 'after' | 'before' | 'end' = 'after') => guarded(async () => {
    if (actId !== null) {
      const index = (outline ?? []).filter((x) => x.kind === 'chapter' && x.id !== o.id && x.actId === actId).length;
      await call('document:move', { id: o.id, parentId: null, index, actId });
      await refresh();
      setNotice(`Moved “${o.title}” to act “${actTitle(actId)}”.`);
      return;
    }
    // Out of its act: the top-level slot is explicit for "before this act" and "at the end"; otherwise the server puts it right after the act.
    const others = topItems.filter((t) => t.id !== o.id);
    const index = placement === 'end' ? others.length : placement === 'before' ? Math.max(0, others.findIndex((t) => t.id === o.actId)) : undefined;
    await call('document:move', { id: o.id, parentId: null, actId: null, ...(index === undefined ? {} : { index }) });
    await refresh();
    setNotice(`Moved “${o.title}” out of act “${actTitle(o.actId)}”. It is now in no act, ${placement === 'before' ? 'just before that act' : placement === 'end' ? 'at the end of the book' : 'just after that act'}.`);
  });

  /** Moves a chapter in no act one step in the top-level sequence, past a neighbouring act or chapter in no act. */
  const moveTop = (o: OutlineItem, delta: -1 | 1) => guarded(async () => {
    const at = topIndex(o.id);
    const next = topItems[at + delta];
    await call('document:move', { id: o.id, parentId: null, index: at + delta });
    await refresh();
    setNotice(`Moved “${o.title}” ${delta < 0 ? 'before' : 'after'} ${next?.act ? `act “${actTitle(next.id)}”` : 'the neighbouring chapter'}.`);
  });

  /** Runs an act command. A revision conflict means another change got there first: reload so the next try uses the current act. */
  const actCommand = (fn: () => Promise<void>) => guarded(async () => {
    try { await fn(); } catch (e) { await refresh().catch(() => undefined); throw e; }
  });

  // ---- Drag and keyboard reorder (task 9). A drop is exactly one existing command (planned in outlineDrop.ts); a failure reloads the outline. ----
  const outlineModel = useMemo(() => buildModel(outline ?? [], acts), [outline, acts]);
  const commitDrop = (plan: OkPlan, id: string) => actCommand(async () => {
    // The open document may hold text that is not saved yet. The move never touches document content, but saving first keeps the order of events
    // simple (save, then move) and a failed save is reported by the editor itself; the text stays in the editor either way.
    await saves.flushAll().catch(() => undefined);
    if (plan.command === 'act:reorder') await call('act:reorder', plan.args);
    else await call('document:move', plan.args);
    await refresh();
    const m = buildModel(latest.current.outline, latest.current.acts);
    const unsaved = saves.unresolvedFor(project.id).length;
    setNotice(`Moved. ${describeNow(m, id)}.${unsaved ? ` ${unsaved === 1 ? 'A document has' : `${unsaved} documents have`} edits that are not saved yet; the move did not change them.` : ''}`);
  });
  const dnd = useOutlineDnd({
    model: outlineModel, enabled: prefs !== null && !busy && !prefs.focus && hits === null, commit: commitDrop, announce: setLive, notify: setNotice
  });

  const addAct = () => actCommand(async () => {
    const created = await call('act:create', { projectId: project.id, title: `Act ${acts.length + 1}` });
    await refresh();
    setActSel(created.id);
    setNotice(`Added act “${created.title}”. Use “Move to act…” on a chapter to put chapters in it.`);
  });

  const renameAct = (a: ActRecord, title: string) => actCommand(async () => {
    const r = await call('act:rename', { id: a.id, expectedRevision: a.revision, title });
    setActs((cur) => cur.map((x) => (x.id === r.id ? r : x)));
    setRenaming(null);
    setNotice(`Renamed the act to “${r.title}”.`);
  });

  const moveAct = (a: ActRecord, index: number) => actCommand(async () => {
    setActs(await call('act:reorder', { id: a.id, expectedRevision: a.revision, index }));
    await refresh();
    setNotice(`Moved act “${a.title}” to position ${index + 1} of ${topItems.length} (acts and chapters in no act share one order).`);
  });

  const removeAct = (a: ActRecord) => actCommand(async () => {
    const r = await call('act:delete', { id: a.id, expectedRevision: a.revision });
    setActSel(null);
    await refresh();
    const n = r.movedChapterIds.length;
    setNotice(`Deleted act “${a.title}”. ${n === 0 ? 'It held no chapters.' : `Its ${n} chapter${n === 1 ? ' was' : 's were'} kept and ${n === 1 ? 'is' : 'are'} now in no act.`} You can restore the act from Recently deleted.`);
  });

  const restoreAct = (a: DeletedAct) => actCommand(async () => {
    const r = await call('act:restore', { id: a.id, expectedRevision: a.revision });
    await refresh();
    setActSel(r.act.id);
    setNotice(`Restored act “${r.act.title}”${r.reassigned ? ` with ${r.reassigned} chapter${r.reassigned === 1 ? '' : 's'}` : ''}.${r.skipped ? ` ${r.skipped} chapter${r.skipped === 1 ? '' : 's'} could not be put back (deleted or moved to another act since).` : ''}`);
  });

  const remove = (o: OutlineItem) => guarded(async () => {
    const c = saves.get(o.id);
    if (c) {
      await c.flush();
      if (c.state !== 'saved') throw new Error('This document has an unsaved edit. Resolve the save problem before deleting it.');
    }
    await call('document:delete', { id: o.id });
    saves.drop(o.id);
    const fresh = await refresh();
    if (!fresh.some((x) => x.id === selectedId)) {
      const idx = (outline ?? []).findIndex((x) => x.id === o.id);
      savePrefs({ ...prefsRef.current, selectedId: (fresh[Math.min(idx, fresh.length - 1)] ?? fresh[0])?.id ?? null });
    }
  });

  const restore = (o: OutlineItem) => guarded(async () => {
    await call('document:restore', { id: o.id });
    await refresh();
    select(o.id);
  });

  const rename = (o: OutlineItem, title: string) => guarded(async () => {
    const r = await call('document:rename', { id: o.id, title });
    setOutline((cur) => cur?.map((x) => (x.id === r.id ? { ...x, title: r.title } : x)) ?? cur);
    setRenaming(null);
  });

  // Project text search runs on saved text, so pending edits are saved first.
  useEffect(() => {
    if (!query.trim()) { setHits(null); return; }
    const t = setTimeout(() => {
      void (async () => {
        try {
          await saves.flushAll();
          setHits(await call('document:search', { projectId: project.id, query }));
        } catch (e) { setError(message(e)); }
      })();
    }, 250);
    return () => clearTimeout(t);
  }, [query, project.id]);

  /** Saves the open document and reports its saved revision, or why that is not possible. The assistant only works on text that is saved. */
  const prepareAssistant = useCallback(async (documentId: string): Promise<{ ok: true; revision: number } | { ok: false; reason: string }> => {
    const c = saves.get(documentId);
    if (!c) { try { return { ok: true, revision: (await call('document:get', { id: documentId })).revision }; } catch (e) { return { ok: false, reason: message(e) }; } }
    await c.flush();
    if (c.state !== 'saved') return { ok: false, reason: `Your latest edits are not saved yet (${c.failure?.message ?? c.state}). Resolve the save problem first; nothing was sent.` };
    return { ok: true, revision: c.revision };
  }, []);

  const lastHauntingReceipt = useRef('');
  const spiritContext=useRef<BansheeContext|null>(null);
  spiritContext.current={place:{kind:'project',projectId:project.id},placeTitle:project.title,host:'writer',go,
    selection:selection&&selection!=='multi'?{kind:'manuscript',...selection}:null,onClearSelection:()=>setSelection(null),
    scene:selected?{documentId:selected.id,title:selected.title}:null,prepare:prepareAssistant,
    onProposals:()=>setProposalTick(value=>value+1),returnPath:`/writing/${project.id}/manuscript`,
    openLocal:()=>{onRightPanelOpenChange?.(false);savePrefs({...prefsRef.current,assistantOpen:true,inspectorOpen:false,focus:false});}};
  useEffect(()=>registerBansheeContext(()=>spiritContext.current!),[project.id]);
  const onSaved = useCallback((r: { id: string; wordCount: number; revision: number; updatedAt: string }) => {
    setOutline((cur) => cur?.map((x) => (x.id === r.id ? { ...x, wordCount: r.wordCount, revision: r.revision, updatedAt: r.updatedAt } : x)) ?? cur);
    const receipt = `${r.id}:${r.revision}`;
    if (receipt !== lastHauntingReceipt.current) {
      lastHauntingReceipt.current = receipt;
      void refreshHaunting?.().catch(() => undefined);
    }
  }, [refreshHaunting]);

  if (error && !outline) return <p role="alert" className="error">Could not open the manuscript: {error}</p>;
  if (!outline || !prefs) return <p role="status" className="muted">Opening manuscript…</p>;

  const focus = prefs.focus;
  const rightPanelVisible = !!rightPanel && rightPanelOpen && !focus && !prefs.inspectorOpen && !prefs.assistantOpen;
  const toggleRightPanel = () => {
    onRightPanelOpenChange?.(!rightPanelVisible);
    savePrefs({ ...prefsRef.current, focus: false, inspectorOpen: false, assistantOpen: false });
  };
  const totalWords = outline.reduce((n, o) => n + (o.id === selected?.id && liveWords !== null ? liveWords : o.wordCount), 0);
  const chapterNo = (o: OutlineItem) => chapters.findIndex((c) => c.id === o.id) + 1;
  const renderItem = (o: OutlineItem) => (
    <li key={o.id} className={o.kind === 'scene' ? 'scene' : 'chapter'} data-drop={dnd.dropAttr(o.id)} data-dragging={dnd.sourceMode(o.id)}>
      <button type="button" className="outline-item" aria-current={o.id === selectedId && !actSel ? 'true' : undefined} data-doc-id={o.id} {...dnd.rowProps(o.id)} onClick={() => select(o.id)}>
        <span>{o.kind === 'chapter' ? `${chapterNo(o)}. ` : ''}{o.title}</span>
        <span className="muted words">{(o.id === selected?.id && liveWords !== null ? liveWords : o.wordCount).toLocaleString()}</span>
      </button>
    </li>
  );

  return (
    <div className={`ms${captainMode ? ' captain-manuscript' : ''}${focus ? ' ms-focus' : ''}`} data-focus={focus ? 'true' : 'false'}>
      <div className="ms-bar">
        <button type="button" aria-expanded={prefs.outlineOpen && !focus} disabled={focus} onClick={() => savePrefs({ ...prefs, outlineOpen: !prefs.outlineOpen })}>Outline</button>
        <button type="button" data-action="inspector" aria-controls="manuscript-inspector" title="Document metadata, scene notes, links and project information" aria-expanded={prefs.inspectorOpen && !focus && !prefs.assistantOpen} disabled={focus} onClick={() => savePrefs({ ...prefs, inspectorOpen: !prefs.inspectorOpen, assistantOpen: false })}>Document details</button>
        <button type="button" id="focus-toggle" aria-pressed={focus} onClick={() => savePrefs({ ...prefs, focus: !focus })}>{focus ? 'Exit focus mode' : 'Focus mode'}</button>
        {rightPanel && onRightPanelOpenChange && <button type="button" aria-controls="captain-writing-drawer" aria-expanded={rightPanelVisible} disabled={focus}
          onClick={toggleRightPanel}>Goals &amp; sessions</button>}
        {!focus && <ManuscriptExport project={project} />}
        {focus && (
          <button type="button" onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void document.documentElement.requestFullscreen().catch(() => setError('Full screen is not available here.'));
          }}>Full screen</button>
        )}
        <span className="muted ms-total" data-testid="total-words">{totalWords.toLocaleString()} words in this project</span>
      </div>
      {error && <p role="alert" className="error ms-error">{error}</p>}
      <div className="ms-body">
        {prefs.outlineOpen && !focus && (
          <nav className="outline" aria-label="Manuscript outline" data-dragging={dnd.drag?.mode === 'pointer' ? 'true' : undefined}>
            {projectShelf}
            {captainMode && <h2 className="captain-outline-heading">Outline</h2>}
            <div className="field-row">
              <label htmlFor="ms-search" className="sr-only">Search project text</label>
              <input id="ms-search" type="search" placeholder="Search project text" value={query} onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); } }} />
            </div>
            {hits ? (
              <div role="region" aria-label="Search results">
                {hits.length === 0 ? <p className="muted">No matches.</p> : (
                  <ul className="outline-list">
                    {hits.map((h) => (
                      <li key={h.documentId}>
                        <button type="button" onClick={() => { select(h.documentId); setQuery(''); }}>
                          <strong>{h.title}</strong>{h.snippet && <span className="muted snippet"> {h.snippet}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <>
                <div className="outline-actions">
                  <button type="button" disabled={busy} onClick={() => void add('chapter')}>Add chapter</button>
                  <button type="button" disabled={busy || chapters.length === 0} onClick={() => void add('scene')}>Add scene</button>
                  <button type="button" data-action="add-act" disabled={busy} onClick={() => void addAct()}>Add act</button>
                </div>
                <p id="outline-dnd-help" className="sr-only">Drag with the mouse to reorder. With the keyboard, press Space to pick this item up, Up and Down to choose a place, Space or Enter to drop and Escape to cancel.</p>
                <div className="sr-only" role="status" aria-live="polite" data-testid="outline-live">{live}</div>
                {dnd.drag?.mode === 'keyboard' && <p className="drag-hint" data-testid="drag-hint">Moving: {dnd.drag.label}. Up/Down choose a place, Space or Enter drops, Escape cancels.</p>}
                {outline.length === 0 && acts.length === 0 ? <p className="muted">This project has no chapters yet. Add one to start writing.</p> : (
                  <ul className="outline-list">
                    {/* One order for everything: acts and chapters in no act interleaved, as the exports and the Library preview use. */}
                    {entries.flatMap((e) => {
                      if (e.type === 'doc') return e.act === null ? [renderItem(e.doc)] : [];
                      const a = e.act;
                      const inAct = entries.flatMap((x) => (x.type === 'doc' && x.act?.id === a.id ? [x.doc] : []));
                      return [(
                        <li key={a.id} className="act-group" data-act-id={a.id} data-drop={dnd.dropAttr(a.id)} data-dragging={dnd.sourceMode(a.id)}>
                          <button type="button" className="outline-item act-heading" aria-current={a.id === actSel ? 'true' : undefined} data-act-heading={a.id} {...dnd.rowProps(a.id)}
                            aria-label={`Act ${acts.findIndex((x) => x.id === a.id) + 1} of ${acts.length}: ${a.title}, ${inAct.filter((o) => o.kind === 'chapter').length} chapters`} onClick={() => { setActSel(a.id); setRenaming(null); }}>
                            <span>{a.title}</span>
                            <span className="muted words">{inAct.reduce((n, o) => n + (o.id === selected?.id && liveWords !== null ? liveWords : o.wordCount), 0).toLocaleString()}</span>
                          </button>
                          {inAct.length === 0 ? <p className="muted act-note">No chapters in this act yet.</p> : <ul className="act-chapters">{inAct.map(renderItem)}</ul>}
                          <div className="act-tail" data-drop-tail={a.id} aria-hidden="true" />
                        </li>
                      )];
                    })}                  </ul>
                )}
                {sel && (
                  <div className="outline-tools" role="group" aria-label={`Actions for act ${sel.title}`} data-testid="act-tools">
                    {renaming === sel.id ? (
                      <RenameForm initial={sel.title} label="New act title" onSubmit={(t) => void renameAct(sel, t)} onCancel={() => setRenaming(null)} />
                    ) : (
                      <button type="button" data-action="rename-act" onClick={() => setRenaming(sel.id)}>Rename act</button>
                    )}
                    <button type="button" data-action="pick-up" disabled={busy} onClick={() => dnd.pickUp(sel.id)}>Pick up to move</button>
                    <button type="button" disabled={busy || topIndex(sel.id) === 0} onClick={() => void moveAct(sel, topIndex(sel.id) - 1)}>Move act up</button>
                    <button type="button" disabled={busy || topIndex(sel.id) === topItems.length - 1} onClick={() => void moveAct(sel, topIndex(sel.id) + 1)}>Move act down</button>
                    <button type="button" data-action="delete-act" disabled={busy} onClick={() => void removeAct(sel)}>Delete act</button>
                    <p className="muted act-note">Deleting an act keeps its chapters; they take its place in the book, outside any act.</p>
                  </div>
                )}
                {!sel && selected && (
                  <div className="outline-tools" role="group" aria-label={`Actions for ${selected.title}`}>
                    {renaming === selected.id ? (
                      <RenameForm initial={selected.title} onSubmit={(t) => void rename(selected, t)} onCancel={() => setRenaming(null)} />
                    ) : (
                      <button type="button" onClick={() => setRenaming(selected.id)}>Rename</button>
                    )}
                    <button type="button" data-action="pick-up" disabled={busy} onClick={() => dnd.pickUp(selected.id)}>Pick up to move</button>
                    {isTopChapter(selected) ? (
                      <>
                        <button type="button" data-action="move-top-up" disabled={busy || topIndex(selected.id) === 0} onClick={() => void moveTop(selected, -1)}>Move up</button>
                        <button type="button" data-action="move-top-down" disabled={busy || topIndex(selected.id) === topItems.length - 1} onClick={() => void moveTop(selected, 1)}>Move down</button>
                      </>
                    ) : (
                      <>
                        <button type="button" disabled={busy || siblings(selected).indexOf(selected) === 0}
                          onClick={() => void move(selected, selected.parentId, siblings(selected).indexOf(selected) - 1)}>Move up</button>
                        <button type="button" disabled={busy || siblings(selected).indexOf(selected) === siblings(selected).length - 1}
                          onClick={() => void move(selected, selected.parentId, siblings(selected).indexOf(selected) + 1)}>Move down</button>
                      </>
                    )}
                    {selected.kind === 'scene' && chapters.length > 1 && (
                      <>
                        <label htmlFor="move-to" className="sr-only">Move scene to chapter</label>
                        <select id="move-to" value="" disabled={busy} onChange={(e) => { if (e.target.value) void move(selected, e.target.value, scenesOf(e.target.value).length); }}>
                          <option value="">Move to chapter…</option>
                          {chapters.filter((c) => c.id !== selected.parentId).map((c) => <option key={c.id} value={c.id}>{chapterNo(c)}. {c.title}</option>)}
                        </select>
                      </>
                    )}
                    {selected.kind === 'chapter' && acts.length > 0 && (
                      <>
                        <label htmlFor="move-to-act" className="sr-only">Move chapter to act</label>
                        <select id="move-to-act" data-action="move-to-act" value="" disabled={busy} onChange={(e) => {
                          const v = e.target.value;
                          if (v === '-') void moveToAct(selected, null, 'after');
                          else if (v === '-before') void moveToAct(selected, null, 'before');
                          else if (v === '-end') void moveToAct(selected, null, 'end');
                          else if (v) void moveToAct(selected, v);
                        }}>
                          <option value="">Move to act…</option>
                          {selected.actId !== null && <option value="-">No act (just after this act)</option>}
                          {selected.actId !== null && <option value="-before">No act (just before this act)</option>}
                          {selected.actId !== null && <option value="-end">No act (end of the book)</option>}
                          {acts.filter((a) => a.id !== selected.actId).map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                        </select>
                      </>
                    )}
                    <button type="button" disabled={busy} onClick={() => void remove(selected)}>Delete</button>
                  </div>
                )}
                {notice && <p role="status" className="muted act-note" data-testid="outline-notice">{notice}</p>}
                {(deleted.length > 0 || deletedActs.length > 0) && (
                  <details className="deleted">
                    <summary>Recently deleted ({deleted.length + deletedActs.length})</summary>
                    <ul className="outline-list">
                      {deletedActs.map((a) => (
                        <li key={a.id} data-deleted-act={a.id}>
                          <span>{a.title} <span className="muted">(act{a.restorableChapters ? `, ${a.restorableChapters} chapter${a.restorableChapters === 1 ? '' : 's'} to put back` : ''})</span></span>
                          <button type="button" data-action="restore-act" disabled={busy} onClick={() => void restoreAct(a)}>Restore</button>
                        </li>
                      ))}
                      {deleted.map((d) => (
                        <li key={d.id}>
                          <span>{d.title} <span className="muted">({d.kind})</span></span>
                          <button type="button" disabled={busy} onClick={() => void restore(d)}>Restore</button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            )}
          </nav>
        )}
        <section className="editor-column" aria-label="Editor">
          {typeof editorBanner === 'function' ? editorBanner({ visible: rightPanelVisible, toggle: toggleRightPanel }) : editorBanner}
          <ReplaceUndoStrip projectId={project.id} refreshKey={replaceTick} />
          {selected && loaded && loaded.id === selected.id ? (
            <>
              <h2 className="doc-title" data-testid="doc-title">{selected.title}</h2>
              <CitationLanding key={`citation-${loaded.id}`} recordId={loaded.id} kind="manuscript" />
              <DocEditor key={loaded.id} doc={loaded} title={selected.title} onWords={setLiveWords} onSaved={onSaved} onSelection={setSelection}
                onReplace={(loreId, loreTitle, mode) => setReplaceTarget({ projectId: project.id, loreId, loreTitle, mode })}
                onOpenLore={(loreId) => { void openInTab(project.id, 'lore', loreId, go).catch((e) => setError(message(e))); }} />
            </>
          ) : selected ? (
            <p role="status" className="muted">Opening “{selected.title}”…</p>
          ) : (
            <div className="empty">
              <h2>Nothing to edit yet</h2>
              <p>Add a chapter to begin.</p>
              <button type="button" disabled={busy} onClick={() => void add('chapter')}>Add chapter</button>
            </div>
          )}
        </section>
        {rightPanel && <aside id="captain-writing-drawer" className="captain-panel-slot" aria-label="Goals and sessions" hidden={!rightPanelVisible}>{rightPanel}</aside>}
        {prefs.assistantOpen && !focus && (
          <div className="assistant-col" id="writing-assistant" ref={assistantRef}>
            {selected && (
              <ProposalPanel projectId={project.id} documentId={selected.id} documentTitle={selected.title} refreshKey={proposalTick} sessionKey={`writer:${project.id}`}
                prepare={prepareAssistant} onApplied={() => app.bumpData()} />
            )}
            <AssistantSidebar place={{ kind: 'project', projectId: project.id }} placeTitle={project.title} host="writer" go={go}
              onClose={() => {
                savePrefs({ ...prefs, assistantOpen: false });
                requestAnimationFrame(() => {
                  const target = document.querySelector<HTMLButtonElement>('.banshee-launcher') ?? document.getElementById('focus-toggle');
                  target?.focus({ preventScroll: true });
                });
              }}
              selection={selection && selection !== 'multi' ? ({ kind: 'manuscript', ...selection } as HostSelection) : null} onClearSelection={() => setSelection(null)}
              scene={selected ? { documentId: selected.id, title: selected.title } : null} prepare={prepareAssistant}
              onProposals={() => { setProposalTick((n) => n + 1); assistantRef.current?.scrollTo({ top: 0 }); }}
              returnPath={`/writing/${project.id}/manuscript`} />
            {selection === 'multi' && <p className="muted small" role="status">The selection spans several paragraphs. Select inside one paragraph to ask about it or to get a rewrite suggestion.</p>}
          </div>
        )}
        {prefs.inspectorOpen && !prefs.assistantOpen && !focus && (
          <Inspector project={project} go={go} selected={selected} words={selected && liveWords !== null ? liveWords : selected?.wordCount ?? 0} />
        )}
      </div>
      {replaceTarget && <ReplaceDialog target={replaceTarget} onClose={() => { setReplaceTarget(null); setReplaceTick((n) => n + 1); }} />}
      {dnd.drag?.mode === 'pointer' && (
        <div className="drag-ghost" aria-hidden="true" data-testid="drag-ghost" data-valid={dnd.drag.reason ? 'false' : 'true'} style={{ left: dnd.drag.x + 14, top: dnd.drag.y + 14 }}>
          <strong>{outlineModel.nodes.get(dnd.drag.id)?.title}</strong>
          <span>{dnd.drag.reason ? 'Not allowed: ' : ''}{dnd.drag.label}</span>
        </div>
      )}
    </div>
  );
}

function RenameForm({ initial, label = 'New title', onSubmit, onCancel }: { initial: string; label?: string; onSubmit(t: string): void; onCancel(): void }) {
  const [t, setT] = useState(initial);
  return (
    <form className="rename" onSubmit={(e) => { e.preventDefault(); if (t.trim()) onSubmit(t.trim()); }}>
      <label htmlFor="rename-title" className="sr-only">{label}</label>
      <input id="rename-title" autoFocus value={t} maxLength={300} onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } }} />
      <button type="submit">Save title</button>
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function Inspector({ project, go, selected, words }: { project: Project; go(path: string): void; selected: OutlineItem | null; words: number }) {
  const app = useApp();
  const [title, setTitle] = useState(project.title);
  const [author, setAuthor] = useState(project.author);
  const [synopsis, setSynopsis] = useState(project.synopsis);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  useEffect(() => { setTitle(project.title); setAuthor(project.author); setSynopsis(project.synopsis); setConfirmArchive(false); }, [project.id, project.revision, project.title, project.author, project.synopsis]);

  async function save(patch: Parameters<typeof app.updateProject>[2]) {
    try { await app.updateProject(project.id, project.revision, patch); setMsg(patch.status === 'archived' ? null : 'Project saved.'); }
    catch (e) { setMsg(message(e)); }
  }

  return (
    <aside id="manuscript-inspector" className="inspector" aria-label="Document and project details">
      <h2>Document details</h2>
      <p className="muted inspector-intro">Review this scene’s metadata and notes, or update the project information below.</p>
      {selected ? (
        <dl>
          <dt>Title</dt><dd>{selected.title}</dd>
          <dt>Type</dt><dd>{selected.kind === 'chapter' ? 'Chapter' : 'Scene'}</dd>
          <dt>Words</dt><dd data-testid="inspector-words">{words.toLocaleString()}</dd>
          <dt>Saved revision</dt><dd>{selected.revision}</dd>
          <dt>Last saved</dt><dd>{new Date(selected.updatedAt).toLocaleString()}</dd>
        </dl>
      ) : <p className="muted">No document selected.</p>}
      {selected && (
        <>
          <SceneNotePanel key={'note-' + selected.id} documentId={selected.id} projectId={project.id} title={selected.title} />
          <ProvenancePanel key={'prov-' + selected.id} kind="scene" id={selected.id}
            onOpenNote={(noteId) => void openInTab(project.id, 'brainstorm', noteId, go).catch((e) => setMsg(message(e)))} />
          <LinksPanel key={'links-' + selected.id} compact projectId={project.id} type="document" id={selected.id} allow={INSPECTOR_LINK_KINDS}
            onOpen={(l: LinkView) => void openInTab(project.id, l.otherType === 'note' ? 'brainstorm' : 'lore', l.otherId, go).catch((e) => setMsg(message(e)))} />
        </>
      )}
      <h2>Project</h2>
      <form onSubmit={(e) => { e.preventDefault(); void save({ title, author, synopsis }); }}>
        <label htmlFor="proj-title">Title</label>
        <input id="proj-title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        <label htmlFor="proj-author">Author</label>
        <input id="proj-author" value={author} maxLength={300} onChange={(e) => setAuthor(e.target.value)} />
        <label htmlFor="proj-synopsis">Synopsis</label>
        <textarea id="proj-synopsis" rows={4} value={synopsis} maxLength={20000} onChange={(e) => setSynopsis(e.target.value)} />
        <div className="dialog-actions">
          <button type="submit" disabled={!title.trim()}>Save project details</button>
        </div>
      </form>
      <div className="dialog-actions">
        {confirmArchive ? (
          <>
            <button type="button" onClick={() => void save({ status: 'archived' })}>Confirm archive</button>
            <button type="button" className="secondary" onClick={() => setConfirmArchive(false)}>Cancel</button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmArchive(true)}>Archive project</button>
        )}
      </div>
      <p className="muted">Archiving hides the project from the picker. Nothing is deleted.</p>
      {msg && <p role="status">{msg}</p>}
    </aside>
  );
}
