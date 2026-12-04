// Goals, per-project hold and meaningful activity for the haunting model (docs/HAUNTING_MODEL.md). Small habit records, never manuscript content.
// The decay stage itself is NOT stored: it is computed from these rows with the pure domain function, so it can never go stale or be wrong-and-saved.
import { randomUUID } from 'node:crypto';
import {
  AppError, DEFAULT_DECAY_THRESHOLDS, evaluateDecay, isActivityKind, isDueTime, isGoalKind, isUuid,
  type ActivityEvent, type ActivityKind, type DecayThresholds, type GoalKind, type GoalRecord, type ProjectDecayView
} from '@nocturne/domain';
import { type Db, type Row, all, get, now as nowIso, run, transaction } from './db';

export type { GoalRecord, ProjectDecayView };
export interface GoalInput {
  id?: string;
  projectId: string;
  kind: GoalKind;
  target: number;
  daysOfWeek: number[];
  dueTime: string;
  /** Required when updating: a stale editor cannot overwrite a newer goal. */
  expectedRevision?: number;
  /** UTC ISO creation/update time. Defaults to the real clock; the command layer passes its injectable clock. */
  at?: string;
}
export interface RecordActivityInput {
  projectId: string;
  kind: ActivityKind;
  amount?: number;
  goalId?: string | null;
  /** UTC ISO. Defaults to the clock; tests pass it. */
  at?: string;
}

/** Repeated saves of the same kind within this window add to one row, so autosave does not write a row per keystroke burst. */
export const ACTIVITY_COALESCE_MS = 5 * 60_000;
const MAX_TARGET = 1_000_000;

const rowToGoal = (r: Row): GoalRecord => ({
  id: r.id as string, projectId: r.project_id as string, kind: r.kind as GoalKind, target: Number(r.target),
  daysOfWeek: (r.days_of_week as string).split(',').filter((x) => x !== '').map(Number), dueTime: r.due_time as string,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string, archivedAt: (r.archived_at as string | null) ?? null, revision: Number(r.revision)
});

export class HauntingRepository {
  constructor(private readonly db: Db) {}

  private requireProject(projectId: string): Row {
    if (!isUuid(projectId)) throw new AppError('VALIDATION', 'Invalid project');
    const p = get(this.db, 'SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL', projectId);
    if (!p) throw new AppError('NOT_FOUND', 'Project not found');
    return p;
  }

  listGoals(projectId: string, includeArchived = false): GoalRecord[] {
    return all(this.db, `SELECT * FROM project_goals WHERE project_id = ? ${includeArchived ? '' : 'AND archived_at IS NULL'} ORDER BY created_at, id`, projectId).map(rowToGoal);
  }

  saveGoal(input: GoalInput): GoalRecord {
    this.requireProject(input.projectId);
    if (!isGoalKind(input.kind)) throw new AppError('VALIDATION', 'Invalid goal kind');
    if (!Number.isInteger(input.target) || input.target < 1 || input.target > MAX_TARGET) throw new AppError('VALIDATION', 'Invalid goal target');
    const days = [...new Set(input.daysOfWeek)].sort();
    if (days.length === 0 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new AppError('VALIDATION', 'Choose at least one day of the week');
    if (!isDueTime(input.dueTime)) throw new AppError('VALIDATION', 'Invalid due time');
    return transaction(this.db, () => {
      const ts = input.at ?? nowIso();
      if (!input.id) {
        const id = randomUUID();
        run(this.db, `INSERT INTO project_goals (id,project_id,kind,target,days_of_week,due_time,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,?,?,1)`,
          id, input.projectId, input.kind, input.target, days.join(','), input.dueTime, ts, ts);
        return rowToGoal(get(this.db, 'SELECT * FROM project_goals WHERE id = ?', id)!);
      }
      const cur = get(this.db, 'SELECT * FROM project_goals WHERE id = ? AND project_id = ?', input.id, input.projectId);
      if (!cur) throw new AppError('NOT_FOUND', 'Goal not found');
      if (input.expectedRevision !== Number(cur.revision)) throw new AppError('CONFLICT', 'This goal changed elsewhere', { current: Number(cur.revision) });
      run(this.db, `UPDATE project_goals SET kind=?, target=?, days_of_week=?, due_time=?, updated_at=?, revision=revision+1 WHERE id=?`,
        input.kind, input.target, days.join(','), input.dueTime, ts, input.id);
      return rowToGoal(get(this.db, 'SELECT * FROM project_goals WHERE id = ?', input.id)!);
    });
  }

  /** Goals are archived, not deleted, so a past commitment is still explainable. */
  archiveGoal(projectId: string, goalId: string): void {
    this.requireProject(projectId);
    const changes = run(this.db, 'UPDATE project_goals SET archived_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND project_id = ? AND archived_at IS NULL', nowIso(), nowIso(), goalId, projectId);
    if (changes === 0) throw new AppError('NOT_FOUND', 'Goal not found');
  }

  pausedAt(projectId: string): string | null {
    const r = get(this.db, 'SELECT paused_at FROM project_hold WHERE project_id = ?', projectId);
    return r ? (r.paused_at as string) : null;
  }

  /** Puts a project on hold, or takes it off hold. Taking it off counts as a fresh start (it records a session completion), so it does not return already decayed. */
  setPaused(projectId: string, paused: boolean, at: string = nowIso()): void {
    this.requireProject(projectId);
    transaction(this.db, () => {
      if (paused) run(this.db, 'INSERT INTO project_hold (project_id, paused_at) VALUES (?, ?) ON CONFLICT(project_id) DO NOTHING', projectId, at);
      else if (this.pausedAt(projectId)) {
        run(this.db, 'DELETE FROM project_hold WHERE project_id = ?', projectId);
        this.recordActivity({ projectId, kind: 'sessionCompleted', amount: 0, at });
      }
    });
  }

  recordActivity(input: RecordActivityInput): void {
    this.requireProject(input.projectId);
    if (!isActivityKind(input.kind)) throw new AppError('VALIDATION', 'Invalid activity kind');
    // Negative or fractional amounts are clamped: net word loss from productive editing is not failure and is not stored as negative words.
    const amount = Number.isFinite(input.amount) ? Math.min(MAX_TARGET, Math.max(0, Math.trunc(input.amount!))) : 0;
    const at = input.at ?? nowIso();
    if (!Number.isFinite(Date.parse(at))) throw new AppError('VALIDATION', 'Invalid time');
    if (input.goalId != null && !isUuid(input.goalId)) throw new AppError('VALIDATION', 'Invalid goal');
    transaction(this.db, () => {
      if (input.kind !== 'sessionCompleted') {
        const last = get(this.db, 'SELECT id, amount, occurred_at FROM activity_events WHERE project_id = ? AND kind = ? ORDER BY occurred_at DESC LIMIT 1', input.projectId, input.kind);
        if (last && Math.abs(Date.parse(at) - Date.parse(last.occurred_at as string)) <= ACTIVITY_COALESCE_MS) {
          run(this.db, 'UPDATE activity_events SET amount = amount + ?, occurred_at = MAX(occurred_at, ?) WHERE id = ?', amount, at, last.id as string);
          return;
        }
      }
      run(this.db, 'INSERT INTO activity_events (id, project_id, kind, amount, goal_id, occurred_at) VALUES (?,?,?,?,?,?)',
        randomUUID(), input.projectId, input.kind, amount, input.goalId ?? null, at);
    });
  }

  listActivity(projectId: string, sinceIso?: string): ActivityEvent[] {
    return all(this.db, 'SELECT kind, amount, goal_id, occurred_at FROM activity_events WHERE project_id = ? AND occurred_at >= ? ORDER BY occurred_at',
      projectId, sinceIso ?? '').map((r) => ({ kind: r.kind as ActivityKind, amount: Number(r.amount), goalId: (r.goal_id as string | null) ?? null, at: r.occurred_at as string }));
  }

  /** Decay of one project at `now` (epoch ms, injected). Reads only these tables and the project row. */
  evaluate(projectId: string, now: number, timeZone: string, thresholds: DecayThresholds = DEFAULT_DECAY_THRESHOLDS): ProjectDecayView {
    const p = this.requireProject(projectId);
    const pausedAt = this.pausedAt(projectId);
    // Nothing older than the look-back window (plus a margin) can change a stage except the newest activity, which is always read.
    const events = this.listActivity(projectId, new Date(now - 90 * 86_400_000).toISOString());
    const newest = get(this.db, 'SELECT kind, amount, goal_id, occurred_at FROM activity_events WHERE project_id = ? ORDER BY occurred_at DESC LIMIT 1', projectId);
    if (newest && !events.some((e) => e.at === (newest.occurred_at as string))) {
      events.push({ kind: newest.kind as ActivityKind, amount: Number(newest.amount), goalId: (newest.goal_id as string | null) ?? null, at: newest.occurred_at as string });
    }
    const result = evaluateDecay({
      project: { status: p.status as 'draft' | 'inProgress' | 'completed' | 'archived', pausedAt, createdAt: p.created_at as string },
      events, goals: this.listGoals(projectId), now, timeZone, thresholds
    });
    return { ...result, projectId, paused: pausedAt !== null };
  }

  evaluateAll(now: number, timeZone: string, thresholds?: DecayThresholds): ProjectDecayView[] {
    return all(this.db, 'SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC').map((r) => this.evaluate(r.id as string, now, timeZone, thresholds));
  }
}
