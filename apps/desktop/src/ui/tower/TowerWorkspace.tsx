// The Astronomy Tower workspace (NF-03, refinement task 19): the selected project, a tab for every registered Tower module, and the module on show.
// The workspace knows no module by name: it lists `towerRegistry` (modules.ts), so a later graph or temporal module only has to register itself.
// The project is the app's active project (the same choice and picker as the Writing Hall); the tab, filters and open evidence list are remembered per
// project (workspace state `tower:<projectId>`).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Project } from '@nocturne/domain';
import { towerRegistry } from './registry';
import { TowerStateContext, type TowerContextValue } from './towerContext';
import { markReturnHandled, pendingReturn, useTowerState } from './towerState';
import { useWordCounts } from './useAnalytics';
import { goalTarget } from './goalTarget';
import { LookoutGoalsContext, useLookoutGoals } from './lookoutGoals';
import './tower-polish.css';

export function TowerWorkspace({ project, go, openPicker }: { project: Project; go(path: string): void; openPicker(): void }) {
  const api = useTowerState(project.id);
  const overview = useWordCounts(project.id);
  const goals = useLookoutGoals(project.id);
  const target = goalTarget(goals.goals);
  const counts = overview.data?.counts;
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
      <div className="lookout-overview">
        <div className="lookout-project">
          <span className="lookout-project-label">Current manuscript</span>
          <strong data-testid="tower-project-title" title={project.title}>{project.title}</strong>
          <button type="button" className="secondary" data-action="change-project" onClick={openPicker}>Change project</button>
        </div>
        <dl className="lookout-metrics" aria-label="Manuscript overview" aria-busy={overview.loading}>
          <div><dt>Manuscript words</dt><dd>{counts ? counts.projectWords.toLocaleString() : '—'}</dd></div>
          <div><dt>Chapters</dt><dd>{counts ? counts.items.filter(item => item.kind === 'chapter').length.toLocaleString() : '—'}</dd></div>
          <div className="lookout-goal-metric"><dt>{target || goals.goals === null ? 'Goal target' : 'Scenes'}</dt><dd>
            {target ? <button type="button" className="lookout-goal-button" onClick={() => select('captains-log')} aria-label={`Goal target ${target.amount.toLocaleString()} ${target.unit}. Progress not recorded. Open Captain’s Log.`} title={`${target.goal.daysOfWeek.map(day => ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][day]).join(', ')} · due ${target.goal.dueTime}. Open Captain’s Log.`}>{target.amount.toLocaleString()} <span>{target.unit}</span></button>
              : goals.goals === null ? '—' : counts ? counts.items.filter(item => item.kind === 'scene').length.toLocaleString() : '—'}
            <small>{target ? 'Progress not recorded' : goals.error ? 'Goal unavailable' : goals.goals === null ? 'Reading saved goals…' : 'No goal configured'}</small>
          </dd></div>
        </dl>
      </div>
      {overview.data && overview.data.state !== 'fresh' && <p className="lookout-overview-note" role="status">{overview.data.state === 'rebuilding' ? 'Refreshing manuscript totals…' : overview.data.state === 'neverComputed' ? 'Manuscript totals have not been counted yet. Open The Voyage to refresh them.' : 'Some manuscript totals are out of date. Open The Voyage to refresh them.'}</p>}
      {overview.error && <p className="lookout-overview-note">The manuscript overview could not refresh. {overview.data ? 'The latest stored totals remain visible.' : 'Open The Voyage to retry.'}</p>}
      <div role="tablist" aria-label="Lookout views" className="tabs lookout-tabs">
        {listed.map(({ module, availability }) => {
          const i = available.findIndex((l) => l.module.id === module.id);
          return (
            <button key={module.id} role="tab" id={`tower-tab-${module.id}`} aria-label={module.label} aria-describedby={`tower-tab-description-${module.id}`} aria-selected={module.id === tab} aria-controls="tower-panel" tabIndex={module.id === tab ? 0 : -1}
              disabled={!availability.available} title={availability.available ? module.description : availability.reason} data-module={module.id}
              onClick={() => select(module.id)}
              onKeyDown={(e) => {
                if (i < 0) return;
                const next = e.key === 'ArrowRight' ? available[(i + 1) % available.length] : e.key === 'ArrowLeft' ? available[(i - 1 + available.length) % available.length]
                  : e.key === 'Home' ? available[0] : e.key === 'End' ? available[available.length - 1] : undefined;
                if (next) { e.preventDefault(); select(next.module.id); focusTab(next.module.id); }
              }}>
              <span>{module.label}</span><small id={`tower-tab-description-${module.id}`}>{module.description}</small>
            </button>
          );
        })}
      </div>
      <div id="tower-panel" role="tabpanel" aria-labelledby={tab ? `tower-tab-${tab}` : undefined} className="tower-panel">
        {!api.loaded && <p role="status" aria-busy="true" data-testid="tower-loading">Opening the Lookout…</p>}
        {api.loaded && !Active && <p role="status" data-testid="tower-no-modules">No Lookout view is available.</p>}
        {api.loaded && Active && (
          <TowerStateContext.Provider value={value}>
            <LookoutGoalsContext.Provider value={goals}>
              <Active key={`${project.id}:${active!.id}`} projectId={project.id} projectTitle={project.title} go={go} />
            </LookoutGoalsContext.Provider>
          </TowerStateContext.Provider>
        )}
      </div>
    </div>
  );
}
