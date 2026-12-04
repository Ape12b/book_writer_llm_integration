import { describeDecay } from '@nocturne/domain';
import { CoverDecay } from './CoverDecay';
import { decayOf, useHauntingContext } from './hauntingContext';
/** Hub footer: the active project's cover condition, in text as well as the overlay. Shown only when a project is active. */
export function HubProjectStatus({ projectId, name }: { projectId: string | null; name: string }) {
  const { overview } = useHauntingContext();
  const d = decayOf(overview, projectId);
  if (!projectId || !d) return null;
  return (
    <span className="pp-hub-project" data-testid="hub-project-status">
      <CoverDecay projectId={projectId} className="pp-cover-mini"><span aria-hidden="true">✎</span></CoverDecay>
      <span><strong>{name}</strong> · {describeDecay(d)}</span>
    </span>
  );
}
