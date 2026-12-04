import { useId, useState, type RefObject } from 'react';
import type { AdapterType, ConnectionCapabilities, DiscoveredModel, DiscoveryResult } from '@nocturne/domain';
import {
  EMPTY_LIST_TEXT, discoveryProblem, kindLabel, loadedLabel, loadedSourceText, notLoadedText, stateOfName, testOutcome, unknownLoadedText
} from './modelPickerLogic';

/**
 * The Detect / Refresh section of the connection form (NF-05). It asks the configured address for its model list only when the button
 * is pressed, and reports separate facts: server reachable, models listed, loaded state (only where the runtime says), and the existing
 * generation and embedding test results. Detection never shows a model as working. State and requests live in ConnectionsPanel.
 */
export function DetectSection({
  running, canDetect, whyNot, result, stale, note, capabilities, adapterType, presetId, savedTestsPossible, hasEverRun,
  detectRef, cancelRef, onDetect, onCancel
}: {
  running: boolean;
  canDetect: boolean;
  /** Why Detect is unavailable, shown as text (not only a tooltip). */
  whyNot: string | null;
  result: DiscoveryResult | null;
  /** The form changed since the result was read. The old list is hidden rather than shown as if current. */
  stale: boolean;
  /** Polite live-region text: progress and outcome announcements. */
  note: string;
  capabilities: ConnectionCapabilities | null;
  adapterType: AdapterType;
  presetId: string;
  savedTestsPossible: boolean;
  hasEverRun: boolean;
  detectRef: RefObject<HTMLButtonElement | null>;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onDetect(): void;
  onCancel(): void;
}) {
  const headingId = useId();
  const fresh = result !== null && !stale ? result : null;
  const problem = fresh?.error && fresh.error.kind !== 'cancelled' ? discoveryProblem(fresh.error, fresh.endpoint) : null;
  return (
    <section className="detect" aria-labelledby={headingId} data-discovery aria-busy={running}>
      <h3 id={headingId} className="sr-only">Detect models</h3>
      <p className="muted small">
        Asks the server at the address above for the models it lists, only when you press the button. It reads the list and, for LM Studio and Ollama, which models are
        loaded. It never starts a server, fetches or loads a model, or scans your network. You can always type model names by hand below.
      </p>
      <div className="dialog-actions">
        <button ref={detectRef} type="button" data-action="detect-models" aria-disabled={running || !canDetect} aria-describedby={whyNot ? 'detect-why' : undefined}
          onClick={() => { if (!running && canDetect) onDetect(); }}>
          {running ? 'Detecting…' : hasEverRun ? 'Refresh models' : 'Detect models'}
        </button>
        {running && <button ref={cancelRef} type="button" className="secondary" data-action="cancel-detect" onClick={onCancel}>Cancel detection</button>}
      </div>
      {whyNot && !running && <p id="detect-why" className="muted small" data-detect-why>{whyNot}</p>}
      <p role="status" aria-live="polite" className="small" data-discovery-status>{note}</p>

      {stale && result && !running && (
        <p className="warn small" data-discovery-stale>The address, server type, preset or connection changed since the last detection, so that list is hidden. Press {hasEverRun ? 'Refresh models' : 'Detect models'} again.</p>
      )}
      {problem && (
        <div className="detect-problem" data-discovery-problem={fresh!.error!.kind}>
          <p><strong>{problem.heading}</strong></p>
          <p className="small">{problem.text}</p>
          <p className="small muted">This is only about asking for the model list. It does not say anything about generation or embeddings.</p>
        </div>
      )}
      {fresh?.error?.kind === 'cancelled' && <p className="small" data-discovery-problem="cancelled">Detection cancelled. Nothing changed.</p>}

      {fresh && !fresh.error && (
        <div className="detect-result" data-discovery-result>
          <h4>What the server reported</h4>
          <dl className="facts" data-discovery-facts>
            <dt>Server reachable</dt><dd data-fact="reachable">{fresh.reachable ? 'Yes' : 'No'}</dd>
            <dt>Models listed</dt><dd data-fact="listed">{fresh.models.length === 0 ? 'None' : `${fresh.models.length}${fresh.modelsTruncated ? ' (first 200 shown)' : ''}`}</dd>
            <dt>Loaded state</dt><dd data-fact="loaded-source">{loadedSourceText(fresh, { adapterType, presetId })}</dd>
            <dt>Asked</dt><dd>{new Date(fresh.checkedAt).toLocaleTimeString()} ({fresh.durationMs} ms), {fresh.endpoint}</dd>
          </dl>
          {fresh.models.length === 0 ? (
            <p data-discovery-empty>{EMPTY_LIST_TEXT}</p>
          ) : (
            <div className="detect-table" role="region" aria-label="Detected models" tabIndex={0}>
              <table data-discovery-table>
                <caption className="sr-only">Models the server lists, with what is known about each. Listing a model does not show that it works.</caption>
                <thead><tr><th scope="col">Model</th><th scope="col">Loaded</th><th scope="col">Kind</th><th scope="col">Generation test</th><th scope="col">Embedding test</th></tr></thead>
                <tbody>
                  {fresh.models.map((m) => (
                    <tr key={m.id} data-model-row={m.id}>
                      <th scope="row">{m.id}</th>
                      <td data-cell="loaded" data-loaded={String(m.loaded)}>{loadedLabel(m.loaded)}</td>
                      <td data-cell="kind">{kindLabel(m)}</td>
                      <td data-cell="generation">{testOutcome(capabilities?.generation, m.id)}</td>
                      <td data-cell="embedding">{testOutcome(capabilities?.embedding, m.id)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small">
            “Listed” means the server named the model. “Loaded” is shown only when the server says so; “Unknown” means it did not say, not that the model is unloaded.
            Test columns come from Test generation and Test embedding, each with its own request. {savedTestsPossible ? '' : 'Save the connection to run those tests.'}
          </p>
        </div>
      )}
    </section>
  );
}

/**
 * Chooses a detected model for ONE role (chat or embedding). A native select (so keyboard and screen readers work) plus an explicit
 * button: arrowing through the list changes nothing. The typed input next to it stays the manual entry path.
 */
export function PickControl({ role, models, current, result, onUse }: {
  role: 'chat' | 'embedding';
  models: DiscoveredModel[] | null;
  /** The model name currently in the field this control fills. */
  current: string;
  result: DiscoveryResult | null;
  onUse(id: string): void;
}) {
  const uid = useId();
  const [sel, setSel] = useState('');
  const roleLabel = role === 'chat' ? 'chat model' : 'embedding model';
  const subject = sel !== '' && models?.some((m) => m.id === sel) ? sel : current;
  const known = stateOfName(models ? result : null, subject);
  let info: string | null = null;
  if (known === 'absent') info = `“${subject}” is not in the detected list. That is allowed: the name is used exactly as typed.`;
  else if (known) info = known.loaded === false ? notLoadedText(known.id) : known.loaded === 'unknown' ? unknownLoadedText(known.id, result?.loadedStateNote ?? null) : `“${known.id}” is listed and reported as loaded. That does not show that it works: use the test buttons.`;
  return (
    <div className="model-pick" data-model-pick={role}>
      {models === null ? (
        <p className="muted small" data-pick-empty>No detected list yet. Press Detect models above to choose from the server&rsquo;s list, or type the name.</p>
      ) : models.length === 0 ? (
        <p className="muted small" data-pick-empty>The server listed no models, so there is nothing to choose. Type the name instead.</p>
      ) : (
        <div className="model-pick-row">
          <label htmlFor={`${uid}-sel`}>Detected models for the {roleLabel}</label>
          <select id={`${uid}-sel`} data-pick-select={role} value={sel} onChange={(e) => setSel(e.target.value)} aria-describedby={`${uid}-info`}>
            <option value="">Choose a detected model…</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>{`${m.id} · ${loadedLabel(m.loaded)}${m.kindHint ? ` · ${m.kindHint}` : ''}`}</option>
            ))}
          </select>
          <button type="button" className="secondary" data-action={`use-${role}-model`} disabled={sel === ''} onClick={() => { onUse(sel); setSel(''); }}>Use as {roleLabel}</button>
        </div>
      )}
      <p id={`${uid}-info`} className="small" data-pick-info={role}>{info ?? ''}</p>
    </div>
  );
}
