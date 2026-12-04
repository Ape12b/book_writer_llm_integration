export const MEDITATION_DURATIONS = [1, 5, 15, 'Timeless'] as const;
export type MeditationDuration = typeof MEDITATION_DURATIONS[number];
export function meditationPlan(duration: MeditationDuration) {
  if (duration === 'Timeless') return { total: null, opening: 90, silence: null, closing: 0, track: 'timeless' } as const;
  const opening = duration <= 3 ? 30 : 75, closing = duration <= 3 ? 20 : 45;
  return { total: duration * 60, opening, silence: duration * 60 - opening - closing, closing, track: String(duration) };
}
export function meditationElapsed(start: number, pausedAt: number, now: number, total: number | null): number {
  const elapsed = Math.max(0, pausedAt + (now - start) / 1000);
  return total === null ? elapsed : Math.min(total, elapsed);
}
