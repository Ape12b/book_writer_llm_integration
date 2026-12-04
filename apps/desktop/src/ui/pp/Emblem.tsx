import type { EmblemStage } from '@nocturne/domain';
import { Art } from './Art';

/** The in-app emblem: a brass compass mark that tarnishes, then shows restrained green seepage, with inactivity. Decorative; the wordmark beside it is real text. */
export function Emblem({ stage }: { stage: EmblemStage }) {
  return (
    <span className="pp-emblem" data-emblem-stage={stage} aria-hidden="true">
      <svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="21" className="pp-emblem-ring" /><path d="M24 7l4 13 13 4-13 4-4 13-4-13-13-4 13-4Z" className="pp-emblem-star" /><circle cx="24" cy="24" r="3" className="pp-emblem-core" /></svg>
      {stage !== 'bright' && <Art id="emblem_tarnish" />}
      {stage === 'seeping' && <Art id="emblem_seepage" />}
    </span>
  );
}
