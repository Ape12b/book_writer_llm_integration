import { useEffect, useRef, useState } from 'react';
import { OceanAudio } from './audio';
import { timeLabel } from './practices';
import { meditationElapsed, meditationPlan, type MeditationDuration } from './meditationPlan';
import './meditation.css';

export function MeditationSession({ duration, reduced, onClose, backLabel = 'Back to meditation' }: { duration: MeditationDuration; reduced: boolean; onClose(): void; backLabel?: string }) {
  const plan = meditationPlan(duration);
  const frame = useRef<HTMLIFrameElement>(null), track = useRef<HTMLAudioElement | null>(null), ocean = useRef<OceanAudio | null>(null);
  const clock = useRef({ start: 0, elapsed: 0, running: false });
  const playbackGeneration = useRef(0);
  const [ready, setReady] = useState(false), [playing, setPlaying] = useState(false), [complete, setComplete] = useState(false);
  const [elapsed, setElapsed] = useState(0), [settings, setSettings] = useState(false), [message, setMessage] = useState('Preparing your meditation…');
  const [voiceLevel, setVoiceLevel] = useState(.8), [oceanLevel, setOceanLevel] = useState(.35);
  const levels = useRef({ voice: voiceLevel, ocean: oceanLevel });
  levels.current = { voice: voiceLevel, ocean: oceanLevel };
  const source = './whale/index.html?meditation=1' + (reduced ? '&still=1' : '');
  function animateWhale(paused: boolean) { frame.current?.contentWindow?.postMessage({ type: 'storysutra:meditation-playback', paused }, '*'); }
  useEffect(() => {
    let disposed = false, whaleReady = false, audioReady = false, started = false;
    const narration = new Audio(`./meditation/${plan.track}.ogg`); narration.preload = 'auto'; track.current = narration;
    const ambience = new OceanAudio(); ocean.current = ambience;
    const begin = async () => {
      if (disposed || started || !whaleReady || !audioReady) return;
      started = true; narration.volume = levels.current.voice;
      try {
        await narration.play();
        if (disposed) { narration.pause(); return; }
        clock.current = { start: performance.now(), elapsed: 0, running: true };
        setPlaying(true); setReady(true); setMessage(''); animateWhale(false);
        try { await ambience.play(levels.current.ocean); if (disposed || !clock.current.running) ambience.pause(); } catch { if (!disposed) setMessage('Ocean ambience is unavailable. Guided meditation continues.'); }
      } catch { if (!disposed) { setReady(true); setMessage('Select Resume to start your meditation.'); } }
    };
    const loaded = () => { audioReady = true; void begin(); };
    const failed = () => { if (!disposed) { setMessage('Guidance could not load. Go back and try again.'); setReady(false); } };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'storysutra:meditation-ready' || event.data?.type === 'storysutra:meditation-error') { whaleReady = true; void begin(); }
    };
    window.addEventListener('message', onMessage);
    narration.addEventListener('canplay', loaded, { once: true }); narration.addEventListener('error', failed);
    if (narration.readyState >= 2) loaded();
    const request = () => frame.current?.contentWindow?.postMessage({ type: 'storysutra:meditation-status' }, '*');
    const probe = window.setInterval(request, 300); request();
    const timer = window.setInterval(() => {
      const current = clock.current; if (!current.running) return;
      const seconds = meditationElapsed(current.start, current.elapsed, performance.now(), plan.total); setElapsed(seconds);
      if (plan.total !== null && seconds >= plan.total) {
        clock.current = { start: 0, elapsed: plan.total, running: false };
        narration.pause(); ambience.pause(); setPlaying(false); setComplete(true); setMessage('Take your time. Return whenever you are ready.');
      }
    }, 100);
    return () => { disposed = true; playbackGeneration.current++; clearInterval(timer); clearInterval(probe); window.removeEventListener('message', onMessage); narration.removeEventListener('canplay', loaded); narration.removeEventListener('error', failed); narration.pause(); narration.removeAttribute('src'); narration.load(); ambience.dispose(); clock.current.running = false; };
  }, [plan.track, plan.total]);
  useEffect(() => { if (track.current) track.current.volume = voiceLevel; }, [voiceLevel]);
  useEffect(() => { ocean.current?.setVolume(oceanLevel); }, [oceanLevel]);
  async function toggle() {
    if (complete || !ready) return;
    const generation = ++playbackGeneration.current;
    if (clock.current.running) {
      const seconds = meditationElapsed(clock.current.start, clock.current.elapsed, performance.now(), plan.total);
      clock.current = { start: 0, elapsed: seconds, running: false }; setElapsed(seconds); setPlaying(false);
      track.current?.pause(); ocean.current?.pause(); animateWhale(true);
    } else {
      try {
        const narration = track.current;
        if (narration && (plan.total !== null || !narration.ended)) { narration.currentTime = Math.min(clock.current.elapsed, narration.duration || 0); await narration.play(); }
        if (generation !== playbackGeneration.current) { narration?.pause(); return; }
        clock.current.start = performance.now(); clock.current.running = true; setPlaying(true); setMessage(''); animateWhale(false);
        await ocean.current?.play(oceanLevel); if (generation !== playbackGeneration.current || !clock.current.running) ocean.current?.pause();
      } catch { if (generation === playbackGeneration.current) setMessage('Audio is unavailable. Go back and try again.'); }
    }
  }
  return <section className="whale-meditation" aria-label="Whale meditation session" data-duration={duration} data-playing={playing} data-complete={complete}>
    <iframe ref={frame} title="Meditation whale" src={source} sandbox="allow-scripts allow-same-origin" tabIndex={-1} aria-hidden="true" />
    <div className="meditation-center"><div className="meditation-clock" role="timer" aria-label={plan.total === null ? 'Time meditating' : 'Time remaining'}>{timeLabel(plan.total === null ? Math.floor(elapsed) : plan.total - elapsed)}</div></div>
    <div className="meditation-message" role="status">{message}</div>
    <div className="meditation-session-controls"><button onClick={onClose}>{backLabel}</button><button disabled={!ready || complete} onClick={() => void toggle()} aria-label={playing ? 'Pause meditation' : 'Resume meditation'}>{complete ? 'Complete' : playing ? 'Pause' : 'Resume'}</button><button onClick={() => setSettings(!settings)} aria-expanded={settings}>Sound</button></div>
    {settings && <div className="meditation-sound-controls"><label>Guidance & gong<input aria-label="Guidance and gong volume" type="range" min="0" max="1" step=".05" value={voiceLevel} onChange={e => setVoiceLevel(Number(e.target.value))} /></label><label>Ocean<input aria-label="Ocean ambience volume" type="range" min="0" max="1" step=".05" value={oceanLevel} onChange={e => setOceanLevel(Number(e.target.value))} /></label></div>}
  </section>;
}
