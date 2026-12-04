// NF-10: the confirm dialog for "Save to brainstorm". The user sees and can edit exactly what becomes the note (project, title, text,
// tags); the passage or answer it came from is shown separately, read-only, and is stored as the note's provenance. Saving writes to
// the local catalog only. It never contacts a model or the network, and it does not change what any assistant may use.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { CAPTURE_LIMITS, LORE_TYPE_LABELS, type LoreEntry } from '@nocturne/domain';
import { call, CommandError } from '../app/api';
import { useApp } from '../app/AppState';
import { useDirtyForm } from '../app/navGuard';
import { openInTab } from '../lore/LoreView';
import { NotePlacementPicker } from '../lore/NotePlacements';
import {
  IdempotencyKeys, changeCaptureProject, chooseProject, hasProblems, initialForm, isEdited, signature, toRequest, validateForm,
  type CaptureForm, type CaptureSeed, type ReadingSelection
} from './captureLogic';
import { closeCapture, showSaved, useOpenCapture, useSavedNotice, type OpenCapture } from './captureStore';
import './capture-menu.css';

const WORKSPACE = 'capture';

/** Where the dialog and the saved notice are shown: once, in the Shell. */
export function CaptureHost({ go }: { go(path: string): void }) {
  const open = useOpenCapture();
  const saved = useSavedNotice();
  return (
    <>
      {open && <CaptureDialog key={open.nonce} open={open} />}
      {saved && !open && <SavedNotice go={go} />}
    </>
  );
}

const errorText = (e: unknown): string => {
  const m = e instanceof Error ? e.message : 'Something went wrong';
  if (e instanceof CommandError && e.safe.code === 'CONFLICT') return `${m} Your text is still here.`;
  return `The journal entry was not saved: ${m} Your text is still here.`;
};

/** An action menu closes after opening the dialog, so its hidden button is no longer a valid focus destination. */
function restoreCaptureFocus(opener: HTMLElement | null | undefined): void {
  const candidates: HTMLElement[] = opener ? [opener] : [];
  for (let parent = opener?.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) {
      const summary = parent.querySelector<HTMLElement>(':scope > summary');
      if (summary) candidates.push(summary);
    }
  }
  const heading = document.getElementById('workspace-heading');
  if (heading) candidates.push(heading);
  for (const target of candidates) {
    if (!target.isConnected || target.matches(':disabled') || target.closest('[hidden], [inert]') || !target.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})) continue;
    let hiddenByDisclosure = false;
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement && !parent.open && !parent.querySelector(':scope > summary')?.contains(target)) { hiddenByDisclosure = true; break; }
    }
    if (hiddenByDisclosure) continue;
    target.focus({preventScroll:true});
    // An iframe opener is kept intact for the keyboard path; focusing its element returns to the book document.
    if (document.activeElement === target) return;
  }
}

function SourceSummary({ seed }: { seed: CaptureSeed }) {
  const sel: ReadingSelection | null = seed.kind === 'reading' || seed.kind === 'assistant' ? seed.selection : null;
  return (
    <section className="capture-source" aria-label="Where this comes from" data-testid="capture-source">
      <h3>Where this comes from</h3>
      {(seed.kind === 'manuscript' || seed.kind === 'pdf-region') && <>
        <dl><dt>{seed.kind === 'manuscript' ? 'Manuscript' : 'Book'}</dt><dd data-testid="capture-source-book">{seed.sourceTitle}</dd>
          <dt>Location</dt><dd data-testid="capture-source-location">{seed.locationLabel}</dd></dl>
        {seed.kind === 'pdf-region' ? <>
          <img className="capture-region-preview" src={seed.source.imageDataUrl} alt={`Selected PDF region from ${seed.sourceTitle}, ${seed.locationLabel}`} />
          {(seed.source.extraction.correctedText || seed.source.extraction.rawText) && <blockquote className="capture-quote" data-testid="capture-quote" tabIndex={0} aria-label="Extracted passage (read only)">
            {seed.source.extraction.correctedText || seed.source.extraction.rawText}</blockquote>}
          <p className="muted small">The selected image is preserved with its page and source. {seed.source.extraction.status === 'extracted' ? 'Locally extracted text is kept separately from your notes.' : 'You can save this image even without extracted text. Vision processing will require a compatible connection and an explicit action.'}</p>
        </> : <blockquote className="capture-quote" data-testid="capture-quote" tabIndex={0} aria-label="Selected passage (read only)">{seed.source.quote}</blockquote>}
      </>}
      {seed.kind === 'assistant' && (
        <dl>
          <dt>Assistant answer</dt>
          <dd data-testid="capture-source-assistant">{seed.assistantName || 'Assistant'}{seed.modelId ? ` · ${seed.modelId}` : ''}{seed.placeTitle ? ` · asked in “${seed.placeTitle}”` : ''}</dd>
          {seed.citedChunkIds.length > 0 && (<><dt>Cited passages</dt><dd>{seed.citedChunkIds.length}</dd></>)}
        </dl>
      )}
      {sel && (
        <>
          <dl>
            <dt>Book</dt><dd data-testid="capture-source-book">{sel.bookTitle}</dd>
            <dt>Location</dt><dd data-testid="capture-source-location">{sel.locationLabel}</dd>
          </dl>
          <blockquote className="capture-quote" data-testid="capture-quote" tabIndex={0} aria-label="Selected passage (read only)">{sel.reading.quote}</blockquote>
          <p className="muted small">{seed.kind === 'reading' ? 'The passage is saved with the note as its source. It is shown here for reference and cannot be edited.' : 'The assistant was asked about this passage. It is saved as the note\'s source too.'}</p>
        </>
      )}
      {seed.kind === 'assistant' && !sel && <p className="muted small">The answer is saved with the note as its source, so you can see later where the idea came from.</p>}
    </section>
  );
}

/** Existing story entities only: connecting a source never creates or rewrites established lore. */
function CaptureLoreTargets({projectId,value,onChange,disabled}: {
  projectId:string; value:string[]; onChange(ids:string[]):void; disabled:boolean;
}) {
  const [expanded,setExpanded] = useState(false);
  const [entries,setEntries] = useState<LoreEntry[]>([]);
  const [query,setQuery] = useState('');
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  useEffect(() => {
    let alive = true;
    if (!expanded || !projectId) return;
    setLoading(true); setError('');
    void call('lore:list',{projectId}).then(items => { if (alive) setEntries(items); })
      .catch(reason => { if (alive) setError(reason instanceof Error ? reason.message : 'Lore could not be loaded.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  },[projectId,expanded]);
  const needle = query.trim().toLocaleLowerCase();
  const visible = entries.filter(entry => !needle || `${entry.title} ${LORE_TYPE_LABELS[entry.type]} ${entry.aliases.join(' ')}`.toLocaleLowerCase().includes(needle));
  return <details className="capture-extra capture-lore-targets" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Connect characters, places or other lore <span className="muted">{value.length ? `(${value.length} chosen)` : '(optional)'}</span></summary>
    <p className="muted small">Keep this source beside existing lore without changing its text. You can connect it later in the journal.</p>
    {expanded && <>
      <label htmlFor="capture-lore-search">Find lore in this story</label>
      <input id="capture-lore-search" type="search" value={query} disabled={disabled} placeholder="Character, place or event…" onChange={event => setQuery(event.target.value)} />
      {loading ? <p role="status" className="muted small">Opening this story’s lore…</p>
        : error ? <p role="alert" className="error small">{error} You can save unassigned and connect it later.</p>
          : entries.length === 0 ? <p className="muted small">No established lore in this story yet. The reference can stay unassigned.</p>
            : <div className="capture-lore-options" role="group" aria-label="Lore to connect">
              {visible.length === 0 && <p className="muted small">No matching lore. Try another name.</p>}
              {visible.map(entry => <label className="capture-lore-option" key={entry.id}>
                <input type="checkbox" checked={value.includes(entry.id)} disabled={disabled || (!value.includes(entry.id) && value.length >= 50)}
                  onChange={event => onChange(event.target.checked ? [...value,entry.id] : value.filter(id => id !== entry.id))}/>
                <span>{entry.title}<small>{entry.type === 'custom' ? entry.customType || LORE_TYPE_LABELS[entry.type] : LORE_TYPE_LABELS[entry.type]}</small></span>
              </label>)}
            </div>}
      {value.length >= 50 && <p role="status" className="muted small">50 lore entries chosen. Remove one to choose another.</p>}
    </>}
  </details>;
}

function CaptureDialog({ open }: { open: OpenCapture }) {
  const { seed } = open;
  const app = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [form, setForm] = useState<CaptureForm>(() => initialForm(seed, ''));
  const initial = useRef<CaptureForm>(form);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [live, setLive] = useState('');
  const [newProject, setNewProject] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const createId = useRef(crypto.randomUUID());
  const keys = useRef(new IdempotencyKeys());
  const projects = app.projects;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);

  // The project to start on: the page's own project, else the last one used, else the active one.
  useEffect(() => {
    let alive = true;
    void (async () => {
      let last: string | null = null;
      try { const ws = await call('workspace:get', { workspace: WORKSPACE }); if (typeof ws?.lastProjectId === 'string') last = ws.lastProjectId; } catch { /* the choice is only a convenience */ }
      if (!alive) return;
      const projectId = chooseProject(projects.map((p) => p.id), { last, preferred: seed.kind === 'assistant' ? seed.preferredProjectId : null, active: app.settings['nav.activeProjectId'] });
      const base = initialForm(seed, projectId);
      initial.current = base;
      setForm(base);
      setPrefsLoaded(true);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!prefsLoaded) return;
    const id = projects.length === 0 ? 'capture-new-project' : 'capture-title';
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  }, [prefsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const edited = prefsLoaded && isEdited(initial.current, form);
  const problems = useMemo(() => validateForm(form), [form]);
  const projectTitle = projects.find((p) => p.id === form.projectId)?.title ?? '';

  const finish = useCallback((): void => {
    const was = closeCapture();
    setTimeout(() => restoreCaptureFocus(was?.opener), 0);
  }, []);

  const save = useCallback(async (): Promise<string | null> => {
    if (savingRef.current) return 'A save is already running.';
    const p = validateForm(form);
    if (hasProblems(p)) {
      setShowProblems(true);
      if (p.adaptation || p.tags) setMoreOpen(true);
      const first = p.project ? 'capture-project' : p.title ? 'capture-title' : p.body ? 'capture-body' : p.adaptation ? 'capture-adaptation' : p.tags ? 'capture-tags' : 'capture-lore-search';
      requestAnimationFrame(() => document.getElementById(first)?.focus());
      return Object.values(p)[0] ?? 'Check the highlighted fields.';
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setLive('Saving…');
    try {
      const key = keys.current.keyFor(signature(seed, form));
      const result = await call('capture:saveIdea', toRequest(seed, form, key));
      void call('workspace:set', { workspace: WORKSPACE, state: { lastProjectId: form.projectId } }).catch(() => undefined);
      showSaved({ result, projectTitle });
      finish();
      return null;
    } catch (e) {
      const m = errorText(e);
      setError(m);
      setLive(m);
      return m;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [form, seed, projectTitle, finish]);

  const requestCancel = useCallback((): void => {
    if (savingRef.current) return;
    if (confirmDiscard) { setConfirmDiscard(false); requestAnimationFrame(() => document.getElementById('capture-title')?.focus()); return; }
    if (edited) { setConfirmDiscard(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-action="capture-keep-editing"]')?.focus()); return; }
    finish();
  }, [confirmDiscard, edited, finish]);

  // An edited dialog is an unsaved form: leaving the page by any route asks Save / Discard / Stay (navGuard). An untouched one just closes.
  useDirtyForm('capture-dialog', `Add to journal: “${form.title.trim() || 'untitled'}”`, edited && !saving, save, finish);
  useEffect(() => {
    const onHash = (): void => { if (!savingRef.current && !isEdited(initial.current, form)) finish(); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [form, finish]);

  async function createProject(): Promise<void> {
    const title = newProject.trim();
    if (!title || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const p = await app.createProject(title, createId.current);
      createId.current = crypto.randomUUID();
      setNewProject('');
      initial.current = { ...initial.current, projectId: p.id }; // choosing the new project is not an edit of the note
      setForm((f) => changeCaptureProject(f,p.id));
      setLive(`Project ${p.title} created and selected.`);
      requestAnimationFrame(() => document.getElementById('capture-title')?.focus());
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'The project could not be created.');
    } finally { setCreating(false); }
  }

  const set = (patch: Partial<CaptureForm>): void => { setForm((f) => ({ ...f, ...patch })); setError(null); };
  const onKey = (e: ReactKeyboardEvent): void => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } };
  const bodyLabel = seed.kind === 'assistant' ? 'Your notes (review the assistant’s draft)' : form.purpose === 'idea' ? 'Your idea (optional)' : 'Your annotations (optional)';
  const sh = showProblems;

  return (
    <dialog ref={ref} className="dialog capture-dialog capture-journal-dialog" aria-labelledby="capture-title-h" aria-describedby="capture-privacy" data-testid="capture-dialog"
      data-saving={saving ? 'true' : 'false'} onKeyDown={onKey} onCancel={(e) => { e.preventDefault(); requestCancel(); }}>
      <h2 id="capture-title-h">Add to your story</h2>
      <p className="capture-intro muted small">Keep a source, develop an idea, or connect it to your story’s lore.</p>
      <div className="capture-body">
        <SourceSummary seed={seed} />
        {!prefsLoaded ? <p role="status" className="muted">Opening…</p> : (
          <fieldset className="capture-form-fields" aria-label="Journal entry details" disabled={saving}>
            {projects.length === 0 ? (
              <section className="capture-empty" role="group" aria-labelledby="capture-empty-h" data-testid="capture-no-project">
                <h3 id="capture-empty-h">You have no writing project yet</h3>
                <p>Your journal belongs to a writing project. Create one to keep this entry; your text stays here.</p>
                <label htmlFor="capture-new-project">New project title</label>
                <input id="capture-new-project" type="text" maxLength={300} value={newProject} autoComplete="off" onChange={(e) => setNewProject(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); void createProject(); } }} />
                {createError && <p role="alert" className="error small">{createError}</p>}
                <div className="dialog-actions">
                  <button type="button" data-action="capture-create-project" disabled={creating || !newProject.trim()} onClick={() => void createProject()}>{creating ? 'Creating…' : 'Create project'}</button>
                </div>
              </section>
            ) : (
              <>
                <label htmlFor="capture-project">Choose a story</label>
                <select id="capture-project" value={form.projectId} aria-invalid={sh && !!problems.project} onChange={(event) => { setForm(current => changeCaptureProject(current,event.target.value)); setError(null); }}>
                  {form.projectId === '' && <option value="">Choose a project…</option>}
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.title}{p.origin === 'demo' ? ' (sample)' : ''}</option>)}
                </select>
                {sh && problems.project && <p className="error small" role="alert">{problems.project}</p>}
              </>
            )}
            <fieldset className="capture-purpose">
              <legend>Save as</legend>
              <label><input type="radio" name="capture-purpose" value="reference" checked={form.purpose === 'reference'} onChange={() => set({purpose:'reference'})}/><span>Reference<small>Keep the original source</small></span></label>
              <label><input type="radio" name="capture-purpose" value="idea" checked={form.purpose === 'idea'} onChange={() => set({purpose:'idea'})}/><span>Idea<small>Develop your own interpretation</small></span></label>
            </fieldset>
            <label htmlFor="capture-title">Title</label>
            <input id="capture-title" type="text" maxLength={CAPTURE_LIMITS.maxTitle} value={form.title} aria-invalid={sh && !!problems.title} aria-describedby={problems.title && sh ? 'capture-title-err' : undefined}
              onChange={(e) => set({ title: e.target.value })} />
            {sh && problems.title && <p id="capture-title-err" className="error small" role="alert">{problems.title}</p>}
            <label htmlFor="capture-body">{bodyLabel}</label>
            <textarea id="capture-body" rows={seed.kind === 'assistant' ? 6 : 3} value={form.body} aria-invalid={sh && !!problems.body} onChange={(e) => set({ body: e.target.value })}
              placeholder={seed.kind !== 'assistant' ? 'What does this suggest for your story?' : undefined} />
            {sh && problems.body && <p className="error small" role="alert">{problems.body}</p>}
            <p className="capture-unassigned muted small">{form.placements?.length || form.loreIds?.length ? 'Your chosen connections stay with this entry.' : 'Unassigned until you choose a destination.'} Saving never changes established lore.</p>
            <details className="capture-extra" open={moreOpen} onToggle={event => setMoreOpen(event.currentTarget.open)}>
              <summary>Adaptation and tags <span className="muted">(optional)</span></summary>
              <label htmlFor="capture-adaptation">Intended adaptation</label>
              <textarea id="capture-adaptation" rows={3} value={form.adaptation ?? ''} aria-invalid={sh && !!problems.adaptation}
                placeholder="How could this influence your story or its emotional meaning?" onChange={event => set({ adaptation:event.target.value })} />
              {sh && problems.adaptation && <p className="error small" role="alert">{problems.adaptation}</p>}
              <label htmlFor="capture-tags">Tags (comma separated)</label>
              <input id="capture-tags" type="text" value={form.tags} aria-invalid={sh && !!problems.tags} onChange={(e) => set({ tags: e.target.value })} />
              {sh && problems.tags && <p className="error small" role="alert">{problems.tags}</p>}
            </details>
            {form.projectId && <details className="capture-assignment-disclosure"><summary>Assign to an act, chapter or section (optional)</summary>
              <p className="muted small">Choose where this may belong, or leave it in your journal for later.</p>
              <NotePlacementPicker key={form.projectId} projectId={form.projectId} value={form.placements ?? []} onChange={placements => set({ placements })} disabled={saving} idPrefix="capture-placement" />
            </details>}
            {form.projectId && <CaptureLoreTargets key={form.projectId} projectId={form.projectId} value={form.loreIds ?? []} onChange={loreIds => set({loreIds})} disabled={saving}/>}
            {sh && problems.loreIds && <p role="alert" className="error small">{problems.loreIds}</p>}
          </fieldset>
        )}
        <p id="capture-privacy" className="muted small" data-testid="capture-privacy">
          Saving sends nothing anywhere. {projectTitle ? <>The entry stays in “{projectTitle}” on this computer.</> : 'The entry stays in the story you choose, on this computer.'}{' '}
          Banshee needs your approval to use this project’s notes. Discussing the original passage also needs approval for its book or manuscript source.
          {seed.kind === 'assistant' && ' Saving an answer does not change what any assistant is approved to use.'}
        </p>
        <p className="sr-only" role="status" aria-live="polite" data-testid="capture-live">{live}</p>
      </div>
      {error && <p role="alert" className="error capture-error" data-testid="capture-error">{error}</p>}
      <div className="dialog-actions capture-actions">
        {confirmDiscard ? (
          <>
            <span className="small" role="alert" id="capture-discard-q">Discard what you typed? Nothing has been saved.</span>
            <button type="button" className="danger" data-action="capture-discard" onClick={finish}>Discard</button>
            <button type="button" data-action="capture-keep-editing" onClick={() => { setConfirmDiscard(false); requestAnimationFrame(() => document.getElementById('capture-title')?.focus()); }}>Keep editing</button>
          </>
        ) : (
          <>
            <button type="button" data-action="capture-save" disabled={saving || !prefsLoaded || projects.length === 0} onClick={() => void save()}>{saving ? 'Saving…' : 'Save to journal'}</button>
            <button type="button" className="secondary" data-action="capture-cancel" disabled={saving} onClick={requestCancel}>Cancel</button>
            <span className="muted small">Ctrl+Enter saves.</span>
          </>
        )}
      </div>
    </dialog>
  );
}

/** Shown after a save until dismissed. A possible duplicate is a notice with a link, never a block: the second note was saved. */
function SavedNotice({ go }: { go(path: string): void }) {
  const app = useApp();
  const n = useSavedNotice();
  const [error, setError] = useState<string | null>(null);
  if (!n) return null;
  const { result, projectTitle } = n;
  const openNote = async (id: string): Promise<void> => {
    try {
      app.selectProject(result.note.projectId);
      await openInTab(result.note.projectId, 'brainstorm', id, go);
      showSaved(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'The note could not be opened.'); }
  };
  return (
    <div className="capture-toast" role="status" data-testid="capture-saved" data-created={String(result.created)}>
      <p>
        <strong>{result.created ? result.note.purpose === 'reference' ? 'Reference saved.' : 'Idea saved.' : 'Already saved.'}</strong> “{result.note.title}” is in {projectTitle ? `“${projectTitle}”` : 'your project'}.
        {!result.created && ' This save had already been made, so no second note was created.'}
      </p>
      {result.possibleDuplicates.length > 0 && (
        <p className="warn small" data-testid="capture-duplicates">
          You already saved {result.possibleDuplicates.length === 1 ? 'a note' : `${result.possibleDuplicates.length} notes`} from the same {result.provenance.kind === 'assistant' ? 'answer' : 'source'}:{' '}
          {result.possibleDuplicates.map((d, i) => (
            <span key={d.noteId}>{i > 0 ? ', ' : ''}<button type="button" className="linkish" data-action="capture-open-duplicate" onClick={() => void openNote(d.noteId)}>“{d.title}”</button></span>
          ))}. Both notes are kept.
        </p>
      )}
      {error && <p role="alert" className="error small">{error}</p>}
      <div className="dialog-actions">
        <button type="button" data-action="capture-open-note" onClick={() => void openNote(result.note.id)}>Open journal</button>
        <button type="button" className="secondary" data-action="capture-dismiss" onClick={() => showSaved(null)}>Stay here</button>
      </div>
    </div>
  );
}
