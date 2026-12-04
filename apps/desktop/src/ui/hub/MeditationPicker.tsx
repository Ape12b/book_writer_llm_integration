import { useEffect, useRef, useState } from 'react';
import { MEDITATION_DURATIONS, type MeditationDuration } from './meditationPlan';
export function MeditationPicker({ onChoose, onClose, reduced = false }: { onChoose(duration: MeditationDuration): void; onClose(): void; reduced?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'spinning' | 'departing'>('idle');
  const [selected, setSelected] = useState<MeditationDuration | null>(null);
  const pending = useRef<{ id: number; duration: MeditationDuration; accepted: boolean } | null>(null);
  const timers = useRef<number[]>([]), serial = useRef(0), chooseRef = useRef(onChoose);
  chooseRef.current = onChoose;
  useEffect(() => {
    function depart(animate: boolean) {
      const request = pending.current;
      if (!request || request.accepted) return;
      request.accepted = true;
      for (const timer of timers.current) clearTimeout(timer);
      timers.current = [];
      setPhase(animate ? 'spinning' : 'departing');
      if (animate) timers.current.push(window.setTimeout(() => setPhase('departing'), 1800));
      timers.current.push(window.setTimeout(() => chooseRef.current(request.duration), animate ? 2200 : 400));
    }
    const message = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.id !== pending.current?.id) return;
      if (event.data?.type === 'storysutra:windmill-spinning') depart(true);
      if (event.data?.type === 'storysutra:windmill-unavailable') depart(false);
    };
    window.addEventListener('message', message);
    return () => { window.removeEventListener('message', message); for (const timer of timers.current) clearTimeout(timer); pending.current = null; };
  }, []);
  function choose(duration: MeditationDuration) {
    if (pending.current) return;
    if (reduced) { onChoose(duration); return; }
    const id = ++serial.current;
    pending.current = { id, duration, accepted: false }; setSelected(duration); setPhase('waiting');
    frame.current?.contentWindow?.postMessage({ type: 'storysutra:windmill-launch', id }, '*');
    // Navigation stays usable if the optional 3D artwork cannot load.
    timers.current.push(window.setTimeout(() => {
      if (!pending.current || pending.current.accepted) return;
      pending.current.accepted = true; setPhase('departing');
      timers.current.push(window.setTimeout(() => chooseRef.current(duration), 400));
    }, 8000));
  }
  return <section className="meditation-picker" aria-label="Windmill meditation durations" data-transition={phase} aria-busy={phase !== 'idle'}>
    <h2 className="sr-only">Choose your meditation</h2>
    <button className="meditation-picker-close" aria-label="Return to ship" onClick={onClose} disabled={phase !== 'idle'}>← Back</button>
    <iframe ref={frame} title="Windmill duration menu" src="./windmill/index.html" sandbox="allow-scripts allow-same-origin" tabIndex={-1} aria-hidden="true" onLoad={() => { if (pending.current && !pending.current.accepted) frame.current?.contentWindow?.postMessage({ type: 'storysutra:windmill-launch', id: pending.current.id }, '*'); }} />
    <div className="meditation-duration-options" aria-label="Meditation duration">
      {MEDITATION_DURATIONS.map(duration => <button key={duration} className={`duration-choice duration-${duration}`} onClick={() => choose(duration)} disabled={phase !== 'idle'} aria-pressed={selected === duration} aria-label={duration === 'Timeless' ? 'Timeless meditation' : `${duration} minute meditation`}>
        <strong>{duration === 'Timeless' ? '∞' : duration}</strong><span>{duration === 'Timeless' ? 'Timeless' : 'minute'+(duration === 1 ? '' : 's')}</span>
      </button>)}
    </div>
    <span className="sr-only" role="status">{phase === 'waiting' ? 'Preparing the windmill…' : phase === 'spinning' ? 'Beginning your meditation…' : ''}</span>
  </section>;
}
