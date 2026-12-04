import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LORE_TYPES, LORE_TYPE_LABELS, parseListField,
  type BrainstormNote, type LinkEndpointType, type LinkView, type LoreType, type NoteDraft, type OutlineItem, type Project, type PromotionRequest, type PromotionView
} from '@nocturne/domain';
import { call } from '../app/api';
import { DraftState, FailureAlert, loadPrefs, message, savePrefs, useBusy } from './shared';
import { LinksPanel } from './LinksPanel';
import { drafts } from './registry';
import { openInTab } from './LoreView';
import type { DraftController } from './drafts';
import { CitationLanding } from '../knowledge/CitationLanding';
import { ProvenancePanel } from '../capture/ProvenancePanel';
import { NotePlacementsPanel } from './NotePlacements';
import { AssistantSidebar } from '../assistant/AssistantSidebar';
import './brainstorm-polish.css';

interface Prefs { selectedId: string | null; query: string; tag: string }
const DEFAULT_PREFS: Prefs = { selectedId: null, query: '', tag: '' };
const LINK_KINDS: LinkEndpointType[] = ['document', 'lore', 'note'];

const toDraft = (n: BrainstormNote): NoteDraft => ({ title: n.title, body: n.body, tags: n.tags, adaptation:n.adaptation ?? '' });
export interface Loaded { note: BrainstormNote; initial: NoteDraft; controller: DraftController<NoteDraft, BrainstormNote> }

export async function loadNote(id: string): Promise<Loaded> {
  const key = `note:${id}`;
  await drafts.settled();
  const held = drafts.get<NoteDraft, BrainstormNote>(key);
  const note = await call('note:get', { id });
  if (held && held.state !== 'saved' && held.latest) return { note, initial: held.latest, controller: held };
  const controller = drafts.open<NoteDraft, BrainstormNote>(key, note.projectId, note.revision,
    (patch, expectedRevision) => call('note:update', { id, expectedRevision, patch }));
  return { note, initial: toDraft(note), controller };
}

export function BrainstormView({ project, go }: { project: Project; go(path: string): void }) {
  const wsKey = `brainstorm:${project.id}`;
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [notes, setNotes] = useState<BrainstormNote[] | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [deleted, setDeleted] = useState<BrainstormNote[]>([]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [draftRequest, setDraftRequest] = useState<{text:string;nonce:number} | undefined>();
  const assistantPlace = useMemo(() => ({ kind:'project' as const, projectId:project.id }), [project.id]);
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
    const filtered = Boolean(p.query || p.tag);
    const [list, all, del] = await Promise.all([
      call('note:list', { projectId: project.id, query: p.query || undefined, tag: p.tag || undefined }),
      filtered ? call('note:list', { projectId: project.id }) : Promise.resolve(null),
      call('note:listDeleted', { projectId: project.id })
    ]);
    setNotes(list);
    setDeleted(del);
    const tags = new Map<string, string>();
    for (const n of all ?? list) for (const t of n.tags) if (!tags.has(t.toLocaleLowerCase())) tags.set(t.toLocaleLowerCase(), t);
    setAllTags([...tags.values()].sort((a, b) => a.localeCompare(b)));
    return list;
  }, [project.id]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await drafts.settled();
        const p = await loadPrefs(wsKey, DEFAULT_PREFS);
        const list = await refresh(p);
        if (cancelled) return;
        if (p.selectedId && !list.some((n) => n.id === p.selectedId)) {
          const exists = await call('note:get', { id: p.selectedId }).then(() => true).catch(() => false);
          if (!exists) p.selectedId = null;
        }
        applied.current = JSON.stringify([p.query, p.tag]);
        prefsRef.current = p;
        setPrefs(p);
        setError(null);
      } catch (e) { if (!cancelled) setError(message(e)); }
    })();
    return () => { cancelled = true; };
  }, [wsKey, refresh, setError]);

  useEffect(() => {
    if (!prefs) return;
    const sig = JSON.stringify([prefs.query, prefs.tag]);
    if (sig === applied.current) return;
    const t = setTimeout(() => {
      void (async () => {
        try { applied.current = sig; await drafts.flushAll(); await refresh(prefs); } catch (e) { setError(message(e)); }
      })();
    }, 200);
    return () => clearTimeout(t);
  }, [prefs?.query, prefs?.tag]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedId = prefs?.selectedId ?? null;
  useEffect(() => {
    if (!selectedId) { setLoaded(null); return; }
    let cancelled = false;
    setLoaded(null);
    void loadNote(selectedId).then((l) => { if (!cancelled) setLoaded(l); }).catch((e) => { if (!cancelled) { setError(message(e)); setLoaded(null); } });
    return () => { cancelled = true; };
  }, [selectedId, setError]);

  const select = useCallback((id: string | null) => update({ ...prefsRef.current, selectedId: id }), [update]);
  const onSaved = useCallback((n: BrainstormNote) => {
    setNotes((cur) => cur?.map((x) => (x.id === n.id ? n : x)) ?? cur);
  }, []);

  const create = () => guarded(async () => {
    const title = newTitle.trim();
    if (!title) throw new Error('Give the note a title.');
    const n = await call('note:create', { projectId: project.id, title });
    setNewTitle('');
    focusTitle.current = true;
    const cleared = { ...prefsRef.current, query: '', tag: '', selectedId: n.id };
    update(cleared);
    await refresh(cleared);
  });

  const remove = (n: BrainstormNote) => guarded(async () => {
    const held = drafts.get(`note:${n.id}`);
    if (held) {
      await held.flush();
      if (held.state !== 'saved') throw new Error('This note has an unsaved edit. Resolve the save problem before deleting it.');
    }
    await call('note:delete', { id: n.id });
    drafts.drop(`note:${n.id}`);
    const list = await refresh(prefsRef.current);
    const idx = (notes ?? []).findIndex((x) => x.id === n.id);
    update({ ...prefsRef.current, selectedId: (list[Math.min(idx, list.length - 1)] ?? list[0])?.id ?? null });
  });

  const restore = (n: BrainstormNote) => guarded(async () => {
    await call('note:restore', { id: n.id });
    const p = { ...prefsRef.current, query: '', tag: '', selectedId: n.id };
    update(p);
    await refresh(p);
  });

  if (error && !notes) return <p role="alert" className="error">Could not open brainstorming: {error}</p>;
  if (!notes || !prefs) return <p role="status" className="muted">Opening brainstorming…</p>;

  const filtersOn = Boolean(prefs.query || prefs.tag);
  const selected = loaded && loaded.note.id === selectedId ? loaded : null;
  const organize = () => {
    const subject = selected ? `the brainstorming idea titled “${selected.note.title}”` : 'the brainstorming notes';
    setDraftRequest(current => ({ nonce:(current?.nonce ?? 0) + 1,
      text:`Help me organize ${subject} in this project. Use only the project sources I have approved. Suggest suitable characters, scenarios, acts, chapters or sections, explain the idea’s narrative or emotional significance, and propose an intended adaptation. If you cannot retrieve the notes, tell me what source approval is missing. Present suggestions for my review; do not change or create notes, assignments or manuscript text.` }));
    setAssistantOpen(true);
  };

  return (
    <div className="lore-view brainstorm-workspace" data-testid="brainstorm-view" data-assistant-open={assistantOpen}>
      <nav className="lore-list-pane" aria-label="Brainstorming notes">
        <form className="lore-new" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <h2>Capture an idea</h2>
          <p className="muted brainstorm-intro">Keep a line, question or scene idea with this project.</p>
          <label htmlFor="note-new-title">Title</label>
          <input id="note-new-title" type="text" placeholder="Give the idea a title" maxLength={300} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          <button type="submit" disabled={busy || !newTitle.trim()}>Add note</button>
        </form>
        <button type="button" id="brainstorm-assistant-toggle" className="secondary" aria-expanded={assistantOpen} aria-controls="brainstorm-assistant" onClick={organize}>Organize with assistant</button>
        <div className="lore-filters" role="search" aria-label="Search and filter notes">
          <label htmlFor="note-search" className="sr-only">Search notes</label>
          <input id="note-search" type="search" placeholder="Search notes" value={prefs.query}
            onChange={(e) => update({ ...prefs, query: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Escape' && prefs.query) { e.preventDefault(); update({ ...prefs, query: '' }); } }} />
          <label htmlFor="note-tag-filter" className="sr-only">Filter by tag</label>
          <select id="note-tag-filter" value={prefs.tag} onChange={(e) => update({ ...prefs, tag: e.target.value })}>
            <option value="">All tags</option>
            {allTags.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {filtersOn && <button type="button" className="secondary" onClick={() => update({ ...prefs, query: '', tag: '' })}>Clear filters</button>}
        </div>
        <p className="muted" role="status" data-testid="note-count">{notes.length} {notes.length === 1 ? 'note' : 'notes'}{filtersOn ? ' match' : ''}</p>
        {notes.length === 0 ? (
          <p className="muted">{filtersOn ? 'No notes match.' : 'No notes yet. Capture an idea above.'}</p>
        ) : (
          <ul className="outline-list note-list">
            {notes.map((n) => (
              <li key={n.id}>
                <button type="button" className="note-item lore-item" data-note-id={n.id} aria-current={n.id === selectedId ? 'true' : undefined} onClick={() => select(n.id)}>
                  <strong>{n.title}</strong>
                  {n.body && <span className="muted snippet">{n.body.slice(0, 80)}</span>}
                  {n.tags.length > 0 && <span className="muted snippet">{n.tags.join(', ')}</span>}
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
                <li key={d.id}><span>{d.title}</span><button type="button" disabled={busy} onClick={() => void restore(d)}>Restore</button></li>
              ))}
            </ul>
          </details>
        )}
      </nav>
      <section className="lore-detail" aria-label="Note">
        {error && <p role="alert" className="error">{error}</p>}
        {selected && <CitationLanding key={'cite-' + selected.note.id} recordId={selected.note.id} kind="note" />}
        {selected ? (
          <NoteEditor key={selected.note.id} loaded={selected} project={project} go={go} busy={busy} autoFocus={focusTitle}
            onSaved={onSaved} onDelete={() => void remove(selected.note)} onSelectNote={select} />
        ) : selectedId ? <p role="status" className="muted">Opening note…</p> : (
          <div className="empty brainstorm-empty"><h2>A place for unfinished ideas</h2><p>Choose a note to keep writing, or capture a new idea. Notes save as you edit.</p><button type="button" onClick={() => document.getElementById('note-new-title')?.focus()}>Capture an idea</button><p className="muted">When an idea is ready, its tools can copy it into a scene or lore entry while keeping the original note.</p></div>
        )}
      </section>
      {assistantOpen && <aside id="brainstorm-assistant" className="assistant-col brainstorm-assistant" aria-label="Brainstorming assistant">
        <p className="brainstorm-assistant-help muted small">Review the drafted request before sending. Suggestions leave your notes unchanged; apply the ones you choose using the assignment and reference tools.</p>
        <AssistantSidebar place={assistantPlace} placeTitle={project.title} host="writer" go={go}
          onClose={() => { setAssistantOpen(false); requestAnimationFrame(() => document.getElementById('brainstorm-assistant-toggle')?.focus()); }}
          selection={null} onClearSelection={() => undefined} returnPath={`/writing/${project.id}/brainstorm`} draftRequest={draftRequest} />
      </aside>}
    </div>
  );
}

export function NoteEditor({ loaded, project, go, busy, autoFocus, onSaved, onDelete, onSelectNote, onMetadataBusy, showPlacements = true }: {
  loaded: Loaded; project: Project; go(path: string): void; busy: boolean; autoFocus: { current: boolean };
  onSaved(n: BrainstormNote): void; onDelete(): void; onSelectNote(id: string): void;
  onMetadataBusy?(busy:boolean):void;showPlacements?:boolean;
}) {
  const [active, setActive] = useState(loaded);
  const { controller, initial, note } = active;
  const [assignmentBusy, setAssignmentBusy] = useState(false);
  const [title, setTitle] = useState(initial.title);
  const [tags, setTags] = useState(initial.tags.join(', '));
  const [body, setBody] = useState(initial.body);
  const [adaptation, setAdaptation] = useState(initial.adaptation ?? '');

  const push = (next: { title?: string; tags?: string; body?: string; adaptation?:string }) => {
    const v = { title, tags, body, adaptation, ...next };
    controller.edit({ title: v.title, tags: parseListField(v.tags), body: v.body, adaptation:v.adaptation });
  };
  useEffect(() => controller.subscribe(() => {
    if (controller.state === 'saved' && controller.receipt) onSaved(controller.receipt);
  }), [controller, onSaved]);
  useEffect(() => () => { void controller.flush(); }, [controller]);
  useEffect(() => {
    if (autoFocus.current) { autoFocus.current = false; document.getElementById('note-title')?.focus(); }
  }, [autoFocus]);

  const openLink = (l: LinkView) => {
    if (l.otherType === 'note') onSelectNote(l.otherId);
    else void openInTab(project.id, l.otherType === 'lore' ? 'lore' : 'manuscript', l.otherId, go).catch(() => undefined);
  };
  const prepareMetadataChange = async (other?:{type:LinkEndpointType;id:string}) => {
    await controller.flush();
    if (controller.state !== 'saved') throw new Error('Resolve the note’s save problem before changing assignments or references.');
    // A reference between two notes invalidates both. Save the other held draft before its revision can change too.
    if (other?.type === 'note' && other.id !== note.id) {
      const held = drafts.get(`note:${other.id}`);
      await held?.flush();
      if (held && held.state !== 'saved') throw new Error('The referenced note has an unsaved edit. Resolve its save problem first.');
    }
  };
  const refreshAfterMetadataChange = async () => {
    const next = await loadNote(note.id);
    setActive(next); setTitle(next.initial.title); setTags(next.initial.tags.join(', ')); setBody(next.initial.body); setAdaptation(next.initial.adaptation ?? '');
    onSaved(next.note);
  };
  const metadataBusy=(value:boolean)=>{setAssignmentBusy(value);onMetadataBusy?.(value);};

  return (
    <div className="lore-editor" aria-busy={assignmentBusy}>
      <div className="lore-editor-head">
        <h2>{title.trim() || note.title}</h2>
        <DraftState controller={controller} className="note-save-state" />
      </div>
      <FailureAlert controller={controller} exportName={`${title || 'note'}.txt`} exportText={() => [title, `Tags: ${tags}`, '', 'Notes and interpretation', body, '', 'Intended adaptation', adaptation].join('\n')} />
      <div className="field-grid">
        <label htmlFor="note-title">Title</label>
        <input id="note-title" type="text" disabled={assignmentBusy} maxLength={300} value={title} aria-invalid={!title.trim()} onChange={(e) => { setTitle(e.target.value); push({ title: e.target.value }); }} />
        <label htmlFor="note-tags">Tags (comma separated)</label>
        <input id="note-tags" type="text" disabled={assignmentBusy} value={tags} onChange={(e) => { setTags(e.target.value); push({ tags: e.target.value }); }} />
        <label htmlFor="note-body">Notes and interpretation</label>
        <textarea id="note-body" rows={10} disabled={assignmentBusy} value={body} onChange={(e) => { setBody(e.target.value); push({ body: e.target.value }); }} />
        <label htmlFor="note-adaptation">Intended adaptation (optional)</label>
        <textarea id="note-adaptation" rows={5} disabled={assignmentBusy} value={adaptation} placeholder="How might this idea change your story, a character or an emotional moment?"
          onChange={event => { setAdaptation(event.target.value); push({ adaptation:event.target.value }); }} />
      </div>
      <div className="dialog-actions">
        <button type="button" disabled={busy || assignmentBusy} onClick={onDelete}>Delete note</button>
        <span className="muted">Deleting is recoverable from “Recently deleted”.</span>
      </div>
      <ProvenancePanel key={'prov-' + note.id} noteId={note.id} projectId={project.id} go={go} />
      {showPlacements&&<NotePlacementsPanel noteId={note.id} projectId={project.id} beforeChange={prepareMetadataChange} disabled={assignmentBusy}
        onBusyChange={metadataBusy} afterChange={refreshAfterMetadataChange} />}
      <details className="pp-disclosure brainstorm-tools" open>
        <summary>Characters, scenarios and references</summary>
        <LinksPanel projectId={project.id} type="note" id={note.id} allow={LINK_KINDS} onOpen={openLink} disabled={assignmentBusy}
          beforeChange={prepareMetadataChange} onBusyChange={metadataBusy} afterChange={refreshAfterMetadataChange} />
      </details>
      <details className="pp-disclosure brainstorm-tools">
        <summary>Turn this idea into a scene or lore entry</summary>
        <PromotePanel key={note.id} note={note} title={title} controller={controller} project={project} go={go} />
      </details>
    </div>
  );
}

function PromotePanel({ note, title, controller, project, go }: {
  note: BrainstormNote; title: string; controller: DraftController<NoteDraft, BrainstormNote>; project: Project; go(path: string): void;
}) {
  const [promotions, setPromotions] = useState<PromotionView[]>([]);
  const [chapters, setChapters] = useState<OutlineItem[]>([]);
  const [loreType, setLoreType] = useState<LoreType>('concept');
  const [customType, setCustomType] = useState('');
  const [loreTitle, setLoreTitle] = useState('');
  const [chapterId, setChapterId] = useState('');
  const [sceneTitle, setSceneTitle] = useState('');
  const [status, setStatus] = useState<{ text: string; created: boolean } | null>(null);
  const { busy, error, setError, guarded } = useBusy();

  const reload = useCallback(async () => {
    const [p, outline] = await Promise.all([call('promotion:forNote', { noteId: note.id }), call('document:outline', { projectId: project.id })]);
    setPromotions(p);
    const ch = outline.filter((o) => o.kind === 'chapter');
    setChapters(ch);
    setChapterId((cur) => (cur && ch.some((c) => c.id === cur) ? cur : ch[0]?.id ?? ''));
  }, [note.id, project.id]);
  useEffect(() => { void reload().catch((e) => setError(message(e))); }, [reload, setError]);

  /** The promotion copies the note's saved text, so pending edits are saved first; a failing save stops it. */
  async function promote(target: PromotionRequest, noun: string) {
    await controller.flush();
    if (controller.state !== 'saved') throw new Error('The note has an unsaved edit. Resolve the save problem, then promote.');
    const r = await call('note:promote', { noteId: note.id, target });
    await reload();
    const where = r.promotion.targetKind === 'lore' ? 'lore entry' : 'scene';
    setStatus(r.created
      ? { created: true, text: `Created ${where} “${r.promotion.targetTitle}” from this note. The note was kept.` }
      : { created: false, text: `This note was already promoted to a ${noun} (“${r.promotion.targetTitle}”${r.promotion.targetDeleted ? ', now in Recently deleted' : ''}). Nothing new was created.` });
  }

  const open = (p: PromotionView) => {
    if (p.targetDeleted) return;
    void openInTab(project.id, p.targetKind === 'lore' ? 'lore' : 'manuscript', p.targetId, go).catch((e) => setError(message(e)));
  };

  return (
    <section className="promote" aria-label="Promote this note">
      <h3>Promote</h3>
      <p className="muted">Promoting copies this note into a new lore entry or scene and records where it came from. The note stays as it is.</p>
      {error && <p role="alert" className="error">{error}</p>}
      {promotions.length > 0 && (
        <ul className="link-list promotions" aria-label="Earlier promotions">
          {promotions.map((p) => (
            <li key={p.id} data-promotion-id={p.id} data-target-kind={p.targetKind}>
              Promoted to {p.targetKind === 'lore' ? 'lore entry' : 'scene'}{' '}
              {p.targetDeleted ? <span>“{p.targetTitle}” <span className="muted">(deleted)</span></span>
                : <button type="button" className="link-open" onClick={() => open(p)}>“{p.targetTitle}”</button>}
              <span className="muted"> at note revision {p.noteRevision}, {new Date(p.createdAt).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="promote-grid">
        <fieldset>
          <legend>To lore</legend>
          <label htmlFor="promote-lore-type">Type</label>
          <select id="promote-lore-type" value={loreType} onChange={(e) => setLoreType(e.target.value as LoreType)}>
            {LORE_TYPES.map((t) => <option key={t} value={t}>{LORE_TYPE_LABELS[t]}</option>)}
          </select>
          {loreType === 'custom' && (
            <>
              <label htmlFor="promote-lore-custom">Custom type name</label>
              <input id="promote-lore-custom" type="text" maxLength={60} value={customType} onChange={(e) => setCustomType(e.target.value)} />
            </>
          )}
          <label htmlFor="promote-lore-title">Entry title (default: the note title)</label>
          <input id="promote-lore-title" type="text" maxLength={300} placeholder={title} value={loreTitle} onChange={(e) => setLoreTitle(e.target.value)} />
          <button type="button" id="promote-lore" disabled={busy}
            onClick={() => void guarded(() => promote({ kind: 'lore', type: loreType, customType, title: loreTitle || undefined }, 'lore entry'))}>Promote to lore</button>
        </fieldset>
        <fieldset>
          <legend>To a scene</legend>
          {chapters.length === 0 ? <p className="muted">Add a chapter in the manuscript first; scenes live inside chapters.</p> : (
            <>
              <label htmlFor="promote-chapter">Chapter</label>
              <select id="promote-chapter" value={chapterId} onChange={(e) => setChapterId(e.target.value)}>
                {chapters.map((c, i) => <option key={c.id} value={c.id}>{i + 1}. {c.title}</option>)}
              </select>
              <label htmlFor="promote-scene-title">Scene title (default: the note title)</label>
              <input id="promote-scene-title" type="text" maxLength={300} placeholder={title} value={sceneTitle} onChange={(e) => setSceneTitle(e.target.value)} />
            </>
          )}
          <button type="button" id="promote-scene" disabled={busy || chapters.length === 0}
            onClick={() => void guarded(() => promote({ kind: 'scene', chapterId, title: sceneTitle || undefined }, 'scene'))}>Promote to scene</button>
        </fieldset>
      </div>
      <p role="status" className="promote-status" data-created={status ? String(status.created) : undefined}>{status?.text ?? ''}</p>
    </section>
  );
}
