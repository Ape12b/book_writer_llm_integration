// The state line of a Tower view: how far the numbers can be trusted, the Refresh / Cancel buttons, the progress of a running refresh, the error with
// Retry, and the live region that announces changes (NF-03, refinement task 19). It adds no animation (the progress bar is a plain <progress>).
import type { StatusLine } from './towerStatus';

export interface AnalyticsStatusProps {
  testId: string;
  status: StatusLine;
  error: string | null;
  announcement: string;
  /** Shown only once stored data is loaded; an error with no data at all is shown by the view as its own state. */
  onRefresh(): void;
  onCancel(): void;
  onRetry(): void;
  refreshLabel?: string;
}

export function AnalyticsStatus({ testId, status, error, announcement, onRefresh, onCancel, onRetry, refreshLabel = 'Refresh' }: AnalyticsStatusProps) {
  const busy = status.tone === 'busy';
  return (
    <div className="tower-status" data-testid={testId} data-tone={status.tone} data-busy={busy ? 'true' : 'false'}>
      <div className="tower-status-text">
        <p className="tower-status-head"><strong data-testid={`${testId}-headline`}>{status.headline}</strong></p>
        {status.detail && <p className="muted small" data-testid={`${testId}-detail`}>{status.detail}</p>}
        {status.progress && status.progress.total > 0 && (
          <progress max={status.progress.total} value={status.progress.done} aria-label={status.headline} data-testid={`${testId}-progress`} />
        )}
        {error && (
          <p role="alert" className="error" data-testid={`${testId}-error`}>
            {error} <button type="button" data-action="retry-analytics" onClick={onRetry}>Retry</button>
          </p>
        )}
      </div>
      <div className="tower-status-actions">
        {status.canCancel
          ? <button type="button" data-action="cancel-refresh" onClick={onCancel}>Cancel refresh</button>
          : <button type="button" data-action="refresh-analytics" onClick={onRefresh}>{refreshLabel}</button>}
      </div>
      <p className="sr-only" role="status" aria-live="polite" data-testid={`${testId}-live`}>{announcement}</p>
    </div>
  );
}
