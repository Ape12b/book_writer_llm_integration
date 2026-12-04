import { useCallback, useEffect, useRef, useState } from 'react';
import { describeDecay, type GoalRecord, type Project } from '@nocturne/domain';
import { call } from '../app/api';
import { CoverDecay } from './CoverDecay';
import { GoalEditor, makeGoalEditorDraft } from './GoalEditor';
import { INITIAL_FOCUS, focusInput, focusTake } from './focusMeter';
import { decayOf, useHauntingContext } from './hauntingContext';
import { useRefuge } from './refuge';
const SESSION_MINUTES = [5, 10, 15, 25];
/** Minimum time between recordings of focused minutes, so typing never produces a stream of writes. */
const FLUSH_EVERY_MS = 30_000;
const GOAL_LABELS = { newWords: 'New words', focusedWriting: 'Focused writing', editing: 'Editing', research: 'Research', explicit: 'Other' } as const;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Shared by the legacy disclosure and Captain's Quarter. Mount once per project workspace, across tab changes. */
export function useProjectHaunting(project: Project) {
  const h = useHauntingContext();
  const refuge = useRefuge();
  const d = decayOf(h.overview, project.id);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [goals, setGoals] = useState<GoalRecord[]>([]);
  const [goalsLoaded, setGoalsLoaded] = useState(false);
  const [goalsError, setGoalsError] = useState<string | null>(null);
  const [editing, setEditingState] = useState<GoalRecord | 'new' | null>(null);
  const [goalDraft, setGoalDraft] = useState(() => makeGoalEditorDraft(null));
  const editingKey = useRef<string | null>(null);
  const setEditing = useCallback((next: GoalRecord | 'new' | null) => {
    const key = next === null ? null : next === 'new' ? 'new' : next.id;
    if (key !== editingKey.current) {
      editingKey.current = key;
      setGoalDraft(makeGoalEditorDraft(next === 'new' ? null : next));
    }
    setEditingState(next);
  }, []);
  const [minutes, setMinutes] = useState(10);
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const projectRef = useRef(project.id);
  projectRef.current = project.id;
  const loadGoals = useCallback(async () => {
    try {
      const next = await call('haunting:goals', { projectId: project.id });
      if (projectRef.current === project.id) { setGoals(next); setGoalsLoaded(true); setGoalsError(null); }
    } catch {
      if (projectRef.current === project.id) { setGoalsLoaded(true); setGoalsError('Could not load the project goals.'); }
    }
  }, [project.id]);
  // Evaluate when the project list/panel renders (the command layer's injectable clock decides; no timer is involved).
  useEffect(() => { void h.refresh(); void loadGoals(); }, [h.refresh, loadGoals]); // eslint-disable-line react-hooks/exhaustive-deps
  // An action chosen in the project picker (short session or adjust goal) is consumed once.
  const { pending, setPending } = h;
  useEffect(() => {
    if (!pending || pending.projectId !== project.id || (pending.action === 'goal' && (!goalsLoaded || goalsError))) return;
    setPending(null);
    if (detailsRef.current) detailsRef.current.open = true;
    if (pending.action === 'goal') setEditing(goals[0] ?? 'new');
    else setEndsAt(Date.now() + minutes * 60_000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, project.id, goalsLoaded, goalsError]);
  // Short session countdown: a display timer only. Finishing it does not complete the session: the user does.
  useEffect(() => {
    if (endsAt === null) return;
    const tick = () => setLeft(Math.max(0, endsAt - Date.now()));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [endsAt]);
  // Focused minutes: real typing in the manuscript editor while it is focused, the window is focused and the page is visible.
  const meter = useRef(INITIAL_FOCUS);
  const lastFlush = useRef(Date.now());
  const flush = useCallback(() => {
    const t = focusTake(meter.current);
    meter.current = t.state;
    lastFlush.current = Date.now();
    if (t.minutes <= 0) return;
    // Fire and forget: a failure here must never block or delay a save.
    void call('haunting:record', { projectId: project.id, kind: 'focusedMinutes', amount: t.minutes }).then(() => h.refresh()).catch(() => undefined);
  }, [project.id, h.refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onInput = (e: Event) => {
      const el = e.target instanceof Element ? e.target.closest('#editor-body') : null;
      if (!el) return;
      const active = document.visibilityState === 'visible' && document.hasFocus();
      meter.current = focusInput(meter.current, Date.now(), active);
      if (Date.now() - lastFlush.current >= FLUSH_EVERY_MS) flush();
    };
    const onHide = () => { if (document.visibilityState === 'hidden') { meter.current = { ...meter.current, lastAt: null }; flush(); } };
    const onBlur = () => { meter.current = { ...meter.current, lastAt: null }; flush(); };
    document.addEventListener('input', onInput, true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('blur', onBlur);
    return () => { document.removeEventListener('input', onInput, true); document.removeEventListener('visibilitychange', onHide); window.removeEventListener('blur', onBlur); flush(); };
  }, [flush]);
  useEffect(() => {
    if (refuge.open || refuge.whale) { meter.current = { ...meter.current, lastAt: null }; flush(); }
  }, [refuge.open, refuge.whale, flush]);
  async function complete() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    setError(null);
    try {
      await call('haunting:record', { projectId: project.id, kind: 'sessionCompleted', amount: 0 });
      await h.refresh();
      setEndsAt(null);
      setMessage('Session completed. The cover is restored.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not record the session'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function hold(paused: boolean) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    setError(null);
    try { await h.setHold(project.id, paused); if (paused) setEndsAt(null); setMessage(paused ? 'Project put on hold. Its cover will not decay.' : 'Project resumed.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the hold'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function archiveGoal(g: GoalRecord) {
    try { await call('haunting:archiveGoal', { projectId: project.id, goalId: g.id }); await loadGoals(); await h.refresh(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not remove the goal'); }
  }
  const mm = String(Math.floor(left / 60_000)).padStart(2, '0'), ss = String(Math.floor((left % 60_000) / 1000)).padStart(2, '0');
  const finished = endsAt !== null && left === 0;
  const paused = d?.paused ?? false;
  const startSession = (duration = 10) => {
    setMinutes(duration); setLeft(duration * 60_000); setEndsAt(Date.now() + duration * 60_000); setMessage('');
  };
  return { h, d, detailsRef, goals, goalsLoaded, goalsError, editing, setEditing, goalDraft, setGoalDraft, minutes, setMinutes, endsAt, setEndsAt, left,
    message, setMessage, error, busy, loadGoals, complete, hold, archiveGoal, mm, ss, finished, paused, startSession };
}

export type ProjectHauntingController = ReturnType<typeof useProjectHaunting>;

/** Legacy Writing Hall disclosure. The Captain's Quarter uses the same controller without mounting a second timer. */
export function ProjectHaunting({ project }: { project: Project }) {
  const { h, d, detailsRef, goals, goalsError, editing, setEditing, goalDraft, setGoalDraft, minutes, setMinutes, endsAt, setEndsAt,
    message, setMessage, error, loadGoals, complete, hold, archiveGoal, mm, ss, finished, paused } = useProjectHaunting(project);
  return (
    <details className="pp-project-panel" ref={detailsRef} data-testid="project-haunting" data-project-id={project.id}>
      <summary>
        <CoverDecay projectId={project.id} className="pp-cover-mini"><span aria-hidden="true">✎</span></CoverDecay>
        <span className="pp-project-summary" data-testid="decay-summary">Cover and goals: {d ? describeDecay(d) : 'Checking…'}</span>
        {endsAt !== null && <span className="pp-timer" role="timer" data-testid="session-timer">{finished ? 'Session time is up' : `${mm}:${ss} left`}</span>}
      </summary>
      <div className="pp-project-body">
        <p className="pp-prefs-hint">The cover reflects your habits only. Your manuscript is never locked, hidden or changed.</p>
        <div className="pp-session">
          <button type="button" data-action="complete-session" onClick={() => void complete()} disabled={paused}>Complete session</button>
          <span className="pp-prefs-hint">Use this when you worked in a way the app cannot see, such as research or writing offline.</span>
        </div>
        <div className="pp-session">
          <label htmlFor="session-minutes">Short session</label>
          <select id="session-minutes" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} disabled={endsAt !== null}>
            {SESSION_MINUTES.map((m) => <option key={m} value={m}>{m} minutes</option>)}
          </select>
          {endsAt === null
            ? <button type="button" data-action="start-session" onClick={() => setEndsAt(Date.now() + minutes * 60_000)} disabled={paused}>Start timer</button>
            : <button type="button" className="secondary" data-action="stop-session" onClick={() => setEndsAt(null)}>Stop timer</button>}
        </div>
        <div className="pp-session">
          <button type="button" className="secondary" data-action="toggle-hold" onClick={() => void hold(!paused)}>{paused ? 'Resume project' : 'Put project on hold'}</button>
          <span className="pp-prefs-hint">{paused ? 'On hold: the cover is frozen as fresh.' : 'A project on hold never decays.'}</span>
        </div>
        <h3 className="pp-goals-heading">Goals</h3>
        {goalsError && <p role="alert" className="error">{goalsError} <button type="button" onClick={() => void loadGoals()}>Retry</button></p>}
        {!goalsError && goals.length === 0 && editing === null && <p className="pp-prefs-hint">No goals yet. Without a goal, the cover only reflects how long since your last session.</p>}
        <ul className="pp-goal-list">
          {goals.map((g) => (
            <li key={g.id} data-goal-id={g.id}>
              <span>{GOAL_LABELS[g.kind]}{g.kind === 'explicit' ? '' : `: ${g.target}`} · {g.daysOfWeek.map((x) => DAY_NAMES[x]).join(' ')} by {g.dueTime}</span>
              <button type="button" className="secondary" data-action="edit-goal" onClick={() => setEditing(g)}>Edit</button>
              <button type="button" className="secondary" data-action="remove-goal" onClick={() => void archiveGoal(g)}>Remove</button>
            </li>
          ))}
        </ul>
        {editing === null
          ? <button type="button" data-action="add-goal" onClick={() => setEditing('new')}>Add goal</button>
          : <GoalEditor key={editing === 'new' ? 'new' : editing.id} projectId={project.id} goal={editing === 'new' ? null : editing} timeZone={h.overview?.timeZone ?? 'local'} draft={goalDraft} onDraftChange={setGoalDraft}
              onSaved={() => { setEditing(null); void loadGoals(); void h.refresh(); setMessage('Goal saved.'); }} onCancel={() => setEditing(null)} />}
        <p role="status" className="pp-prefs-hint" data-testid="haunting-status">{message}</p>
        {error && <p role="alert" className="error">{error}</p>}
      </div>
    </details>
  );
}
