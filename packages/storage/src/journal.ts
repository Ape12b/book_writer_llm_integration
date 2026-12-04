import {createHash,randomUUID} from 'node:crypto';
import {AppError,JOURNAL_SUMMARY_LIMITS,isUuid,mentionTextBlocks,parseJournalTarget,parseNotePlacementTarget,type CachedJournalSummary,type EditorDoc,type JournalAssignment,type JournalContext,type JournalSubjectType,type JournalSummaryTarget,type JournalTarget,type NotePlacementTarget} from '@nocturne/domain';
import {all,get,now,run,transaction,type Db,type Row} from './db';
import {DocumentRepository} from './documents';
import {LoreRepository,NoteRepository,LinkRepository} from './lore';
import {NotePlacementRepository} from './note-placements';

export interface JournalSummarySource {fingerprint:string;title:string;documents:{id:string;title:string;revision:number;text:string}[]}
export class JournalRepository {
  constructor(private readonly db:Db,private readonly notes:NoteRepository,private readonly lore:LoreRepository,private readonly placements:NotePlacementRepository){}
  private project(id:string):void {if(!isUuid(id)||!get(this.db,'SELECT id FROM projects WHERE id=? AND deleted_at IS NULL',id))throw new AppError('NOT_FOUND','Project not found');}
  private destination(raw:NotePlacementTarget){
    const t=parseNotePlacementTarget(raw),table=t.kind==='act'?'acts':'documents';
    const row=get(this.db,`SELECT * FROM ${table} WHERE id=?`,t.id);
    if(!row)return null;
    let state:JournalAssignment['state']=row.deleted_at?'deleted':'ok';
    if(state==='ok'&&t.kind==='section'&&!mentionTextBlocks(JSON.parse(row.editor_json as string) as EditorDoc).some(b=>b.blockId===t.blockId))state='missing';
    return {projectId:row.project_id as string,title:row.title as string,state};
  }
  private view(row:Row):JournalAssignment {
    const target:NotePlacementTarget={kind:row.target_kind as NotePlacementTarget['kind'],id:row.target_id as string,...(row.target_kind==='section'?{blockId:row.block_id as string}:{})};
    const info=this.destination(target);
    return {id:row.id as string,projectId:row.project_id as string,subjectType:'lore',subjectId:row.lore_id as string,target,targetTitle:info?.title??row.target_title as string,state:info?.state??'missing',createdAt:row.created_at as string};
  }
  assignments(projectId:string):JournalAssignment[]{
    this.project(projectId);
    return [
      ...all(this.db,'SELECT note_id FROM note_placements WHERE project_id=? GROUP BY note_id',projectId).flatMap(row=>this.placements.list(row.note_id as string).map(p=>({id:p.id,projectId:p.projectId,subjectType:'note' as const,subjectId:p.noteId,target:p.target,targetTitle:p.targetTitle,state:p.state,createdAt:p.createdAt}))),
      ...all(this.db,'SELECT * FROM lore_placements WHERE project_id=? ORDER BY created_at,id',projectId).map(row=>this.view(row))
    ];
  }
  assign(projectId:string,subjectType:JournalSubjectType,subjectId:string,raw:unknown):JournalAssignment {
    this.project(projectId);if(!isUuid(subjectId))throw new AppError('VALIDATION','Choose a journal entry');
    const target=parseNotePlacementTarget(raw);
    if(subjectType==='note'){
      if(this.notes.get(subjectId).projectId!==projectId)throw new AppError('VALIDATION','Choose a note in this project');
      const p=this.placements.add(subjectId,target);return {id:p.id,projectId,subjectType,subjectId,target:p.target,targetTitle:p.targetTitle,state:p.state,createdAt:p.createdAt};
    }
    return transaction(this.db,()=>{
      const entry=this.lore.get(subjectId),info=this.destination(target);
      if(entry.projectId!==projectId||info?.projectId!==projectId)throw new AppError('VALIDATION','Assignments stay within the project');
      if(info.state!=='ok')throw new AppError('NOT_FOUND','This manuscript destination is unavailable');
      const old=get(this.db,'SELECT * FROM lore_placements WHERE lore_id=? AND target_kind=? AND target_id=? AND block_id=?',subjectId,target.kind,target.id,target.blockId??'');
      if(old)return this.view(old);
      if(Number(get(this.db,'SELECT COUNT(*) AS n FROM lore_placements WHERE lore_id=?',subjectId)?.n)>=50)throw new AppError('VALIDATION','Use at most 50 manuscript destinations');
      const id=randomUUID(),ts=now();run(this.db,'INSERT INTO lore_placements(id,lore_id,project_id,target_kind,target_id,block_id,target_title,created_at) VALUES(?,?,?,?,?,?,?,?)',id,subjectId,projectId,target.kind,target.id,target.blockId??'',info.title,ts);
      run(this.db,'UPDATE lore_entries SET revision=revision+1,updated_at=? WHERE id=?',ts,subjectId);
      run(this.db,'UPDATE projects SET updated_at=? WHERE id=?',ts,projectId);
      return this.view(get(this.db,'SELECT * FROM lore_placements WHERE id=?',id)!);
    });
  }
  unassign(projectId:string,subjectType:JournalSubjectType,id:string):void {
    this.project(projectId);if(!isUuid(id))throw new AppError('VALIDATION','Invalid assignment');
    const table=subjectType==='note'?'note_placements':'lore_placements',row=get(this.db,`SELECT * FROM ${table} WHERE id=?`,id);
    if(!row)return;if(row.project_id!==projectId)throw new AppError('VALIDATION','Assignment belongs to another project');
    if(subjectType==='note'){this.placements.remove(id);return;}
    transaction(this.db,()=>{const ts=now();run(this.db,'DELETE FROM lore_placements WHERE id=?',id);run(this.db,'UPDATE lore_entries SET revision=revision+1,updated_at=? WHERE id=?',ts,row.lore_id as string);run(this.db,'UPDATE projects SET updated_at=? WHERE id=?',ts,projectId);});
  }
  private documentIds(projectId:string,target:JournalTarget):Set<string>{
    const docs=new DocumentRepository(this.db).outline(projectId);
    if(target.kind==='act'){
      const a=get(this.db,'SELECT id FROM acts WHERE id=? AND project_id=? AND deleted_at IS NULL',target.id,projectId);if(!a)throw new AppError('NOT_FOUND','Act not found');
      const chapters=new Set(docs.filter(d=>d.kind==='chapter'&&d.actId===target.id).map(d=>d.id));
      return new Set(docs.filter(d=>chapters.has(d.id)||!!d.parentId&&chapters.has(d.parentId)).map(d=>d.id));
    }
    if(target.kind==='document'||target.kind==='section'){
      const doc=docs.find(d=>d.id===target.id);if(!doc)throw new AppError('NOT_FOUND','Document not found');
      if(target.kind==='section'&&this.destination({kind:'section',id:target.id,blockId:target.blockId})?.state!=='ok')throw new AppError('NOT_FOUND','Manuscript section not found');
      return new Set(docs.filter(d=>d.id===target.id||(target.kind==='document'&&d.parentId===target.id)).map(d=>d.id));
    }
    return new Set();
  }
  context(projectId:string,raw:unknown):JournalContext{
    this.project(projectId);const target=parseJournalTarget(raw),assignments=this.assignments(projectId);
    if(target.kind==='all'){
      const notes=this.notes.list(projectId),lore=this.lore.list(projectId);
      const totalNotes=Number(get(this.db,'SELECT COUNT(*) AS n FROM brainstorm_notes WHERE project_id=? AND deleted_at IS NULL',projectId)!.n),totalLore=Number(get(this.db,'SELECT COUNT(*) AS n FROM lore_entries WHERE project_id=? AND deleted_at IS NULL',projectId)!.n);
      return {projectId,target,notes,lore,assignments,truncated:totalNotes>notes.length||totalLore>lore.length};
    }
    if(target.kind==='unassigned'){
      const noteRows=all(this.db,'SELECT n.id FROM brainstorm_notes n WHERE n.project_id=? AND n.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM note_placements p WHERE p.note_id=n.id) ORDER BY n.updated_at DESC,n.id LIMIT 2001',projectId);
      const loreRows=all(this.db,'SELECT l.id FROM lore_entries l WHERE l.project_id=? AND l.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM lore_placements p WHERE p.lore_id=l.id) ORDER BY l.title,l.id LIMIT 2001',projectId);
      return {projectId,target,notes:noteRows.slice(0,2000).map(r=>this.notes.get(r.id as string)),lore:loreRows.slice(0,2000).map(r=>this.lore.get(r.id as string)),assignments,truncated:noteRows.length>2000||loreRows.length>2000};
    }
    const noteIds=new Set<string>(),loreIds=new Set<string>(),links=new LinkRepository(this.db);
    if(target.kind==='lore'){
      if(this.lore.get(target.id).projectId!==projectId)throw new AppError('NOT_FOUND','Lore entry not found');loreIds.add(target.id);
      for(const link of links.list('lore',target.id))if(!link.otherDeleted){if(link.otherType==='note')noteIds.add(link.otherId);if(link.otherType==='lore')loreIds.add(link.otherId);}
    }else{
      const docs=this.documentIds(projectId,target);
      for(const a of assignments){
        const match=target.kind==='act'&&a.target.kind==='act'&&a.target.id===target.id || docs.has(a.target.id)&&(target.kind!=='section'||a.target.kind==='section'&&a.target.blockId===target.blockId);
        if(match)(a.subjectType==='note'?noteIds:loreIds).add(a.subjectId);
      }
      for(const id of docs){
        if(target.kind!=='section')for(const link of links.list('document',id))if(!link.otherDeleted){if(link.otherType==='note')noteIds.add(link.otherId);if(link.otherType==='lore')loreIds.add(link.otherId);}
        const mentions=all(this.db,`SELECT DISTINCT lore_id FROM mention_index WHERE document_id=?${target.kind==='section'?' AND block_id=?':''}`,id,...(target.kind==='section'?[target.blockId]:[]));
        for(const m of mentions)loreIds.add(m.lore_id as string);
      }
      // Explicit entity links from matching ideas remain useful context; they do not become manuscript appearances.
      for(const id of noteIds)for(const link of links.list('note',id))if(link.otherType==='lore'&&!link.otherDeleted)loreIds.add(link.otherId);
      for(const id of [...loreIds])for(const link of links.list('lore',id))if(link.otherType==='note'&&!link.otherDeleted)noteIds.add(link.otherId);
    }
    const notes=[...noteIds].slice(0,2000).flatMap(id=>{try{const n=this.notes.get(id);return n.projectId===projectId?[n]:[];}catch(error){if(error instanceof AppError&&error.code==='NOT_FOUND')return [];throw error;}});
    const lore=[...loreIds].slice(0,2000).flatMap(id=>{try{const e=this.lore.get(id);return e.projectId===projectId?[e]:[];}catch(error){if(error instanceof AppError&&error.code==='NOT_FOUND')return [];throw error;}});
    return {projectId,target,notes,lore,assignments,truncated:noteIds.size>2000||loreIds.size>2000};
  }
  /** Hover freshness reads only metadata; it never loads manuscript bodies or enters the inference queue. */
  identity(projectId:string,target:JournalSummaryTarget){
    this.project(projectId);const ids=this.documentIds(projectId,target),repository=new DocumentRepository(this.db),documents=repository.outline(projectId).filter(d=>ids.has(d.id));
    const title=target.kind==='act'?String(get(this.db,'SELECT title FROM acts WHERE id=?',target.id)!.title):repository.outlineItem(target.id).title;
    const fingerprint=createHash('sha256').update(JSON.stringify([JOURNAL_SUMMARY_LIMITS.promptVersion,target,title,documents.map(d=>[d.id,d.title,d.revision])])).digest('hex');
    return {fingerprint,title,documents};
  }
  source(projectId:string,target:JournalSummaryTarget):JournalSummarySource{
    const identity=this.identity(projectId,target);
    if(identity.documents.length>JOURNAL_SUMMARY_LIMITS.maxDocuments)throw new AppError('CONTEXT_LIMIT','This target contains too many documents to summarize in one job');
    let chars=0;
    const documents=identity.documents.map(d=>{const row=get(this.db,'SELECT derived_text FROM documents WHERE id=?',d.id)!;const text=row.derived_text as string;chars+=text.length;if(chars>JOURNAL_SUMMARY_LIMITS.maxSourceChars)throw new AppError('CONTEXT_LIMIT','This target is too large for a bounded summary job');return {id:d.id,title:d.title,revision:d.revision,text};});
    return {...identity,documents};
  }
  summary(projectId:string,target:JournalSummaryTarget):CachedJournalSummary|null{
    this.project(projectId);const row=get(this.db,'SELECT * FROM journal_summaries WHERE project_id=? AND target_kind=? AND target_id=?',projectId,target.kind,target.id);
    return row?{text:row.text as string,generatedAt:row.generated_at as string,profileId:row.profile_id as string,modelId:row.model_id as string,profileRevision:Number(row.profile_revision),connectionRevision:Number(row.connection_revision),fingerprint:row.fingerprint as string,documentCount:Number(row.document_count),rulesVersion:1}:null;
  }
  saveSummary(projectId:string,target:JournalSummaryTarget,value:CachedJournalSummary):void{
    if(this.identity(projectId,target).fingerprint!==value.fingerprint)throw new AppError('CONFLICT','The manuscript changed during summarization');
    run(this.db,`INSERT INTO journal_summaries(project_id,target_kind,target_id,fingerprint,profile_id,model_id,profile_revision,connection_revision,text,document_count,generated_at,rules_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,target_kind,target_id) DO UPDATE SET fingerprint=excluded.fingerprint,profile_id=excluded.profile_id,model_id=excluded.model_id,profile_revision=excluded.profile_revision,connection_revision=excluded.connection_revision,text=excluded.text,document_count=excluded.document_count,generated_at=excluded.generated_at,rules_version=excluded.rules_version`,projectId,target.kind,target.id,value.fingerprint,value.profileId,value.modelId,value.profileRevision??0,value.connectionRevision??0,value.text,value.documentCount,value.generatedAt,1);
  }
  cachedTargets(projectId:string):JournalSummaryTarget[]{this.project(projectId);return all(this.db,'SELECT target_kind,target_id FROM journal_summaries WHERE project_id=?',projectId).map(row=>({kind:row.target_kind as 'act'|'document',id:row.target_id as string}));}
}
