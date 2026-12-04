import { useState } from 'react';
import { DEFAULT_DECAY_THRESHOLDS, isDecayThresholds, type DecayThresholds } from '@nocturne/domain';
import { useApp } from './AppState';
const FIELDS: { key: keyof DecayThresholds; label: string }[] = [
  { key: 'idleTarnishedDays', label: 'Tarnished after idle days' },
  { key: 'idleMouldyDays', label: 'Mouldy after idle days' },
  { key: 'idleHauntedDays', label: 'Haunted after idle days' },
  { key: 'missedTarnished', label: 'Tarnished after missed commitments' },
  { key: 'missedMouldy', label: 'Mouldy after missed commitments' },
  { key: 'missedHaunted', label: 'Haunted after missed commitments' },
  { key: 'graceHours', label: 'Grace hours after a due time' }
];
/** Preferences group: when project covers decay, and the time zone goal schedules use. Defaults are documented in docs/HAUNTING_MODEL.md. */
export function DecaySettings() {
  const { settings, setSetting } = useApp();
  const saved = settings['haunting.thresholds'];
  const [draft, setDraft] = useState<Record<keyof DecayThresholds, string>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, String(saved[f.key])])) as Record<keyof DecayThresholds, string>);
  const [zone, setZone] = useState(settings['haunting.timeZone']);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function save(next?: DecayThresholds) {
    setError(null); setStatus('');
    const t = next ?? (Object.fromEntries(FIELDS.map((f) => [f.key, Number(draft[f.key])])) as unknown as DecayThresholds);
    if (!isDecayThresholds(t)) { setError('Each stage needs a larger number than the one before it (days and commitments), and grace hours must be 0 to 72.'); return; }
    try {
      await setSetting('haunting.thresholds', t);
      await setSetting('haunting.timeZone', zone.trim() || 'local');
      if (next) setDraft(Object.fromEntries(FIELDS.map((f) => [f.key, String(next[f.key])])) as Record<keyof DecayThresholds, string>);
      setStatus('Saved.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save'); }
  }
  return (
    <fieldset className="pp-prefs-group" aria-describedby="pref-decay-hint">
      <legend>Project covers</legend>
      <p id="pref-decay-hint" className="pp-prefs-hint">Covers tarnish, grow mouldy, then haunted when a project is idle or scheduled goals are missed. This is visual only and never locks or changes your writing. Projects on hold or archived never decay.</p>
      {FIELDS.map((f) => (
        <div className="field-row" key={f.key}>
          <label htmlFor={`pref-decay-${f.key}`}>{f.label}</label>
          <input id={`pref-decay-${f.key}`} type="number" min={f.key === 'graceHours' ? 0 : 1} step={1} value={draft[f.key]} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
        </div>
      ))}
      <div className="field-row">
        <label htmlFor="pref-decay-zone">Time zone for goal schedules</label>
        <input id="pref-decay-zone" type="text" value={zone} onChange={(e) => setZone(e.target.value)} aria-describedby="pref-decay-zone-hint" />
        <span id="pref-decay-zone-hint" className="pp-prefs-hint">"local" follows this computer. Or an IANA name such as Europe/London.</span>
      </div>
      <div className="dialog-actions">
        <button type="button" data-action="save-decay" onClick={() => void save()}>Save cover settings</button>
        <button type="button" className="secondary" data-action="reset-decay" onClick={() => void save(DEFAULT_DECAY_THRESHOLDS)}>Restore defaults</button>
      </div>
      <p role="status" className="pp-prefs-hint">{status}</p>
      {error && <p role="alert" className="error">{error}</p>}
    </fieldset>
  );
}
