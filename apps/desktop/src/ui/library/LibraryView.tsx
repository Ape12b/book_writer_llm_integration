import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LIBRARY_SORTS, type Collection, type ImportJob, type LibraryEntry, type LibrarySort, type RemovedEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { CoverDecay } from '../pp/CoverDecay';
import { useHauntingContext } from '../pp/hauntingContext';
import { useApp } from '../app/AppState';
import { saves } from '../manuscript/registry';
import { GhostLibrarian } from './GhostLibrarian';
import { openBanshee, registerBansheeLauncher } from '../assistant/bansheeStore';
import { ImportPanel } from './ImportPanel';
import { LibraryDetails, STATUS_LABELS, formatLabel } from './LibraryDetails';
import { CollectionDialog, PurgeDialog, RemoveDialog, type CollectionDialogMode } from './LibraryDialogs';
import { LibraryCover } from './LibraryCover';
import { Button, Drawer, Panel } from '../components/Primitives';
import './hold-library.css';
import './hold-controls.css';
import './hold-books-polish.css';
import './hold-workspace-polish.css';

type Section = 'all' | 'imported' | 'authored' | 'removed' | { collection: string };
type ViewMode = 'grid' | 'list';
type ReadingFilter = 'all' | 'reading' | 'finished';

const SORT_LABELS: Record<LibrarySort, string> = { updated: 'Recently changed', title: 'Title', lastOpened: 'Last opened' };
const WORKSPACE = 'library';
const sectionKey = (s: Section): string => (typeof s === 'string' ? s : `c:${s.collection}`);
const REMOVED_LABEL = { catalog: 'Removed from the Library (original kept)', original: 'Removed with its stored original (in trash)', project: 'Written work and its project' } as const;

export function LibraryView({ go }: { go(path: string): void }) {
  const app = useApp();
  const haunting = useHauntingContext();
  // The Library renders its project covers: evaluate decay now (the command layer's clock; no timer).
  useEffect(() => { void haunting.refresh(); }, [haunting.refresh]);
  const [all, setAll] = useState<LibraryEntry[] | null>(null);
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [removed, setRemoved] = useState<RemovedEntry[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [section, setSection] = useState<Section>('all');
  const [sort, setSort] = useState<LibrarySort>('updated');
  const [view, setView] = useState<ViewMode>('grid');
  const [shelvesOpen, setShelvesOpen] = useState(false);
  const [shelvesPosition, setShelvesPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const [readingFilter, setReadingFilter] = useState<ReadingFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [quartermasterOpen, setQuartermasterOpen] = useState(false);
  useEffect(()=>registerBansheeLauncher(()=>setQuartermasterOpen(true)),[]);
  const [librarianReveal, setLibrarianReveal] = useState<{ itemId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LibraryEntry | null>(null);
  const [removeFromDetails,setRemoveFromDetails]=useState(false);
  const [lastRemoved,setLastRemoved]=useState<RemovedEntry|null>(null);
  const [undoBusy,setUndoBusy]=useState(false);
  const [purging, setPurging] = useState<RemovedEntry | null>(null);
  const [collectionDialog, setCollectionDialog] = useState<CollectionDialogMode | null>(null);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [version, setVersion] = useState(0);
  /** The section the displayed data was loaded for; guards against acting on a collection that has not been loaded yet. */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const seenRunning = useRef(new Set<string>());
  const projectIdsRef = useRef(new Set<string>());
  projectIdsRef.current = new Set(app.projects.map((p) => p.id));
  const syncedMissing = useRef('');
  const selectedInitialEntry = useRef(false);
  const pointedCardRef = useRef<HTMLLIElement | null>(null);
  const pendingReveal = useRef<string | null>(null);
  const shelvesButtonRef = useRef<HTMLButtonElement | null>(null);
  const shelvesMenuRef = useRef<HTMLElement | null>(null);
  const quartermasterButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeQuartermaster = useCallback(() => {
    setQuartermasterOpen(false);
    requestAnimationFrame(() => quartermasterButtonRef.current?.focus({ preventScroll: true }));
  }, []);
  useEffect(() => {
    if (!quartermasterOpen) return;
    const frame = requestAnimationFrame(() => document.getElementById('pp-librarian-input')?.focus({ preventScroll: window.innerWidth >= 1100 }));
    return () => cancelAnimationFrame(frame);
  }, [quartermasterOpen]);

  useLayoutEffect(() => {
    if (!shelvesOpen) return;
    const place = () => {
      const button = shelvesButtonRef.current, menu = shelvesMenuRef.current;
      if (!button || !menu) return;
      const anchor = button.getBoundingClientRect();
      const content = button.closest('.content')?.getBoundingClientRect();
      if (anchor.bottom <= (content?.top ?? 0) || anchor.top >= window.innerHeight || anchor.right <= 0 || anchor.left >= window.innerWidth) {
        setShelvesOpen(false); return;
      }
      const gap = 8, edge = 8;
      const width = menu.getBoundingClientRect().width;
      const below = Math.max(0, window.innerHeight - anchor.bottom - gap - edge);
      const above = Math.max(0, anchor.top - gap - edge);
      const opensAbove = below < Math.min(menu.scrollHeight, 180) && above > below;
      const maxHeight = opensAbove ? above : below;
      const height = Math.min(menu.scrollHeight, maxHeight);
      const left = Math.max(edge, Math.min(anchor.right - width, window.innerWidth - width - edge));
      const top = opensAbove ? anchor.top - gap - height : anchor.bottom + gap;
      setShelvesPosition((old) => old?.left === left && old.top === top && old.maxHeight === maxHeight ? old : { left, top, maxHeight });
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !shelvesButtonRef.current?.contains(target) && !shelvesMenuRef.current?.contains(target)) setShelvesOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); setShelvesOpen(false); shelvesButtonRef.current?.focus();
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [shelvesOpen, collections.length, view]);

  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const revealBook = useCallback((entry: LibraryEntry | null) => {
    pendingReveal.current = entry?.id ?? null;
    setLibrarianReveal(entry ? { itemId: entry.id } : null);
    if (!entry) return;
    // The librarian searches every active shelf, so reveal her result even if the catalogue was filtered.
    selectedInitialEntry.current = true;
    setSection('all'); setReadingFilter('all'); setShelvesOpen(false);
    setSelectedId(entry.id);
  }, []);

  // Restore the last view settings (persisted with the workspace state).
  useEffect(() => {
    void call('workspace:get', { workspace: WORKSPACE }).then((s) => {
      if (s) {
        if (typeof s.sort === 'string' && (LIBRARY_SORTS as readonly string[]).includes(s.sort)) setSort(s.sort as LibrarySort);
        if (s.view === 'grid' || s.view === 'list') setView(s.view);
        if (typeof s.section === 'string') setSection(s.section.startsWith('c:') ? { collection: s.section.slice(2) } : (s.section as Section));
      }
    }).catch(() => undefined).finally(() => setPrefsLoaded(true));
  }, []);
  useEffect(() => {
    if (!prefsLoaded) return;
    void call('workspace:set', { workspace: WORKSPACE, state: { sort, view, section: sectionKey(section) } }).catch(() => undefined);
  }, [prefsLoaded, sort, view, section]);

  const refreshJobs = useCallback(async () => {
    try { setJobs(await call('import:jobs')); } catch { /* shown on the next successful refresh */ }
  }, []);

  // Load data. Collections and the unfiltered list feed the rail counts; the filtered list is what is shown.
  useEffect(() => {
    if (!prefsLoaded) return;
    let cancelled = false;
    void (async () => {
      try {
        await saves.settled(); // word counts reflect saves that were already in flight
        const collectionId = typeof section === 'object' ? section.collection : undefined;
        const kind = section === 'imported' || section === 'authored' ? section : undefined;
        const [everything, shown, cols, gone, j] = await Promise.all([
          call('library:list', { sort }),
          call('library:list', { sort, collectionId, kind }),
          call('collection:list'),
          call('library:removed'),
          call('import:jobs')
        ]);
        if (cancelled) return;
        // The Library is the source of truth for written works: if the app's project list lacks one, re-read it (once per set of missing ids).
        const missing = everything.filter((e) => e.projectId && e.projectStatus !== 'archived' && !projectIdsRef.current.has(e.projectId)).map((e) => e.projectId).join(',');
        if (missing && missing !== syncedMissing.current) { syncedMissing.current = missing; void app.reloadProjects().catch(() => undefined); }
        setAll(everything); setEntries(shown); setCollections(cols); setRemoved(gone); setJobs(j); setLoadedKey(sectionKey(section));
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load the Library');
      }
    })();
    return () => { cancelled = true; };
  }, [prefsLoaded, app.dataVersion, app.projects, section, sort, version]);

  // Poll while an import runs; reload the Library when one finishes.
  const anyRunning = jobs.some((j) => j.state === 'running');
  useEffect(() => {
    for (const j of jobs) {
      if (j.state === 'running') seenRunning.current.add(j.id);
      else if (seenRunning.current.delete(j.id)) bump();
    }
  }, [jobs, bump]);
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => void refreshJobs(), 250);
    return () => clearInterval(t);
  }, [anyRunning, refreshJobs]);

  const startImport = async () => {
    try {
      const started = await call('import:choose');
      if (started.length > 0) setJobs(await call('import:jobs'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the import');
    }
  };

  const askRemove=(entry:LibraryEntry,fromDetails=false)=>{
    setRemoveFromDetails(fromDetails);setDetailsOpen(false);setRemoving(entry);
  };
  const undoRemove=async()=>{
    if(!lastRemoved||undoBusy)return;
    setUndoBusy(true);
    try{
      const restored=await call('library:restore',{itemId:lastRemoved.id});
      setLastRemoved(null);setNotice(`“${restored.title}” was restored.`);setError(null);bump();
      await app.reloadProjects();void haunting.refresh();
    }catch(reason){setError(reason instanceof Error?reason.message:'The book could not be restored.');}
    finally{setUndoBusy(false);}
  };

  const visibleEntries = (entries ?? []).filter((e) => readingFilter === 'all' || e.readingStatus === readingFilter);
  const selected = visibleEntries.find((e) => e.id === selectedId) ?? null;
  const total = all?.length ?? 0;
  const importedCount = (all ?? []).filter((e) => e.kind === 'imported').length;
  const authoredCount = total - importedCount;
  const isRemoved = section === 'removed';
  const currentCollection = typeof section === 'object' ? collections.find((c) => c.id === section.collection) ?? null : null;

  useEffect(() => {
    if (!librarianReveal || pendingReveal.current !== librarianReveal.itemId || !pointedCardRef.current || loadedKey !== 'all') return;
    pointedCardRef.current.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    pendingReveal.current = null;
  }, [librarianReveal, entries, section, readingFilter, loadedKey]);

  // Show genuine book details on the first populated shelf without changing later selections.
  useEffect(() => {
    if (selectedInitialEntry.current || isRemoved || !entries?.length) return;
    selectedInitialEntry.current = true;
    setSelectedId(entries[0]!.id);
  }, [entries, isRemoved]);

  // A collection that no longer exists falls back to All items.
  useEffect(() => {
    if (typeof section === 'object' && loadedKey === sectionKey(section) && !collections.some((c) => c.id === section.collection)) setSection('all');
  }, [collections, section, loadedKey]);

  const railButton = (key: Section, label: string, count?: number) => (
    <button type="button" key={sectionKey(key)} className="rail-item" aria-current={sectionKey(key) === sectionKey(section) ? 'true' : undefined}
      data-section={sectionKey(key)} onClick={() => { setSection(key); setSelectedId(null); setNotice(null); setShelvesOpen(false); }}>
      <span>{label}</span>{count !== undefined && <span className="muted">{count}</span>}
    </button>
  );

  if (error && !all) return <p role="alert" className="error">{error}</p>;
  if (!all || !entries) return <p role="status" className="muted">Opening your Library…</p>;

  const libraryEmpty = total === 0 && removed.length === 0 && jobs.length === 0;

  return (
    <div className="library hold-library" data-view={view} data-quartermaster-open={quartermasterOpen}>
      <div className="hold-title-row">
        <div><h1 id="workspace-heading" tabIndex={-1}>The Hold<span className="sr-only"> · Library</span></h1></div>
        <Button ref={quartermasterButtonRef} className="hold-quartermaster-launcher" aria-expanded={quartermasterOpen} aria-controls="hold-quartermaster-sidebar" onClick={() => quartermasterOpen ? closeQuartermaster() : setQuartermasterOpen(true)}><span aria-hidden="true">✧</span> {quartermasterOpen ? 'Hide Banshee' : 'Ask the Banshee'}</Button>
      </div>
      <nav ref={shelvesMenuRef} id="hold-library-shelves" className="library-rail" aria-label="Library sections" data-open={shelvesOpen} style={shelvesOpen ? { ...shelvesPosition, visibility: shelvesPosition ? 'visible' : 'hidden' } : undefined}>
        {railButton('all', 'All items', total)}
        {railButton('imported', 'Imported books', importedCount)}
        {railButton('authored', 'Your writing', authoredCount)}
        <h3>Collections</h3>
        {collections.length === 0 && <p className="muted small">No collections yet.</p>}
        {collections.map((c) => railButton({ collection: c.id }, c.name, c.itemCount))}
        <button type="button" className="rail-new" data-action="new-collection" onClick={() => { setShelvesOpen(false); setCollectionDialog({ kind: 'create' }); }}>New collection…</button>
        <h3>Removed</h3>
        {railButton('removed', 'Removed items', removed.length)}
      </nav>

      <div className="library-main">
        <div className="library-toolbar hold-control-bar" role="group" aria-label="Library controls">
          <div className="hold-reading-tabs" role="group" aria-label="Reading status">
            {(['all', 'reading', 'finished'] as const).map((status) => <button key={status} type="button" aria-pressed={readingFilter === status} onClick={() => { setReadingFilter(status); setSelectedId(null); }}>
              {status === 'all' ? 'All books' : status === 'reading' ? 'Reading' : 'Finished'}
            </button>)}
          </div>
          <div className="field inline hold-control-sort">
            <label htmlFor="library-sort" className="visually-hidden">Sort by</label>
            <select id="library-sort" value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
              {LIBRARY_SORTS.map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
            </select>
          </div>
          <div role="group" aria-label="Layout" className="view-toggle">
            <button type="button" aria-pressed={view === 'grid'} data-view="grid" onClick={() => setView('grid')}><svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 2h6v6H2zm10 0h6v6h-6zM2 12h6v6H2zm10 0h6v6h-6z" fill="none" stroke="currentColor" strokeWidth="1.5"/></svg><span className="visually-hidden">Grid</span></button>
            <button type="button" aria-pressed={view === 'list'} data-view="list" onClick={() => setView('list')}><svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 4h2m3 0h11M2 10h2m3 0h11M2 16h2m3 0h11" fill="none" stroke="currentColor" strokeWidth="1.5"/></svg><span className="visually-hidden">List</span></button>
          </div>
          <button type="button" className="hold-import" data-action="import" onClick={() => void startImport()}>Import books</button>
          <button ref={shelvesButtonRef} type="button" className="hold-shelves-toggle" aria-expanded={shelvesOpen} aria-controls="hold-library-shelves" onClick={() => setShelvesOpen((open) => !open)}>Shelves</button>
          <button type="button" className="hold-removed-toggle" data-action="show-removed" aria-pressed={isRemoved} onClick={()=>{setSection('removed');setSelectedId(null);setDetailsOpen(false);setShelvesOpen(false);}}>Removed{removed.length>0?` (${removed.length})`:''}</button>
        </div>

        <div className="hold-catalogue-layout">
        <div className="hold-catalogue">
        {error && <p role="alert" className="error">{error}</p>}
        {notice && <div role="status" className="library-delete-notice" data-testid="library-notice"><span>{notice}</span>{lastRemoved&&<><button type="button" data-action="undo-delete-book" disabled={undoBusy} onClick={()=>void undoRemove()}>{undoBusy?'Restoring…':'Undo'}</button><button type="button" className="secondary" onClick={()=>{setSection('removed');setDetailsOpen(false);}}>View Removed</button></>}</div>}
        <ImportPanel jobs={jobs} refresh={() => { void refreshJobs(); bump(); }} openItem={(id) => go(`/library/read/${id}`)} onError={setError} />

        {currentCollection && (
          <div className="collection-bar">
            <h2>{currentCollection.name}</h2>
            <button type="button" className="secondary" data-action="rename-collection" onClick={() => setCollectionDialog({ kind: 'rename', collection: currentCollection })}>Rename</button>
            <button type="button" className="secondary" data-action="delete-collection" onClick={() => setCollectionDialog({ kind: 'delete', collection: currentCollection })}>Delete collection</button>
          </div>
        )}

        {isRemoved ? (
          <RemovedList removed={removed} onChanged={() => { bump(); void app.reloadProjects(); }} onPurge={setPurging} onError={setError} />
        ) : libraryEmpty ? (
          <div className="empty" role="status">
            <h2>Your Library is empty</h2>
            <p>Import an EPUB, PDF or DOCX book, or start a project in Captain’s Quarters. Your writing appears here automatically.</p>
            <div className="dialog-actions">
              <button type="button" data-action="import" onClick={() => void startImport()}>Import books…</button>
              <button type="button" className="secondary" onClick={() => go('/writing')}>Go to Captain’s Quarters</button>
            </div>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="empty" role="status" data-empty="filtered">
            {readingFilter !== 'all' ? (
              <>
                <h2>No books marked {readingFilter === 'reading' ? 'Reading' : 'Finished'}</h2>
                <p>Your reading status is saved when you read a book or mark it as finished in the reader.</p>
                <button type="button" onClick={() => setReadingFilter('all')}>Show all books</button>
              </>
            ) : currentCollection ? (
              <>
                <h2>This collection is empty</h2>
                <p>Select an item in All items and tick this collection in its details to add it.</p>
              </>
            ) : section === 'imported' ? (
              <>
                <h2>No imported books yet</h2>
                <p>Import EPUB, PDF or DOCX files to read them here.</p>
                <button type="button" data-action="import" onClick={() => void startImport()}>Import books…</button>
              </>
            ) : (
              <>
                <h2>Nothing written yet</h2>
                <p>Your writing projects appear here once you create one.</p>
                <button type="button" onClick={() => go('/writing')}>Go to Captain’s Quarters</button>
              </>
            )}
          </div>
        ) : (
          <ul className={view === 'grid' ? 'library-grid' : 'library-list'} aria-label="Library items">
            {visibleEntries.map((e) => (
              <li key={e.id} ref={e.id === librarianReveal?.itemId ? pointedCardRef : undefined} className="library-item" data-item-id={e.id} data-kind={e.kind} data-librarian-pointed={e.id === librarianReveal?.itemId ? 'true' : undefined} aria-current={e.id === selectedId ? 'true' : undefined}>
                <button type="button" className="library-item-main" data-action="select" aria-pressed={e.id === selectedId} aria-haspopup="dialog" onClick={() => { setSelectedId(e.id); setDetailsOpen(true); }}>
                  {e.kind === 'authored'
                    ? <CoverDecay projectId={e.projectId}><LibraryCover entry={e} /></CoverDecay>
                    : <LibraryCover entry={e} />}
                  <span className="library-item-text">
                    <strong>{e.title}</strong>
                    <span className="muted">
                      {formatLabel(e)}
                      {e.author ? ` · ${e.author}` : ''}
                      {e.kind === 'authored' ? ` · ${e.wordCount.toLocaleString()} words` : ''}
                      {e.kind === 'authored' && e.projectStatus ? ` · ${STATUS_LABELS[e.projectStatus]}` : ''}
                      {e.projectOrigin === 'demo' ? ' · sample' : ''}
                      {e.tags.length > 0 ? ` · ${e.tags.join(', ')}` : ''}
                    </span>
                  </span>
                </button>
                <div className="library-actions">
                  <button type="button" data-action="read" onClick={() => go(`/library/read/${e.id}`)}>{e.readingStatus === 'reading' ? 'Continue reading' : e.kind === 'imported' ? 'Open' : 'Read'}</button>
                  {e.kind === 'authored' && e.projectId && (
                    <button type="button" data-action="edit" disabled={e.projectStatus === 'archived'}
                      title={e.projectStatus === 'archived' ? 'Archived projects cannot be opened in Captain’s Quarters' : undefined}
                      onClick={() => { app.selectProject(e.projectId!); go(`/writing/${e.projectId}/manuscript`); }}>Edit</button>
                  )}
                  <button type="button" className="library-delete-book" data-action="delete-book" aria-label={`Delete ${e.kind==='authored'?'project':'book'} “${e.title}”`} onClick={()=>askRemove(e)}>{e.kind==='authored'?'Delete project…':'Delete book…'}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        </div>
        <Drawer open={detailsOpen && !!selected && !isRemoved} onClose={() => setDetailsOpen(false)} title="Book details" id="hold-book-details" className="hold-book-drawer">
        {selected && !isRemoved && (
          <LibraryDetails key={`${selected.id}:${selected.revision}:${selected.collectionIds.join(',')}:${selected.projectStatus}`} entry={selected} collections={collections} go={go}
            onChanged={bump} onRemove={() => askRemove(selected,true)} onError={setError} />
        )}
        </Drawer>
        </div>
      </div>

      <Panel id="hold-quartermaster-sidebar" className="hold-ghost-sidebar" role="complementary" aria-labelledby="hold-quartermaster-heading" hidden={!quartermasterOpen} data-open={quartermasterOpen} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); closeQuartermaster(); }
      }}>
        <header className="hold-ghost-sidebar-header"><h2 id="hold-quartermaster-heading">Banshee</h2><Button variant="quiet" aria-label="Close Banshee" onClick={closeQuartermaster}>Close <span aria-hidden="true">×</span></Button></header>
        <div className="hold-ghost-sidebar-body">
        <GhostLibrarian active={quartermasterOpen} go={go} onImport={() => void startImport()} onRevealBook={revealBook} onDiscuss={()=>{setQuartermasterOpen(false);openBanshee({mode:'discuss'});}} />
        </div>
      </Panel>

      {removing && (
        <RemoveDialog entry={removing} onClose={() => {setRemoving(null);setDetailsOpen(removeFromDetails);setRemoveFromDetails(false);}}
          onDone={(r) => {
            setRemoving(null);setRemoveFromDetails(false);setLastRemoved(r);
            if(selectedId===r.id){setSelectedId(null);setDetailsOpen(false);}
            setError(null);bump();void app.reloadProjects().catch(reason=>setError(reason instanceof Error?reason.message:'Could not refresh projects.'));void haunting.refresh();
            setNotice(`“${r.title}” was moved to Removed. You can restore it there.`);
          }} />
      )}
      {purging && <PurgeDialog entry={purging} onClose={() => setPurging(null)} onDone={() => {if(lastRemoved?.id===purging.id)setLastRemoved(null);setPurging(null);bump();}} />}
      {collectionDialog && (
        <CollectionDialog mode={collectionDialog} onClose={() => setCollectionDialog(null)}
          onDone={(c) => {
            const m = collectionDialog;
            setCollectionDialog(null);
            if (m.kind === 'delete') setSection('all');
            else if (c && m.kind === 'create') setSection({ collection: c.id });
            bump();
          }} />
      )}
    </div>
  );
}

function RemovedList({ removed, onChanged, onPurge, onError }: {
  removed: RemovedEntry[]; onChanged(): void; onPurge(e: RemovedEntry): void; onError(m: string): void;
}) {
  if (removed.length === 0) {
    return (
      <div className="empty" role="status" data-empty="removed">
        <h2>Nothing has been removed</h2>
        <p>Items you remove from the Library wait here until you restore them or delete them permanently.</p>
      </div>
    );
  }
  return (
    <>
      <p className="muted">Removed items are hidden, not erased. Restore brings back the item with its collections and tags.</p>
      <ul className="library-list" aria-label="Removed items">
        {removed.map((r) => (
          <li key={r.id} className="library-item removed-item" data-item-id={r.id} data-removed-kind={r.removedKind}>
            <div className="library-item-text">
              <strong>{r.title}</strong>
              <span className="muted">{REMOVED_LABEL[r.removedKind]}{r.kind === 'imported' && !r.originalAvailable ? ' · stored original is missing' : ''}</span>
            </div>
            <div className="library-actions">
              <button type="button" data-action="restore"
                onClick={() => { void call('library:restore', { itemId: r.id }).then(onChanged).catch((e: unknown) => onError(e instanceof Error ? e.message : 'Could not restore')); }}>Restore</button>
              {r.kind === 'imported' && <button type="button" className="secondary" data-action="purge" onClick={() => onPurge(r)}>Delete permanently…</button>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
