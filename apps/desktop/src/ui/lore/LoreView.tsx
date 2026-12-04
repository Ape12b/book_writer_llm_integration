import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LORE_TYPES, LORE_TYPE_LABELS, formatRoute, isLoreType, parseListField,
  type LinkEndpointType, type LinkView, type LoreDraft, type LoreEntry, type LoreType, type Project
} from '@nocturne/domain';
import { call } from '../app/api';
import { DraftState, FailureAlert, loadPrefs, message, patchPrefs, savePrefs, useBusy } from './shared';
import { LinksPanel, ProvenancePanel } from './LinksPanel';
import { drafts } from './registry';
import type { DraftController } from './drafts';
import { CitationLanding } from '../knowledge/CitationLanding';
import { LoreEvidencePanel } from './LoreEvidencePanel';
import { ReplaceDialog, type ReplaceTarget } from '../manuscript/ReplaceDialog';

interface Prefs { selectedId: string | null; query: string; type: string; tag: string }
const DEFAULT_PREFS: Prefs = { selectedId: null, query: '', type: '', tag: '' };
const LINK_KINDS: LinkEndpointType[] = ['document', 'lore', 'note'];

const toDraft = (e: LoreEntry): LoreDraft => ({ type: e.type, customType: e.customType, title: e.title, aliases: e.aliases, body: e.body, tags: e.tags });

export interface Loaded { entry: LoreEntry; initial: LoreDraft; controller: DraftController<LoreDraft, LoreEntry> }

/** Opens a lore entry for editing, preferring unsaved text still held by its draft controller. */
export async function loadLore(id: string): Promise<Loaded> {
  const key = `lore:${id}`;
  await drafts.settled();
  const held = drafts.get<LoreDraft, LoreEntry>(key);
  const entry = await call('lore:get', { id });
  if (held && held.state !== 'saved' && held.latest) return { entry, initial: held.latest, controller: held };
  const controller = drafts.open<LoreDraft, LoreEntry>(key, entry.projectId, entry.revision,
    (patch, expectedRevision) => call('lore:update', { id, expectedRevision, patch }));
  return { entry, initial: toDraft(entry), controller };
}

/** Opens a record in another Writing Hall tab by saving the selection the tab restores, then navigating. */
export async function openInTab(projectId: string, tab: 'manuscript' | 'lore' | 'brainstorm', id: string, go: (path: string) => void): Promise<void> {
  const key = tab === 'manuscript' ? `manuscript:${projectId}` : `${tab}:${projectId}`;
  await patchPrefs(key, tab === 'manuscript' ? { selectedId: id } : { selectedId: id, query: '', type: '', tag: '' });
  go(formatRoute({ name: 'writing', projectId, tab }));
}

export function LoreView({ project, go }: { project: Project; go(path: string): void }) {
  const wsKey = `lore:${project.id}`;
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [entries, setEntries] = useState<LoreEntry[] | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [deleted, setDeleted] = useState<LoreEntry[]>([]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [newType, setNewType] = useState<LoreType>('character');
  const [newTitle, setNewTitle] = useState('');
  const { busy, error, setError, guarded } = useBusy();
  const prefsRef = useRef<Prefs>(DEFAULT_PREFS);
  const focusTitle = useRef(false);
  /** The filters the list on screen was loaded with; the filter effect only reloads when they really change. */
  const applied = useRef('');

  const update = useCallback((next: Prefs) => {
    prefsRef.current = next;
    setPrefs(next);
    savePrefs(wsKey, next);
  }, [wsKey]);

  const refresh = useCallback(async (p: Prefs) => {
    const filter = { projectId: project.id, query: p.query || undefined, type: isLoreType(p.type) ? p.type : undefined, tag: p.tag || undefined };
    const filtered = Boolean(filter.query || filter.type || filter.tag);
    const [list, all, del] = await Promise.all([
      call('lore:list', filter),
      filtered ? call('lore:list', { projectId: project.id }) : Promise.resolve(null),
      call('lore:listDeleted', { projectId: project.id })
    ]);
    setEntries(list);
    setDeleted(del);
    const tags = new Map<string, string>();
    for (const e of all ?? list) for (const t of e.tags) if (!tags.has(t.toLocaleLowerCase())) tags.set(t.toLocaleLowerCase(), t);
    setAllTags([...tags.values()].sort((a, b) => a.localeCompare(b)));
    return list;
  }, [project.id]);

  // Load preferences and the list. Held unsaved edits are saved or settled first so the list shows what the editor shows.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await drafts.settled();
        const p = await loadPrefs(wsKey, DEFAULT_PREFS);
        const list = await refresh(p);
        if (cancelled) return;
        if (p.selectedId && !list.some((e) => e.id === p.selectedId)) {
          // The selection may be hidden by a filter, or gone; keep it only if it still exists.
          const exists = await call('lore:get', { id: p.selectedId }).then(() => true).catch(() => false);
          if (!exists) p.selectedId = null;
        }
        applied.current = JSON.stringify([p.query, p.type, p.tag]);
        prefsRef.current = p;
        setPrefs(p);
        setError(null);
      } catch (e) { if (!cancelled) setError(message(e)); }
    })();
    return () => { cancelled = true; };
  }, [wsKey, refresh, setError]);

  // Search and filters run on saved data, so pending edits are saved first.
  useEffect(() => {
    if (!prefs) return;
    const sig = JSON.stringify([prefs.query, prefs.type, prefs.tag]);
    if (sig === applied.current) return;
    const t = setTimeout(() => {
      void (async () => {
        try { applied.current = sig; await drafts.flushAll(); await refresh(prefs); } catch (e) { setError(message(e)); }
      })();
    }, 200);
    return () => clearTimeout(t);
  }, [prefs?.query, prefs?.type, prefs?.tag]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedId = prefs?.selectedId ?? null;
  useEffect(() => {
    if (!selectedId) { setLoaded(null); return; }
    let cancelled = false;
    setLoaded(null);
    void loadLore(selectedId).then((l) => { if (!cancelled) setLoaded(l); }).catch((e) => { if (!cancelled) { setError(message(e)); setLoaded(null); } });
    return () => { cancelled = true; };
  }, [selectedId, setError]);

  const select = useCallback((id: string | null) => update({ ...prefsRef.current, selectedId: id }), [update]);

  const onSaved = useCallback((e: LoreEntry) => {
    setEntries((cur) => cur?.map((x) => (x.id === e.id ? e : x)) ?? cur);
  }, []);

  const create = () => guarded(async () => {
    const title = newTitle.trim();
    if (!title) throw new Error('Give the entry a title.');
    const e = await call('lore:create', { projectId: project.id, type: newType, title });
    setNewTitle('');
    focusTitle.current = true;
    const cleared = { ...prefsRef.current, query: '', type: '', tag: '', selectedId: e.id };
    update(cleared);
    await refresh(cleared);
  });

  const remove = (e: LoreEntry) => guarded(async () => {
    const held = drafts.get(`lore:${e.id}`);
    if (held) {
      await held.flush();
      if (held.state !== 'saved') throw new Error('This entry has an unsaved edit. Resolve the save problem before deleting it.');
    }
    await call('lore:delete', { id: e.id });
    drafts.drop(`lore:${e.id}`);
    const list = await refresh(prefsRef.current);
    const idx = (entries ?? []).findIndex((x) => x.id === e.id);
    update({ ...prefsRef.current, selectedId: (list[Math.min(idx, list.length - 1)] ?? list[0])?.id ?? null });
  });

  const restore = (e: LoreEntry) => guarded(async () => {
    await call('lore:restore', { id: e.id });
    const p = { ...prefsRef.current, query: '', type: '', tag: '', selectedId: e.id };
    update(p);
    await refresh(p);
  });

  if (error && !entries) return <p role="alert" className="error">Could not open lore: {error}</p>;
  if (!entries || !prefs) return <p role="status" className="muted">Opening lore…</p>;

  const filtersOn = Boolean(prefs.query || prefs.type || prefs.tag);
  const selected = loaded && loaded.entry.id === selectedId ? loaded : null;

  return (
    <div className="lore-view lib-split" data-testid="lore-view">
      <nav className="lore-list-pane" aria-label="Lore entries">
        <form className="lore-new" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <h2>New entry</h2>
          <label htmlFor="lore-new-type">Type</label>
          <select id="lore-new-type" value={newType} onChange={(e) => setNewType(e.target.value as LoreType)}>
            {LORE_TYPES.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
          </select>
          <label htmlFor="lore-new-title">Title</label>
          <input id="lore-new-title" type="text" maxLength={300} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          <button type="submit" disabled={busy || !newTitle.trim()}>Add entry</button>
        </form>
        <div className="lore-filters" role="search" aria-label="Search and filter lore">
          <label htmlFor="lore-search" className="sr-only">Search lore</label>
          <input id="lore-search" type="search" placeholder="Search lore" value={prefs.query}
            onChange={(e) => update({ ...prefs, query: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Escape' && prefs.query) { e.preventDefault(); update({ ...prefs, query: '' }); } }} />
          <label htmlFor="lore-type-filter" className="sr-only">Filter by type</label>
          <select id="lore-type-filter" value={prefs.type} onChange={(e) => update({ ...prefs, type: e.target.value })}>
            <option value="">All types</option>
            {LORE_TYPES.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
          </select>
          <label htmlFor="lore-tag-filter" className="sr-only">Filter by tag</label>
          <select id="lore-tag-filter" value={prefs.tag} onChange={(e) => update({ ...prefs, tag: e.target.value })}>
            <option value="">All tags</option>
            {allTags.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {filtersOn && <button type="button" className="secondary" onClick={() => update({ ...prefs, query: '', type: '', tag: '' })}>Clear filters</button>}
        </div>
        <p className="muted" role="status" data-testid="lore-count">{entries.length} {entries.length === 1 ? 'entry' : 'entries'}{filtersOn ? ' match' : ''}</p>
        {entries.length === 0 ? (
          <p className="muted">{filtersOn ? 'No entries match.' : 'No lore yet. Add a character, place or idea above.'}</p>
        ) : (
          <ul className="outline-list lore-list">
            {entries.map((e) => (
              <li key={e.id}>
                <button type="button" className="lore-item" data-lore-id={e.id} aria-current={e.id === selectedId ? 'true' : undefined} onClick={() => select(e.id)}>
                  <strong>{e.title}</strong>
                  <span className="muted"> {e.type === 'custom' ? e.customType || 'Custom' : LORE_TYPE_LABELS[e.type]}</span>
                  {e.tags.length > 0 && <span className="muted snippet">{e.tags.join(', ')}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {deleted.length > 0 && (
          <details className="deleted">
            <summary>Recently deleted ({deleted.length})</summary>
            <ul className="outline-list">
              {deleted.map((d) => (
                <li key={d.id}><span>{d.title} <span className="muted">({LORE_TYPE_LABELS[d.type]})</span></span>
                  <button type="button" disabled={busy} onClick={() => void restore(d)}>Restore</button></li>
              ))}
            </ul>
          </details>
        )}
      </nav>
      <section className="lore-detail" aria-label="Lore entry">
        {error && <p role="alert" className="error">{error}</p>}
        {selected && <CitationLanding key={'cite-' + selected.entry.id} recordId={selected.entry.id} kind="lore" />}
        {selected ? (
          <LoreEditor key={selected.entry.id} loaded={selected} onSaved={onSaved} onDelete={() => void remove(selected.entry)} busy={busy}
            autoFocus={focusTitle} project={project} go={go} onSelectLore={select} />
        ) : selectedId ? <p role="status" className="muted">Opening entry…</p> : (
          <div className="empty"><h2>No entry selected</h2><p>Choose an entry, or add one.</p></div>
        )}
      </section>
    </div>
  );
}

export function LoreEditor({ loaded, onSaved, onDelete, busy, autoFocus, project, go, onSelectLore, onMetadataBusy }: {
  loaded: Loaded; onSaved(e: LoreEntry): void; onDelete(): void; busy: boolean; autoFocus: { current: boolean };
  project: Project; go(path: string): void; onSelectLore(id: string): void;
  onMetadataBusy?(busy:boolean):void;
}) {
  const { controller, initial, entry } = loaded;
  const [type, setType] = useState<LoreType>(initial.type);
  const [customType, setCustomType] = useState(initial.customType);
  const [title, setTitle] = useState(initial.title);
  const [aliases, setAliases] = useState(initial.aliases.join(', '));
  const [tags, setTags] = useState(initial.tags.join(', '));
  const [body, setBody] = useState(initial.body);
  const [replace, setReplace] = useState<ReplaceTarget | null>(null);
  const [replaceNote, setReplaceNote] = useState<string | null>(null);
  const [referenceBusy,setReferenceBusy]=useState(false);
  const prepareReference=async(other?:{type:LinkEndpointType;id:string})=>{
    await controller.flush();
    if(controller.state!=='saved')throw new Error('Resolve this lore entry’s save problem before changing references.');
    if(other?.type==='note'){
      const held=drafts.get(`note:${other.id}`);await held?.flush();
      if(held&&held.state!=='saved')throw new Error('The referenced idea has an unsaved edit. Resolve its save problem first.');
    }
  };
  const referencesBusy=(value:boolean)=>{setReferenceBusy(value);onMetadataBusy?.(value);};

  /** The entry is saved first, so the preview uses the title that is stored (the canonical name), not text still being typed. */
  const openReplace = async (mode: 'canonical' | 'text'): Promise<void> => {
    setReplaceNote(null);
    await controller.flush();
    if (controller.state !== 'saved') { setReplaceNote('This entry has edits that are not saved yet. Resolve the save problem above first; nothing was changed.'); return; }
    if (!title.trim()) { setReplaceNote('Give the entry a title first.'); return; }
    setReplace({ projectId: project.id, loreId: entry.id, loreTitle: title.trim(), mode });
  };

  const push = (next: { type?: LoreType; customType?: string; title?: string; aliases?: string; tags?: string; body?: string }) => {
    const v = { type, customType, title, aliases, tags, body, ...next };
    controller.edit({ type: v.type, customType: v.customType, title: v.title, aliases: parseListField(v.aliases), tags: parseListField(v.tags), body: v.body });
  };

  useEffect(() => controller.subscribe(() => {
    if (controller.state === 'saved' && controller.receipt) onSaved(controller.receipt);
  }), [controller, onSaved]);
  // Leaving this entry (or tab, room or project) never abandons an edit: the save is sent now and tracked by the registry.
  useEffect(() => () => { void controller.flush(); }, [controller]);
  useEffect(() => {
    if (autoFocus.current) { autoFocus.current = false; document.getElementById('lore-title')?.focus(); }
  }, [autoFocus]);

  const openLink = (l: LinkView) => {
    if (l.otherType === 'lore') onSelectLore(l.otherId);
    else void openInTab(project.id, l.otherType === 'note' ? 'brainstorm' : 'manuscript', l.otherId, go).catch(() => undefined);
  };

  return (
    <div className="lore-editor">
      <div className="lore-editor-head">
        <h2>{title.trim() || entry.title}</h2>
        <DraftState controller={controller} className="lore-save-state" />
      </div>
      <FailureAlert controller={controller} exportName={`${title || 'lore'}.txt`}
        exportText={() => [title, `Type: ${type}`, `Aliases: ${aliases}`, `Tags: ${tags}`, '', body].join('\n')} />
      <div className="field-grid">
        <label htmlFor="lore-title">Title</label>
        <input id="lore-title" type="text" disabled={referenceBusy} maxLength={300} value={title} aria-invalid={!title.trim()} onChange={(e) => { setTitle(e.target.value); push({ title: e.target.value }); }} />
        <label htmlFor="lore-type">Type</label>
        <select id="lore-type" disabled={referenceBusy} value={type} onChange={(e) => { setType(e.target.value as LoreType); push({ type: e.target.value as LoreType }); }}>
          {LORE_TYPES.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
        </select>
        {type === 'custom' && (
          <>
            <label htmlFor="lore-custom-type">Custom type name</label>
            <input id="lore-custom-type" type="text" disabled={referenceBusy} maxLength={60} value={customType} onChange={(e) => { setCustomType(e.target.value); push({ customType: e.target.value }); }} />
          </>
        )}
        <label htmlFor="lore-aliases">Aliases (comma separated)</label>
        <input id="lore-aliases" type="text" disabled={referenceBusy} value={aliases} onChange={(e) => { setAliases(e.target.value); push({ aliases: e.target.value }); }} />
        <label htmlFor="lore-tags">Tags (comma separated)</label>
        <input id="lore-tags" type="text" disabled={referenceBusy} value={tags} onChange={(e) => { setTags(e.target.value); push({ tags: e.target.value }); }} />
        <label htmlFor="lore-body">Description</label>
        <textarea id="lore-body" rows={10} disabled={referenceBusy} value={body} onChange={(e) => { setBody(e.target.value); push({ body: e.target.value }); }} />
      </div>
      <div className="dialog-actions">
        <button type="button" disabled={busy||referenceBusy} onClick={onDelete}>Delete entry</button>
        <span className="muted">Deleting is recoverable from “Recently deleted”.</span>
      </div>
      <section className="lore-replace" aria-label="Change wording in the manuscript">
        <h3>Wording in the manuscript</h3>
        <p className="muted small">Renaming this entry never changes your manuscript. These two actions do, only when you choose them, with a preview of every change and one Undo.</p>
        <div className="dialog-actions">
          <button type="button" data-action="lore-use-canonical" disabled={busy} onClick={() => void openReplace('canonical')}>Use canonical name in manuscript…</button>
          <button type="button" data-action="lore-rename-text" disabled={busy} onClick={() => void openReplace('text')}>Rename text across manuscript…</button>
        </div>
        {replaceNote && <p role="status" className="muted" data-testid="lore-replace-note">{replaceNote}</p>}
      </section>
      <LoreEvidencePanel loreId={entry.id} projectId={project.id} openDocument={(documentId) => openInTab(project.id, 'manuscript', documentId, go)} />
      {replace && <ReplaceDialog target={replace} onClose={() => setReplace(null)} />}
      <ProvenancePanel kind="lore" id={entry.id} onOpenNote={(noteId) => void openInTab(project.id, 'brainstorm', noteId, go).catch(() => undefined)} />
      <LinksPanel projectId={project.id} type="lore" id={entry.id} allow={LINK_KINDS} onOpen={openLink} disabled={busy||referenceBusy} beforeChange={prepareReference} onBusyChange={referencesBusy}/>
    </div>
  );
}
