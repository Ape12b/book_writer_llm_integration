import { useEffect, useRef, useState } from 'react';
import type { BrainstormNote, LoreEntry, Project } from '@nocturne/domain';
import { call } from '../app/api';
import { loadNote, NoteEditor, type Loaded as LoadedNote } from './BrainstormView';
import { loadLore, LoreEditor, type Loaded as LoadedLore } from './LoreView';
import { drafts } from './registry';
import { CitationLanding } from '../knowledge/CitationLanding';

export interface JournalRecord { kind:'note'|'lore'; id:string; title:string }
export async function prepareJournalRecord(record:JournalRecord):Promise<void> {
  const held=drafts.get(`${record.kind}:${record.id}`);
  await held?.flush();
  if(held&&held.state!=='saved')throw new Error('Resolve this entry’s save problem before changing its assignments. Your text is still kept.');
}

/** The journal presents the original editors and save controllers rather than a second copy of their data. */
export function JournalRecordEditor({record,project,go,epoch,busy,onChanged,onSelect,onRemoved,onMetadataBusy}:{
  record:JournalRecord;project:Project;go(path:string):void;epoch:number;busy:boolean;
  onChanged(record:BrainstormNote|LoreEntry):void;onSelect(record:JournalRecord):void;onRemoved():void;
  onMetadataBusy?(busy:boolean):void;
}) {
  const [loaded,setLoaded]=useState<{kind:'note';value:LoadedNote}|{kind:'lore';value:LoadedLore}|null>(null);
  const [error,setError]=useState('');
  const [removing,setRemoving]=useState(false);
  const autoFocus=useRef(false);
  useEffect(()=>{
    let active=true;setLoaded(null);setError('');
    void (async()=>{
      try {
        if(record.kind==='note'){
          const next=await loadNote(record.id);
          if(next.note.projectId!==project.id)throw new Error('This idea belongs to another project.');
          if(active)setLoaded({kind:'note',value:next});
        }else{
          const next=await loadLore(record.id);
          if(next.entry.projectId!==project.id)throw new Error('This lore belongs to another project.');
          if(active)setLoaded({kind:'lore',value:next});
        }
      }catch(reason){if(active)setError(reason instanceof Error?reason.message:'The entry could not be opened.');}
    })();
    return()=>{active=false;};
  },[record.kind,record.id,project.id,epoch]);
  const remove=async()=>{
    if(removing||busy)return;setRemoving(true);setError('');
    try {
      await prepareJournalRecord(record);
      if(record.kind==='note')await call('note:delete',{id:record.id});else await call('lore:delete',{id:record.id});
      drafts.drop(`${record.kind}:${record.id}`);onRemoved();
    }catch(reason){setError(reason instanceof Error?reason.message:'The entry was not removed.');}finally{setRemoving(false);}
  };
  return <div className="journal-record-editor">
    {error&&<p role="alert" className="error">{error}</p>}
    {!loaded&&!error&&<p role="status" className="muted">Opening journal entry…</p>}
    {loaded&&<fieldset disabled={busy||removing} className="journal-editor-fields">
      <CitationLanding key={`${record.kind}:${record.id}`} recordId={record.id} kind={record.kind==='note'?'note':'lore'}/>
      {loaded.kind==='note'?<NoteEditor key={`${record.id}:${epoch}`} loaded={loaded.value} project={project} go={go} busy={busy||removing} autoFocus={autoFocus}
        onSaved={onChanged} onDelete={()=>void remove()} onSelectNote={id=>onSelect({kind:'note',id,title:'Idea'})} showPlacements={false} onMetadataBusy={onMetadataBusy}/>
        :<LoreEditor key={`${record.id}:${epoch}`} loaded={loaded.value} project={project} go={go} busy={busy||removing} autoFocus={autoFocus}
          onSaved={onChanged} onDelete={()=>void remove()} onSelectLore={id=>onSelect({kind:'lore',id,title:'Lore'})} onMetadataBusy={onMetadataBusy}/>}
    </fieldset>}
  </div>;
}
