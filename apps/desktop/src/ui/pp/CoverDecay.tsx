import type { ReactNode } from 'react';
import { describeDecay, type DecayStage } from '@nocturne/domain';
import { Art } from './Art';
import { decayOf, useHauntingContext } from './hauntingContext';
const OVERLAY = { tarnished: 'decay_tarnished', mouldy: 'decay_mouldy', haunted: 'decay_haunted' } as const;
/** A project cover with its decay stage. The stage is text for screen readers (and beside the cover where the host shows it); it is never overprinted on the thumbnail.
 *  Visual only: the overlay is pointer-transparent decoration and nothing about the manuscript depends on it. */
export function CoverDecay({ projectId, children, className }: { projectId: string | null | undefined; children: ReactNode; className?: string }) {
  const { overview } = useHauntingContext();
  const d = decayOf(overview, projectId);
  const stage: DecayStage = d?.stage ?? 'fresh';
  return (
    <span className={`pp-project-cover${className ? ` ${className}` : ''}`} data-decay-stage={stage} data-decay-reason={d?.reason ?? 'fresh'}>
      {children}
      {stage !== 'fresh' && <Art id={OVERLAY[stage]} />}
      {d && (stage !== 'fresh' || d.paused) && <span className="sr-only">Cover condition: {describeDecay(d)}</span>}
    </span>
  );
}
