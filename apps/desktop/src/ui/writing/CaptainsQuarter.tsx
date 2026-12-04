import { useEffect, useState } from 'react';
import { type Project, type WritingTab } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import { JournalWorkspace } from '../lore/JournalWorkspace';
import { ManuscriptView, type ManuscriptPanelControls } from '../manuscript/ManuscriptView';
import { decayOf, useHauntingContext } from '../pp/hauntingContext';
import { useProjectHaunting } from '../pp/ProjectHaunting';
import { StagingView } from '../staging/StagingView';
import { CaptainPanel } from './CaptainPanel';
import { projectBinding } from './projectBinding';
import './captain-writing.css';

const TAB_LABELS: Record<WritingTab, string> = { manuscript: 'Manuscript', lore: 'Journal', brainstorm: 'Journal', import: 'Import' };
// Existing lore and brainstorm URLs remain valid entry points to the same journal.
const VISIBLE_TABS:WritingTab[]=['manuscript','brainstorm','import'];

function ProjectShelf({ project, tab, go, openPicker }: {
  project: Project | null; tab: WritingTab; go(path: string): void; openPicker(): void;
}) {
  const app = useApp();
  const haunting = useHauntingContext();
  const thresholds = app.settings['haunting.thresholds'];
  const projects = app.projects.filter(p => !p.deletedAt && p.status !== 'archived');
  const state = projectBinding(decayOf(haunting.overview, project?.id), thresholds);
  return <section className="captain-projects" aria-label="Writing projects">
    <div className="captain-projects-heading"><label htmlFor="captain-project-choice">Project</label><button type="button" className="captain-project-picker" title="Create, delete or restore a writing project" onClick={openPicker}>Manage projects</button></div>
    <select id="captain-project-choice" value={project?.id ?? ''} onChange={e => { if (e.target.value) go(`/writing/${e.target.value}/${tab}`); }}>
      {!project && <option value="">Choose a project</option>}
      {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
    </select>
    {project && <p className="captain-project-condition" data-project-id={project.id} data-binding={state.stage}><span aria-hidden="true">✦</span> {state.label}</p>}
    {app.projects.length === 0 && <p className="muted">Choose or create a project to begin.</p>}
  </section>;
}

/** Keep the project controller above tab content so a short session survives switching tools. */
function ProjectWorkbench({ project, tab, go, openPicker }: {
  project: Project; tab: WritingTab; go(path: string): void; openPicker(): void;
}) {
  const controller = useProjectHaunting(project);
  const haunting = useHauntingContext();
  const [captainOpen, setCaptainOpen] = useState(false);
  useEffect(() => { if (controller.editing !== null || controller.endsAt !== null) setCaptainOpen(true); }, [controller.editing, controller.endsAt]);
  const d = decayOf(haunting.overview, project.id);
  const shelf = <ProjectShelf project={project} tab={tab} go={go} openPicker={openPicker}/>;
  const missed = !d?.paused && !!d?.missedCommitments;
  const deadlineStrip = ({ visible, toggle }: ManuscriptPanelControls) => <div className="captain-deadline-strip" data-overdue={missed ? 'true' : 'false'}>
    <span>{d?.paused ? 'Project on hold' : missed ? `${d!.missedCommitments} missed ${d!.missedCommitments === 1 ? 'commitment' : 'commitments'}` : 'Your next chapter awaits'}</span>
    <button type="button" data-action="adjust-goals" aria-controls="captain-writing-drawer" aria-expanded={visible} onClick={() => {
      toggle();
      if (!visible) haunting.setPending({ projectId: project.id, action: 'goal' });
    }}>Adjust goals</button>
  </div>;
  const captain = <CaptainPanel project={project} controller={controller}/>;
  if(tab==='lore'||tab==='brainstorm')return <div className="captain-journal-container">
    <div className="journal-project-bar">{shelf}<button type="button" aria-expanded={captainOpen} aria-controls="captain-tools-drawer" onClick={()=>setCaptainOpen(value=>!value)}>Goals &amp; sessions</button></div>
    <div className="journal-workspace-with-goals"><JournalWorkspace project={project} routeTab={tab} go={go} onOpenRecord={()=>setCaptainOpen(false)}/><aside id="captain-tools-drawer" className="captain-panel-slot" hidden={!captainOpen}>{captain}</aside></div>
  </div>;
  return tab === 'manuscript'
    ? <ManuscriptView project={project} go={go} captainMode projectShelf={shelf} editorBanner={deadlineStrip} rightPanel={captain} rightPanelOpen={captainOpen} onRightPanelOpenChange={setCaptainOpen}/>
    : <div className="captain-other-workspace">
      <aside className="captain-project-rail">{shelf}</aside>
      <div className="captain-tools-panel">
        <div className="captain-tool-actions"><button type="button" aria-expanded={captainOpen} aria-controls="captain-tools-drawer" onClick={() => setCaptainOpen(value => !value)}>Goals &amp; sessions</button></div>
        {tab === 'import' && <StagingView key={project.id} project={project} go={go}/>}
      </div>
      <aside id="captain-tools-drawer" className="captain-panel-slot" hidden={!captainOpen}>{captain}</aside>
    </div>;
}

/** The existing writing tools in their captain's cabin. All editing and navigation use the original controllers. */
export function CaptainsQuarter({ project, tab, go, openPicker }: {
  project: Project | null; tab: WritingTab; go(path: string): void; openPicker(): void;
}) {
  const haunting = useHauntingContext();
  const d = decayOf(haunting.overview, project?.id);
  const caption = !project ? 'Choose a project to begin.' : d?.paused ? `${project.title} · On hold`
    : d?.missedCommitments ? `${project.title} · ${d.missedCommitments} missed ${d.missedCommitments === 1 ? 'commitment' : 'commitments'}` : project.title;
  return <section className="workspace workspace-fill captain-workspace" aria-labelledby="workspace-heading" data-writing-tab={tab}>
    <div className="captain-title-row">
      <h1 id="workspace-heading" tabIndex={-1}>Captain’s Quarters</h1>
      <span className="captain-active-project" title={caption}>{caption}</span>
    </div>
    <div className="captain-workbench-tabs tabs" role="tablist" aria-label="Captain’s Quarters views">
      {VISIBLE_TABS.map(t => <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={t === tab||(t==='brainstorm'&&tab==='lore')}
        aria-controls="workspace-panel" tabIndex={t === tab||(t==='brainstorm'&&tab==='lore') ? 0 : -1}
        onClick={() => go(`/writing/${project?.id ?? ''}/${t}`)} disabled={!project}
        onKeyDown={e => {
          const at = VISIBLE_TABS.indexOf(t);
          const next = e.key === 'ArrowRight' ? VISIBLE_TABS[(at + 1) % VISIBLE_TABS.length]
            : e.key === 'ArrowLeft' ? VISIBLE_TABS[(at - 1 + VISIBLE_TABS.length) % VISIBLE_TABS.length] : null;
          if (next && project) { e.preventDefault(); go(`/writing/${project.id}/${next}`); requestAnimationFrame(() => document.getElementById(`tab-${next}`)?.focus()); }
        }}>{TAB_LABELS[t]}</button>)}
    </div>
    <div id="workspace-panel" className="captain-tab-panel" role="tabpanel" aria-labelledby={`tab-${tab==='lore'?'brainstorm':tab}`}>
      {project ? <ProjectWorkbench key={project.id} project={project} tab={tab} go={go} openPicker={openPicker}/>
        : <div className="empty captain-empty"><h2>No project selected</h2><p>Bring a story to the captain’s desk.</p><button type="button" onClick={openPicker}>Choose a project</button></div>}
    </div>
  </section>;
}
