import { useEffect, useRef, useState } from 'react';
import type { RoomId } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import { HoldHeader, WorkspaceMenu } from '../library/HoldHeader';
import { NavigationButton } from '../components/Navigation';
import { MEDITATION_DURATIONS, type MeditationDuration } from './meditationPlan';
import { mountBrigLabelWind } from './brigLabelWind';
import './brig-room.css';

export function BrigRoom({ reduced, onClose, onSwim, onMeditate, onEnter, onPreferences }: {
  reduced: boolean; onClose(): void; onSwim(): void; onMeditate(): void; onEnter?(room: RoomId): void; onPreferences?(): void;
}) {
  const app = useApp();
  const dialog = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState<'window' | 'mat' | null>(null);
  const [focus, setFocus] = useState<'window' | 'mat' | null>(null);
  const [hidden, setHidden] = useState(() => document.hidden);
  const [systemReduced, setSystemReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const active = hover ?? focus;
  const globalPaused = app.settings['ui.animationPaused'];
  const motionLocked = reduced || systemReduced || globalPaused;
  const still = reduced || systemReduced || globalPaused || paused || hidden;
  useEffect(() => {
    const room = dialog.current;
    room?.showModal(); heading.current?.focus();
    return () => room?.close();
  }, []);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onPreference = () => setSystemReduced(preference.matches);
    const onVisibility = () => { setHidden(document.hidden); if (document.hidden) setHover(null); };
    preference.addEventListener('change', onPreference);
    document.addEventListener('visibilitychange', onVisibility);
    return () => { preference.removeEventListener('change', onPreference); document.removeEventListener('visibilitychange', onVisibility); };
  }, []);
  return <dialog ref={dialog} className="brig-room" aria-labelledby="brig-heading" aria-describedby="brig-instruction" data-still={still} data-hover={active ?? ''} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="brig-surround" aria-hidden="true" />
    <div className="brig-stage" aria-hidden="true">
      <img className="brig-background" src="./brig/assets/brig-room-interior-v3.png" alt="" />
      <div className="brig-prisoner-shadow" />
      <div className="brig-prisoner-rim" />
      <img className="brig-prisoner" src="./brig/assets/prisoner-stone-render.png" width={768} height={960} alt="" />
      <div className="brig-prisoner-mist" />
      <div className="brig-lantern-light" />
      <div className="brig-moonlight" />
      <div className="brig-sea-shimmer" />
      <div className="brig-window-ring" />
      <div className="brig-motes">{Array.from({length: 12}, (_, i) => <i key={i} style={{left:`${17 + i*6.1}%`,top:`${31 + (i*17)%43}%`,animationDelay:`${-i*1.9}s`,animationDuration:`${13 + i%5}s`}} />)}</div>
      <div className="brig-edge-shade" />
      <div className="brig-mat-ring">{Array.from({ length: 5 }, (_, i) => <i key={i} style={{ left: `${21 + i * 14}%`, top: `${36 + i % 2 * 22}%`, animationDelay: `${-i * .37}s` }} />)}</div>
    </div>
    <div className="brig-navigation"><HoldHeader onReturn={onClose}>
      {onEnter && <WorkspaceMenu onEnter={onEnter}/>}
      <NavigationButton icon={paused && !motionLocked ? 'play' : 'pause'} className="brig-motion" onClick={() => setPaused(value => !value)} aria-pressed={motionLocked || paused} disabled={motionLocked}>{motionLocked ? 'Still scene' : paused ? 'Resume scene' : 'Pause scene'}</NavigationButton>
      {onPreferences && <NavigationButton icon="preferences" onClick={onPreferences}>Preferences</NavigationButton>}
    </HoldHeader></div>
    <div className="brig-heading"><h1 id="brig-heading" ref={heading} tabIndex={-1}>The brig</h1></div>
    <div className="brig-hitplane">
      <button type="button" className="brig-hotspot brig-window-hotspot" onClick={onSwim} onPointerEnter={() => setHover('window')} onPointerLeave={() => setHover(null)} onFocus={() => setFocus('window')} onBlur={() => setFocus(null)} aria-label="Window · Reflect" />
      <button type="button" className="brig-hotspot brig-mat-hotspot" onClick={onMeditate} onPointerEnter={() => setHover('mat')} onPointerLeave={() => setHover(null)} onFocus={() => setFocus('mat')} onBlur={() => setFocus(null)} aria-label="Meditation mat · Meditate" />
      <BrigActionLabel action="window" active={active === 'window'} still={still}>Reflect</BrigActionLabel>
      <BrigActionLabel action="mat" active={active === 'mat'} still={still}>Meditate</BrigActionLabel>
    </div>
    <footer className="brig-footer"><p id="brig-instruction">Meditate on the mat. Reflect at the window.</p><span className="brig-escape">Esc · Back</span></footer>
  </dialog>;
}

function BrigActionLabel({ action, active, still, children }: {action: 'window' | 'mat'; active: boolean; still: boolean; children: string}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wind = useRef<ReturnType<typeof mountBrigLabelWind> | null>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const effect = mountBrigLabelWind(canvas.current, children, action === 'mat' ? '#f7e9bd' : '#d8e9df', action === 'mat' ? '#d6a94e' : '#8cc9ba');
    wind.current = effect;
    return () => { effect.dispose(); wind.current = null; };
  }, [action, children]);
  useEffect(() => { wind.current?.update(active, still); }, [active, still]);
  return <span className={`brig-action-label brig-${action}-label`} data-active={active} aria-hidden="true">
    <strong>{children}</strong><canvas ref={canvas} />
  </span>;
}

export function BrigMeditationPicker({ onClose, onChoose }: {onClose(): void; onChoose(duration: MeditationDuration): void}) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {const room=dialog.current;room?.showModal();heading.current?.focus();return () => room?.close();}, []);
  return <dialog ref={dialog} className="brig-meditation" aria-labelledby="brig-meditation-heading" onCancel={event => {event.preventDefault();onClose();}}>
    <button className="brig-meditation-back" onClick={onClose}>Back to brig</button>
    <section className="brig-meditation-card">
      <p className="brig-meditation-eyebrow">THE BRIG · THE MAT</p>
      <svg className="brig-meditation-sigil" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="27"/><circle cx="30" cy="16" r="5"/><path d="M23 27 16 40 8 46h44l-8-6-7-13M30 25v15m-13 6 13-6 13 6"/></svg>
      <h1 id="brig-meditation-heading" ref={heading} tabIndex={-1}>A moment of stillness</h1>
      <p className="brig-meditation-intro">Choose how long you’d like to stay.</p>
      <div className="brig-duration-choices" aria-label="Meditation duration">{MEDITATION_DURATIONS.map(duration => <button key={duration} onClick={() => onChoose(duration)} aria-label={duration === 'Timeless' ? 'Timeless meditation' : `${duration} minute meditation`}><strong>{duration === 'Timeless' ? '∞' : duration}</strong><span>{duration === 'Timeless' ? 'Timeless' : duration === 1 ? 'minute' : 'minutes'}</span></button>)}</div>
      <p className="brig-meditation-note">A little guidance. Ocean sounds. Room to breathe.</p>
    </section>
  </dialog>;
}
