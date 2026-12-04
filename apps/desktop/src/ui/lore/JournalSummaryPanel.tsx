import { useEffect, useRef, useState } from 'react';
import type { AssistantView, JournalSummaryRun, JournalSummaryView } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import { call } from '../app/api';
import type { SummaryTarget } from './ManuscriptAtlas';

export interface SummaryCandidate {target:SummaryTarget;title:string;nonce:number}
const key=(target:SummaryTarget)=>`${target.kind}:${target.id}`;

/** Hover/focus reads only the cache. Generation is an explicit, separately enabled action. */
export function JournalSummaryPanel({projectId,candidate,onClose}:{projectId:string;candidate:SummaryCandidate|null;onClose():void}) {
  const app=useApp();
  const [profiles,setProfiles]=useState<AssistantView[]>([]);
  const [profilesError,setProfilesError]=useState('');
  const [view,setView]=useState<JournalSummaryView|null>(null);
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const [run,setRun]=useState<JournalSummaryRun|null>(null);
  const [starting,setStarting]=useState(false);
  const serial=useRef(0);
  const latest=useRef(candidate);latest.current=candidate;
  const enabled=app.settings['journal.aiSummaries'];
  const automatic=app.settings['journal.autoRefresh'];
  const profileId=app.settings['journal.summaryProfileId']??'';
  const terminal=(phase:JournalSummaryRun['phase'])=>phase==='done'||phase==='failed'||phase==='cancelled';
  useEffect(()=>{let active=true;void call('assistant:list').then(next=>{if(active){setProfiles(next);setProfilesError('');}}).catch(()=>{if(active)setProfilesError('Assistant profiles are unavailable. Cached summaries still work.');});return()=>{active=false;};},[projectId]);
  useEffect(()=>{
    if(!candidate)return;
    const outside=(event:PointerEvent)=>{const node=event.target instanceof Element?event.target:null;if(!node?.closest('.journal-summary-peek,.journal-summary-settings,.journal-atlas-row'))onClose();};
    document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);
  },[candidate!==null,onClose]);
  useEffect(()=>{
    const mine=++serial.current;setView(null);setError('');
    if(!candidate){setLoading(false);return;}
    setLoading(true);
    const timer=setTimeout(()=>{
      void call('journal:summary',{projectId,target:candidate.target}).then(next=>{if(serial.current===mine){setView(next);setLoading(false);}})
        .catch(reason=>{if(serial.current===mine){setError(reason instanceof Error?reason.message:'The cached summary could not be read.');setLoading(false);}});
    },250);
    return()=>{clearTimeout(timer);if(serial.current===mine)serial.current++;};
  },[projectId,candidate?.nonce]);
  useEffect(()=>{
    if(!run||terminal(run.phase))return;
    let active=true,timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{
      try {
        const next=await call('journal:summaryStatus',{runId:run.runId});
        if(!active)return;setRun(next);
        if(next.phase==='done'&&latest.current&&key(latest.current.target)===key(next.target)){
          const cached=await call('journal:summary',{projectId,target:next.target});
          if(active&&latest.current&&key(latest.current.target)===key(next.target))setView(cached);
        }
        if(!terminal(next.phase))timer=setTimeout(()=>void poll(),900);
      }catch(reason){if(active)setError(reason instanceof Error?reason.message:'Summary status could not be read.');}
    };
    timer=setTimeout(()=>void poll(),400);
    return()=>{active=false;if(timer)clearTimeout(timer);};
  },[run?.runId,projectId]);
  const refresh=async()=>{
    if(!candidate||starting||!enabled||!profileId)return;
    setStarting(true);setError('');
    try{setRun(await call('journal:refreshSummary',{projectId,target:candidate.target,force:true}));}
    catch(reason){setError(reason instanceof Error?reason.message:'A summary could not be generated.');}
    finally{setStarting(false);}
  };
  const setting=async(name:'journal.aiSummaries'|'journal.autoRefresh',value:boolean)=>{
    try{await app.setSetting(name,value);setError('');}catch(reason){setError(reason instanceof Error?reason.message:'The summary preference was not saved.');}
  };
  const activeRun=run&&!terminal(run.phase);
  return <div className="journal-summary-tools">
    <details className="journal-summary-settings"><summary>Atlas summaries <small>{enabled?'On':'Cached only'}</small></summary>
      <p>Hover or focus a manuscript title to read its saved summary. Opening a preview never sends text to a model.</p>
      <label className="journal-check"><input type="checkbox" checked={enabled} onChange={event=>void setting('journal.aiSummaries',event.target.checked)}/> Allow AI summaries</label>
      <label htmlFor="journal-summary-profile">Use existing assistant</label>
      <select id="journal-summary-profile" value={profileId} onChange={event=>{void app.setSetting('journal.summaryProfileId',event.target.value||null).catch(reason=>setError(reason instanceof Error?reason.message:'The assistant choice was not saved.'));}}>
        <option value="">Choose an assistant…</option>{profiles.map(profile=><option key={profile.profile.id} value={profile.profile.id}>{profile.profile.name}{!profile.connection?' · no connection':''}</option>)}
      </select>
      {profiles.length===0&&!profilesError&&<p>No assistant configured. Your atlas and saved summaries work offline.</p>}
      {profilesError&&<p role="status">{profilesError}</p>}
      <label className="journal-check"><input type="checkbox" checked={automatic} disabled={!enabled} onChange={event=>void setting('journal.autoRefresh',event.target.checked)}/> Queue updates after saved manuscript changes</label>
      <p>Generation uses this assistant’s existing source approvals and connection. Drafts are never sent automatically.</p>
    </details>
    {candidate&&<aside className="journal-summary-peek" aria-label="Cached manuscript summary">
      <div><span className="journal-eyebrow">Atlas note</span><button type="button" aria-label="Close summary preview" onClick={onClose}>×</button></div>
      <h3>{candidate.title}</h3>
      {loading?<p role="status">Reading saved summary…</p>:view?.summary?<>
        <span className={`journal-summary-state state-${view.state}`}>{view.state==='fresh'?'Up to date':'Saved summary · out of date'}</span>
        <p className="journal-summary-text">{view.summary.text}</p>
        <small>{view.summary.documentCount} manuscript {view.summary.documentCount===1?'document':'documents'} · {new Date(view.summary.generatedAt).toLocaleString()}</small>
      </>:<p>{view?.reason||'No saved summary yet. You can keep using the atlas without one.'}</p>}
      {view?.state==='stale'&&view.reason&&<p className="journal-summary-reason">{view.reason}</p>}
      {error&&<p role="alert" className="error">{error}</p>}
      {activeRun?<div className="journal-summary-run" role="status"><p>{run.message}</p><progress max={Math.max(1,run.total)} value={run.completed}/><button type="button" onClick={()=>{void call('journal:cancelSummary',{runId:run.runId}).then(()=>setRun(current=>current?{...current,phase:'cancelled',message:'Summary update cancelled.'}:null)).catch(reason=>setError(reason instanceof Error?reason.message:'Cancellation was unavailable.'));}}>Cancel update</button></div>
        :<button type="button" disabled={!enabled||!profileId||starting} onClick={()=>void refresh()}>{starting?'Queuing…':view?.summary?'Refresh summary':'Generate summary'}</button>}
      {run&&terminal(run.phase)&&<p role="status" className={run.phase==='failed'?'error':'muted'}>{run.error||run.message}</p>}
      {!enabled&&<small>AI generation is off. Enable it in Atlas summaries when you want to create or refresh a summary.</small>}
    </aside>}
  </div>;
}
