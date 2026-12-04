import { useEffect, useRef, useState } from 'react';
import { parseMentionId, type EvidenceScope, type JournalAssignment, type JournalContext, type JournalTarget, type LoreEntry, type MentionEvidenceItem, type MentionEvidencePage, type OutlineItem } from '@nocturne/domain';
import { call } from '../app/api';
import { setJump } from '../knowledge/jump';
import { openInTab } from './LoreView';
import type { JournalRecord } from './JournalRecordEditor';

export function JournalAppearances({projectId,target,outline,lore,context,onOpen,onUnassign,busy,go}:{
  projectId:string;target:JournalTarget;outline:OutlineItem[];lore:LoreEntry[];context:JournalContext;
  onOpen(record:JournalRecord):void;onUnassign(assignment:JournalAssignment):void;busy:boolean;go(path:string):void;
}) {
  const [entity,setEntity]=useState(target.kind==='lore'?target.id:'');
  const [page,setPage]=useState<MentionEvidencePage|null>(null),[items,setItems]=useState<MentionEvidenceItem[]>([]);
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const [showPlans,setShowPlans]=useState(20);
  const serial=useRef(0);
  const scope:EvidenceScope|undefined=target.kind==='act'?{kind:'act',id:target.id}:target.kind==='document'?{kind:outline.find(doc=>doc.id===target.id)?.kind==='chapter'?'chapter':'document',id:target.id}:target.kind==='section'?{kind:'document',id:target.id}:undefined;
  const scopeKey=JSON.stringify(scope);
  useEffect(()=>{if(target.kind==='lore')setEntity(target.id);},[target.kind,target.kind==='lore'?target.id:'']);
  useEffect(()=>{
    let active=true;const mine=++serial.current;setItems([]);setPage(null);setError('');
    if(!entity){setLoading(false);return;}
    setLoading(true);
    void call('analytics:mentionEvidence',{projectId,loreId:entity,scope,offset:0,limit:50}).then(next=>{if(active){setPage(next);setItems(next.items);}}).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:'Manuscript evidence is unavailable.');}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;if(serial.current===mine)serial.current++;};
  },[projectId,entity,scopeKey]);
  const more=async()=>{
    if(!page||loading)return;const mine=serial.current;setLoading(true);
    try{const next=await call('analytics:mentionEvidence',{projectId,loreId:entity,scope,offset:items.length,limit:50});if(mine===serial.current){setPage(next);setItems(current=>[...current,...next.items]);}}
    catch(reason){if(mine===serial.current)setError(reason instanceof Error?reason.message:'More passages could not be loaded.');}finally{if(mine===serial.current)setLoading(false);}
  };
  const open=async(item:MentionEvidenceItem)=>{
    try {
      const result=await call('analytics:mentionEvidence',{projectId,mentionIds:[item.mentionId]});
      const current=result.items[0];
      if(!current||result.unknownIds.includes(item.mentionId))throw new Error('This manuscript passage changed. Reselect the entity to reload its evidence.');
      const to=current.target;
      if(to.kind==='none'||!to.documentId)throw new Error(to.notice||'The source document is unavailable.');
      setJump({recordId:to.documentId,blockId:to.kind==='passage'?to.blockId:null,quote:to.kind==='passage'?to.quote:undefined,start:to.kind==='passage'?to.start:undefined,end:to.kind==='passage'?to.end:undefined,notice:to.notice??undefined,label:'the journal',origin:'the journal',returnTo:`/writing/${projectId}/brainstorm`});
      await openInTab(projectId,'manuscript',to.documentId,go);
    }catch(reason){setError(reason instanceof Error?reason.message:'The passage could not be opened.');}
  };
  const visible=target.kind==='section'?items.filter(item=>(item.resolution.blockId??parseMentionId(item.mentionId)?.blockId)===target.blockId):items;
  const title=(assignment:JournalAssignment)=>assignment.subjectType==='note'?context.notes.find(note=>note.id===assignment.subjectId)?.title??'Idea':context.lore.find(entry=>entry.id===assignment.subjectId)?.title??'Lore entry';
  return <div className="journal-appearances">
    <section aria-label="Planned manuscript uses"><h3>Planned</h3><p className="journal-quiet">Your assignments. They do not insert text or establish that an event has happened.</p>
      {context.assignments.length===0?<p className="journal-empty-note">Nothing planned here yet. Drag a card to the atlas or use Assign.</p>:<ul className="journal-plans">{context.assignments.slice(0,showPlans).map(assignment=><li key={`${assignment.subjectType}:${assignment.id}`}>
        <div><button type="button" onClick={()=>onOpen({kind:assignment.subjectType,id:assignment.subjectId,title:title(assignment)})}>{title(assignment)}</button><span>{assignment.targetTitle}{assignment.target.kind==='section'?' · paragraph / heading':''}{assignment.state!=='ok'?` · ${assignment.state}`:''}</span></div>
        <button type="button" disabled={busy} aria-label={`Unassign ${title(assignment)} from ${assignment.targetTitle}`} onClick={()=>onUnassign(assignment)}>Unassign</button>
      </li>)}</ul>}
      {context.assignments.length>showPlans&&<button type="button" onClick={()=>setShowPlans(current=>current+20)}>Show more plans</button>}
    </section>
    <section aria-label="Manuscript mentions"><h3>In the manuscript</h3><p className="journal-quiet">Exact mentions and name matches are evidence in the text, not proof that a character or place is present in a scene.</p>
      <label htmlFor="journal-evidence-entity">Find appearances of</label><select id="journal-evidence-entity" value={entity} onChange={event=>setEntity(event.target.value)}><option value="">Choose a lore entry…</option>{lore.map(entry=><option key={entry.id} value={entry.id}>{entry.title}</option>)}</select>
      {error&&<p role="alert" className="error">{error}</p>}
      {page&&page.state!=='fresh'&&<p className="journal-summary-reason">Some manuscript evidence is out of date. Source status is shown with each passage.</p>}
      {entity&&!loading&&visible.length===0&&<p className="journal-empty-note">No matching mentions in the loaded evidence.{page&&items.length<page.total?' More index records are available below.':''}</p>}
      <ul className="journal-evidence-list">{visible.map(item=><li key={item.mentionId}>
        <div><span className="journal-kind-tag">{item.mentionKind==='explicit'?'@ mention':item.mentionKind==='alias'?'Alias match':'Name match'}</span><small>{item.resolution.state}{!item.index.fresh?' · index out of date':''}</small></div>
        {item.excerpt&&<blockquote>{item.excerpt.before}<mark>{item.excerpt.match}</mark>{item.excerpt.after}</blockquote>}
        <p>{item.location.label||item.document?.title||'Source unavailable'}</p><button type="button" disabled={item.target.kind==='none'} onClick={()=>void open(item)}>Open {item.target.kind==='passage'?'passage':'document'}</button>
      </li>)}</ul>
      {loading&&<p role="status">Reading manuscript evidence…</p>}
      {page&&items.length<page.total&&<button type="button" disabled={loading} onClick={()=>void more()}>Load more evidence</button>}
      {page&&<p className="journal-quiet">{items.length} of {page.total} indexed records loaded{target.kind==='section'?' · filtered to this saved section':''}.</p>}
    </section>
  </div>;
}
