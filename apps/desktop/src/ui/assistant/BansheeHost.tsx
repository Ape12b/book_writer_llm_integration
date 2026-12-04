import { useContext, useEffect, useRef, useState } from 'react';
import type { ChatPlace } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import { Drawer } from '../components/Primitives';
import { BansheeLibrarySearch } from '../library/GhostLibrarian';
import { HauntingContext, decayOf } from '../pp/hauntingContext';
import { useRefuge } from '../pp/refuge';
import { AssistantSidebar } from './AssistantSidebar';
import { BansheeOrb } from './BansheeOrb';
import { chimeEnabled, closeBanshee, currentBansheeContext, openBanshee, playBansheeChime, setChimeEnabled, useBansheeState } from './bansheeStore';

const noop=()=>undefined;
/** One global guide; existing reader/editor panes keep their selection and save-before-rewrite callbacks. */
export function BansheeHost({path,go}: {path:string;go(path:string):void}) {
  const app=useApp(), state=useBansheeState(),refuge=useRefuge(),haunting=useContext(HauntingContext);
  const [tab,setTab]=useState<'discuss'|'find'|'guide'>('discuss');
  const [sound,setSound]=useState(chimeEnabled),[narrow,setNarrow]=useState(()=>matchMedia('(max-width:900px)').matches),[modal,setModal]=useState(false);
  const launcher=useRef<HTMLButtonElement>(null),lastPath=useRef(path);
  useEffect(()=>{const query=matchMedia('(max-width:900px)'),update=()=>setNarrow(query.matches);query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
  useEffect(()=>{const update=()=>setModal(!!document.querySelector('dialog[open]'));const observer=new MutationObserver(update);observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});update();return()=>observer.disconnect();},[]);
  useEffect(()=>{if(lastPath.current!==path){lastPath.current=path;closeBanshee();}},[path]);
  useEffect(()=>{if(state.open){setTab(state.request.mode??'discuss');setSound(chimeEnabled());}},[state.nonce,state.open]);
  const close=()=>{closeBanshee();requestAnimationFrame(()=>launcher.current?.focus({preventScroll:true}));};
  const context=currentBansheeContext();
  const request=state.request;
  const chosenPlace=request.place??context?.place;
  const projectId=chosenPlace?.kind==='project'?chosenPlace.projectId:app.settings['nav.activeProjectId'];
  const project=app.projects.find(item=>item.id===projectId)??app.activeProject;
  const place:ChatPlace=request.place??context?.place??{kind:'workspace'};
  const matchingContext=context&&place&&JSON.stringify(context.place)===JSON.stringify(place)?context:null;
  const placeTitle=request.placeTitle??matchingContext?.placeTitle??(place.kind==='workspace'?'General chat':project?.title??'Banshee');
  const open=state.open&&state.inlineCount===0;
  const suspended=refuge.open||refuge.whale;
  const d=decayOf(haunting?.overview??null,project?.id);
  const launch=()=>{void playBansheeChime(true);openBanshee();};
  const head=<header className="banshee-dock-head"><BansheeOrb phase={state.phase}/><div><h2>Banshee</h2><p className="banshee-dock-context">{placeTitle}</p></div><button type="button" aria-label="Close Banshee" onClick={close}>×</button></header>;
  const body=<>
    <div className="banshee-dock-tabs" role="group" aria-label="Banshee tools">{(['discuss','find','guide'] as const).map(value=><button key={value} type="button" aria-pressed={tab===value} onClick={()=>setTab(value)}>{value==='discuss'?'Chat':value==='find'?'Find books':'Help'}</button>)}</div>
    <div className="banshee-dock-content">
      {tab==='discuss'&&<AssistantSidebar key={`${place.kind}:${place.kind==='book'?place.itemId:place.kind==='project'?place.projectId:'workspace'}`} surface="global"
        place={place} placeTitle={placeTitle} host={place.kind==='book'?'reader':'writer'} go={go} onClose={close}
        selection={!request.referenceNoteId?request.selection??matchingContext?.selection??null:null} onClearSelection={matchingContext?.onClearSelection??noop}
        scene={matchingContext?.scene} prepare={matchingContext?.prepare} onProposals={matchingContext?.onProposals} returnPath={path}
        referenceNoteId={request.referenceNoteId} draftRequest={request.draftText||request.action?{text:request.draftText??'',nonce:state.nonce,mode:request.action,selection:request.selection,autoSend:!!request.action}:undefined}/>}
      {tab==='find'&&<BansheeLibrarySearch go={go} onImport={()=>{closeBanshee();go('/library');}} importLabel="Open library to import" onRevealBook={noop}/>}
      {tab==='guide'&&<section className="banshee-guide" aria-label="Banshee guidance"><h3>Your next step</h3>
        <p>{d?.paused?'This project is on hold. Resume it when you are ready.':d?.missedCommitments?`${d.missedCommitments} writing commitments need attention. You can adjust a goal or begin another session.`:'Collect a reference, work on a scene, or take a quiet moment. Your work stays yours.'}</p>
        {project&&<><button type="button" onClick={()=>{closeBanshee();go(`/writing/${project.id}/brainstorm`);}}>Open this story’s journal</button>
          <button type="button" onClick={()=>{haunting?.setPending({projectId:project.id,action:'goal'});closeBanshee();go(`/writing/${project.id}/manuscript`);}}>Goals &amp; sessions</button></>}
        <button type="button" onClick={()=>{closeBanshee();go('/library');}}>Open the library</button>
        <button type="button" onClick={()=>{closeBanshee();go('/grove/assistants');}}>Model and instructions</button>
        <p className="muted small">These directions use the app’s saved state. They do not call a model.</p>
      </section>}
    </div>
    <footer className="banshee-preferences"><label><input type="checkbox" checked={sound} onChange={event=>{setSound(event.target.checked);setChimeEnabled(event.target.checked);if(event.target.checked)void playBansheeChime(true);}}/> Chime</label><label><input type="checkbox" checked={!app.settings['ui.animationPaused']} onChange={event=>void app.setSetting('ui.animationPaused',!event.target.checked)}/> Animation</label></footer>
  </>;
  return <>
    {!open&&!state.inlineCount&&!modal&&!suspended&&<button ref={launcher} className="banshee-launcher" type="button" onClick={launch} aria-label="Open Banshee guide" title="Banshee · your guide"><BansheeOrb phase={state.phase}/><span>Banshee</span></button>}
    {open&&!suspended&&(narrow?<Drawer open onClose={close} title="Banshee" id="banshee-mobile" className="banshee-mobile"><div className="banshee-identity"><BansheeOrb phase={state.phase}/><span>{placeTitle}</span></div>{body}</Drawer>
      :<aside className="banshee-dock" aria-label="Banshee guide" onKeyDown={event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('dialog[open]')){event.preventDefault();close();}}}>{head}{body}</aside>)}
  </>;
}
