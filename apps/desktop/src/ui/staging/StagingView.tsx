import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  decideUndecidedDuplicates, diffStagingEdits, excludeItem, includeItem, moveItem, reclassifyItem, renameItem, setDuplicateResolution,
  setSceneResolution, stagingItemsToApply, validateStagingPlan, MAX_TITLE,
  type LoreType, type Project, type StagingApplyResult, type StagingBuildView, type StagingItem, type StagingPlan, type StagingTarget
} from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { useDirtyForm } from '../app/navGuard';
import { StagingDetail } from './StagingDetail';
import { StagingTree } from './StagingTree';

type Phase = 'choose' | 'building' | 'preview' | 'applying' | 'done';
const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * The Writing Hall's Import tab (NF-07). Choose a folder or file (a native picker in the main process), review what Nocturne
 * proposes, correct it, then apply it in one step. Nothing is written until Apply; leaving or cancelling discards the preview.
 */
export function StagingView({ project, go }: { project: Project; go(path: string): void }) {
  const app = useApp();
  const [phase, setPhase] = useState<Phase>('choose');
  const [target, setTarget] = useState<'existing' | 'new'>('existing');
  const [newTitle, setNewTitle] = useState('');
  const [runId, setRunId] = useState<string | null>(null);
  const [entries, setEntries] = useState(0);
  const [original, setOriginal] = useState<StagingPlan | null>(null);
  const [items, setItems] = useState<StagingItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<StagingApplyResult | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const issues = useMemo(() => validateStagingPlan({ items }), [items]);
  const errors = useMemo(() => issues.filter((i) => i.severity === 'error'), [issues]);
  const edits = useMemo(() => (original ? diffStagingEdits(original.items, items) : []), [original, items]);
  const dirty = phase === 'preview' && edits.length > 0;
  const toApply = useMemo(() => stagingItemsToApply({ items }), [items]);
  const titleProblem = target === 'new' && (newTitle.trim().length < 1 || newTitle.trim().length > MAX_TITLE);
  const canApply = phase === 'preview' && errors.length === 0 && toApply.length > 0 && !titleProblem;

  const phaseRef = useRef(phase);
  const runRef = useRef(runId);
  phaseRef.current = phase;
  runRef.current = runId;

  // Leaving the tab (or the page) discards a preview or build that was not applied. Nothing was written, so nothing is lost but the preview.
  useEffect(() => () => {
    if (runRef.current && (phaseRef.current === 'building' || phaseRef.current === 'preview')) void call('staging:cancel', { id: runRef.current }).catch(() => undefined);
  }, []);

  const reset = useCallback((note?: string) => {
    setPhase('choose'); setRunId(null); setOriginal(null); setItems([]); setSelectedId(null); setCollapsed(new Set()); setEntries(0); setResult(null);
    if (note !== undefined) setMessage(note);
  }, []);

  const discard = useCallback(() => {
    const id = runRef.current;
    if (id) void call('staging:cancel', { id }).catch(() => undefined);
    reset('The import preview was discarded. Nothing was imported.');
  }, [reset]);

  // A preview has nothing to save: leaving asks only "Discard the preview?" (see UnsavedChangesDialog).
  useDirtyForm('staging-plan', 'Import preview (not applied)', dirty, async () => 'An import preview cannot be saved. Apply it, or discard it.', discard, {
    discardLabel: 'Discard the preview and leave',
    explanation: `You have corrected ${edits.length} item${edits.length === 1 ? '' : 's'} in the import preview. Nothing has been imported yet, and the preview cannot be saved. Leaving discards it; your files are not changed.`
  });

  // ---- choose and build ----------------------------------------------------------------------------------------------------------

  async function choose(mode: 'folder' | 'file'): Promise<void> {
    setError(null);
    if (target === 'new' && newTitle.trim() === '') { setError('Give the new project a title first.'); document.getElementById('staging-new-title')?.focus(); return; }
    try {
      const v = await call('staging:choose', { projectId: target === 'existing' ? project.id : null, mode });
      if (!v) { setMessage('No folder or file was chosen. Nothing was changed.'); return; }
      setRunId(v.id); setEntries(v.entries); setPhase('building'); setMessage('Reading the files. Nothing is written yet.');
    } catch (e) { setError(errText(e)); }
  }

  useEffect(() => {
    if (phase !== 'building' || !runId) return;
    let live = true;
    const tick = async (): Promise<void> => {
      let v: StagingBuildView;
      try { v = await call('staging:poll', { id: runId }); } catch (e) { if (live) { reset(); setError(errText(e)); } return; }
      if (!live) return;
      setEntries(v.entries);
      if (v.state === 'ready' && v.plan) {
        setOriginal(v.plan); setItems(v.plan.items.map((i) => ({ ...i })));
        const first = v.plan.items.find((i) => i.parentId === null) ?? v.plan.items[0];
        setSelectedId(first?.id ?? null);
        setPhase('preview');
        setMessage(`The preview is ready: ${v.plan.items.length} item${v.plan.items.length === 1 ? '' : 's'} found. Nothing has been imported.`);
        requestAnimationFrame(() => heading.current?.focus());
      } else if (v.state === 'failed') { reset(); setError(v.error?.message ?? 'The preview could not be built.'); }
      else if (v.state === 'cancelled') { reset('The preview was cancelled. Nothing was changed.'); }
    };
    const timer = setInterval(() => { void tick(); }, 200);
    void tick();
    return () => { live = false; clearInterval(timer); };
  }, [phase, runId, reset]);

  async function cancelBuild(): Promise<void> {
    if (runId) await call('staging:cancel', { id: runId }).catch(() => undefined);
    reset('The preview was cancelled. Nothing was changed.');
  }

  // ---- corrections -----------------------------------------------------------------------------------------------------------------

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;
  const change = (next: StagingItem[], say: string): void => { setItems(next); setMessage(say); };
  const safely = (fn: () => void): void => { try { fn(); } catch (e) { setMessage(errText(e)); } };

  const onTarget = (item: StagingItem, t: Exclude<StagingTarget, 'excluded'>): void => safely(() => {
    const base = item.target === 'excluded' ? includeItem(items, original!.items, item.id).items : items;
    change(reclassifyItem(base, item.id, t), `“${item.title}” will be imported as ${t === 'lore' ? 'a lore entry' : t === 'note' ? 'a brainstorming note' : t === 'group' ? 'a folder only' : `a ${t}`}.`);
  });
  const onExcludeToggle = (item: StagingItem): void => {
    if (item.target === 'excluded') {
      const r = includeItem(items, original!.items, item.id);
      change(r.items, `“${item.title}” will be imported again${r.count > 1 ? `, with ${r.count - 1} item${r.count === 2 ? '' : 's'} inside it` : ''}.`);
    } else {
      const r = excludeItem(items, item.id);
      change(r.items, `“${item.title}” will not be imported${r.count > 1 ? `, and neither will the ${r.count - 1} item${r.count === 2 ? '' : 's'} inside it` : ''}.`);
    }
  };
  const onMove = (item: StagingItem, parentId: string | null): void => safely(() => {
    const dest = parentId ? byId.get(parentId)?.title ?? 'the new place' : 'the top level';
    change(moveItem(items, item.id, parentId), `Moved “${item.title}” ${parentId ? 'inside' : 'to'} ${dest}.`);
  });

  // ---- apply ------------------------------------------------------------------------------------------------------------------------

  async function apply(): Promise<void> {
    if (!runId || !canApply) return;
    setPhase('applying'); setError(null); setMessage('Importing. Your files are only read.');
    try {
      const r = await call('staging:apply', { id: runId, edits, ...(original!.projectId === null ? { newProject: { title: newTitle.trim() } } : {}) });
      await app.reloadProjects();
      if (r.createdProject) app.selectProject(r.projectId);
      app.bumpData();
      void call('staging:cancel', { id: runId }).catch(() => undefined); // frees the finished run held in the main process
      setResult(r); setPhase('done'); setRunId(null);
      setMessage(`Imported ${r.created.chapters + r.created.scenes + r.created.lore + r.created.notes} records. Your files were not changed.`);
      requestAnimationFrame(() => heading.current?.focus());
    } catch (e) {
      const text = errText(e);
      // The preview is still held when apply refused the corrections; it is gone after any failure that started the work.
      const still = await call('staging:poll', { id: runId }).then((v) => v.state === 'ready').catch(() => false);
      if (still) { setPhase('preview'); setError(text); setMessage(text); }
      else { reset(); setError(text); setMessage(text); }
    }
  }
  async function cancelApply(): Promise<void> {
    if (runId) await call('staging:cancel', { id: runId }).catch(() => undefined);
  }

  // ---- render -----------------------------------------------------------------------------------------------------------------------

  const live = <div className="visually-hidden" role="status" aria-live="polite" data-testid="staging-live">{message}</div>;

  if (phase === 'done' && result) {
    const total = result.created.chapters + result.created.scenes + result.created.lore + result.created.notes;
    return (
      <div className="staging" data-testid="staging-view" data-phase="done">
        {live}
        <h2 ref={heading} tabIndex={-1}>Import finished</h2>
        <div data-testid="staging-result" role="status">
          <p>Imported <strong>{total}</strong> record{total === 1 ? '' : 's'}{result.createdProject ? ' into a new project' : ` into “${app.projects.find((p) => p.id === result.projectId)?.title ?? project.title}”`}:
            {' '}{result.created.chapters} chapter{result.created.chapters === 1 ? '' : 's'}, {result.created.scenes} scene{result.created.scenes === 1 ? '' : 's'}, {result.created.lore} lore entr{result.created.lore === 1 ? 'y' : 'ies'}, {result.created.notes} brainstorming note{result.created.notes === 1 ? '' : 's'}.</p>
          <p className="muted">{result.originals} source file{result.originals === 1 ? ' is' : 's are'} kept as originals, and every new record remembers which file it came from.
            {result.skipped > 0 && ` ${result.skipped} item${result.skipped === 1 ? ' was' : 's were'} skipped as duplicates.`}
            {result.reattached > 0 && ` ${result.reattached} scene${result.reattached === 1 ? ' was' : 's were'} added to an existing chapter.`} Your original files were not changed.</p>
        </div>
        <div className="dialog-actions">
          <button type="button" data-action="staging-open-manuscript" onClick={() => go(`/writing/${result.projectId}/manuscript`)}>Open the manuscript</button>
          {result.created.lore > 0 && <button type="button" className="secondary" data-action="staging-open-lore" onClick={() => go(`/writing/${result.projectId}/lore`)}>Open Lore</button>}
          {result.created.notes > 0 && <button type="button" className="secondary" data-action="staging-open-notes" onClick={() => go(`/writing/${result.projectId}/brainstorm`)}>Open Brainstorming</button>}
          <button type="button" className="secondary" data-action="staging-again" onClick={() => reset('')}>Import something else</button>
        </div>
      </div>
    );
  }

  if (phase === 'building' || phase === 'applying') {
    return (
      <div className="staging" data-testid="staging-view" data-phase={phase}>
        {live}
        <h2 ref={heading} tabIndex={-1}>{phase === 'building' ? 'Reading your files…' : 'Importing…'}</h2>
        <div role="status" data-testid="staging-progress">
          <progress aria-label={phase === 'building' ? 'Reading files' : 'Importing'} />
          <p>{phase === 'building' ? `${entries} folder${entries === 1 ? '' : 's'} and file${entries === 1 ? '' : 's'} looked at. Nothing is written.` : 'Checking that each file is unchanged, then saving everything together.'}</p>
        </div>
        <button type="button" className="secondary" data-action={phase === 'building' ? 'staging-cancel-build' : 'staging-cancel-apply'} onClick={() => void (phase === 'building' ? cancelBuild() : cancelApply())}>Cancel</button>
        {phase === 'applying' && <p className="muted">Cancel works until the files are being saved; after that the import finishes.</p>}
      </div>
    );
  }

  if (phase === 'choose') {
    return (
      <div className="staging" data-testid="staging-view" data-phase="choose">
        {live}
        <h2 ref={heading} tabIndex={-1}>Import files</h2>
        <p>Bring a folder of Word (.docx), Markdown (.md) and text (.txt) files into Nocturne. You will see what Nocturne proposes, can correct it, and nothing is saved until you press <em>Import</em>. Your files are only read, never changed.</p>
        <fieldset className="staging-target">
          <legend>Where should it go?</legend>
          <label><input type="radio" name="staging-target" checked={target === 'existing'} onChange={() => setTarget('existing')} data-action="staging-target-existing" /> Add to “{project.title}”</label>
          <label><input type="radio" name="staging-target" checked={target === 'new'} onChange={() => setTarget('new')} data-action="staging-target-new" /> Create a new project</label>
          {target === 'new' && (
            <label className="staging-newtitle">
              <span>Title of the new project</span>
              <input id="staging-new-title" type="text" value={newTitle} maxLength={MAX_TITLE} onChange={(e) => setNewTitle(e.target.value)} />
            </label>
          )}
        </fieldset>
        <div className="dialog-actions">
          <button type="button" data-action="staging-choose-folder" onClick={() => void choose('folder')}>Choose a folder…</button>
          <button type="button" className="secondary" data-action="staging-choose-file" onClick={() => void choose('file')}>Choose one file…</button>
        </div>
        {error && <p role="alert" className="error" data-testid="staging-error">{error}</p>}
        <p className="muted">EPUB and PDF books belong in the Library. Markdown and text keep headings and paragraphs; other marks such as asterisks stay as typed.</p>
      </div>
    );
  }

  // preview
  const counts = { chapter: 0, scene: 0, lore: 0, note: 0, excluded: 0, skipped: 0 };
  for (const i of items) {
    if (i.target === 'group') continue;
    if (i.target === 'excluded') counts.excluded++;
    else if (!toApply.includes(i)) counts.skipped++;
    else counts[i.target]++;
  }
  const review = items.filter((i) => i.target !== 'excluded' && i.target !== 'group' && i.confidence === 'low').length;
  return (
    <div className="staging" data-testid="staging-view" data-phase="preview">
      {live}
      <h2 ref={heading} tabIndex={-1}>Import preview</h2>
      <p className="muted">From <strong>{original?.input.rootName}</strong> into {original?.projectId === null ? 'a new project' : `“${project.title}”`}. Nothing has been imported yet.</p>
      <p data-testid="staging-summary" role="group" aria-label="Summary">
        <strong>{counts.chapter}</strong> chapters, <strong>{counts.scene}</strong> scenes, <strong>{counts.lore}</strong> lore entries, <strong>{counts.note}</strong> note{counts.note === 1 ? '' : 's'};
        {' '}<strong>{counts.excluded}</strong> not imported{counts.skipped > 0 && <>, <strong>{counts.skipped}</strong> skipped as duplicates</>}.
        {review > 0 && <> <strong>{review}</strong> {review === 1 ? 'needs' : 'need'} a check (low confidence).</>}
        {' '}{edits.length > 0 ? `${edits.length} corrected by you.` : ''}
      </p>

      {original?.projectId === null && (
        <label className="staging-newtitle">
          <span>Title of the new project</span>
          <input id="staging-new-title" type="text" value={newTitle} maxLength={MAX_TITLE} onChange={(e) => setNewTitle(e.target.value)} aria-invalid={titleProblem} />
        </label>
      )}

      {errors.length > 0 && (
        <section className="staging-issues" aria-label="Problems to fix" data-testid="staging-issues">
          <h3>{errors.length} problem{errors.length === 1 ? '' : 's'} to fix before you can import</h3>
          <ul>
            {errors.slice(0, 50).map((p, n) => (
              <li key={n} data-code={p.code}>
                {p.message}{' '}
                {p.itemId && <button type="button" className="secondary" data-action="staging-goto" onClick={() => { setSelectedId(p.itemId); setFocusId(p.itemId); }}>Go to item</button>}
              </li>
            ))}
          </ul>
          {errors.length > 50 && <p className="muted">…and {errors.length - 50} more.</p>}
        </section>
      )}

      <p className="staging-bulk">
        {items.some((i) => i.duplicateOf.length > 0 && i.duplicateResolution === null && i.target !== 'excluded' && i.target !== 'group') && (
          <>
            <span>Possible duplicates without a choice:</span>{' '}
            <button type="button" className="secondary" data-action="staging-skip-all" onClick={() => change(decideUndecidedDuplicates(items, 'skip'), 'Every undecided duplicate will be skipped.')}>Skip all of them</button>{' '}
            <button type="button" className="secondary" data-action="staging-keep-all" onClick={() => change(decideUndecidedDuplicates(items, 'keep'), 'Every undecided duplicate will be kept as well.')}>Keep both for all of them</button>
          </>
        )}
      </p>

      <div className="staging-layout">
        <StagingTree items={items} selectedId={selectedId} collapsed={collapsed} issues={issues}
          onSelect={setSelectedId}
          onToggle={(id, open) => setCollapsed((c) => { const n = new Set(c); if (open) n.delete(id); else n.add(id); return n; })}
          focusId={focusId} onFocused={() => setFocusId(null)} />
        {selected ? (
          <StagingDetail item={selected} items={items} issues={issues}
            onRename={(t) => setItems(renameItem(items, selected.id, t))}
            onTarget={(t) => onTarget(selected, t)}
            onLoreType={(t: LoreType | null) => change(reclassifyItem(items, selected.id, 'lore', t), t ? `Lore type set to ${t}.` : 'Lore type cleared.')}
            onMove={(p) => onMove(selected, p)}
            onExcludeToggle={() => onExcludeToggle(selected)}
            onDuplicate={(r) => change(setDuplicateResolution(items, selected.id, r), r === 'skip' ? `“${selected.title}” will be skipped.` : `“${selected.title}” will be imported even though it may already exist.`)}
            onScenes={(r) => change(setSceneResolution(items, selected.id, r), r === 'skip' ? 'Its scenes will be skipped too.' : 'Its scenes will be added to the existing chapter.')} />
        ) : <p className="muted">Select an item to see its details.</p>}
      </div>

      {error && <p role="alert" className="error" data-testid="staging-error">{error}</p>}
      <div className="staging-actions">
        <button type="button" data-action="staging-apply" disabled={!canApply} aria-describedby="staging-apply-hint" onClick={() => void apply()}>Import {toApply.length} item{toApply.length === 1 ? '' : 's'}</button>
        <button type="button" className="secondary" data-action="staging-discard" onClick={discard}>Cancel and discard the preview</button>
        <span id="staging-apply-hint" className="muted" data-testid="staging-apply-hint">
          {canApply ? 'Everything is saved together, or not at all.' : errors.length > 0 ? `Import is off: ${errors.length} problem${errors.length === 1 ? '' : 's'} to fix.` : toApply.length === 0 ? 'Import is off: nothing is selected to import.' : 'Import is off: give the new project a title.'}
        </span>
      </div>
    </div>
  );
}
