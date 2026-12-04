import { QUARTERMASTER_RECORDINGS } from './quartermasterVoice';

/** A short synthesized shriek for the separate reading challenge. */
const active = new Set<() => void>();
/** Silences every shriek that is still sounding (the refuge calls this when it opens). */
export function stopAllShrieks(): void { for (const stop of [...active]) stop(); }
export function playShriek(): () => void {
  const Ctx = (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!Ctx) return () => undefined;
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctx();
    const t = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.07, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    gain.connect(ctx.destination);
    for (const [type, from, to] of [['sawtooth', 640, 1500], ['triangle', 960, 2100]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(from, t);
      o.frequency.exponentialRampToValueAtTime(to, t + 0.5);
      o.connect(gain);
      o.start(t);
      o.stop(t + 0.62);
    }
  } catch { /* no audio device: the visual reaction still happens */ }
  const stop = (): void => { active.delete(stop); const c = ctx; ctx = null; if (c && c.state !== 'closed') void c.close().catch(() => undefined); };
  active.add(stop);
  return stop;
}

export type QuartermasterCue = 'welcome' | 'found' | 'banshee' | 'recovery';
export type QuartermasterEndReason = 'ended' | 'error';
let currentQuartermaster: (() => void) | null = null;

/** A locally bundled character performance. Natural completion advances the scene;
 * explicit cancellation never starts another line. The registry also honours refuge. */
export function playQuartermasterLine(cue: QuartermasterCue, onEnded?: (reason: QuartermasterEndReason) => void): () => void {
  currentQuartermaster?.();
  let voice: HTMLAudioElement | null = null;
  let safety: number | undefined, failedStart: number | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true; active.delete(stop);
    if (currentQuartermaster === stop) currentQuartermaster = null;
    window.clearTimeout(safety); window.clearTimeout(failedStart);
    if (voice) {
      voice.onended = null; voice.onerror = null; voice.pause();
      voice.removeAttribute('src'); voice.load(); voice = null;
    }
  };
  const finish = (reason: QuartermasterEndReason) => {
    if (stopped) return;
    stop();
    onEnded?.(reason);
  };
  currentQuartermaster = stop; active.add(stop);
  const recording = QUARTERMASTER_RECORDINGS[cue];
  if (!recording) {
    failedStart = window.setTimeout(() => finish('error'), 0);
    return stop;
  }
  try {
    voice = new Audio(recording);
    voice.preload = 'auto'; voice.volume = .6; voice.playbackRate = 1;
    voice.onended = () => finish('ended'); voice.onerror = () => finish('error');
    safety = window.setTimeout(() => finish('error'), 10000);
    void voice.play().catch(() => finish('error'));
  } catch { failedStart = window.setTimeout(() => finish('error'), 0); }
  return stop;
}

/** Kept for callers that only need the banshee performance. No oscillator is mixed in. */
export function playBansheeReply(onEnded?: (reason: QuartermasterEndReason) => void): () => void {
  return playQuartermasterLine('banshee', onEnded);
}
