// Pure rules for "Read before the bell" (no DOM, no timers, no clock). The pause/tick state itself is `challengeReducer` in @nocturne/domain;
// this file decides what the challenge measures, when it is won or missed, how dark the room gets and which reaction is allowed.
import type { AtmosphereGates } from '@nocturne/domain';
/** What the bell can honestly observe: how long the book stayed open and in view, and how far the reader says the reader has got. */
export const MEASURE_NOTE = 'The bell only sees how long the window stayed open and how far the reader says you have got. It cannot tell whether you read or understood anything.';
export const LIMIT_MINUTES = [5, 10, 15, 25] as const;
/** Checkpoint targets: how many more percent of the book to reach. */
export const TARGET_STEPS = [5, 10, 25] as const;
/** A gap between two ticks longer than this is treated as sleep or a stalled app, not as reading time. */
export const CLOCK_GAP_MS = 30_000;
export type ChallengeSetup =
  | { kind: 'timed'; limitMs: number }
  | { kind: 'checkpoint'; limitMs: number; startProgress: number; targetProgress: number };
export type Verdict = 'running' | 'completed' | 'missed';
const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
/** A checkpoint target `stepPercent` further on than where the reader is now (never beyond the end of the book). */
export function checkpointSetup(limitMinutes: number, startProgress: number, stepPercent: number): ChallengeSetup {
  const start = clamp01(startProgress);
  return { kind: 'checkpoint', limitMs: limitMinutes * 60_000, startProgress: start, targetProgress: Math.min(1, Math.round((start + stepPercent / 100) * 10_000) / 10_000) };
}
export const timedSetup = (limitMinutes: number): ChallengeSetup => ({ kind: 'timed', limitMs: limitMinutes * 60_000 });
/** 0 (just started) to 1 (the bell). Active time only. */
export const pressure = (activeMs: number, limitMs: number): number => (limitMs > 0 ? clamp01(activeMs / limitMs) : 1);
/** Timed: done when the interval ends. Checkpoint: done as soon as the target position is reached, missed when the interval ends first. */
export function judge(setup: ChallengeSetup, activeMs: number, furthest: number): Verdict {
  if (setup.kind === 'checkpoint' && furthest >= setup.targetProgress - 1e-9) return 'completed';
  if (activeMs >= setup.limitMs) return setup.kind === 'timed' ? 'completed' : 'missed';
  return 'running';
}
/** How threatening the room is, 0 to 1. Getting closer to a checkpoint eases it, so progress is visibly rewarded. */
export function dread(setup: ChallengeSetup, activeMs: number, furthest: number): number {
  const p = pressure(activeMs, setup.limitMs);
  if (setup.kind === 'timed') return p;
  const span = setup.targetProgress - setup.startProgress;
  const reached = span > 0 ? clamp01((furthest - setup.startProgress) / span) : 1;
  return clamp01(p * (1 - 0.5 * reached));
}
/** 0 calm, 1 first shadows, 2 closer, 3 at the edge of the page (never over the text). */
export const stageOf = (d: number): 0 | 1 | 2 | 3 => (d < 0.25 ? 0 : d < 0.5 ? 1 : d < 0.75 ? 2 : 3);
/** Lantern light, 1 (full) down to 0.4: dimmer, never dark. */
export const lanternLight = (d: number): number => 1 - 0.6 * clamp01(d);
export type Reaction = 'notice' | 'restrained' | 'scare';
/** What a MISSED checkpoint may do. The scare is only possible when the shared gates say Cursed and explicitly enabled. */
export function reactionFor(gates: Pick<AtmosphereGates, 'hauntedVisuals' | 'jumpScares'>): Reaction {
  if (gates.jumpScares) return 'scare';
  return gates.hauntedVisuals ? 'restrained' : 'notice';
}
/** Candlelight shows no dimming and no shadows, only the calm timer. */
export const showsHauntedVisuals = (gates: Pick<AtmosphereGates, 'hauntedVisuals'>): boolean => gates.hauntedVisuals;
/** Whether the time between two ticks must be treated as sleep (or a clock that ran backwards, which adds nothing). */
export function gapKind(prevTick: number, now: number, thresholdMs = CLOCK_GAP_MS): 'none' | 'sleep' | 'backwards' {
  if (now < prevTick) return 'backwards';
  return now - prevTick > thresholdMs ? 'sleep' : 'none';
}
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
export const percent = (p: number): string => `${Math.round(clamp01(p) * 100)}%`;
