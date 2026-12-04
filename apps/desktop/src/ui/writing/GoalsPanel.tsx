import { useEffect, useState } from 'react';
import type { Project } from '@nocturne/domain';
import { GoalEditor } from '../pp/GoalEditor';
import { useProjectHaunting, type ProjectHauntingController } from '../pp/ProjectHaunting';

const DAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const GOALS={newWords:'New words',focusedWriting:'Focused minutes',editing:'Editing saves',research:'Research sessions',explicit:'Complete a session'} as const;
export function GoalsPanel({project,controller}:{project:Project;controller?:ProjectHauntingController}) {
  return controller?<ProjectGoals project={project} c={controller}/>:<ManagedGoals project={project}/>;
}
function ManagedGoals({project}:{project:Project}) {const controller=useProjectHaunting(project);return <ProjectGoals project={project} c={controller}/>;}
/** The existing project controller stays mounted above tabs. This view owns no reaction timer or character. */
function ProjectGoals({project,c}:{project:Project;c:ProjectHauntingController}) {
  const [goalsOpen,setGoalsOpen]=useState(false);
  useEffect(()=>{if(c.editing!==null)setGoalsOpen(true);},[c.editing]);
  const pending=c.busy||!c.d;
  return <aside className="captain-panel goals-sessions-panel" aria-label="Goals and sessions" data-project-id={project.id}>
    <div className="captain-heading"><h2>Goals &amp; sessions</h2></div>
    <div className="captain-performance-body">
      <p className="captain-mood">{c.paused?'Project on hold':c.d?.missedCommitments?`${c.d.missedCommitments} missed ${c.d.missedCommitments===1?'commitment':'commitments'}`:'Your next chapter awaits'}</p>
      <div className="captain-controls">
        {c.endsAt===null?<button type="button" className="captain-primary" data-action="start-session" disabled={pending||c.paused} onClick={()=>c.startSession(10)}>Start 10-minute session</button>
          :<div className="captain-session"><p role="timer" data-testid="session-timer">{c.finished?'Session time is up':`${c.mm}:${c.ss} left`}</p><button type="button" data-action="stop-session" onClick={()=>c.setEndsAt(null)}>Stop timer</button></div>}
        <button type="button" data-action="complete-session" disabled={pending||c.paused} onClick={()=>void c.complete()}>Complete session</button>
        <button type="button" data-action="toggle-hold" disabled={pending} onClick={()=>void c.hold(!c.paused)}>{c.paused?'Resume project':'Put project on hold'}</button>
        {c.endsAt!==null&&<p className="captain-hint">The timer is a guide. Complete session records your work.</p>}
      </div>
      <details className="captain-goals" open={goalsOpen} onToggle={event=>setGoalsOpen(event.currentTarget.open)}><summary>Goals &amp; deadlines</summary>
        <p className="captain-hint">{c.h.overview?.timeZone??'Local time'}. Editing and research can count too.</p>
        {c.goalsError&&<p role="alert" className="error">{c.goalsError} <button onClick={()=>void c.loadGoals()}>Retry</button></p>}
        {!c.goalsLoaded?<p role="status">Loading goals…</p>:!c.goalsError&&c.goals.length===0&&c.editing===null?<p>No goals yet. Choose a commitment that works for you.</p>:null}
        <ul className="captain-goal-list">{c.goals.map(goal=><li key={goal.id} data-goal-id={goal.id}><span>{GOALS[goal.kind]}{goal.kind==='explicit'?'':`: ${goal.target}`}<small>{goal.daysOfWeek.map(day=>DAYS[day]).join(' ')} · by {goal.dueTime}</small></span>
          <div><button type="button" data-action="edit-goal" onClick={()=>c.setEditing(goal)}>Adjust deadline</button><button type="button" data-action="remove-goal" onClick={()=>void c.archiveGoal(goal)}>Remove goal</button></div></li>)}</ul>
        {c.editing===null?<button type="button" data-action="add-goal" disabled={!c.goalsLoaded||!!c.goalsError} onClick={()=>c.setEditing('new')}>Add goal</button>
          :<GoalEditor key={c.editing==='new'?'new':c.editing.id} projectId={project.id} goal={c.editing==='new'?null:c.editing} timeZone={c.h.overview?.timeZone??'local'} draft={c.goalDraft} onDraftChange={c.setGoalDraft}
            onSaved={()=>{c.setEditing(null);void c.loadGoals();void c.h.refresh();}} onCancel={()=>c.setEditing(null)}/>}
      </details>
      {c.message&&<p role="status" data-testid="haunting-status">{c.message}</p>}{c.error&&<p role="alert" className="error">{c.error}</p>}
    </div>
  </aside>;
}
