import { useEffect, useRef, useState } from 'react';
import { OceanAudio } from './audio';
import { advanceSession, guidanceFor, timeLabel, type SessionState } from './practices';
import { HubDialog } from './HubDialog';
const voiceUrls = import.meta.glob<string>('./assets/guide_*.ogg', { eager: true, query: '?url', import: 'default' });

export function Meditation({ onClose, onRunning }: { onClose(): void; onRunning(value: boolean): void }) {
  const [minutes, setMinutes] = useState(1);
  const [session, setSession] = useState<SessionState>({ duration: 60, elapsed: 0, running: false, complete: false });
  const [ocean, setOcean] = useState(.45), [voice, setVoice] = useState(.75);
  const [message, setMessage] = useState('');
  const audio = useRef<OceanAudio | null>(null), narration = useRef<HTMLAudioElement | null>(null);
  const playing = useRef(false);
  useEffect(() => { audio.current = new OceanAudio(); return () => { audio.current?.dispose(); narration.current?.pause(); onRunning(false); }; }, [onRunning]);
  useEffect(() => {
    playing.current = session.running; onRunning(session.running);
    if (!session.running) { audio.current?.pause(); narration.current?.pause(); }
  }, [session.running, onRunning]);
  useEffect(() => {
    let last = performance.now();
    const timer = window.setInterval(() => { const now = performance.now(); const delta = (now - last) / 1000; last = now; setSession(s => advanceSession(s, delta)); }, 100);
    const hide = () => { if (document.hidden) { playing.current = false; setSession(s => ({ ...s, running: false })); audio.current?.pause(); narration.current?.pause(); } };
    document.addEventListener('visibilitychange', hide);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', hide); };
  }, []);
  useEffect(() => { audio.current?.setVolume(ocean); }, [ocean]);
  useEffect(() => { if (narration.current) narration.current.volume = voice; }, [voice]);
  async function begin() {
    if (session.running) { playing.current = false; setSession(s => ({ ...s, running: false })); return; }
    const fresh = session.complete || session.elapsed === 0;
    const elapsed = fresh ? 0 : session.elapsed;
    if (fresh || !narration.current) {
      narration.current?.pause();
      const url = voiceUrls[`./assets/guide_${minutes}.ogg`];
      narration.current = url ? new Audio(url) : null;
    }
    setMessage(''); playing.current = true;
    setSession({ duration: minutes * 60, elapsed, running: true, complete: false });
    try { await audio.current?.play(ocean); if (!playing.current) audio.current?.pause(); } catch { setMessage('Ocean audio is unavailable. The timer and written guidance still work.'); }
    const track = narration.current;
    if (track) {
      track.volume = voice; track.currentTime = elapsed;
      try { await track.play(); if (!playing.current) track.pause(); } catch { setMessage('Voice audio is unavailable. Follow the written guidance below.'); }
    }
  }
  function choose(value: number) { playing.current = false; narration.current?.pause(); narration.current = null; audio.current?.pause(); setMinutes(value); setSession({ duration: value * 60, elapsed: 0, running: false, complete: false }); }
  const script = guidanceFor(minutes);
  const guidance = [...script].reverse().find(g => session.elapsed / session.duration >= g.at) ?? script[0]!;
  return <HubDialog title="The windmill · Find your stillness" onClose={onClose} side>
    <p className="hub-muted">A natural breath, a little ocean, and a few minutes that belong to you.</p>
    <div className="hub-segment" aria-label="Meditation duration">{[1, 3, 5].map(m => <button key={m} aria-pressed={m === minutes} onClick={() => choose(m)}>{m} min</button>)}</div>
    <div className="meditation-timer" role="timer" aria-label="Time remaining">{timeLabel(session.duration - session.elapsed)}</div>
    <progress aria-label="Meditation progress" value={session.elapsed} max={session.duration} />
    <p className="meditation-guidance">{session.complete ? 'Your pause is complete. Return when you are ready.' : guidance.text}</p>
    <button className="hub-gold meditation-start" onClick={() => void begin()}>{session.complete ? 'Begin again' : session.running ? 'Pause meditation' : session.elapsed > 0 ? 'Resume meditation' : 'Begin meditation'}</button>
    <label className="hub-range">Ocean ambience <input aria-label="Ocean ambience volume" type="range" min="0" max="1" step=".05" value={ocean} onChange={e => setOcean(Number(e.target.value))} /></label>
    <label className="hub-range">Guided voice <input aria-label="Guided voice volume" type="range" min="0" max="1" step=".05" value={voice} onChange={e => setVoice(Number(e.target.value))} /></label>
    <p className="hub-caption" role="status">{message || (session.complete ? 'Session complete' : session.running ? 'The windmill turns while you rest.' : 'Audio begins only when you begin. Switching windows pauses your session.')}</p>
    <button className="hub-text-button" onClick={onClose}>Finish and return to hub</button>
  </HubDialog>;
}
