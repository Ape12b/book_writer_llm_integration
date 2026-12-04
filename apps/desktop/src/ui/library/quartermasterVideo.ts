export const QUARTERMASTER_CLIPS = {
  idle: './hold/video/idle.mp4',
  found: './hold/video/found-neutral.mp4',
  outburst: './hold/video/outburst-neutral.mp4',
  apology: './hold/video/apology-neutral.mp4',
  invitation: './hold/video/invitation-neutral.mp4',
} as const;

export type QuartermasterClip = keyof typeof QUARTERMASTER_CLIPS;
export type QuartermasterPlayback = { clip: QuartermasterClip; id: number };
export const QUARTERMASTER_DISSOLVE_MS = 380;
export const QUARTERMASTER_SETTLE_MS = 450;
export const QUARTERMASTER_IDLE_HOLD_MS = 2000;
export const QUARTERMASTER_NEUTRAL_POSE = './hold/video/reaction-neutral.png';
/** Audited dialogue endpoints. Pose normalization uses only the silent edges;
 * the shared-pose handoff happens after the full action finishes. */
export const QUARTERMASTER_SPEECH_END: Record<Exclude<QuartermasterClip, 'idle'>, number> = {
  found: 3.24,
  outburst: 8.11,
  apology: 2.79,
  invitation: 2.71,
};
export const QUARTERMASTER_APOLOGY = 'Apologies for my ethereal outburst.';
export const QUARTERMASTER_INVITATION = 'Shall I look into the ether for your book?';
export const QUARTERMASTER_OUTBURST = 'No! I do not have it! Why must you torment me so?';

/** Invitations are a separate clip so no unavailable online promise leaks into
 * the unconditional apology. Callers supply a fresh, permission-checked result. */
export function nextQuartermasterClip(clip: QuartermasterClip, canSearchOnline: boolean): QuartermasterClip {
  if (clip === 'outburst') return 'apology';
  if (clip === 'apology' && canSearchOnline) return 'invitation';
  return 'idle';
}

export function acceptsQuartermasterEnd(current: QuartermasterPlayback, ended: QuartermasterPlayback): boolean {
  return current.id === ended.id && current.clip === ended.clip && ended.clip !== 'idle';
}

/** Normalized actions finish at their exact canonical last frame. Never advance
 * early: the requested neutral pause starts only once the video has ended. */
export function quartermasterHandoffTime(clip: QuartermasterClip, duration: number): number | null {
  if (clip === 'idle' || !Number.isFinite(duration) || duration <= 0) return null;
  return duration;
}

/** A natural sequence may count time already spent at the shared neutral pose.
 * A new search, interrupted hold or repeated reaction starts a fresh hold. */
export function canReuseQuartermasterHold(previous: QuartermasterPlayback | null, completed: QuartermasterPlayback | null, next: QuartermasterClip): boolean {
  if (!previous || !completed || previous.id !== completed.id || previous.clip !== completed.clip) return false;
  if (completed.clip === 'outburst') return next === 'apology';
  if (completed.clip === 'apology') return next === 'invitation' || next === 'idle';
  return (completed.clip === 'found' || completed.clip === 'invitation') && next === 'idle';
}

export function quartermasterHoldRemaining(since: number, now: number): number {
  return Math.max(0, Math.min(QUARTERMASTER_IDLE_HOLD_MS, QUARTERMASTER_IDLE_HOLD_MS - (now - since)));
}
