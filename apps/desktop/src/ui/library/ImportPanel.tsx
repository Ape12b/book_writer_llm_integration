import { IMPORT_FAILURE_TITLES, type ImportJob } from '@nocturne/domain';
import { call } from '../app/api';

const STAGE_TEXT: Record<ImportJob['stage'], string> = {
  queued: 'Waiting…',
  reading: 'Copying into Library storage…',
  checking: 'Checking for duplicates…',
  inspecting: 'Reading the book’s details…',
  saving: 'Saving…',
  done: ''
};

const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;

export interface ImportPanelProps {
  jobs: ImportJob[];
  /** Re-reads jobs and the Library after a job action. */
  refresh(): void;
  openItem(itemId: string): void;
  onError(message: string): void;
}

/** Progress, cancellation, retry and duplicate decisions for imports. Failures are `alert`s; progress is a polite status. */
export function ImportPanel({ jobs, refresh, openItem, onError }: ImportPanelProps) {
  if (jobs.length === 0) return null;

  const act = (fn: () => Promise<unknown>) => () => {
    void fn().then(refresh).catch((e: unknown) => { onError(e instanceof Error ? e.message : 'That did not work'); refresh(); });
  };

  return (
    <section className="import-panel" aria-label="Imports">
      <h2 className="visually-hidden">Imports</h2>
      <ul>
        {jobs.map((j) => (
          <li key={j.id} className="import-job" data-job-id={j.id} data-state={j.state} data-failure={j.failure?.kind ?? ''}>
            {j.state === 'running' && (
              <div role="status">
                <strong>{j.fileName}</strong>
                <span className="muted"> · {STAGE_TEXT[j.stage]}</span>
                <div className="progress-row">
                  <progress aria-label={`Importing ${j.fileName}`} max={j.bytesTotal || undefined} value={j.bytesTotal ? j.bytesDone : undefined} />
                  <span className="muted">{j.bytesTotal ? `${mb(j.bytesDone)} of ${mb(j.bytesTotal)}` : ''}</span>
                  <button type="button" data-action="cancel-import" onClick={act(() => call('import:cancel', { jobId: j.id }))}>Cancel</button>
                </div>
              </div>
            )}
            {j.state === 'succeeded' && (
              <div role="status">
                <strong>{j.fileName}</strong> <span>was added to your Library.</span>
                <div className="job-actions">
                  {j.itemId && <button type="button" data-action="open-imported" onClick={() => openItem(j.itemId!)}>Open</button>}
                  <button type="button" className="secondary" data-action="dismiss-import" onClick={act(() => call('import:dismiss', { jobId: j.id }))}>Dismiss</button>
                </div>
              </div>
            )}
            {j.state === 'duplicate' && (
              <div role="alert">
                <strong>{j.fileName}</strong> <span>has the same contents as {j.duplicates.length === 1 ? 'a book' : 'books'} already in your Library:</span>{' '}
                {j.duplicates.map((d) => <em key={d.itemId}>“{d.title}”{d.removed ? ' (in Removed)' : ''} </em>)}
                <div className="job-actions">
                  {j.duplicates.filter((d) => !d.removed).slice(0, 1).map((d) => (
                    <button key={d.itemId} type="button" data-action="open-existing" onClick={() => openItem(d.itemId)}>Open existing</button>
                  ))}
                  {j.duplicates.filter((d) => d.removed).slice(0, 1).map((d) => (
                    <button key={d.itemId} type="button" data-action="restore-existing"
                      onClick={act(async () => { await call('library:restore', { itemId: d.itemId }); await call('import:dismiss', { jobId: j.id }); })}>Restore the removed one</button>
                  ))}
                  <button type="button" data-action="import-copy" onClick={act(() => call('import:retry', { jobId: j.id, allowDuplicate: true }))}>Import another copy</button>
                  <button type="button" className="secondary" data-action="dismiss-import" onClick={act(() => call('import:dismiss', { jobId: j.id }))}>Skip this file</button>
                </div>
              </div>
            )}
            {j.state === 'failed' && j.failure && (
              <div role="alert">
                <strong>{j.fileName}</strong>: <span className="error">{IMPORT_FAILURE_TITLES[j.failure.kind]}.</span> <span>{j.failure.message}</span>
                <div className="job-actions">
                  <button type="button" data-action="retry-import" onClick={act(() => call('import:retry', { jobId: j.id }))}>Retry</button>
                  <button type="button" className="secondary" data-action="dismiss-import" onClick={act(() => call('import:dismiss', { jobId: j.id }))}>Dismiss</button>
                </div>
              </div>
            )}
            {j.state === 'cancelled' && (
              <div role="status">
                <strong>{j.fileName}</strong> <span>was cancelled. Nothing was added to your Library.</span>
                <div className="job-actions">
                  <button type="button" data-action="retry-import" onClick={act(() => call('import:retry', { jobId: j.id }))}>Retry</button>
                  <button type="button" className="secondary" data-action="dismiss-import" onClick={act(() => call('import:dismiss', { jobId: j.id }))}>Dismiss</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
