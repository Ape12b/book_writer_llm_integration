import { useEffect, useRef } from 'react';
import { ATMOSPHERE_LEVELS, atmosphereGates, type AtmosphereLevel } from '@nocturne/domain';
import { useApp } from './AppState';
import { DecaySettings } from './DecaySettings';
import './preferences-polish.css';

export function PreferencesDialog({ onClose }: { onClose(): void }) {
  const { settings, setSetting } = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const atmo = settings['atmosphere.prefs'];
  const reduced = settings['ui.reducedMotion'] === 'on' || (settings['ui.reducedMotion'] === 'system' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const gates = atmosphereGates(atmo, reduced);
  const update = (patch: Partial<typeof atmo>) => void setSetting('atmosphere.prefs', { ...atmo, ...patch });
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="dialog preferences-dialog" aria-labelledby="prefs-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header className="preferences-header"><h2 id="prefs-title">Preferences</h2><button type="button" className="secondary" onClick={onClose} aria-label="Close preferences">✕</button></header>
      <div className="preferences-body">
      <div className="preferences-columns">
      <fieldset className="pp-prefs-group preferences-motion"><legend>Display &amp; motion</legend>
      <div className="field-row">
        <label htmlFor="pref-motion">Motion</label>
        <select id="pref-motion" value={settings['ui.reducedMotion']} onChange={(e) => void setSetting('ui.reducedMotion', e.target.value as 'system' | 'on' | 'off')}>
          <option value="system">Follow Windows setting</option>
          <option value="on">Reduce motion (static scene)</option>
          <option value="off">Allow motion</option>
        </select>
      </div>
      <div className="field-row">
        <label htmlFor="pref-paused">
          <input id="pref-paused" type="checkbox" checked={settings['ui.animationPaused']} onChange={(e) => void setSetting('ui.animationPaused', e.target.checked)} /> Pause scene animation
        </label>
      </div>
      <div className="field-row">
        <label htmlFor="pref-speed">Animation speed</label>
        <select id="pref-speed" value={String(settings['ui.animationSpeed'])} onChange={(e) => void setSetting('ui.animationSpeed', Number(e.target.value))}>
          <option value="0.5">Slow</option>
          <option value="1">Normal</option>
          <option value="2">Fast</option>
        </select>
      </div>
      </fieldset>
      <fieldset className="pp-prefs-group" aria-describedby="pref-atmo-hint">
        <legend>Atmosphere</legend>
        <p id="pref-atmo-hint" className="pp-prefs-hint">Choose how haunted Prose &amp; Plunder feels. Sounds and jump scares are off until you switch them on.</p>
        <div className="field-row">
          <label htmlFor="pref-atmo-level">Level</label>
          <select id="pref-atmo-level" value={atmo.level} onChange={(e) => update({ level: e.target.value as AtmosphereLevel })}>
            {ATMOSPHERE_LEVELS.map((l) => <option key={l} value={l}>{{ candlelight: 'Candlelight (calm)', haunted: 'Haunted (shadows and whispers)', cursed: 'Cursed (may startle)' }[l]}</option>)}
          </select>
        </div>
        <div className="field-row">
          <label htmlFor="pref-atmo-ambience"><input id="pref-atmo-ambience" type="checkbox" checked={atmo.ambience} onChange={(e) => update({ ambience: e.target.checked })} /> Ambience (soft background sound)</label>
        </div>
        <div className="field-row">
          <label htmlFor="pref-atmo-sounds"><input id="pref-atmo-sounds" type="checkbox" checked={atmo.characterSounds} onChange={(e) => update({ characterSounds: e.target.checked })} aria-describedby="pref-atmo-sounds-note" /> Character sounds</label>
          <span id="pref-atmo-sounds-note" className="pp-prefs-hint">{gates.characterSounds || !atmo.characterSounds ? 'Needs Haunted or Cursed.' : 'Saved, but silent at Candlelight. Choose Haunted or Cursed to hear them.'}</span>
        </div>
        <div className="field-row">
          <label htmlFor="pref-atmo-scares"><input id="pref-atmo-scares" type="checkbox" checked={atmo.jumpScares} onChange={(e) => update({ jumpScares: e.target.checked })} aria-describedby="pref-atmo-scares-note" /> Jump scares</label>
          <span id="pref-atmo-scares-note" className="pp-prefs-hint">{gates.jumpScares ? 'Active: short, dismissible, never repeating.' : atmo.jumpScares ? 'Saved, but only active at Cursed.' : 'Only ever shown at Cursed, and only when this is on.'}{gates.staticEffects ? ' Reduced motion shows them as a still image.' : ''}</span>
        </div>
        <div className="field-row">
          <label htmlFor="pref-emblem"><input id="pref-emblem" type="checkbox" checked={settings['atmosphere.emblemDecay']} onChange={(e) => void setSetting('atmosphere.emblemDecay', e.target.checked)} /> Let the emblem tarnish when I am away</label>
        </div>
      </fieldset>
      </div>
      <details className="pp-disclosure preferences-projects"><summary>Project covers &amp; goal schedules</summary><DecaySettings /></details>
      </div>
      <footer className="dialog-actions preferences-footer"><span className="muted small">Display and atmosphere changes save automatically.</span><button type="button" onClick={onClose}>Done</button></footer>
    </dialog>
  );
}
