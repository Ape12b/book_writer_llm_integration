import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LinkEndpointType, LinkView, OutlineItem, Project, SearchHit } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { LinksPanel, ProvenancePanel } from '../lore/LinksPanel';
import { openInTab } from '../lore/LoreView';
import { SceneNotePanel } from '../lore/SceneNotePanel';
import { DocEditor, loadForEditing, type LoadedDoc } from './DocEditor';
import { ManuscriptExport } from './ManuscriptExport';
import { saves } from './registry';

interface Prefs { selectedId: string | null; focus: boolean; outlineOpen: boolean; inspectorOpen: boolean }
const DEFAULT_PREFS: Prefs = { selectedId: null, focus: false, outlineOpen: true, inspectorOpen: true };

const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

const INSPECTOR_LINK_KINDS: LinkEndpointType[] = ['lore', 'note'];

export function ManuscriptView({ project, go }: { project: Project; go(path: string): void }) {
  const app = useApp();
  const wsKey = `manuscript:${project.id}`;
  const [outline, setOutline] = useState<OutlineItem[] | null>(null);
  const [deleted, setDeleted] = useState<OutlineItem[]>([]);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [loaded, setLoaded] = useState<LoadedDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [liveWords, setLiveWords] = useState<number | null>(null);
  const prefsRef = useRef<Prefs>(DEFAULT_PREFS);

  const savePrefs = useCallback((next: Prefs) => {
    prefsRef.current = next;
    setPrefs(next);
    void call('workspace:set', { workspace: wsKey, state: { ...next } }).catch(() => undefined);
  }, [wsKey]);

  const refresh = useCallback(async () => {
    const [o, d] = await Promise.all([call('document:outline', { projectId: project.id }), call('document:listDeleted', { projectId: project.id })]);
    setOutline(o);
    setDeleted(d);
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
        const p: Prefs = { ...DEFAULT_PREFS, ...(saved as Partial<Prefs> | null) };
        if (!o.some((x) => x.id === p.selectedId)) p.selectedId = o[0]?.id ?? null;
        prefsRef.current = p;
        setPrefs(p);
        setError(null);
      } catch (e) {
        if (!cancelled) setError(message(e));
      }
    })();
    return () => { cancelled = true; };
  }, [project.id, wsKey, refresh, app.dataVersion]);

  const selectedId = prefs?.selectedId ?? null;
  const selected = outline?.find((o) => o.id === selectedId) ?? null;

  // Open the selected document in the editor.
  useEffect(() => {
    if (!selectedId) { setLoaded(null); return; }
    let cancelled = false;
    setLoaded(null);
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
      savePrefs({ ...prefsRef.current, focus: false });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [prefs?.focus, savePrefs]);

  const select = useCallback((id: string) => savePrefs({ ...prefsRef.current, selectedId: id }), [savePrefs]);

  async function guarded(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await fn(); setError(null); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  const chapters = useMemo(() => (outline ?? []).filter((o) => o.kind === 'chapter'), [outline]);
  const scenesOf = (id: string) => (outline ?? []).filter((o) => o.parentId === id);
  const siblings = (o: OutlineItem) => (outline ?? []).filter((x) => x.parentId === o.parentId);

  const add = (kind: 'chapter' | 'scene') => guarded(async () => {
    const parentId = kind === 'chapter' ? null : selected ? (selected.kind === 'chapter' ? selected.id : selected.parentId) : chapters[0]?.id ?? null;
    if (kind === 'scene' && !parentId) throw new Error('Add a chapter first; scenes live inside chapters.');
    const count = kind === 'chapter' ? chapters.length : scenesOf(parentId!).length;
    const created = await call('document:create', {
      projectId: project.id, kind, parentId, title: kind === 'chapter' ? `Chapter ${count + 1}` : `Scene ${count + 1}`
    });
    await refresh();
    select(created.id);
  });

  const move = (o: OutlineItem, parentId: string | null, index: number) => guarded(async () => {
    setOutline(await call('document:move', { id: o.id, parentId, index }));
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

  const onSaved = useCallback((r: { id: string; wordCount: number; revision: number; updatedAt: string }) => {
    setOutline((cur) => cur?.map((x) => (x.id === r.id ? { ...x, wordCount: r.wordCount, revision: r.revision, updatedAt: r.updatedAt } : x)) ?? cur);
  }, []);

  if (error && !outline) return <p role="alert" className="error">Could not open the manuscript: {error}</p>;
  if (!outline || !prefs) return <p role="status" className="muted">Opening manuscript…</p>;

  const focus = prefs.focus;
  const totalWords = outline.reduce((n, o) => n + (o.id === selected?.id && liveWords !== null ? liveWords : o.wordCount), 0);
  const chapterNo = (o: OutlineItem) => chapters.findIndex((c) => c.id === o.id) + 1;

  return (
    <div className={`ms${focus ? ' ms-focus' : ''}`} data-focus={focus ? 'true' : 'false'}>
      <div className="ms-bar">
        <button type="button" aria-expanded={prefs.outlineOpen && !focus} disabled={focus} onClick={() => savePrefs({ ...prefs, outlineOpen: !prefs.outlineOpen })}>Outline</button>
        <button type="button" aria-expanded={prefs.inspectorOpen && !focus} disabled={focus} onClick={() => savePrefs({ ...prefs, inspectorOpen: !prefs.inspectorOpen })}>Inspector</button>
        <button type="button" id="focus-toggle" aria-pressed={focus} onClick={() => savePrefs({ ...prefs, focus: !focus })}>{focus ? 'Exit focus mode' : 'Focus mode'}</button>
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
          <nav className="outline" aria-label="Manuscript outline">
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
                </div>
                {outline.length === 0 ? <p className="muted">This project has no chapters yet. Add one to start writing.</p> : (
                  <ul className="outline-list">
                    {outline.map((o) => (
                      <li key={o.id} className={o.kind === 'scene' ? 'scene' : 'chapter'}>
                        <button type="button" className="outline-item" aria-current={o.id === selectedId ? 'true' : undefined} data-doc-id={o.id} onClick={() => select(o.id)}>
                          <span>{o.kind === 'chapter' ? `${chapterNo(o)}. ` : ''}{o.title}</span>
                          <span className="muted words">{(o.id === selected?.id && liveWords !== null ? liveWords : o.wordCount).toLocaleString()}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {selected && (
                  <div className="outline-tools" role="group" aria-label={`Actions for ${selected.title}`}>
                    {renaming === selected.id ? (
                      <RenameForm initial={selected.title} onSubmit={(t) => void rename(selected, t)} onCancel={() => setRenaming(null)} />
                    ) : (
                      <button type="button" onClick={() => setRenaming(selected.id)}>Rename</button>
                    )}
                    <button type="button" disabled={busy || siblings(selected).indexOf(selected) === 0}
                      onClick={() => void move(selected, selected.parentId, siblings(selected).indexOf(selected) - 1)}>Move up</button>
                    <button type="button" disabled={busy || siblings(selected).indexOf(selected) === siblings(selected).length - 1}
                      onClick={() => void move(selected, selected.parentId, siblings(selected).indexOf(selected) + 1)}>Move down</button>
                    {selected.kind === 'scene' && chapters.length > 1 && (
                      <>
                        <label htmlFor="move-to" className="sr-only">Move scene to chapter</label>
                        <select id="move-to" value="" disabled={busy} onChange={(e) => { if (e.target.value) void move(selected, e.target.value, scenesOf(e.target.value).length); }}>
                          <option value="">Move to chapter…</option>
                          {chapters.filter((c) => c.id !== selected.parentId).map((c) => <option key={c.id} value={c.id}>{chapterNo(c)}. {c.title}</option>)}
                        </select>
                      </>
                    )}
                    <button type="button" disabled={busy} onClick={() => void remove(selected)}>Delete</button>
                  </div>
                )}
                {deleted.length > 0 && (
                  <details className="deleted">
                    <summary>Recently deleted ({deleted.length})</summary>
                    <ul className="outline-list">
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
          {selected && loaded && loaded.id === selected.id ? (
            <>
              <h2 className="doc-title" data-testid="doc-title">{selected.title}</h2>
              <DocEditor key={loaded.id} doc={loaded} title={selected.title} onWords={setLiveWords} onSaved={onSaved} />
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
        {prefs.inspectorOpen && !focus && (
          <Inspector project={project} go={go} selected={selected} words={selected && liveWords !== null ? liveWords : selected?.wordCount ?? 0} />
        )}
      </div>
    </div>
  );
}

function RenameForm({ initial, onSubmit, onCancel }: { initial: string; onSubmit(t: string): void; onCancel(): void }) {
  const [t, setT] = useState(initial);
  return (
    <form className="rename" onSubmit={(e) => { e.preventDefault(); if (t.trim()) onSubmit(t.trim()); }}>
      <label htmlFor="rename-title" className="sr-only">New title</label>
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
    <aside className="inspector" aria-label="Inspector">
      <h2>Document</h2>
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
