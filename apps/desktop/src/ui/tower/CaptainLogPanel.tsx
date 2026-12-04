import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { GoalKind, GoalRecord, HauntingOverview } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { Button, Panel } from '../components/Primitives';
import { HauntingContext } from '../pp/hauntingContext';
import type { TowerModuleProps } from './modules';
import { LookoutGoalsContext } from './lookoutGoals';
import './captain-log.css';

const GOAL_NAMES: Record<GoalKind, string> = {
  newWords: 'New writing', focusedWriting: 'Focused writing', editing: 'Editing', research: 'Research', explicit: 'Complete a session'
};
const GOAL_UNITS: Record<GoalKind, string> = {
  newWords: 'new words per scheduled day', focusedWriting: 'focused minutes per scheduled day', editing: 'editing saves per scheduled day', research: 'research sessions per scheduled day', explicit: 'per scheduled day'
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : 'The current records could not be loaded.';
const dateLabel = (value: string, timeZone: string): string => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Unavailable';
  try { return new Intl.DateTimeFormat(undefined, { timeZone, dateStyle:'medium', timeStyle:'short' }).format(date); }
  catch { return date.toLocaleString(); }
};

/** Current saved schedules and the existing project evaluation, without estimating historical activity. */
export function CaptainLogPanel({ projectId, projectTitle, go }: TowerModuleProps) {
  const app = useApp();
  const haunting = useContext(HauntingContext);
  const sharedGoals = useContext(LookoutGoalsContext);
  const hasSharedGoals = sharedGoals !== null;
  const [localGoals, setLocalGoals] = useState<GoalRecord[] | null>(null);
  const [overview, setOverview] = useState<HauntingOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [localGoalError, setLocalGoalError] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const request = useRef(0);
  const alive = useRef(false);
  const load = useCallback(async () => {
    const generation = ++request.current;
    setLoading(true);
    const [goalResult, overviewResult] = await Promise.allSettled([
      hasSharedGoals ? Promise.resolve(null) : call('haunting:goals', { projectId }), call('haunting:overview')
    ]);
    if (!alive.current || request.current !== generation) return;
    if (!hasSharedGoals) {
      if (goalResult.status === 'fulfilled') { setLocalGoals((goalResult.value ?? []).filter(goal => !goal.archivedAt)); setLocalGoalError(null); }
      else setLocalGoalError(errorMessage(goalResult.reason));
    }
    if (overviewResult.status === 'fulfilled') { setOverview(overviewResult.value); setOverviewError(null); }
    else setOverviewError(errorMessage(overviewResult.reason));
    setLoading(false);
  }, [projectId, hasSharedGoals]);

  useEffect(() => {
    alive.current = true;
    setLocalGoals(null); setOverview(null); setLocalGoalError(null); setOverviewError(null);
    void load();
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => { alive.current = false; request.current++; window.removeEventListener('focus', onFocus); };
  }, [load, app.dataVersion]);

  const goals = sharedGoals ? sharedGoals.goals : localGoals;
  const goalError = sharedGoals ? sharedGoals.error : localGoalError;
  const busy = loading || (sharedGoals?.loading ?? false);
  const retry = async () => { await Promise.all([load(), ...(sharedGoals ? [sharedGoals.reload()] : [])]); };
  const project = overview?.projects.find(item => item.projectId === projectId);
  const timeZone = overview?.timeZone ?? 'local';
  const adjustGoals = () => {
    haunting?.setPending({ projectId, action:'goal' });
    go(`/writing/${projectId}/manuscript`);
  };

  return <section className="captain-log" aria-labelledby="captain-log-heading" data-testid="captain-log">
    <header className="captain-log-header">
      <div><h2 id="captain-log-heading">Captain’s Log</h2><p>Current commitments and recorded project status for {projectTitle}.</p></div>
      <Button variant="secondary" data-action="captain-log-goals" onClick={adjustGoals}>Adjust goals</Button>
    </header>
    {busy && !goals && !overview && <p role="status" aria-busy="true">Reading the current project log…</p>}
    {sharedGoals?.loading && goals === null && overview && <p role="status" aria-busy="true">Reading the saved goal schedules…</p>}
    {(goalError || overviewError) && <div className="captain-log-error" role="alert">
      {goalError && <p>Writing goals could not be updated. {goalError}</p>}
      {overviewError && <p>Project status could not be updated. {overviewError}</p>}
      {(goals || overview) && <p>The last loaded records remain visible.</p>}
      <Button variant="secondary" disabled={busy} onClick={() => void retry()}>Retry</Button>
    </div>}
    {overview && <p className="captain-log-snapshot">Evaluated {dateLabel(overview.now, timeZone)} · {timeZone}</p>}
    {project && <dl className="captain-log-facts" aria-label="Current project status">
      <div><dt>Project hold</dt><dd>{project.reason === 'archived' ? 'Archived' : project.paused ? 'On hold' : 'Not on hold'}<small>{project.paused ? 'Scheduled commitments are paused while the project is on hold.' : 'Based on the current project evaluation.'}</small></dd></div>
      <div><dt>Current missed commitments</dt><dd className="captain-log-number">{project.missedCommitments.toLocaleString()}<small>Since the latest session restore, within the evaluated look-back window.{project.lastMissedAt && <> Latest due: {dateLabel(project.lastMissedAt, timeZone)}.</>}</small></dd></div>
      <div><dt>Activity baseline</dt><dd>{dateLabel(project.lastActivityAt, timeZone)}<small>Latest recorded activity; project creation is used when no activity exists.</small></dd></div>
    </dl>}
    {overview && !project && <p className="captain-log-snapshot">Current project status is not available for this manuscript.</p>}
    {goals !== null && goals.length === 0 && <Panel className="captain-log-empty">
      <h3>No writing goal configured</h3><p>Choose a word, focus, editing or research commitment in Captain’s Quarters. Your manuscript remains available without a goal.</p>
      <Button variant="primary" onClick={adjustGoals}>Set a writing goal</Button>
    </Panel>}
    {goals !== null && goals.length > 0 && <Panel className="captain-log-goals" aria-labelledby="captain-log-schedules">
      <h3 id="captain-log-schedules">Scheduled commitments</h3>
      <p className="captain-log-schedule-zone">Your saved targets and schedules; progress totals are not available here. Due times use {timeZone === 'local' ? 'the project’s local time' : timeZone}.</p>
      <ul className="captain-log-goal-list">{goals.map(goal => <li key={goal.id} data-goal-id={goal.id}>
        <div><span className="captain-log-goal-title">{GOAL_NAMES[goal.kind]}</span><span className="captain-log-goal-schedule">{goal.daysOfWeek.map(day => DAYS[day]).join(', ')} · due {goal.dueTime}</span></div>
        <div className="captain-log-goal-target"><strong>{goal.kind === 'explicit' ? 'Session' : goal.target.toLocaleString()}</strong><span>{GOAL_UNITS[goal.kind]}</span></div>
      </li>)}</ul>
    </Panel>}
    {(goals !== null || overview) && <section className="captain-log-history-note" aria-labelledby="captain-log-history">
      <h3 id="captain-log-history">No activity history to chart</h3>
      <p>A dated activity series and achieved amounts for each goal are not available in this view. Current schedules and recorded project status are shown instead; no trend or completion percentage is estimated.</p>
    </section>}
  </section>;
}
