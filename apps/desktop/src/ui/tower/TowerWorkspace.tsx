// The Astronomy Tower workspace (NF-03, refinement task 19): the selected project, a tab for every registered Tower module, and the module on show.
// The workspace knows no module by name: it lists `towerRegistry` (modules.ts), so a later graph or temporal module only has to register itself.
// The project is the app's active project (the same choice and picker as the Writing Hall); the tab, filters and open evidence list are remembered per
// project (workspace state `tower:<projectId>`).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Project } from '@nocturne/domain';
import { towerRegistry } from './registry';
import { TowerStateContext, type TowerContextValue } from './towerContext';
import { markReturnHandled, pendingReturn, useTowerState } from './towerState';

export function TowerWorkspace({ project, go, openPicker }: { project: Project; go(path: string): void; openPicker(): void }) {
  const api = useTowerState(project.id);
  const [returning, setReturning] = useState(() => pendingReturn(project.id));
  const ctx = useMemo(() => ({ projectId: project.id }), [project.id]);
  const listed = towerRegistry.list(ctx);
  const tab = towerRegistry.resolveTab(returning ? 'lore' : api.state.tab, ctx);

  const markReturned = useCallback(() => { setReturning((r) => { if (r) markReturnHandled(r); return null; }); }, []);
  const value = useMemo<TowerContextValue>(() => ({ ...api, returning, markReturned }), [api, returning, markReturned]);

  // Coming back from a passage shows the Lore view it was opened from.
  useEffect(() => { if (returning && api.loaded && api.state.tab !== 'lore') api.update({ tab: 'lore' }); }, [returning, api]);

  const active = listed.find((l) => l.module.id === tab)?.module ?? null;
  const Active = active?.component ?? null;
  const focusTab = (id: string): void => { requestAnimationFrame(() => document.getElementById(`tower-tab-${id}`)?.focus()); };
  const select = (id: string): void => api.update({ tab: id });
  const available = listed.filter((l) => l.availability.available);

  return (
    <div className="tower" data-testid="tower-workspace">
      <p className="tower-project">
        Project: <strong data-testid="tower-project-title">{project.title}</strong>{project.origin === 'demo' ? ' (sample)' : ''}{' '}
        <button type="button" className="secondary" data-action="change-project" onClick={openPicker}>Change project</button>
      </p>
      <div role="tablist" aria-label="Astronomy Tower views" className="tabs">
        {listed.map(({ module, availability }) => {
          const i = available.findIndex((l) => l.module.id === module.id);
          return (
            <button key={module.id} role="tab" id={`tower-tab-${module.id}`} aria-selected={module.id === tab} aria-controls="tower-panel" tabIndex={module.id === tab ? 0 : -1}
              disabled={!availability.available} title={availability.available ? module.description : availability.reason} data-module={module.id}
              onClick={() => select(module.id)}
              onKeyDown={(e) => {
                if (i < 0) return;
                const next = e.key === 'ArrowRight' ? available[(i + 1) % available.length] : e.key === 'ArrowLeft' ? available[(i - 1 + available.length) % available.length]
                  : e.key === 'Home' ? available[0] : e.key === 'End' ? available[available.length - 1] : undefined;
                if (next) { e.preventDefault(); select(next.module.id); focusTab(next.module.id); }
              }}>
              {module.label}
            </button>
          );
        })}
      </div>
      <div id="tower-panel" role="tabpanel" aria-labelledby={tab ? `tower-tab-${tab}` : undefined} className="tower-panel">
        {!api.loaded && <p role="status" aria-busy="true" data-testid="tower-loading">Opening the Astronomy Tower…</p>}
        {api.loaded && !Active && <p role="status" data-testid="tower-no-modules">No Tower view is available.</p>}
        {api.loaded && Active && (
          <TowerStateContext.Provider value={value}>
            <Active key={`${project.id}:${active!.id}`} projectId={project.id} projectTitle={project.title} go={go} />
          </TowerStateContext.Provider>
        )}
      </div>
    </div>
  );
}
