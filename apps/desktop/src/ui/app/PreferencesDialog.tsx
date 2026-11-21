import { useEffect, useRef } from 'react';
import { useApp } from './AppState';

export function PreferencesDialog({ onClose }: { onClose(): void }) {
  const { settings, setSetting } = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="prefs-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id="prefs-title">Preferences</h2>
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
      <div className="dialog-actions"><button type="button" onClick={onClose}>Close</button></div>
    </dialog>
  );
}