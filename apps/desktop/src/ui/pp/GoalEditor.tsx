import { useState } from 'react';
import { GOAL_KINDS, type GoalKind, type GoalRecord } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
const KIND_LABELS: Record<GoalKind, string> = { newWords: 'New words', focusedWriting: 'Focused writing', editing: 'Editing', research: 'Research', explicit: 'Other (I mark it done)' };
const KIND_HINTS: Record<GoalKind, { unit: string; note: string }> = {
  newWords: { unit: 'words', note: 'Counted from words added when your manuscript saves.' },
  focusedWriting: { unit: 'minutes', note: 'Counted while you type in the editor and this window is active and visible.' },
  editing: { unit: 'saves', note: 'Counted from editing saves. Cutting words is fine: net word loss is never a failed day.' },
  research: { unit: 'sessions', note: 'The app cannot see this. Use Complete session when you have done it.' },
  explicit: { unit: '', note: 'The app cannot see this. Use Complete session when you have done it.' }
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export interface GoalEditorDraft { kind: GoalKind; target: string; days: number[]; dueTime: string }
export function makeGoalEditorDraft(goal: GoalRecord | null): GoalEditorDraft {
  return { kind: goal?.kind ?? 'newWords', target: String(goal?.target ?? 300), days: [...(goal?.daysOfWeek ?? [1, 2, 3, 4, 5])], dueTime: goal?.dueTime ?? '20:00' };
}
export interface GoalEditorProps {
  projectId: string; goal: GoalRecord | null; timeZone: string; onSaved(): void; onCancel(): void;
  /** Optional parent-owned draft lets a tabbed workspace remount the form without losing unsaved input. */
  draft?: GoalEditorDraft; onDraftChange?(draft: GoalEditorDraft): void;
}
export function GoalEditor({ projectId, goal, timeZone, onSaved, onCancel, draft, onDraftChange }: GoalEditorProps) {
  const [localDraft, setLocalDraft] = useState(() => makeGoalEditorDraft(goal));
  const { kind, target, days, dueTime } = draft ?? localDraft;
  const change = (patch: Partial<GoalEditorDraft>) => {
    const next = { ...(draft ?? localDraft), ...patch };
    if (onDraftChange) onDraftChange(next);
    else setLocalDraft(next);
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hint = KIND_HINTS[kind];
  const grace = useApp().settings['haunting.thresholds'].graceHours;
  async function save() {
    setBusy(true); setError(null);
    try {
      const n = kind === 'explicit' ? 1 : Number(target);
      await call('haunting:saveGoal', { id: goal?.id, projectId, kind, target: n, daysOfWeek: days, dueTime, expectedRevision: goal?.revision });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the goal');
      setBusy(false);
    }
  }
  return (
    <form className="pp-goal-form" aria-label={goal ? 'Edit goal' : 'New goal'} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="field-row">
        <label htmlFor="goal-kind">Goal</label>
        <select id="goal-kind" value={kind} onChange={(e) => change({ kind: e.target.value as GoalKind })}>
          {GOAL_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
        </select>
      </div>
      {kind !== 'explicit' && (
        <div className="field-row">
          <label htmlFor="goal-target">Target ({hint.unit})</label>
          <input id="goal-target" type="number" min={1} max={1000000} step={1} value={target} onChange={(e) => change({ target: e.target.value })} />
        </div>
      )}
      <p className="pp-prefs-hint" id="goal-note">{hint.note}</p>
      <fieldset className="pp-prefs-group">
        <legend>Days</legend>
        <div className="pp-days">
          {DAYS.map((name, i) => (
            <label key={name} className="pp-day"><input type="checkbox" checked={days.includes(i)} onChange={(e) => change({ days: e.target.checked ? [...days, i].sort() : days.filter((d) => d !== i) })} /> {name}</label>
          ))}
        </div>
      </fieldset>
      <div className="field-row">
        <label htmlFor="goal-due">Due by</label>
        <input id="goal-due" type="time" value={dueTime} onChange={(e) => change({ dueTime: e.target.value })} aria-describedby="goal-zone" />
        <span id="goal-zone" className="pp-prefs-hint">Time zone: {timeZone}. A commitment counts as missed {grace} {grace === 1 ? 'hour' : 'hours'} after this time (change in Preferences).</span>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="submit" disabled={busy || days.length === 0}>Save goal</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
