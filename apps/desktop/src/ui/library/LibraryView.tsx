import { useCallback, useEffect, useRef, useState } from 'react';
import { LIBRARY_SORTS, type Collection, type ImportJob, type LibraryEntry, type LibrarySort, type RemovedEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { saves } from '../manuscript/registry';
import { ImportPanel } from './ImportPanel';
import { LibraryDetails, STATUS_LABELS, formatLabel } from './LibraryDetails';
import { CollectionDialog, PurgeDialog, RemoveDialog, type CollectionDialogMode } from './LibraryDialogs';

type Section = 'all' | 'imported' | 'authored' | 'removed' | { collection: string };
type ViewMode = 'grid' | 'list';

const SORT_LABELS: Record<LibrarySort, string> = { updated: 'Recently changed', title: 'Title', lastOpened: 'Last opened' };
const WORKSPACE = 'library';
const sectionKey = (s: Section): string => (typeof s === 'string' ? s : `c:${s.collection}`);
const REMOVED_LABEL = { catalog: 'Removed from the Library (original kept)', original: 'Removed with its stored original (in trash)', project: 'Written work and its project' } as const;

export function LibraryView({ go }: { go(path: string): void }) {
  const app = useApp();
  const [all, setAll] = useState<LibraryEntry[] | null>(null);
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [removed, setRemoved] = useState<RemovedEntry[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [section, setSection] = useState<Section>('all');
  const [sort, setSort] = useState<LibrarySort>('updated');
  const [view, setView] = useState<ViewMode>('grid');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LibraryEntry | null>(null);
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

  const bump = useCallback(() => setVersion((v) => v + 1), []);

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

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 150);
    return () => clearTimeout(t);
  }, [search]);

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
          call('library:list', { sort, query: query || undefined, collectionId, kind }),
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
  }, [prefsLoaded, app.dataVersion, app.projects, section, sort, query, version]);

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

  const selected = (entries ?? []).find((e) => e.id === selectedId) ?? null;
  const total = all?.length ?? 0;
  const importedCount = (all ?? []).filter((e) => e.kind === 'imported').length;
  const authoredCount = total - importedCount;
  const isRemoved = section === 'removed';
  const currentCollection = typeof section === 'object' ? collections.find((c) => c.id === section.collection) ?? null : null;

  // A collection that no longer exists falls back to All items.
  useEffect(() => {
    if (typeof section === 'object' && loadedKey === sectionKey(section) && !collections.some((c) => c.id === section.collection)) setSection('all');
  }, [collections, section, loadedKey]);

  const railButton = (key: Section, label: string, count?: number) => (
    <button type="button" key={sectionKey(key)} className="rail-item" aria-current={sectionKey(key) === sectionKey(section) ? 'true' : undefined}
      data-section={sectionKey(key)} onClick={() => { setSection(key); setSelectedId(null); setNotice(null); }}>
      <span>{label}</span>{count !== undefined && <span className="muted">{count}</span>}
    </button>
  );

  if (error && !all) return <p role="alert" className="error">{error}</p>;
  if (!all || !entries) return <p role="status" className="muted">Opening your Library…</p>;

  const libraryEmpty = total === 0 && removed.length === 0 && jobs.length === 0;

  return (
    <div className="library" data-view={view}>
      <nav className="library-rail" aria-label="Library sections">
        {railButton('all', 'All items', total)}
        {railButton('imported', 'Imported books', importedCount)}
        {railButton('authored', 'Your writing', authoredCount)}
        <h3>Collections</h3>
        {collections.length === 0 && <p className="muted small">No collections yet.</p>}
        {collections.map((c) => railButton({ collection: c.id }, c.name, c.itemCount))}
        <button type="button" className="rail-new" data-action="new-collection" onClick={() => setCollectionDialog({ kind: 'create' })}>New collection…</button>
        <h3>Removed</h3>
        {railButton('removed', 'Removed items', removed.length)}
      </nav>

      <div className="library-main">
        <div className="library-toolbar">
          <div className="field inline">
            <label htmlFor="library-search">Search</label>
            <input id="library-search" type="search" value={search} placeholder="Title, author or tag" autoComplete="off"
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && search) { e.stopPropagation(); setSearch(''); } }} />
          </div>
          <div className="field inline">
            <label htmlFor="library-sort">Sort by</label>
            <select id="library-sort" value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
              {LIBRARY_SORTS.map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
            </select>
          </div>
          <div role="group" aria-label="Layout" className="view-toggle">
            <button type="button" aria-pressed={view === 'grid'} data-view="grid" onClick={() => setView('grid')}>Grid</button>
            <button type="button" aria-pressed={view === 'list'} data-view="list" onClick={() => setView('list')}>List</button>
          </div>
          <button type="button" data-action="import" onClick={() => void startImport()}>Import books…</button>
        </div>

        {error && <p role="alert" className="error">{error}</p>}
        {notice && <p role="status" className="muted" data-testid="library-notice">{notice}</p>}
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
            <p>Import an EPUB, PDF or DOCX book to keep it here, or start a writing project in the Writing Hall; written works appear in the Library automatically.</p>
            <div className="dialog-actions">
              <button type="button" data-action="import" onClick={() => void startImport()}>Import books…</button>
              <button type="button" className="secondary" onClick={() => go('/writing')}>Go to the Writing Hall</button>
            </div>
          </div>
        ) : entries.length === 0 ? (
          <div className="empty" role="status" data-empty="filtered">
            {query ? (
              <>
                <h2>No matches for “{query}”</h2>
                <p>Search looks at titles, authors and tags.</p>
                <button type="button" onClick={() => setSearch('')}>Clear search</button>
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
                <button type="button" onClick={() => go('/writing')}>Go to the Writing Hall</button>
              </>
            )}
          </div>
        ) : (
          <ul className={view === 'grid' ? 'library-grid' : 'library-list'} aria-label="Library items">
            {entries.map((e) => (
              <li key={e.id} className="library-item" data-item-id={e.id} data-kind={e.kind} aria-current={e.id === selectedId ? 'true' : undefined}>
                <button type="button" className="library-item-main" data-action="select" aria-pressed={e.id === selectedId} onClick={() => setSelectedId(e.id)}>
                  <span className="cover" aria-hidden="true">{e.kind === 'authored' ? '✎' : (e.format || '?').toUpperCase()}</span>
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
                  <button type="button" data-action="read" onClick={() => go(`/library/read/${e.id}`)}>{e.kind === 'imported' ? 'Open' : 'Read'}</button>
                  {e.kind === 'authored' && e.projectId && (
                    <button type="button" data-action="edit" disabled={e.projectStatus === 'archived'}
                      title={e.projectStatus === 'archived' ? 'Archived projects cannot be opened in the Writing Hall' : undefined}
                      onClick={() => { app.selectProject(e.projectId!); go(`/writing/${e.projectId}/manuscript`); }}>Edit</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {selected && !isRemoved && (
        <LibraryDetails key={`${selected.id}:${selected.revision}:${selected.collectionIds.join(',')}:${selected.projectStatus}`} entry={selected} collections={collections} go={go}
          onChanged={bump} onRemove={() => setRemoving(selected)} onError={setError} />
      )}

      {removing && (
        <RemoveDialog entry={removing} onClose={() => setRemoving(null)}
          onDone={(r) => {
            setRemoving(null); setSelectedId(null); setError(null); bump(); void app.reloadProjects();
            setNotice(`“${r.title}” was moved to Removed. You can restore it there.`);
          }} />
      )}
      {purging && <PurgeDialog entry={purging} onClose={() => setPurging(null)} onDone={() => { setPurging(null); bump(); }} />}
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
