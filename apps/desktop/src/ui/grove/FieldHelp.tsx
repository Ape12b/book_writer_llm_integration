import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { HELP_FIELD_LABELS, matchHelpUrl, resolveFieldHelp, type HelpField, type ProviderId } from '@nocturne/ai/providers';
import type { AdapterType } from '@nocturne/domain';

/**
 * Help for one connection-form field (NF-06). A real button toggles a non-modal panel next to the field: it works by keyboard and
 * pointer, never depends on hover, and Escape closes it and returns focus to the button. The panel does not animate, so there is
 * nothing for reduced motion to switch off. All wording and links come from the provider registry; this component holds none.
 * Links are plain anchors with target="_blank": the main process decides whether to open them (only registered documentation pages
 * do, see apps/desktop/src/main/external-links.ts).
 */
export function FieldHelp({ field, presetId, adapterType }: { field: HelpField; presetId: ProviderId | ''; adapterType: AdapterType }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const label = HELP_FIELD_LABELS[field];
  const help = resolveFieldHelp(presetId, adapterType, field);
  const links = help.content.links.filter((l) => matchHelpUrl(l.url) !== null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    e.stopPropagation(); // the Escape belongs to the help panel, not to a dialog or page behind it
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div className="field-help" data-field-help={field} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className="secondary field-help-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)}>
        <span aria-hidden="true">? </span>
        <span className="sr-only">Help: {label}</span>
        <span aria-hidden="true">Help</span>
      </button>
      <div id={panelId} className="field-help-panel" role="group" aria-label={`Help: ${label}`} hidden={!open} data-help-source={help.source}>
        {help.source === 'preset' && <p className="muted small">For {help.providerLabel}</p>}
        <p>{help.content.summary.replaceAll('Nocturne', 'Prose & Plunder')}</p>
        {help.content.steps.length > 0 && <ul>{help.content.steps.map((s) => <li key={s}>{s.replaceAll('Nocturne', 'Prose & Plunder')}</li>)}</ul>}
        {links.length > 0 && (
          <>
            <p className="small"><strong>Official documentation</strong> (opens in your browser)</p>
            <ul className="field-help-links">
              {links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a></li>)}
            </ul>
          </>
        )}
        <button type="button" className="secondary small" onClick={() => { setOpen(false); button.current?.focus(); }}>Close help</button>
      </div>
    </div>
  );
}
