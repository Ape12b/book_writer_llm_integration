import { useCallback, useEffect, useRef, useState } from 'react';
import { REFLECTIONS } from './practices';
import './whale-swim.css';

type Controls = { left: boolean; right: boolean; up: boolean; down: boolean; tail: boolean };
type SwimState = { phase: 'ready' | 'running' | 'paused' | 'finished'; remaining: number; elapsed: number;
  score: number; missed: number; bestStreak: number; strokes: number; speed: number; yaw: number; pitch: number;
  position: { x: number; y: number; z: number }; gates: { status: string; center: { x: number; y: number; z: number } }[] };
const EMPTY: Controls = { left: false, right: false, up: false, down: false, tail: false };
const FINISH_REFLECTION = REFLECTIONS.find(verse => verse.id === 'equanimity')!;

export function WhaleCorner({ reduced, paused, onOpen }: { reduced: boolean; paused: boolean; onOpen(): void }) {
  const frame = useRef<HTMLIFrameElement>(null), [ready, setReady] = useState(false);
  useEffect(() => {
    const configure = () => frame.current?.contentWindow?.postMessage({ type: 'storysutra:swim-config', reduced, paused }, '*');
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'storysutra:swim-frame') configure();
      if (event.data?.type === 'storysutra:swim-ready') { setReady(true); configure(); }
    };
    addEventListener('message', receive); configure(); return () => removeEventListener('message', receive);
  }, [reduced, paused]);
  return <button className="whale-corner" aria-label="Play the 60 second whale swimming game" onClick={onOpen} disabled={paused} data-ready={ready}>
    <iframe ref={frame} title="Gently swimming whale" src="./whale/swim-game.html?idle=1" sandbox="allow-scripts allow-same-origin" aria-hidden="true" tabIndex={-1}/>
    <span>Whale swim <small>60s</small></span>
  </button>;
}

export function WhaleSwim({ reduced, onClose, backLabel = 'Back to ship', title = 'Reflect' }: { reduced: boolean; onClose(): void; backLabel?: string; title?: string }) {
  const frame = useRef<HTMLIFrameElement>(null), controls = useRef<Controls>({ ...EMPTY });
  const [ready, setReady] = useState(false), [error, setError] = useState(''), [state, setState] = useState<SwimState | null>(null);
  const [awaitingStart, setAwaitingStart] = useState(false);
  const inputSources = useRef(new Map<string, keyof Controls>());
  const [held, setHeld] = useState<Controls>({ ...EMPTY });
  const phase = state?.phase ?? 'ready', running = phase === 'running';
  const send = useCallback((type: string, data: Record<string, unknown> = {}) => frame.current?.contentWindow?.postMessage({ type, ...data }, '*'), []);
  const control = useCallback((name: keyof Controls, down: boolean, source: string) => {
    if (down) inputSources.current.set(source, name); else inputSources.current.delete(source);
    const next = { ...EMPTY };
    for (const value of inputSources.current.values()) next[value] = true;
    if ((Object.keys(EMPTY) as (keyof Controls)[]).every(key => next[key] === controls.current[key])) return;
    controls.current = next; setHeld(next); send('storysutra:swim-controls', { controls: next });
  }, [send]);
  const clear = useCallback(() => { inputSources.current.clear(); controls.current = { ...EMPTY }; setHeld({ ...EMPTY }); send('storysutra:swim-controls', { controls: EMPTY }); }, [send]);
  const start = () => { clear(); setAwaitingStart(true); send('storysutra:swim-start'); };
  useEffect(() => {
    const configure = () => send('storysutra:swim-config', { reduced, paused: false });
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'storysutra:swim-frame') configure();
      else if (event.data?.type === 'storysutra:swim-ready') { setReady(true); configure(); }
      else if (event.data?.type === 'storysutra:swim-error') setError(String(event.data.message));
      else if (event.data?.type === 'storysutra:swim-state') {
        const value = event.data.state;
        if (value && ['ready', 'running', 'paused', 'finished'].includes(value.phase) && Number.isFinite(value.remaining)) {
          setState(value as SwimState);
          if (value.phase !== 'finished') setAwaitingStart(false);
        }
      }
    };
    addEventListener('message', receive); configure(); return () => removeEventListener('message', receive);
  }, [reduced, send]);
  useEffect(() => { if (!running) clear(); }, [running, clear]);
  useEffect(() => {
    const map = (key: string): keyof Controls | null => key === 'a' || key === 'ArrowLeft' ? 'left' : key === 'd' || key === 'ArrowRight' ? 'right' : key === 'w' || key === 'ArrowUp' ? 'up' : key === 's' || key === 'ArrowDown' ? 'down' : key === ' ' ? 'tail' : null;
    const down = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      if ((event.key === 'Escape' || event.key.toLowerCase() === 'p') && (running || phase === 'paused')) {
        event.preventDefault(); if (!event.repeat) { clear(); send(running ? 'storysutra:swim-pause' : 'storysutra:swim-resume'); } return;
      }
      const name = map(event.key.length === 1 ? event.key.toLowerCase() : event.key);
      if (!running || !name) return;
      if (event.key === ' ' && (event.target as HTMLElement).closest('button:not([data-swim-control])')) return;
      event.preventDefault(); control(name, true, `key:${event.code || event.key}`);
    };
    const up = (event: KeyboardEvent) => { const name = map(event.key.length === 1 ? event.key.toLowerCase() : event.key); if (name) { event.preventDefault(); control(name, false, `key:${event.code || event.key}`); } };
    const blur = () => { clear(); if (running) send('storysutra:swim-pause'); };
    addEventListener('keydown', down); addEventListener('keyup', up); addEventListener('blur', blur);
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); removeEventListener('blur', blur); };
  }, [running, phase, control, clear, send]);
  const seconds = Math.ceil(state?.remaining ?? 60), clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const gate = state?.gates.find(g => g.status === 'ahead' || g.status === 'entering');
  let hint = 'Follow the golden loop';
  if (gate && state && running) {
    const dx = gate.center.x - state.position.x, dz = gate.center.z - state.position.z;
    const side = dx * Math.cos(state.yaw) + dz * Math.sin(state.yaw);
    const height = gate.center.y - state.position.y;
    const cues: string[] = [];
    if (Math.abs(side) > .8) cues.push(side < 0 ? 'Steer left' : 'Steer right');
    if (Math.abs(height) > .75) cues.push(height > 0 ? 'Climb · W / ↑' : 'Dive · S / ↓');
    if (cues.length) hint = cues.join(' · ');
  }
  const buttons: { name: keyof Controls; title: string; shortcut: string }[] = [
    { name: 'left', title: 'Left pectoral fin', shortcut: 'A / ←' },
    { name: 'up', title: 'Climb', shortcut: 'W / ↑' },
    { name: 'tail', title: 'Tail stroke', shortcut: 'Space' },
    { name: 'down', title: 'Dive', shortcut: 'S / ↓' },
    { name: 'right', title: 'Right pectoral fin', shortcut: 'D / →' },
  ];
  const showReflection = phase === 'finished' && !error && !awaitingStart;
  return <section className="whale-swim-game" data-phase={phase} aria-label={`${title} · 60 second whale experience`}>
    <iframe ref={frame} title="Whale swimming physics" src="./whale/swim-game.html" sandbox="allow-scripts allow-same-origin" tabIndex={-1} aria-hidden="true"/>
    <header className="swim-header"><button onClick={() => { clear(); onClose(); }}>{backLabel}</button><div><span>{title.toUpperCase()}</span><strong>A minute through starlight</strong></div><button disabled={!ready || phase === 'ready' || phase === 'finished'} onClick={() => { clear(); send(running ? 'storysutra:swim-pause' : 'storysutra:swim-resume'); }}>{phase === 'paused' ? 'Resume' : 'Pause'}</button></header>
    <div className="swim-hud"><div><small>LOOPS</small><strong aria-label="Loops collected">{state?.score ?? 0}</strong></div><div><small>TIME REMAINING</small><strong role="timer" aria-label="Swimming time remaining">{clock}</strong></div></div>
    {running && <p className="swim-direction">{hint}</p>}
    {(phase === 'ready' || phase === 'paused' || phase === 'finished' || error) && <div className="swim-overlay"><div className="swim-card" data-completed={showReflection}>
      <span className="swim-eyebrow">{phase === 'finished' ? 'A LITTLE WANDERING' : 'THROUGH THE GOLDEN LOOPS'}</span>
      <h1>{error ? 'A moment, please' : phase === 'finished' ? 'Your minute of starlight' : phase === 'paused' ? 'Take your time' : 'Let the whale lead you'}</h1>
      <p>{error || (phase === 'finished' ? `${state?.score ?? 0} loops collected · ${state?.strokes ?? 0} tail strokes.` : phase === 'paused' ? 'Your timer and whale are paused.' : 'Swim through as many loops as you like in 60 seconds. Steer with A/D, climb or dive with W/S, and use Space for tail strokes. The whale carries momentum; release the fins early to settle into a glide.')}</p>
      {showReflection && <section className="swim-reflection" aria-labelledby="swim-reflection-title" data-testid="reflection-verse">
        <h2 id="swim-reflection-title">{FINISH_REFLECTION.virtue}</h2>
        <blockquote lang="sa">{FINISH_REFLECTION.original}</blockquote>
        <p className="swim-reflection-transliteration" lang="sa-Latn">{FINISH_REFLECTION.transliteration}</p>
        <h3>Meaning</h3><p data-testid="reflection-meaning">{FINISH_REFLECTION.meaning}</p>
        <p className="swim-reflection-source"><cite data-testid="reflection-source">{FINISH_REFLECTION.source}</cite><span>Meaning · original English paraphrase</span></p>
      </section>}
      {phase === 'ready' && <div className="swim-instructions"><span><kbd>A</kbd> / <kbd>←</kbd> Left fin</span><span><kbd>W</kbd> / <kbd>↑</kbd> Climb</span><span><kbd>Space</kbd> Tail stroke</span><span><kbd>S</kbd> / <kbd>↓</kbd> Dive</span><span><kbd>D</kbd> / <kbd>→</kbd> Right fin</span></div>}
      {phase === 'ready' && <small className="swim-note">Flippers roll the body into a curved turn. Release to level out. W/S climbs or dives; Space powers the tail. The whole whale must clear the loop.</small>}
      <div className="swim-card-actions">{!error && <button className="swim-start" disabled={!ready} onClick={() => phase === 'paused' ? send('storysutra:swim-resume') : start()}>{!ready ? 'Preparing your whale…' : phase === 'paused' ? 'Continue swimming' : phase === 'finished' ? 'Swim again' : 'Start 60-second swim'}</button>}<button onClick={onClose}>{backLabel}</button></div>
    </div></div>}
    <footer className="swim-controls" aria-label="Whale controls">{buttons.map(button => <button key={button.name} data-swim-control={button.name} aria-label={button.title} aria-pressed={held[button.name]} disabled={!running}
      onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); control(button.name, true, `pointer:${event.pointerId}`); }}
      onPointerUp={event => control(button.name, false, `pointer:${event.pointerId}`)} onPointerCancel={event => control(button.name, false, `pointer:${event.pointerId}`)} onLostPointerCapture={event => control(button.name, false, `pointer:${event.pointerId}`)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); control(button.name, true, `button:${button.name}`); } }} onKeyUp={event => { if (event.key === 'Enter') { event.preventDefault(); control(button.name, false, `button:${button.name}`); } }}>
      <span>{button.title}</span><kbd>{button.shortcut}</kbd></button>)}<small>A/D steer · W/S climb/dive · Space tail strokes · P / Esc pause</small></footer>
  </section>;
}
