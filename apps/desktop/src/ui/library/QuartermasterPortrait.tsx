import { useEffect, useRef, useState } from 'react';
import { QuartermasterEffects } from './QuartermasterEffects';
import {
  canReuseQuartermasterHold, QUARTERMASTER_CLIPS, QUARTERMASTER_DISSOLVE_MS,
  QUARTERMASTER_IDLE_HOLD_MS, QUARTERMASTER_NEUTRAL_POSE, QUARTERMASTER_SETTLE_MS,
  quartermasterHoldRemaining, type QuartermasterClip, type QuartermasterPlayback
} from './quartermasterVideo';
import './quartermaster-video.css';

type Props = {
  playback: QuartermasterPlayback;
  muted: boolean;
  paused: boolean;
  pointing: boolean;
  onComplete(playback: QuartermasterPlayback): void;
  onFailure?(playback: QuartermasterPlayback): void;
};
type Composition =
  | { kind: 'neutral' }
  | { kind: 'live'; clip: QuartermasterClip }
  | { kind: 'settling'; started: number; token: number; settled(): void }
  | { kind: 'dissolve'; clip: QuartermasterClip; started: number; token: number };
const CLIPS = Object.keys(QUARTERMASTER_CLIPS) as QuartermasterClip[];
const WIDTH = 720, HEIGHT = 1280;

/** Each reaction joins through one exact shared pose, held for two seconds.
 * The persistent opaque canvas prevents loading blanks or a mid-fade snap;
 * all native clip players remain mounted and preloaded behind it. */
export function QuartermasterPortrait({ playback, muted, paused, pointing, onComplete, onFailure }: Props) {
  const players = useRef<Partial<Record<QuartermasterClip, HTMLVideoElement | null>>>({});
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const neutralImage = useRef<HTMLImageElement | null>(null);
  const snapshot = useRef<HTMLCanvasElement | null>(null);
  const composition = useRef<Composition>({ kind: 'neutral' });
  const active = useRef<QuartermasterClip | null>(null);
  const previousRequest = useRef<QuartermasterPlayback | null>(null);
  const completedRequest = useRef<QuartermasterPlayback | null>(null);
  const neutralSince = useRef<number | null>(null);
  const generation = useRef(0);
  const leases = useRef<Partial<Record<QuartermasterClip, number>>>({});
  const finish = useRef(onComplete); finish.current = onComplete;
  const failure = useRef(onFailure); failure.current = onFailure;
  const volume = useRef(muted); volume.current = muted;
  const silent = useRef(false);
  const draw = useRef<(() => void) | null>(null);
  const [visible, setVisible] = useState<QuartermasterClip | 'neutral' | null>(null);
  const [transition, setTransition] = useState('loading');
  const [holdStarted, setHoldStarted] = useState<number | null>(null);

  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext('2d', { alpha: false });
    if (!surface || !context) return;
    if (!snapshot.current) {
      snapshot.current = document.createElement('canvas');
      snapshot.current.width = WIDTH; snapshot.current.height = HEIGHT;
    }
    let frame = 0;
    const paintNeutral = () => {
      const image = neutralImage.current;
      if (!image?.complete || !image.naturalWidth) return;
      context.globalAlpha = 1; context.drawImage(image, 0, 0, WIDTH, HEIGHT);
    };
    const paint = () => {
      const current = composition.current;
      if (current.kind === 'neutral') { paintNeutral(); return; }
      try {
        if (current.kind === 'settling') {
          const image = neutralImage.current;
          if (!image?.complete || !image.naturalWidth) return;
          const fraction = Math.min(1, Math.max(0, (performance.now() - current.started) / QUARTERMASTER_SETTLE_MS));
          const alpha = fraction * fraction * (3 - 2 * fraction);
          context.globalAlpha = 1; context.drawImage(snapshot.current!, 0, 0);
          context.globalAlpha = alpha; context.drawImage(image, 0, 0, WIDTH, HEIGHT);
          context.globalAlpha = 1;
          if (fraction === 1 && generation.current === current.token) {
            composition.current = { kind: 'neutral' };
            paintNeutral(); current.settled();
          }
          return;
        }
        const video = players.current[current.clip];
        if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        if (current.kind === 'dissolve') {
          const fraction = Math.min(1, Math.max(0, (performance.now() - current.started) / QUARTERMASTER_DISSOLVE_MS));
          const alpha = fraction * fraction * (3 - 2 * fraction);
          context.globalAlpha = 1; context.drawImage(snapshot.current!, 0, 0);
          context.globalAlpha = alpha; context.drawImage(video, 0, 0, WIDTH, HEIGHT);
          context.globalAlpha = 1;
          if (fraction === 1 && generation.current === current.token) {
            composition.current = { kind: 'live', clip: current.clip };
            setTransition('steady');
          }
        } else {
          context.globalAlpha = 1; context.drawImage(video, 0, 0, WIDTH, HEIGHT);
        }
      } catch { /* Retain the last full frame if a decoder temporarily stalls. */ }
    };
    draw.current = paint;
    if (paused) { composition.current = { kind: 'neutral' }; paintNeutral(); }
    else {
      const tick = () => { paint(); frame = requestAnimationFrame(tick); };
      tick();
    }
    return () => { cancelAnimationFrame(frame); if (draw.current === paint) draw.current = null; };
  }, [paused]);

  useEffect(() => {
    for (const clip of CLIPS) {
      const player = players.current[clip];
      if (player) player.muted = muted || silent.current || clip === 'idle' || clip !== active.current;
    }
  }, [muted]);

  useEffect(() => {
    const token = ++generation.current;
    const reuseHold = canReuseQuartermasterHold(previousRequest.current, completedRequest.current, playback.clip);
    previousRequest.current = playback;
    leases.current[playback.clip] = token;
    let deadline: number | undefined, holdTimer: number | undefined, videoFrame: number | undefined;
    let begun = false, completed = false, holding = false, holdFinished = false, bridgeBegun = false;
    const incoming = players.current[playback.clip], anchor = neutralImage.current;
    const current = () => token === generation.current;
    const clearDeadline = () => { window.clearTimeout(deadline); deadline = undefined; };
    const hushAll = () => {
      for (const player of Object.values(players.current)) if (player) { player.muted = true; player.pause(); }
      active.current = null;
    };
    // A superseded request must stop speaking immediately, even while its exact
    // composite gently settles to the neutral bridge.
    draw.current?.(); hushAll();
    if (paused) {
      composition.current = { kind: 'neutral' }; neutralSince.current = null;
      setVisible(null); setTransition('paused'); setHoldStarted(null);
      return;
    }
    if (!incoming || !anchor) return;
    const fail = () => {
      if (!current() || completed) return;
      completed = true; clearDeadline(); window.clearTimeout(holdTimer); hushAll();
      if (anchor.complete && anchor.naturalWidth) {
        composition.current = { kind: 'neutral' }; draw.current?.(); setVisible('neutral');
      }
      setTransition('failed');
      if (playback.clip !== 'idle') failure.current?.(playback);
    };
    const complete = () => {
      if (!current() || completed || playback.clip === 'idle') return;
      completed = true; clearDeadline(); hushAll();
      // The encoded last frame is canonical, but draw the shared PNG itself so
      // the complete 2-second pause uses precisely one immutable picture.
      composition.current = { kind: 'neutral' }; draw.current?.(); setVisible('neutral');
      neutralSince.current = performance.now(); completedRequest.current = playback;
      setHoldStarted(neutralSince.current); setTransition('idle-hold');
      finish.current(playback);
    };
    const reveal = () => {
      if (!current()) return;
      clearDeadline(); draw.current?.();
      const surface = canvas.current, saved = snapshot.current;
      if (!surface || !saved || !surface.getContext('2d', { alpha: false })) { fail(); return; }
      saved.getContext('2d', { alpha: false })?.drawImage(surface, 0, 0);
      composition.current = { kind: 'dissolve', clip: playback.clip, started: performance.now(), token };
      active.current = playback.clip; setVisible(playback.clip);
      setTransition('dissolving'); setHoldStarted(null);
      incoming.muted = volume.current || silent.current || playback.clip === 'idle';
      const duration = Number.isFinite(incoming.duration) ? incoming.duration : 20;
      if (playback.clip !== 'idle') deadline = window.setTimeout(fail, Math.max(2000, (duration + 4) * 1000));
    };
    const start = async () => {
      if (!current() || begun || !holdFinished || incoming.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return;
      begun = true; silent.current = false; clearDeadline();
      // Repeated actions also restart at the shared first frame, after their own
      // bridge. Never seek a visible moving player back to frame zero.
      if (Math.abs(incoming.currentTime) > .001) incoming.currentTime = 0;
      incoming.loop = playback.clip === 'idle'; incoming.muted = true;
      deadline = window.setTimeout(fail, 5000);
      try { await incoming.play(); }
      catch {
        if (!current()) return;
        silent.current = true; incoming.muted = true;
        try { await incoming.play(); } catch { fail(); return; }
      }
      if (!current()) {
        if (leases.current[playback.clip] === token) incoming.pause();
        return;
      }
      if ('requestVideoFrameCallback' in incoming) videoFrame = incoming.requestVideoFrameCallback(reveal);
      else reveal();
    };
    const beginHold = () => {
      if (!current() || holding) return;
      holding = true; composition.current = { kind: 'neutral' }; draw.current?.();
      setVisible('neutral'); setTransition('idle-hold');
      const now = performance.now();
      if (!reuseHold || neutralSince.current === null) neutralSince.current = now;
      setHoldStarted(neutralSince.current);
      const remaining = quartermasterHoldRemaining(neutralSince.current, now);
      holdTimer = window.setTimeout(() => {
        if (!current()) return;
        holdFinished = true;
        if (incoming.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
          setTransition('loading'); deadline = window.setTimeout(fail, 8000);
        }
        void start();
      }, remaining);
    };
    const beginBridge = () => {
      if (!current() || bridgeBegun || !anchor.complete || !anchor.naturalWidth) return;
      bridgeBegun = true; clearDeadline();
      const surface = canvas.current, saved = snapshot.current;
      if (!surface || !saved || !surface.getContext('2d', { alpha: false })) { fail(); return; }
      if (composition.current.kind === 'neutral') { beginHold(); return; }
      draw.current?.(); saved.getContext('2d', { alpha: false })?.drawImage(surface, 0, 0);
      neutralSince.current = null;
      composition.current = { kind: 'settling', started: performance.now(), token, settled: beginHold };
      setTransition('settling'); setHoldStarted(null);
    };
    const ready = () => { if (holdFinished) void start(); };
    const anchorReady = () => beginBridge();
    anchor.addEventListener('load', anchorReady);
    anchor.addEventListener('error', fail);
    incoming.addEventListener('canplay', ready);
    incoming.addEventListener('ended', complete);
    incoming.addEventListener('error', fail);
    setTransition('loading');
    deadline = window.setTimeout(fail, 8000);
    if (incoming.error) incoming.load();
    beginBridge();
    return () => {
      generation.current++; clearDeadline(); window.clearTimeout(holdTimer);
      anchor.removeEventListener('load', anchorReady); anchor.removeEventListener('error', fail);
      incoming.removeEventListener('canplay', ready); incoming.removeEventListener('ended', complete); incoming.removeEventListener('error', fail);
      if (videoFrame !== undefined && 'cancelVideoFrameCallback' in incoming) incoming.cancelVideoFrameCallback(videoFrame);
      incoming.muted = true; incoming.pause();
    };
  }, [playback.clip, playback.id, paused]);

  useEffect(() => () => {
    generation.current++;
    for (const player of Object.values(players.current)) if (player) { player.pause(); player.muted = true; }
  }, []);

  return <div className="quartermaster-video-stage" data-video-clip={playback.clip} data-video-active={visible ?? 'poster'} data-video-transition={transition} data-neutral-hold-start={holdStarted ?? ''} data-neutral-hold-ms={QUARTERMASTER_IDLE_HOLD_MS} data-video-fallback={paused || visible === null ? 'true' : 'false'}>
    <img ref={neutralImage} className="quartermaster-video-fallback" src={QUARTERMASTER_NEUTRAL_POSE} data-pointing={pointing ? 'true' : 'false'} alt="" />
    <canvas ref={canvas} className="quartermaster-video-canvas" width={WIDTH} height={HEIGHT} aria-hidden="true" />
    {CLIPS.map(clip => <video key={clip} ref={element => { players.current[clip] = element; }} src={QUARTERMASTER_CLIPS[clip]} className="quartermaster-video-player" data-visible={visible === clip && !paused ? 'true' : 'false'} data-clip={clip} playsInline preload="auto" muted disablePictureInPicture aria-hidden="true" />)}
    <QuartermasterEffects clip={visible && visible !== 'neutral' ? visible : 'idle'} paused={paused} />
  </div>;
}
