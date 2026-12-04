import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { LORE_TYPES, LORE_TYPE_LABELS, parseJournalTarget, type ActRecord, type BrainstormNote, type JournalAssignment, type JournalContext, type JournalTarget, type LoreEntry, type LoreType, type NotePlacementTarget, type NoteProvenanceView, type OutlineItem, type Project } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import { call } from '../app/api';
import { openBanshee } from '../assistant/bansheeStore';
import { Popover } from '../components/Primitives';
import { locatorLabel } from '../capture/captureLogic';
import { ManuscriptAtlas, journalTargetKey } from './ManuscriptAtlas';
import { JournalSummaryPanel, type SummaryCandidate } from './JournalSummaryPanel';
import { JournalRecordEditor, prepareJournalRecord, type JournalRecord } from './JournalRecordEditor';
import { JournalAppearances } from './JournalAppearances';
import { journalDropDestination } from './journalDrop';
import { NotePlacementPicker } from './NotePlacements';
import { loadPrefs, patchPrefs, savePrefs } from './shared';
import './journal.css';

type JournalTab='ideas'|'lore'|'references'|'appearances';
interface JournalPrefs {target:JournalTarget;tab:JournalTab;query:string;tag:string;type:string;record:JournalRecord|null}
const defaults:JournalPrefs={target:{kind:'all'},tab:'ideas',query:'',tag:'',type:'',record:null};
const tabNames:Record<JournalTab,string>={ideas:'Ideas',lore:'Lore',references:'References',appearances:'Appearances'};
const reference=(note:BrainstormNote)=>note.purpose==='reference';
const errorText=(reason:unknown)=>reason instanceof Error?reason.message:'The journal could not complete that action.';

function ReferenceBlurb({note}:{note:BrainstormNote}) {
  const [source,setSource]=useState<NoteProvenanceView|null>(null);
  const [ready,setReady]=useState(false);
  useEffect(()=>{let active=true;void call('capture:provenance',{noteId:note.id}).then(value=>{if(active){setSource(value);setReady(true);}}).catch(()=>{if(active)setReady(true);});return()=>{active=false;};},[note.id]);
  const quote=source?.reading?.quote||source?.manuscript?.quote;
  return <>{source?.reading&&<p className="journal-reference-source">{source.reading.bookTitle} · {locatorLabel(source.reading.locator)}</p>}{source?.manuscript&&<p className="journal-reference-source">{source.manuscript.documentTitle} · manuscript reference</p>}
    {quote?<p className="journal-reference-quote">“{quote.slice(0,190)}{quote.length>190?'…':''}”</p>:<p>{source?.region?'A selected page image. Open the card to inspect the preserved original.':ready?source?'Open the card to inspect its saved source.':'No original source is attached.':'Reading source reference…'}</p>}
    {note.body&&<p className="journal-reference-annotation"><strong>My note:</strong> {note.body.slice(0,140)}{note.body.length>140?'…':''}</p>}</>;
}

/** One shared journal host for both legacy writing routes. Records keep their existing ids and editors. */
export function JournalWorkspace({project,routeTab,go,onOpenRecord}:{project:Project;routeTab:'lore'|'brainstorm';go(path:string):void;onOpenRecord?():void}) {
  const app=useApp();
  const root=useRef<HTMLDivElement>(null);
  const [prefs,setPrefs]=useState<JournalPrefs|null>(null);
  const prefsRef=useRef<JournalPrefs>(defaults);
  const [context,setContext]=useState<JournalContext|null>(null),[all,setAll]=useState<JournalContext|null>(null);
  const [outline,setOutline]=useState<OutlineItem[]>([]),[acts,setActs]=useState<ActRecord[]>([]);
  const [deletedNotes,setDeletedNotes]=useState<BrainstormNote[]>([]),[deletedLore,setDeletedLore]=useState<LoreEntry[]>([]);
  const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [tick,setTick]=useState(0),[editorEpoch,setEditorEpoch]=useState(0),[shown,setShown]=useState(12);
  const [summary,setSummary]=useState<SummaryCandidate|null>(null);
  const [assigning,setAssigning]=useState<JournalRecord|null>(null),[ghost,setGhost]=useState<{x:number;y:number}|null>(null);
  const [cardPosition,setCardPosition]=useState<{x:number;y:number}|null>(null),[minimized,setMinimized]=useState(false);
  const [pendingPlacements,setPendingPlacements]=useState<NotePlacementTarget[]>([]);
  const [newLoreTitle,setNewLoreTitle]=useState(''),[newLoreType,setNewLoreType]=useState<LoreType>('character');
  const [assignmentsOpen,setAssignmentsOpen]=useState(false);
  const [metadataBusy,setMetadataBusy]=useState(false);
  const [movingCard,setMovingCard]=useState(false);
  const dragCleanup=useRef<(()=>void)|null>(null),suppressAssignClick=useRef(false),busyRef=useRef(false);
  const opener=useRef<HTMLElement|null>(null);
  const request=useRef(0);
  const update=useCallback((patch:Partial<JournalPrefs>)=>{
    const next={...prefsRef.current,...patch};prefsRef.current=next;setPrefs(next);savePrefs(`journal:${project.id}`,next);
  },[project.id]);
  useEffect(()=>{
    let active=true;setPrefs(null);setError('');setSummary(null);setContext(null);setAll(null);
    void (async()=>{
      try {
        const [saved,legacy]=await Promise.all([loadPrefs(`journal:${project.id}`,defaults),call('workspace:get',{workspace:`${routeTab}:${project.id}`})]);
        let target:JournalTarget={kind:'all'};try{target=parseJournalTarget(saved.target);}catch{/* A removed view preference cannot block the journal. */}
        const next:JournalPrefs={...defaults,...saved,target,tab:routeTab==='lore'?'lore':saved.tab};
        if(typeof legacy?.selectedId==='string'){
          if(routeTab==='lore')next.record={kind:'lore',id:legacy.selectedId,title:'Journal entry'};
          else{
            const externalHandoff=saved.record?.kind!=='note'||saved.record.id!==legacy.selectedId;
            try{
              const note=await call('note:get',{id:legacy.selectedId});
              if(note.projectId!==project.id||note.deletedAt)throw new Error('The requested idea is unavailable in this project.');
              next.record={kind:'note',id:note.id,title:note.title};
              if(externalHandoff)next.tab=note.purpose==='reference'?'references':'ideas';
            }catch(reason){
              next.record=null;
              if(active)setNotice(`The requested entry could not be opened. Check Recently deleted or choose another journal entry. ${errorText(reason)}`);
            }
          }
        }
        if(!active)return;prefsRef.current=next;setPrefs(next);setCardPosition(null);setMinimized(false);
      }catch(reason){if(active)setError(errorText(reason));}
    })();
    return()=>{active=false;};
  },[project.id,routeTab]);
  useEffect(()=>{
    let active=true;
    void Promise.all([call('document:outline',{projectId:project.id}),call('act:list',{projectId:project.id}),call('note:listDeleted',{projectId:project.id}),call('lore:listDeleted',{projectId:project.id})])
      .then(([docs,groups,notes,lore])=>{if(active){setOutline(docs);setActs(groups);setDeletedNotes(notes);setDeletedLore(lore);}}).catch(reason=>{if(active)setError(errorText(reason));});
    return()=>{active=false;};
  },[project.id,app.dataVersion,tick]);
  const targetKey=prefs?journalTargetKey(prefs.target):'';
  useEffect(()=>{
    if(!prefs)return;const mine=++request.current;setLoading(true);setError('');
    void Promise.all([call('journal:context',{projectId:project.id,target:prefs.target}),call('journal:context',{projectId:project.id,target:{kind:'all'}})])
      .then(([selected,everything])=>{if(request.current===mine){setContext(selected);setAll(everything);setShown(12);}})
      .catch(reason=>{if(request.current===mine)setError(errorText(reason));})
      .finally(()=>{if(request.current===mine)setLoading(false);});
    return()=>{if(request.current===mine)request.current++;};
  },[project.id,targetKey,tick,app.dataVersion,prefs!==null]);
  useEffect(()=>()=>{dragCleanup.current?.();},[]);
  useEffect(()=>{
    const element=root.current;if(!element)return;
    const observer=new ResizeObserver(()=>setCardPosition(position=>position?{x:Math.max(0,Math.min(position.x,element.clientWidth-(element.querySelector('.journal-floating-card')?.getBoundingClientRect().width??340))),y:Math.max(0,Math.min(position.y,element.clientHeight-180))}:null));
    observer.observe(element);return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const cancel=(event:KeyboardEvent)=>{if(event.key==='Escape'&&assigning&&!document.querySelector('dialog[open]')){event.preventDefault();setAssigning(null);setGhost(null);dragCleanup.current?.();setNotice('Assignment cancelled. Nothing changed.');}};
    window.addEventListener('keydown',cancel);return()=>window.removeEventListener('keydown',cancel);
  },[assigning]);
  const current=prefs?.record??null;
  const recordInfo=current?(current.kind==='note'?(context?.notes.find(item=>item.id===current.id)??all?.notes.find(item=>item.id===current.id)):(context?.lore.find(item=>item.id===current.id)??all?.lore.find(item=>item.id===current.id))):null;
  const cardTitle=recordInfo?.title||current?.title||'Journal entry';
  const scopeTitle=useMemo(()=>{
    const target=prefs?.target;if(!target||target.kind==='all')return 'All project';if(target.kind==='unassigned')return 'Unassigned threads';
    if(target.kind==='act')return acts.find(item=>item.id===target.id)?.title||'Act';if(target.kind==='lore')return all?.lore.find(item=>item.id===target.id)?.title||'Lore';
    return `${outline.find(item=>item.id===target.id)?.title||'Manuscript'}${target.kind==='section'?' · selected paragraph':''}`;
  },[targetKey,acts,outline,all?.lore]);
  const openRecord=(record:JournalRecord)=>{
    if(metadataBusy)return;onOpenRecord?.();setMetadataBusy(false);
    setSummary(null);
    opener.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    update({record});setMinimized(false);setAssignmentsOpen(false);setPendingPlacements([]);setEditorEpoch(value=>value+1);
    void patchPrefs(`${record.kind==='note'?'brainstorm':'lore'}:${project.id}`,{selectedId:record.id}).catch(()=>undefined);
    const bounds=root.current?.getBoundingClientRect();
    if(bounds)setCardPosition({x:Math.max(12,bounds.width-Math.min(620,bounds.width*.58)-20),y:64});
    requestAnimationFrame(()=>root.current?.querySelector<HTMLElement>('.journal-floating-card')?.focus({preventScroll:true}));
  };
  const changed=(entry:BrainstormNote|LoreEntry)=>{
    const replace=(data:JournalContext|null):JournalContext|null=>data?{...data,notes:data.notes.map(item=>item.id===entry.id?entry as BrainstormNote:item),lore:data.lore.map(item=>item.id===entry.id?entry as LoreEntry:item)}:null;
    setAll(replace);setContext(replace);
    if(current?.id===entry.id)update({record:{...current,title:entry.title}});
  };
  const mutation=async(action:()=>Promise<void>)=>{
    if(busyRef.current||metadataBusy)return;busyRef.current=true;setBusy(true);setError('');
    try{await action();}catch(reason){setError(errorText(reason));}
    finally{setTick(value=>value+1);busyRef.current=false;setBusy(false);}
  };
  const assign=async(record:JournalRecord,target:NotePlacementTarget)=>{
    await mutation(async()=>{
      await prepareJournalRecord(record);
      const saved=await call('journal:assign',{projectId:project.id,subjectType:record.kind,subjectId:record.id,target});
      setNotice(`“${record.title}” assigned to ${saved.targetTitle}. Its other associations are kept.`);setAssigning(null);setGhost(null);
      if(current?.id===record.id)setEditorEpoch(value=>value+1);
    });
  };
  const unassign=async(assignment:JournalAssignment)=>{
    const subject=assignment.subjectType==='note'?all?.notes.find(item=>item.id===assignment.subjectId):all?.lore.find(item=>item.id===assignment.subjectId);
    await mutation(async()=>{
      await prepareJournalRecord({kind:assignment.subjectType,id:assignment.subjectId,title:subject?.title||'Entry'});
      await call('journal:unassign',{projectId:project.id,subjectType:assignment.subjectType,assignmentId:assignment.id});
      setNotice(`Assignment to ${assignment.targetTitle} removed.`);if(current?.id===assignment.subjectId)setEditorEpoch(value=>value+1);
    });
  };
  const beginPointerAssignment=(event:ReactPointerEvent<HTMLButtonElement>,record:JournalRecord)=>{
    if(event.button!==0||!event.isPrimary||busy||metadataBusy)return;event.preventDefault();setSummary(null);setNotice('Choose a manuscript destination in the atlas. Escape cancels.');suppressAssignClick.current=true;dragCleanup.current?.();setAssigning(record);
    const start={x:event.clientX,y:event.clientY};let moved=false;
    const move=(next:PointerEvent)=>{if(next.pointerId!==event.pointerId)return;next.preventDefault();if(Math.hypot(next.clientX-start.x,next.clientY-start.y)>5)moved=true;if(moved)setGhost({x:next.clientX,y:next.clientY});};
    const cleanup=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',cancel);window.removeEventListener('blur',cancel);dragCleanup.current=null;};
    const cancel=()=>{cleanup();suppressAssignClick.current=false;setAssigning(null);setGhost(null);};
    const finish=(next:PointerEvent)=>{
      if(next.pointerId!==event.pointerId)return;cleanup();setGhost(null);window.setTimeout(()=>{suppressAssignClick.current=false;},0);if(!moved)return;
      if(document.querySelector('dialog[open]')){setAssigning(null);setNotice('Assignment cancelled while a dialog is open.');return;}
      const hit=document.elementFromPoint(next.clientX,next.clientY)?.closest<HTMLButtonElement>('[data-journal-target]');
      const rows=[...(root.current?.querySelectorAll<HTMLButtonElement>('[data-journal-target]')??[])];
      if(hit&&rows.includes(hit))rows.splice(0,0,...rows.splice(rows.indexOf(hit),1));
      const destination=journalDropDestination(rows.map(row=>({target:(()=>{try{return JSON.parse(row.dataset.journalTarget??'null');}catch{return null;}})(),rect:row.getBoundingClientRect(),disabled:row.disabled})),{x:next.clientX,y:next.clientY});
      if(destination)void assign(record,destination);else{setAssigning(null);setNotice('No manuscript destination chosen. Nothing was assigned.');}
    };
    window.addEventListener('pointermove',move,{passive:false});window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',cancel);window.addEventListener('blur',cancel);dragCleanup.current=cleanup;
  };
  const assignHandle=(record:JournalRecord)=><button type="button" className="journal-card-assign" disabled={busy||metadataBusy} title="Drag to the atlas, or activate and choose a destination" aria-label={`Assign ${record.title} to the manuscript`}
    onPointerDown={event=>beginPointerAssignment(event,record)} onClick={()=>{if(suppressAssignClick.current){suppressAssignClick.current=false;return;}setSummary(null);setAssigning(record);setNotice('Choose a manuscript destination in the atlas. Escape cancels.');root.current?.querySelector<HTMLButtonElement>('[data-journal-target]')?.focus();}}>↗ <span>Assign</span></button>;
  const moveCard=(event:ReactPointerEvent<HTMLButtonElement>)=>{
    if(event.button!==0||!event.isPrimary)return;event.preventDefault();dragCleanup.current?.();setSummary(null);setMovingCard(true);
    const box=root.current?.getBoundingClientRect(),card=event.currentTarget.closest('.journal-floating-card')?.getBoundingClientRect();if(!box||!card)return;
    const origin={x:card.left-box.left,y:card.top-box.top},start={x:event.clientX,y:event.clientY};
    const move=(next:PointerEvent)=>{if(next.pointerId!==event.pointerId)return;setCardPosition({x:Math.max(0,Math.min(box.width-card.width,origin.x+next.clientX-start.x)),y:Math.max(0,Math.min(box.height-180,origin.y+next.clientY-start.y))});};
    const finish=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',finish);window.removeEventListener('pointercancel',finish);setMovingCard(false);dragCleanup.current=null;};
    window.addEventListener('pointermove',move);window.addEventListener('pointerup',finish);window.addEventListener('pointercancel',finish);dragCleanup.current=finish;
  };
  const createIdea=()=>void mutation(async()=>{const note=await call('note:create',{projectId:project.id,title:'Untitled idea',body:'',purpose:'idea'});openRecord({kind:'note',id:note.id,title:note.title});setNotice('New idea created in Unassigned. Give it a title and let it grow.');});
  const createLore=()=>void mutation(async()=>{if(!newLoreTitle.trim())return;const entry=await call('lore:create',{projectId:project.id,title:newLoreTitle.trim(),type:newLoreType});setNewLoreTitle('');openRecord({kind:'lore',id:entry.id,title:entry.title});setNotice('Lore entry created. Ideas elsewhere in the journal remain ideas.');});
  const restore=(kind:'note'|'lore',id:string)=>void mutation(async()=>{if(kind==='note')await call('note:restore',{id});else await call('lore:restore',{id});setNotice('Entry restored.');});
  const savePendingPlacements=()=>{
    if(!current||pendingPlacements.length===0)return;
    void mutation(async()=>{
      await prepareJournalRecord(current);let changed=false;
      try {
        for(const target of pendingPlacements){
          await call('journal:assign',{projectId:project.id,subjectType:current.kind,subjectId:current.id,target});changed=true;
          setPendingPlacements(remaining=>remaining.filter(item=>JSON.stringify(item)!==JSON.stringify(target)));
        }
        setNotice('Planned uses saved.');
      }finally{if(changed)setEditorEpoch(value=>value+1);}
    });
  };
  const closeCard=()=>{if(metadataBusy)return;update({record:null});setMinimized(false);void patchPrefs(`${current?.kind==='lore'?'lore':'brainstorm'}:${project.id}`,{selectedId:null}).catch(()=>undefined);requestAnimationFrame(()=>{if(opener.current?.isConnected)opener.current.focus({preventScroll:true});else root.current?.querySelector<HTMLButtonElement>('.journal-heading button')?.focus({preventScroll:true});});};
  const query=prefs?.query.toLocaleLowerCase().trim()??'';
  const matching=(entry:BrainstormNote|LoreEntry)=>`${entry.title} ${entry.body} ${'adaptation'in entry?entry.adaptation??'':''} ${'aliases'in entry?entry.aliases.join(' '):''} ${entry.tags.join(' ')}`.toLocaleLowerCase().includes(query)&&(!prefs?.tag||entry.tags.includes(prefs.tag));
  const notes=(context?.notes??[]).filter(matching).filter(note=>prefs?.tab==='references'?reference(note):!reference(note));
  const lore=(context?.lore??[]).filter(matching).filter(entry=>!prefs?.type||entry.type===prefs.type);
  const tags=[...new Set([...(all?.notes??[]),...(all?.lore??[])].flatMap(item=>item.tags))].sort((a,b)=>a.localeCompare(b));
  const selectedAssignments=(all?.assignments??[]).filter(item=>item.subjectType===current?.kind&&item.subjectId===current?.id);
  const isReference=current?.kind==='note'&&recordInfo&&'purpose'in recordInfo&&recordInfo.purpose==='reference';
  const rows=prefs?.tab==='lore'?lore:notes;
  const cardStyle:CSSProperties=cardPosition?{left:cardPosition.x,top:cardPosition.y,'--journal-card-top':`${cardPosition.y}px`} as CSSProperties:{};
  return <div ref={root} className="journal-workspace" data-testid="journal-workspace" data-assigning={assigning?'true':'false'} data-static={app.settings['ui.animationPaused']||app.settings['ui.reducedMotion']==='on'?'true':'false'}>
    <header className="journal-heading"><div><span className="journal-eyebrow">An author’s journal</span><h2>Threads &amp; revelations</h2></div><div className="journal-heading-actions"><button type="button" disabled={busy} onClick={createIdea}>+ New idea</button><Popover label="New lore"><label htmlFor="journal-new-lore-title">Establish lore</label><input id="journal-new-lore-title" placeholder="Name this part of your world" value={newLoreTitle} onChange={event=>setNewLoreTitle(event.target.value)} maxLength={300}/><select aria-label="New lore type" value={newLoreType} onChange={event=>setNewLoreType(event.target.value as LoreType)}>{LORE_TYPES.map(type=><option key={type} value={type}>{LORE_TYPE_LABELS[type]}</option>)}</select><button type="button" disabled={busy||!newLoreTitle.trim()} onClick={createLore}>Create lore entry</button></Popover></div></header>
    {error&&<p role="alert" className="journal-status error">{error} <button type="button" onClick={()=>setTick(value=>value+1)}>Retry</button></p>}
    {!prefs?<p role="status" className="journal-opening">Opening your journal…</p>:<>
      <div className="journal-book">
        <section className="journal-left-page"><ManuscriptAtlas projectId={project.id} outline={outline} acts={acts} lore={all?.lore??[]} target={prefs.target} onSelect={target=>{update({target});setSummary(null);}} onSummary={(target,title)=>{if(!assigning&&!movingCard)setSummary(previous=>({target,title,nonce:(previous?.nonce??0)+1}));}} assigning={assigning?.title??null} onAssign={target=>{if(assigning)void assign(assigning,target);}}/>
          <JournalSummaryPanel projectId={project.id} candidate={assigning||movingCard?null:summary} onClose={()=>setSummary(null)}/>
        </section>
        <section className="journal-right-page" aria-label="Creative Journal">
          <div className="journal-page-caption"><span aria-hidden="true">Ⅱ</span> Creative Journal</div><div className="journal-context-heading"><h2>{scopeTitle}</h2><button type="button" className="journal-refresh" title="Refresh journal entries" onClick={()=>setTick(value=>value+1)} aria-label="Refresh journal entries">↻</button></div>
          <div className="journal-bookmarks" role="tablist" aria-label="Creative journal views">{(Object.keys(tabNames) as JournalTab[]).map(tab=><button key={tab} type="button" role="tab" aria-selected={prefs.tab===tab} id={`journal-tab-${tab}`} aria-controls="journal-page-content" tabIndex={prefs.tab===tab?0:-1} onClick={()=>{update({tab});setShown(12);}} onKeyDown={event=>{const tabs=Object.keys(tabNames) as JournalTab[],at=tabs.indexOf(tab),next=event.key==='ArrowRight'?tabs[(at+1)%tabs.length]:event.key==='ArrowLeft'?tabs[(at+tabs.length-1)%tabs.length]:undefined;if(next){event.preventDefault();update({tab:next});requestAnimationFrame(()=>document.getElementById(`journal-tab-${next}`)?.focus());}}}>{tabNames[tab]}</button>)}</div>
          {prefs.tab!=='appearances'&&<div className="journal-find-bar"><label className="sr-only" htmlFor="journal-find">Find in this journal view</label><input id="journal-find" type="search" value={prefs.query} onChange={event=>{update({query:event.target.value});setShown(12);}} placeholder="Find a thread…"/><Popover label="Filter"><label htmlFor="journal-tag-filter">Tag</label><select id="journal-tag-filter" value={prefs.tag} onChange={event=>update({tag:event.target.value})}><option value="">All tags</option>{tags.map(tag=><option key={tag} value={tag}>{tag}</option>)}</select>{prefs.tab==='lore'&&<><label htmlFor="journal-type-filter">Lore type</label><select id="journal-type-filter" value={prefs.type} onChange={event=>update({type:event.target.value})}><option value="">All types</option>{LORE_TYPES.map(type=><option key={type} value={type}>{LORE_TYPE_LABELS[type]}</option>)}</select></>}<button type="button" onClick={()=>update({query:'',tag:'',type:''})}>Clear filters</button></Popover></div>}
          <div id="journal-page-content" className="journal-page-content" role="tabpanel" aria-labelledby={`journal-tab-${prefs.tab}`}>
            {loading&&<p role="status" className="journal-quiet">Following this thread…</p>}
            {context?.truncated&&<p role="note" className="journal-summary-reason">This view was shortened to keep the journal responsive. Choose a more specific atlas context to find other entries. Search filters only the records loaded here.</p>}
            {prefs.tab==='appearances'&&context&&<JournalAppearances projectId={project.id} target={prefs.target} outline={outline} lore={all?.lore??[]} context={context} onOpen={openRecord} onUnassign={assignment=>void unassign(assignment)} busy={busy} go={go}/>}
            {prefs.tab!=='appearances'&&<>
              <p className="journal-view-description">{prefs.tab==='ideas'?'Possibilities and questions. Ideas stay separate from established lore.':prefs.tab==='lore'?'Your established people, places and world details.': 'Original sources stay separate from your own notes.'}</p>
              {!loading&&rows.length===0&&<div className="journal-empty"><span aria-hidden="true">✎</span><h3>{query||prefs.tag||prefs.type?'No matching threads':'A page waiting for a thought'}</h3><p>{prefs.tab==='references'?'Capture a passage or PDF region while reading, and save it to this project.':prefs.target.kind==='unassigned'?'Every thread here is free to find its place later.':'Select another part of the atlas, or create an unassigned idea.'}</p>{(query||prefs.tag||prefs.type)&&<button type="button" onClick={()=>update({query:'',tag:'',type:''})}>Clear filters</button>}</div>}
              <div className="journal-cards">{rows.slice(0,shown).map(entry=>{const kind=prefs.tab==='lore'?'lore':'note';const record:JournalRecord={kind,id:entry.id,title:entry.title};const plans=(context?.assignments??[]).filter(item=>item.subjectType===kind&&item.subjectId===entry.id);return <article className={`journal-thread-card thread-${kind}`} key={entry.id}>
                <header><span className="journal-kind-tag">{kind==='lore'?LORE_TYPE_LABELS[(entry as LoreEntry).type]:reference(entry as BrainstormNote)?'Reference':'Idea'}</span>{assignHandle(record)}</header>
                <button type="button" className="journal-thread-open" onClick={()=>openRecord(record)}><h3>{entry.title}</h3>{kind==='note'&&reference(entry as BrainstormNote)?<ReferenceBlurb note={entry as BrainstormNote}/>:<p>{entry.body?entry.body.slice(0,180):kind==='lore'?'A world detail waiting to be described.':'A thought waiting for its first words.'}</p>}</button>
                {entry.tags.length>0&&<div className="journal-tags">{entry.tags.slice(0,4).map(tag=><span key={tag}>{tag}</span>)}</div>}
                {plans.length>0&&<p className="journal-card-destinations">Planned: {plans.slice(0,2).map(item=>item.targetTitle).join(' · ')}{plans.length>2?` +${plans.length-2}`:''}</p>}
              </article>;})}</div>{rows.length>shown&&<button type="button" className="journal-show-more" onClick={()=>setShown(value=>value+12)}>Show more threads ({rows.length-shown})</button>}
            </>}
          </div>
          <details className="journal-removed"><summary>Recently deleted ({deletedNotes.length+deletedLore.length})</summary>{deletedNotes.map(note=><div key={note.id}><span>{note.title} · Idea</span><button type="button" disabled={busy} onClick={()=>restore('note',note.id)}>Restore</button></div>)}{deletedLore.map(entry=><div key={entry.id}><span>{entry.title} · Lore</span><button type="button" disabled={busy} onClick={()=>restore('lore',entry.id)}>Restore</button></div>)}</details>
        </section>
      </div>
      <footer className="journal-footer"><p role="status" aria-live="polite" title={notice||'Nothing here rewrites your manuscript. Let an idea find its place.'}>{notice||'Nothing here rewrites your manuscript. Let an idea find its place.'}</p>{assigning&&<button type="button" onClick={()=>{setAssigning(null);setGhost(null);dragCleanup.current?.();}}>Cancel assignment</button>}</footer>
      {current&&<section className="journal-floating-card" data-minimized={minimized} style={cardStyle} aria-label={`Journal entry: ${cardTitle}`} tabIndex={-1}>
        <header className="journal-floating-header"><button type="button" className="journal-move-card" onPointerDown={moveCard} onKeyDown={event=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const bounds=root.current?.getBoundingClientRect(),card=event.currentTarget.closest('.journal-floating-card')?.getBoundingClientRect();setCardPosition(position=>({x:Math.max(0,Math.min((bounds?.width??800)-(card?.width??400),(position?.x??12)+(event.key==='ArrowLeft'?-20:event.key==='ArrowRight'?20:0))),y:Math.max(0,Math.min((bounds?.height??600)-180,(position?.y??64)+(event.key==='ArrowUp'?-20:event.key==='ArrowDown'?20:0)))}));}} aria-label="Move journal card. Drag, or use arrow keys.">⠿</button><strong>{cardTitle}</strong><button type="button" aria-label={minimized?'Expand journal card':'Minimize journal card'} onClick={()=>setMinimized(value=>!value)}>{minimized?'+':'−'}</button><button type="button" aria-label="Close journal card" onClick={closeCard}>×</button></header>
        {!minimized&&<><div className="journal-floating-actions">{assignHandle({...current,title:cardTitle})}<button type="button" aria-expanded={assignmentsOpen} onClick={()=>setAssignmentsOpen(value=>!value)}>Planned uses ({selectedAssignments.length})</button>{isReference&&<button type="button" className="journal-explore" onClick={()=>openBanshee({place:{kind:'project',projectId:project.id},placeTitle:project.title,host:'journal',referenceNoteId:current.id,draftText:'Explore possible uses for this reference in my story. Offer suggestions for review using approved context.'})}><span aria-hidden="true">✧</span> Explore this reference</button>}</div>
          <div className="journal-floating-scroll">
            {assignmentsOpen&&<section className="journal-card-plans" aria-label="This entry’s planned uses"><h3>Where this thread may lead</h3>{selectedAssignments.length===0&&<p>Unassigned. It can belong in several places when you are ready.</p>}<ul>{selectedAssignments.map(item=><li key={item.id}><span>{item.targetTitle}{item.target.kind==='section'?' · section':''}{item.state!=='ok'?` · ${item.state}`:''}</span><button type="button" disabled={busy||metadataBusy} onClick={()=>void unassign(item)}>Unassign</button></li>)}</ul><NotePlacementPicker projectId={project.id} value={pendingPlacements} onChange={setPendingPlacements} disabled={busy||metadataBusy} idPrefix="journal-card-plan"/>{pendingPlacements.length>0&&<button type="button" disabled={busy||metadataBusy} onClick={savePendingPlacements}>Save planned uses</button>}</section>}
            <JournalRecordEditor record={current} project={project} go={go} epoch={editorEpoch} busy={busy} onChanged={changed} onSelect={openRecord} onMetadataBusy={setMetadataBusy} onRemoved={()=>{closeCard();setTick(value=>value+1);}}/>
          </div></>}
      </section>}
      {ghost&&assigning&&<div className="journal-assignment-ghost" style={{left:ghost.x+14,top:ghost.y+14}} aria-hidden="true"><strong>{assigning.title}</strong><span>Plan a use in the manuscript</span></div>}
    </>}
  </div>;
}
