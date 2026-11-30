import type { ReactNode } from 'react';
import {
  CAPABILITY_EXPLANATIONS, CAPABILITY_KINDS, CAPABILITY_STATE_LABELS, CAPABILITY_TITLES, CONNECTION_STATE_LABELS, DESTINATION_EXPLANATIONS, DESTINATION_LABELS,
  type CapabilityKind, type CapabilityResult, type ConnectionCapabilities, type ConnectionState, type Destination
} from '@nocturne/domain';

export const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/** Where requests would go, with an unmistakable label (loopback / network / internet). */
export function DestinationBadge({ destination, host, long }: { destination: Destination; host?: string; long?: boolean }) {
  return (
    <span className="destination" data-destination={destination}>
      <span className="badge" data-destination={destination}>{DESTINATION_LABELS[destination]}</span>
      {host && <span className="destination-host"> {host}</span>}
      {long && <span className="muted"> {DESTINATION_EXPLANATIONS[destination]}</span>}
    </span>
  );
}

export function StatusPill({ state }: { state: ConnectionState }) {
  return <span className="status-pill" data-state={state}>{CONNECTION_STATE_LABELS[state]}</span>;
}

export function CapabilityPill({ result }: { result: CapabilityResult }) {
  return <span className="status-pill" data-cap-state={result.state}>{CAPABILITY_STATE_LABELS[result.kind][result.state]}</span>;
}

/**
 * What a connection was shown to do, one row per capability. Each row comes from its own real request: a model list never
 * counts as "works", generation needs a tiny real generation request, embeddings need a real embedding request.
 */
export function CapabilityRows({ capabilities, children }: { capabilities: ConnectionCapabilities; children?: (kind: CapabilityKind) => ReactNode }) {
  return (
    <ul className="capabilities" aria-label="What this connection has been shown to do">
      {CAPABILITY_KINDS.map((k) => {
        const r = capabilities[k];
        return (
          <li key={k} data-capability={k} data-cap-state={r.state}>
            <div className="capability-head">
              <strong>{CAPABILITY_TITLES[k]}</strong> <CapabilityPill result={r} />
            </div>
            <p className="muted small">{CAPABILITY_EXPLANATIONS[k]}</p>
            <p className="small" data-capability-detail>{r.detail}</p>
            {r.state === 'verified' && k === 'embedding' && r.dimension !== null && <p className="small">Model “{r.model}”, {r.dimension} numbers per vector.</p>}
            {r.state === 'verified' && k === 'generation' && r.model && <p className="small">Model “{r.model}”.</p>}
            {children?.(k)}
          </li>
        );
      })}
    </ul>
  );
}

export function hostOf(endpoint: string): string {
  try { return new URL(endpoint).host; } catch { return endpoint; }
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div className="field-control">
        {children}
        {hint && <p className="muted small" id={`${id}-hint`}>{hint}</p>}
      </div>
    </>
  );
}
