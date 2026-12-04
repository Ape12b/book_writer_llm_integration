import { useEffect, useRef, useState } from 'react';
import './library-music.css';

type Props = { enabled: boolean; paused: boolean; ducked: boolean };
type Status = 'loading' | 'waiting' | 'playing' | 'paused' | 'off' | 'unavailable';
const MUSIC_URL = './hold/video/audio/ship-ambience.wav';

/** One room-owned, sample-looped soundtrack. Reaction changes only adjust gain;
 * they never replace the source or seek its playhead. Voice has its own player. */
export function LibraryMusic({ enabled, paused, ducked }: Props) {
  const state = useRef({ enabled, paused, ducked }); state.current = { enabled, paused, ducked };
  const engine = useRef<{ context: AudioContext; gain: GainNode; source: AudioBufferSourceNode | null; startedAt: number; duration: number } | null>(null);
  const mounted = useRef(true);
  const loading = useRef<Promise<void> | null>(null);
  const abort = useRef<AbortController | null>(null);
  const pauseTimer = useRef<number | undefined>(undefined);
  const output = useRef<HTMLSpanElement>(null);
  const [status, setStatus] = useState<Status>(enabled ? 'loading' : 'off');
  const apply = useRef<() => void>(() => {});
  const resume = useRef<() => void>(() => {});
  const load = useRef<() => void>(() => {});

  apply.current = () => {
    window.clearTimeout(pauseTimer.current);
    const audio = engine.current;
    if (!audio) { if (!state.current.enabled) setStatus('off'); return; }
    const { context, gain } = audio;
    const shouldPlay = state.current.enabled && !state.current.paused;
    const now = context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(shouldPlay ? (state.current.ducked ? .24 : .45) : 0, now + .08);
    if (!shouldPlay) {
      setStatus(state.current.enabled ? 'paused' : 'off');
      pauseTimer.current = window.setTimeout(() => {
        if (!state.current.enabled || state.current.paused) void context.suspend().catch(() => {});
      }, 100);
    } else if (!audio.source) setStatus('loading');
    else setStatus(context.state === 'running' ? 'playing' : 'waiting');
  };
  resume.current = () => {
    if (!state.current.enabled || state.current.paused) return;
    load.current();
    const audio = engine.current;
    if (audio && audio.context.state !== 'closed') {
      void audio.context.resume().then(() => { if (mounted.current) apply.current(); }, () => {
        if (mounted.current) setStatus('waiting');
      });
    }
  };
  load.current = () => {
    if (!mounted.current || loading.current || engine.current?.source || !state.current.enabled) return;
    try {
      if (!engine.current) {
        const context = new AudioContext();
        const gain = context.createGain(); gain.gain.value = 0; gain.connect(context.destination);
        engine.current = { context, gain, source: null, startedAt: 0, duration: 0 };
        context.onstatechange = () => { if (mounted.current) apply.current(); };
      }
    } catch { setStatus('unavailable'); return; }
    const audio = engine.current;
    const controller = new AbortController(); abort.current = controller;
    setStatus('loading');
    loading.current = (async () => {
      try {
        const response = await fetch(MUSIC_URL, { signal: controller.signal });
        if (!response.ok) throw new Error('Music unavailable');
        const buffer = await audio.context.decodeAudioData(await response.arrayBuffer());
        if (!mounted.current || controller.signal.aborted) return;
        const source = audio.context.createBufferSource(); source.buffer = buffer; source.loop = true;
        source.connect(audio.gain); audio.duration = buffer.duration; audio.startedAt = audio.context.currentTime;
        audio.source = source; source.start();
        apply.current();
      } catch {
        if (mounted.current && !controller.signal.aborted) setStatus('unavailable');
      } finally { if (abort.current === controller) loading.current = null; }
    })();
  };

  useEffect(() => {
    mounted.current = true;
    const interact = () => resume.current();
    window.addEventListener('pointerdown', interact, true);
    window.addEventListener('keydown', interact, true);
    const clock = window.setInterval(() => {
      const audio = engine.current;
      if (audio?.source && output.current) {
        output.current.dataset.elapsed = Math.max(0, audio.context.currentTime - audio.startedAt).toFixed(3);
        output.current.dataset.position = ((audio.context.currentTime - audio.startedAt) % audio.duration).toFixed(3);
      }
    }, 250);
    return () => {
      mounted.current = false; abort.current?.abort(); abort.current = null; loading.current = null; window.clearTimeout(pauseTimer.current);
      window.clearInterval(clock);
      window.removeEventListener('pointerdown', interact, true); window.removeEventListener('keydown', interact, true);
      const audio = engine.current; engine.current = null;
      if (audio) {
        audio.context.onstatechange = null;
        try { audio.source?.stop(); } catch { /* Already stopped. */ }
        void audio.context.close().catch(() => {});
      }
    };
  }, []);
  useEffect(() => {
    if (enabled) load.current();
    apply.current();
    if (enabled && !paused && navigator.userActivation?.hasBeenActive) resume.current();
  }, [enabled, paused, ducked]);

  return <span ref={output} className="library-music-status" data-testid="library-music" data-music-state={status} data-starts={engine.current?.source ? '1' : '0'} aria-live="polite">
    {enabled && status === 'waiting' ? 'Ambience starts with your next click.' : enabled && status === 'unavailable' ? 'Ambience is unavailable. Toggle Ambience to retry.' : ''}
  </span>;
}
