// Plunder & Prose haunting-state model. PURE: no clock, no storage, no DOM. Every function takes `now` (epoch ms) and, where it matters, an
// IANA time zone, so tests and the UI share one answer. Documented in docs/HAUNTING_MODEL.md. Nothing here reads or changes manuscript content.

// ---------- Atmosphere ----------
export const ATMOSPHERE_LEVELS = ['candlelight', 'haunted', 'cursed'] as const;
export type AtmosphereLevel = (typeof ATMOSPHERE_LEVELS)[number];
export interface AtmospherePrefs {
  level: AtmosphereLevel;
  ambience: boolean;
  characterSounds: boolean;
  jumpScares: boolean;
}
/** Sounds and scares default OFF. The default level is the calmest. */
export const DEFAULT_ATMOSPHERE: AtmospherePrefs = { level: 'candlelight', ambience: false, characterSounds: false, jumpScares: false };
export const isAtmosphereLevel = (v: unknown): v is AtmosphereLevel => typeof v === 'string' && (ATMOSPHERE_LEVELS as readonly string[]).includes(v);

export interface AtmosphereGates {
  /** Soft background ambience (e.g. creaking timber, water). Allowed at any level, only when switched on. */
  ambience: boolean;
  /** Character sounds (librarian shriek, ghost whispers). Needs Haunted or Cursed AND the switch. */
  characterSounds: boolean;
  /** Jump scares: ONLY at Cursed AND explicitly enabled. */
  jumpScares: boolean;
  /** Reduced motion keeps every effect static (no movement, no flashing); scares, when allowed, become a still frame. */
  staticEffects: boolean;
  /** Restrained visual reactions (shadows, dimming lanterns) are available from Haunted upward. */
  hauntedVisuals: boolean;
}
export function atmosphereGates(prefs: AtmospherePrefs, reducedMotion: boolean): AtmosphereGates {
  const spooky = prefs.level !== 'candlelight';
  return {
    ambience: prefs.ambience,
    characterSounds: spooky && prefs.characterSounds,
    jumpScares: prefs.level === 'cursed' && prefs.jumpScares === true,
    staticEffects: reducedMotion,
    hauntedVisuals: spooky
  };
}
export function isAtmospherePrefs(v: unknown): v is AtmospherePrefs {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return isAtmosphereLevel(o.level) && typeof o.ambience === 'boolean' && typeof o.characterSounds === 'boolean' && typeof o.jumpScares === 'boolean';
}

// ---------- Project decay ----------
export const DECAY_STAGES = ['fresh', 'tarnished', 'mouldy', 'haunted'] as const;
export type DecayStage = (typeof DECAY_STAGES)[number];
const stageIndex = (s: DecayStage): number => DECAY_STAGES.indexOf(s);

export interface DecayThresholds {
  /** Days without meaningful activity before each stage. Must increase. */
  idleTarnishedDays: number;
  idleMouldyDays: number;
  idleHauntedDays: number;
  /** Missed scheduled commitments (since the last restore) that reach each stage. Must increase. */
  missedTarnished: number;
  missedMouldy: number;
  missedHaunted: number;
  /** Hours after a due time before a missed commitment counts. */
  graceHours: number;
}
/** Documented defaults: gentle. A weekly writer is tarnished after 3 idle days, haunted after 3 weeks. */
export const DEFAULT_DECAY_THRESHOLDS: DecayThresholds = {
  idleTarnishedDays: 3, idleMouldyDays: 7, idleHauntedDays: 21,
  missedTarnished: 1, missedMouldy: 3, missedHaunted: 6,
  graceHours: 3
};
export function isDecayThresholds(v: unknown): v is DecayThresholds {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  const num = (k: string, lo: number, hi: number): number | null => {
    const x = o[k];
    return typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : null;
  };
  const t = num('idleTarnishedDays', 0.5, 365), m = num('idleMouldyDays', 0.5, 365), h = num('idleHauntedDays', 0.5, 365);
  const a = num('missedTarnished', 1, 100), b = num('missedMouldy', 1, 100), c = num('missedHaunted', 1, 100);
  return t !== null && m !== null && h !== null && a !== null && b !== null && c !== null && num('graceHours', 0, 72) !== null
    && t < m && m < h && a < b && b < c;
}

export const GOAL_KINDS = ['newWords', 'focusedWriting', 'editing', 'research', 'explicit'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export const isGoalKind = (v: unknown): v is GoalKind => typeof v === 'string' && (GOAL_KINDS as readonly string[]).includes(v);

/** What counts as meaningful activity. `sessionCompleted` is the explicit "I did my session" restore. */
export const ACTIVITY_KINDS = ['wordsAdded', 'focusedMinutes', 'edit', 'research', 'sessionCompleted'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export const isActivityKind = (v: unknown): v is ActivityKind => typeof v === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(v);

export interface ActivityEvent {
  kind: ActivityKind;
  /** UTC ISO timestamp. */
  at: string;
  /** wordsAdded: words; focusedMinutes: minutes; edit/research: units of work (>= 0); sessionCompleted: 0. Net word loss is never recorded as negative: editing counts. */
  amount: number;
  /** For sessionCompleted: the goal it completes, or null for any. */
  goalId?: string | null;
}
export interface Goal {
  id: string;
  kind: GoalKind;
  /** newWords: words per occurrence; focusedWriting: minutes; editing/research: events; explicit: ignored (1). */
  target: number;
  /** 0 = Sunday ... 6 = Saturday, in the evaluation time zone. */
  daysOfWeek: number[];
  /** Local due time "HH:MM". */
  dueTime: string;
  /** UTC ISO. Occurrences before this instant never count. */
  createdAt: string;
  archivedAt?: string | null;
}
export interface DecayProject {
  status: 'draft' | 'inProgress' | 'completed' | 'archived';
  /** UTC ISO when the user put the project on hold, or null. */
  pausedAt: string | null;
  createdAt: string;
}
export interface DecayResult {
  stage: DecayStage;
  /** Why: 'paused' | 'archived' | 'fresh' | 'idle' | 'missed'. */
  reason: 'paused' | 'archived' | 'fresh' | 'idle' | 'missed';
  lastActivityAt: string;
  idleDays: number;
  missedCommitments: number;
  /** UTC ISO of the most recent missed due time, if any. */
  lastMissedAt: string | null;
}

const DAY = 86_400_000;
const parse = (iso: string): number => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

// ----- time zone helpers (Intl only; no dependency) -----
export function localParts(ms: number, timeZone: string): { y: number; m: number; d: number; hh: number; mm: number; dow: number } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday!);
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: Number(p.hour), mm: Number(p.minute), dow };
}
const dateKey = (ms: number, tz: string): string => { const p = localParts(ms, tz); return `${p.y}-${p.m}-${p.d}`; };
/** UTC ms of a wall-clock time in a zone. Settles on the later instant in a DST fold and shifts forward over a gap. */
export function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): number {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess;
  for (let i = 0; i < 3; i++) {
    const p = localParts(t, timeZone);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    const diff = guess - shown;
    if (diff === 0) break;
    t += diff;
  }
  return t;
}
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
export const isDueTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** A commitment is met by activity on the same LOCAL calendar day as its due time. */
function occurrenceMet(goal: Goal, dayKey: string, events: ActivityEvent[], tz: string): boolean {
  const sameDay = events.filter((e) => dateKey(parse(e.at), tz) === dayKey);
  const sum = (k: ActivityKind): number => sameDay.filter((e) => e.kind === k).reduce((a, e) => a + Math.max(0, e.amount), 0);
  const completed = sameDay.some((e) => e.kind === 'sessionCompleted' && (e.goalId == null || e.goalId === goal.id));
  if (completed) return true; // explicit completion satisfies any goal kind, for activity that cannot be measured reliably
  switch (goal.kind) {
    case 'newWords': return sum('wordsAdded') >= Math.max(1, goal.target);
    case 'focusedWriting': return sum('focusedMinutes') >= Math.max(1, goal.target);
    // Editing: any recorded edit work meets it. Net word loss from productive editing is not failure.
    case 'editing': return sum('edit') >= Math.max(1, goal.target) || sum('wordsAdded') > 0;
    case 'research': return sum('research') >= Math.max(1, goal.target);
    case 'explicit': return false;
  }
}

/** Longest look-back for scheduled commitments, so an old project never walks years of days. */
export const MAX_LOOKBACK_DAYS = 60;

export function evaluateDecay(
  input: { project: DecayProject; events: ActivityEvent[]; goals: Goal[]; now: number; timeZone: string; thresholds?: DecayThresholds }
): DecayResult {
  const th = input.thresholds ?? DEFAULT_DECAY_THRESHOLDS;
  const { project, now, timeZone: tz } = input;
  const events = input.events.filter((e) => parse(e.at) <= now);
  let last = parse(project.createdAt);
  for (const e of events) last = Math.max(last, parse(e.at));
  const base: Omit<DecayResult, 'stage' | 'reason'> = {
    lastActivityAt: new Date(last).toISOString(), idleDays: Math.max(0, (now - last) / DAY), missedCommitments: 0, lastMissedAt: null
  };
  if (project.status === 'archived') return { ...base, stage: 'fresh', reason: 'archived' };
  if (project.pausedAt) return { ...base, stage: 'fresh', reason: 'paused' };

  // Session completion restores: commitments before the latest completion no longer count.
  let restore = parse(project.createdAt);
  for (const e of events) if (e.kind === 'sessionCompleted') restore = Math.max(restore, parse(e.at));

  let missed = 0, lastMissed = 0;
  const from = Math.max(restore, now - MAX_LOOKBACK_DAYS * DAY);
  for (const goal of input.goals) {
    if (goal.archivedAt) continue;
    const created = parse(goal.createdAt);
    const [hh, mm] = goal.dueTime.split(':').map(Number) as [number, number];
    // Walk local calendar days from the start of the window to today.
    const start = localParts(Math.max(from, created), tz);
    let y = start.y, m = start.m, d = start.d;
    for (let guard = 0; guard < MAX_LOOKBACK_DAYS + 3; guard++) {
      const due = zonedToUtc(y, m, d, hh, mm, tz);
      if (due > now) break;
      const dow = localParts(due, tz).dow;
      if (goal.daysOfWeek.includes(dow) && due > created && due > restore && due + th.graceHours * 3_600_000 <= now) {
        if (!occurrenceMet(goal, `${y}-${m}-${d}`, events, tz)) { missed++; lastMissed = Math.max(lastMissed, due); }
      }
      const next = new Date(Date.UTC(y, m - 1, d + 1));
      y = next.getUTCFullYear(); m = next.getUTCMonth() + 1; d = next.getUTCDate();
    }
  }

  const idleStage: DecayStage = base.idleDays >= th.idleHauntedDays ? 'haunted' : base.idleDays >= th.idleMouldyDays ? 'mouldy' : base.idleDays >= th.idleTarnishedDays ? 'tarnished' : 'fresh';
  const missStage: DecayStage = missed >= th.missedHaunted ? 'haunted' : missed >= th.missedMouldy ? 'mouldy' : missed >= th.missedTarnished ? 'tarnished' : 'fresh';
  const stage = stageIndex(idleStage) >= stageIndex(missStage) ? idleStage : missStage;
  const reason = stage === 'fresh' ? 'fresh' : stage === idleStage ? 'idle' : 'missed';
  return { ...base, stage, reason, missedCommitments: missed, lastMissedAt: lastMissed ? new Date(lastMissed).toISOString() : null };
}

// ---------- Emblem decay ----------
export const EMBLEM_STAGES = ['bright', 'tarnished', 'seeping'] as const;
export type EmblemStage = (typeof EMBLEM_STAGES)[number];
/** Days since the last app activity. Restrained: the emblem never goes beyond light green seepage. */
export const DEFAULT_EMBLEM_DAYS = { tarnished: 5, seeping: 14 } as const;
export function evaluateEmblem(input: { lastActiveAt: string | null; now: number; enabled: boolean; days?: { tarnished: number; seeping: number } }): EmblemStage {
  if (!input.enabled || !input.lastActiveAt) return 'bright'; // first run, or the user switched it off
  const days = input.days ?? DEFAULT_EMBLEM_DAYS;
  const idle = (input.now - parse(input.lastActiveAt)) / DAY;
  return idle >= days.seeping ? 'seeping' : idle >= days.tarnished ? 'tarnished' : 'bright';
}

// ---------- Challenge pause reducer ("Read before the bell") ----------
export const PAUSE_REASONS = ['blur', 'sleep', 'dialog', 'refuge', 'whale', 'user'] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];
export interface ChallengeState {
  status: 'idle' | 'running' | 'completed' | 'cancelled';
  /** Active time only: time spent paused is never counted. */
  elapsedMs: number;
  lastAt: number;
  /** Per reason; dialogs may stack, the others are 0 or 1. */
  pauses: Record<PauseReason, number>;
}
export type ChallengeEvent =
  | { type: 'start'; at: number }
  | { type: 'pause'; reason: PauseReason; at: number }
  | { type: 'resume'; reason: PauseReason; at: number }
  | { type: 'complete'; at: number }
  | { type: 'cancel'; at: number };
export const INITIAL_CHALLENGE: ChallengeState = { status: 'idle', elapsedMs: 0, lastAt: 0, pauses: { blur: 0, sleep: 0, dialog: 0, refuge: 0, whale: 0, user: 0 } };
export const activePauseReasons = (s: ChallengeState): PauseReason[] => PAUSE_REASONS.filter((r) => s.pauses[r] > 0);
/** Timing and escalation advance only while running with no pause reason. */
export const isChallengeTicking = (s: ChallengeState): boolean => s.status === 'running' && activePauseReasons(s).length === 0;
export function challengeElapsed(s: ChallengeState, now: number): number {
  return s.elapsedMs + (isChallengeTicking(s) ? Math.max(0, now - s.lastAt) : 0);
}
export function challengeReducer(s: ChallengeState, e: ChallengeEvent): ChallengeState {
  if (e.type === 'start') return { ...INITIAL_CHALLENGE, status: 'running', lastAt: e.at };
  if (s.status !== 'running') return s; // finished or idle challenges ignore everything else
  const advanced: ChallengeState = { ...s, elapsedMs: challengeElapsed(s, e.at), lastAt: Math.max(s.lastAt, e.at) };
  switch (e.type) {
    case 'pause': {
      const n = e.reason === 'dialog' ? s.pauses.dialog + 1 : 1;
      return { ...advanced, pauses: { ...s.pauses, [e.reason]: n } };
    }
    case 'resume':
      return { ...advanced, pauses: { ...s.pauses, [e.reason]: Math.max(0, s.pauses[e.reason] - 1) } };
    case 'complete': return { ...advanced, status: 'completed' };
    case 'cancel': return { ...advanced, status: 'cancelled' };
  }
}

// ---------- Records exchanged with the main process ----------
export interface GoalRecord extends Goal { projectId: string; updatedAt: string; revision: number }
export interface ProjectDecayView extends DecayResult { projectId: string; paused: boolean }
export interface GoalSaveRequest { id?: string; projectId: string; kind: GoalKind; target: number; daysOfWeek: number[]; dueTime: string; expectedRevision?: number }
export interface HauntingOverview {
  /** UTC ISO of the evaluation. */
  now: string;
  /** The resolved IANA zone goal schedules were evaluated in. */
  timeZone: string;
  projects: ProjectDecayView[];
  emblem: EmblemStage;
}

// ---------- Presentation helpers (pure) ----------
export const STAGE_LABELS: Record<DecayStage, string> = { fresh: 'Fresh', tarnished: 'Tarnished', mouldy: 'Mouldy', haunted: 'Haunted' };
/** A project needs attention (the neglected-project actions are offered) from `tarnished` upward. Holds and archives are always `fresh`. */
export const isNeglected = (stage: DecayStage): boolean => stageIndex(stage) >= stageIndex('tarnished');
/** Text for the stage so it is never conveyed by colour alone. Visual only: nothing about the manuscript changes. */
export function describeDecay(v: Pick<ProjectDecayView, 'stage' | 'reason' | 'idleDays' | 'missedCommitments'>): string {
  if (v.reason === 'paused') return 'On hold. The cover will not decay.';
  if (v.reason === 'archived') return 'Archived. The cover will not decay.';
  if (v.stage === 'fresh') return 'Fresh.';
  const days = Math.floor(v.idleDays);
  const idle = `${days} ${days === 1 ? 'day' : 'days'} since your last session`;
  const missed = `${v.missedCommitments} missed ${v.missedCommitments === 1 ? 'commitment' : 'commitments'}`;
  return `${STAGE_LABELS[v.stage]}: ${v.reason === 'missed' ? missed : idle}.`;
}
