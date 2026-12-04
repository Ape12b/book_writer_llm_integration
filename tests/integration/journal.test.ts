import {randomUUID} from 'node:crypto';
import {afterEach,describe,expect,it} from 'vitest';
import {ChatService,JournalSummaryService,type KnowledgeService,type streamChat} from '@nocturne/ai';
import {parseCaptureRequest,type ChatSendRequest,type JournalSummaryTarget} from '@nocturne/domain';
import {openStore,type Store} from '@nocturne/storage';
import {cleanupTempDirs,doc,newStore} from './helpers';

const stores:Store[]=[],services:JournalSummaryService[]=[];
afterEach(()=>{for(const service of services.splice(0))service.dispose();for(const store of stores.splice(0))store.close();cleanupTempDirs();});
const world=()=>{const w=newStore();stores.push(w.store);const p=w.store.projects.create({title:'Journal novel'});return {...w,projectId:p.project.id,chapterId:p.firstDocumentId};};
async function configured(){const w=world(),connection=await w.store.connections.save({name:'Local model',adapterType:'openai-compatible',endpoint:'http://127.0.0.1:9/v1',modelId:'test-model'}),profile=w.store.assistants.create({name:'Existing assistant',role:'Writing helper',instructions:'Respect the author’s voice.',connectionId:connection.id});
  w.store.assistants.grant({profileId:profile.id,kind:'project',targetId:w.projectId,parts:['manuscript']});w.store.settings.set('journal.aiSummaries',true);w.store.settings.set('journal.summaryProfileId',profile.id);return {...w,profile,connection};}
const write=(store:Store,id:string,text:string)=>{const d=store.documents.get(id);return store.documents.save({id,expectedRevision:d.revision,editorJson:doc(text)});};
const mockStream=(fn?:(messages:readonly {role:string;content:string}[])=>void):typeof streamChat=>async function*(_type,_cfg,messages){fn?.(messages);yield {kind:'content',text:'A sailor returns home and confronts an unresolved memory.'};yield {kind:'finish',reason:'stop',clean:true};};

describe('author journal storage',()=>{
  it('keeps ideas distinct from references and associates sources with lore in one transaction',()=>{
    const w=world(),source=write(w.store,w.chapterId,'An immutable source passage.'),document=w.store.documents.get(w.chapterId),blockId=document.editorJson.content[0]!.attrs!.id as string;
    const lore=w.store.lore.create({projectId:w.projectId,type:'character',title:'Mara'});
    const request={projectId:w.projectId,title:'Reference',body:'My interpretation',loreIds:[lore.id],source:{kind:'manuscript',documentId:w.chapterId,documentRevision:source.revision,blockId,quote:'An immutable source passage.',prefix:'',suffix:''},idempotencyKey:randomUUID()};
    const saved=w.store.capture.saveIdea(request);expect(saved.note.purpose).toBe('reference');expect(w.store.links.list('note',saved.note.id)).toMatchObject([{otherId:lore.id}]);expect(w.store.notes.create({projectId:w.projectId,title:'Idea'}).purpose).toBe('idea');
    const other=w.store.projects.create({title:'Other'}),foreign=w.store.lore.create({projectId:other.project.id,type:'place',title:'Elsewhere'}),before=w.store.notes.list(w.projectId).length;
    expect(()=>w.store.capture.saveIdea({...request,idempotencyKey:randomUUID(),loreIds:[foreign.id]})).toThrow();expect(w.store.notes.list(w.projectId)).toHaveLength(before);
    const legacy={...request,loreIds:undefined};const parsed=parseCaptureRequest(legacy);expect(Object.hasOwn(parsed,'purpose')).toBe(false);expect(Object.hasOwn(parsed,'loreIds')).toBe(false);
  });
  it('returns contextual ideas/lore, keeps multiple planned assignments, and rejects cross-project writes',()=>{
    const w=world(),note=w.store.notes.create({projectId:w.projectId,title:'Unassigned idea'}),lore=w.store.lore.create({projectId:w.projectId,type:'place',title:'The harbour'});
    const a=w.store.authorJournal.assign(w.projectId,'note',note.id,{kind:'document',id:w.chapterId}),b=w.store.authorJournal.assign(w.projectId,'lore',lore.id,{kind:'document',id:w.chapterId});
    expect(w.store.authorJournal.context(w.projectId,{kind:'document',id:w.chapterId})).toMatchObject({notes:[{id:note.id}],lore:[{id:lore.id}]});
    expect(w.store.authorJournal.context(w.projectId,{kind:'unassigned'}).notes).toHaveLength(0);
    w.store.links.add({type:'note',id:note.id},{type:'lore',id:lore.id});expect(w.store.authorJournal.context(w.projectId,{kind:'lore',id:lore.id}).notes[0]!.id).toBe(note.id);
    w.store.authorJournal.unassign(w.projectId,'note',a.id);expect(w.store.authorJournal.context(w.projectId,{kind:'unassigned'}).notes[0]!.id).toBe(note.id);
    const foreign=w.store.projects.create({title:'Other'});expect(()=>w.store.authorJournal.unassign(foreign.project.id,'lore',b.id)).toThrow();
    w.store.documents.softDelete(w.chapterId);expect(w.store.authorJournal.assignments(w.projectId).find(x=>x.id===b.id)?.state).toBe('deleted');
  });
  it('fingerprints complete chapter/act descendants and reorder, not just parent revisions',()=>{
    const w=world(),act=w.store.acts.create(w.projectId,'Act I');w.store.documents.move(w.chapterId,null,0,act.id);
    write(w.store,w.chapterId,'Chapter opening.');const scene=w.store.documents.create({projectId:w.projectId,kind:'scene',parentId:w.chapterId,title:'Scene',editorJson:doc('Scene event.')});
    const target={kind:'act',id:act.id} as const,before=w.store.authorJournal.source(w.projectId,target);expect(before.documents.map(d=>d.id)).toEqual([w.chapterId,scene.id]);
    write(w.store,scene.id,'A new scene event.');expect(w.store.authorJournal.source(w.projectId,target).fingerprint).not.toBe(before.fingerprint);expect(w.store.acts.get(act.id).revision).toBe(act.revision);
  });
  it('finds an older assigned reference beyond the global note-list limit',()=>{
    const w=world(),note=w.store.notes.create({projectId:w.projectId,title:'Older assigned reference',purpose:'reference'});
    w.store.authorJournal.assign(w.projectId,'note',note.id,{kind:'document',id:w.chapterId});
    const insert=w.store.db.prepare("INSERT INTO brainstorm_notes(id,project_id,title,body,tags_json,created_at,updated_at,revision) VALUES(?,?,?,'','[]','2100-01-01','2100-01-01',1)");
    w.store.db.exec('BEGIN');try{for(let i=0;i<2000;i++)insert.run(randomUUID(),w.projectId,`Newer idea ${i}`);w.store.db.exec('COMMIT');}catch(error){w.store.db.exec('ROLLBACK');throw error;}
    expect(w.store.notes.list(w.projectId).some(n=>n.id===note.id)).toBe(false);
    expect(w.store.authorJournal.context(w.projectId,{kind:'document',id:w.chapterId}).notes.map(n=>n.id)).toEqual([note.id]);
    expect(w.store.authorJournal.context(w.projectId,{kind:'all'}).truncated).toBe(true);
  });
  it('upgrades existing source captures as references without changing plain ideas or recovery checksums',()=>{
    const w=world(),saved=write(w.store,w.chapterId,'Old captured text.'),source=w.store.documents.get(w.chapterId);
    const reference=w.store.capture.saveIdea({projectId:w.projectId,title:'Old capture',body:'Personal note',source:{kind:'manuscript',documentId:source.id,documentRevision:saved.revision,blockId:source.editorJson.content[0]!.attrs!.id,quote:'Old captured text.',prefix:'',suffix:''},idempotencyKey:randomUUID()}).note;
    const idea=w.store.notes.create({projectId:w.projectId,title:'An idea'});w.store.db.exec('DELETE FROM note_purposes; PRAGMA user_version=18');stores.splice(stores.indexOf(w.store),1);w.store.close();
    const reopened=openStore(w.dir);stores.push(reopened);expect(reopened.notes.get(reference.id).purpose).toBe('reference');expect(reopened.notes.get(idea.id).purpose).toBe('idea');
    reopened.recordJournal.write({kind:'note',recordId:idea.id,projectId:w.projectId,baseRevision:idea.revision,title:idea.title,fields:{title:idea.title,body:idea.body,tags:idea.tags}});expect(reopened.recordDrafts.list().items).toEqual([]);
  });
});

describe('cached journal summaries',()=>{
  it('never generates on read, summarizes every ordered segment, and persists cache offline',async()=>{
    const w=await configured();write(w.store,w.chapterId,'Opening body.');const scene=w.store.documents.create({projectId:w.projectId,kind:'scene',parentId:w.chapterId,title:'Long scene',editorJson:doc('A full segment of narrative. '.repeat(700))});
    const seen:string[]=[];const service=new JournalSummaryService({store:w.store,stream:mockStream(messages=>seen.push(messages.map(m=>m.content).join('\n')))});services.push(service);const target:JournalSummaryTarget={kind:'document',id:w.chapterId};
    expect(service.summary(w.projectId,target).state).toBe('missing');expect(seen).toHaveLength(0);const run=service.refresh(w.projectId,target);await service.settled();expect(service.status(run.runId).phase).toBe('done');expect(seen.length).toBeGreaterThan(2);
    const cache=service.summary(w.projectId,target);expect(cache.state).toBe('fresh');expect(cache.summary!.documentCount).toBe(2);expect(seen.some(s=>s.includes('Opening body.'))).toBe(true);expect(seen.some(s=>s.includes('segment 2'))).toBe(true);
    w.store.settings.set('journal.aiSummaries',false);expect(service.summary(w.projectId,target).summary!.text).toBe(cache.summary!.text);const count=seen.length;expect(()=>service.refresh(w.projectId,target)).toThrow();expect(seen).toHaveLength(count);
    write(w.store,scene.id,'Changed scene.');expect(service.summary(w.projectId,target).state).toBe('stale');
    service.dispose();stores.splice(stores.indexOf(w.store),1);w.store.close();const reopened=openStore(w.dir);stores.push(reopened);expect(reopened.authorJournal.summary(w.projectId,target)!.text).toBe(cache.summary!.text);
  });
  it('discards results when the saved manuscript changes and keeps an older cache',async()=>{
    const w=await configured();write(w.store,w.chapterId,'Before.');let change=false;
    const service=new JournalSummaryService({store:w.store,stream:mockStream(()=>{if(change)write(w.store,w.chapterId,'Changed mid-request.');})});services.push(service);const target={kind:'document',id:w.chapterId} as const;
    service.refresh(w.projectId,target);await service.settled();const old=service.summary(w.projectId,target).summary;
    change=true;const run=service.refresh(w.projectId,target,true);await service.settled();expect(service.status(run.runId).phase).toBe('failed');expect(service.summary(w.projectId,target).summary!.generatedAt).toBe(old!.generatedAt);expect(service.summary(w.projectId,target).state).toBe('stale');
  });
  it('requires opt-in and manuscript approval, and runs only one background generation at a time',async()=>{
    const w=await configured();write(w.store,w.chapterId,'First.');const scene=w.store.documents.create({projectId:w.projectId,kind:'scene',parentId:w.chapterId,title:'Second',editorJson:doc('Second.')});let active=0,max=0;
    const stream:typeof streamChat=async function*(){active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,15));yield {kind:'content',text:'Brief complete summary.'};active--;yield {kind:'finish',reason:'stop',clean:true};};
    const service=new JournalSummaryService({store:w.store,stream});services.push(service);service.refresh(w.projectId,{kind:'document',id:w.chapterId});service.refresh(w.projectId,{kind:'document',id:scene.id});await service.settled();expect(max).toBe(1);
    const grant=w.store.assistants.get(w.profile.id).grants[0]!;w.store.assistants.revoke(grant.id);expect(()=>service.refresh(w.projectId,{kind:'document',id:scene.id},true)).toThrow();
  });
  it('cancels an in-flight summary and refreshes only cached scopes after an opted-in save',async()=>{
    const w=await configured();write(w.store,w.chapterId,'Original event.');let waiting=false,calls=0;
    const stream:typeof streamChat=async function*(_t,_c,_m,options){calls++;if(waiting){await new Promise<void>(resolve=>{if(options.signal?.aborted)resolve();else options.signal?.addEventListener('abort',()=>resolve(),{once:true});});}yield {kind:'content',text:'A brief complete summary.'};yield {kind:'finish',reason:'stop',clean:true};};
    const service=new JournalSummaryService({store:w.store,stream,debounceMs:10});services.push(service);const target={kind:'document',id:w.chapterId} as const;
    service.refresh(w.projectId,target);await service.settled();const previous=service.summary(w.projectId,target).summary!;
    waiting=true;const run=service.refresh(w.projectId,target,true);await new Promise(r=>setTimeout(r,10));service.cancel(run.runId);await service.settled();expect(service.status(run.runId).phase).toBe('cancelled');expect(service.summary(w.projectId,target).summary!.generatedAt).toBe(previous.generatedAt);
    waiting=false;w.store.settings.set('journal.autoRefresh',true);write(w.store,w.chapterId,'A changed event.');const before=calls;service.onSaved(w.projectId);await new Promise(r=>setTimeout(r,25));await service.settled();expect(calls).toBe(before+1);expect(service.summary(w.projectId,target).state).toBe('fresh');
    w.store.documents.create({projectId:w.projectId,kind:'scene',parentId:w.chapterId,title:'Unrequested scene',editorJson:doc('Another event.')});service.onSaved(w.projectId);await new Promise(r=>setTimeout(r,25));await service.settled();expect(w.store.authorJournal.cachedTargets(w.projectId)).toHaveLength(1);
  });
});

describe('reference exploration permission boundary',()=>{
  it('resolves immutable source text and requires the original project, not merely journal notes approval',async()=>{
    const w=await configured(),other=w.store.projects.create({title:'Source manuscript'}),saved=write(w.store,other.firstDocumentId,'Original source words.'),source=w.store.documents.get(other.firstDocumentId);
    const note=w.store.capture.saveIdea({projectId:w.projectId,title:'External inspiration',body:'PRIVATE AUTHOR NOTES',source:{kind:'manuscript',documentId:source.id,documentRevision:saved.revision,blockId:source.editorJson.content[0]!.attrs!.id,quote:'Original source words.',prefix:'',suffix:''},idempotencyKey:randomUUID()}).note;
    const seen:string[]=[];const chat=new ChatService({store:w.store,knowledge:{gateContext:()=>({allowed:[],withheld:[]})} as unknown as KnowledgeService,stream:mockStream(messages=>seen.push(messages.map(m=>m.content).join('\n')))});
    const request:ChatSendRequest={profileId:w.profile.id,place:{kind:'project',projectId:w.projectId},mode:'ask',question:'Help me explore this reference.',useSources:false,attachment:{kind:'capturedReference',noteId:note.id}};
    await expect(chat.start(request)).rejects.toMatchObject({code:'PERMISSION'});expect(seen).toHaveLength(0);
    w.store.assistants.grant({profileId:w.profile.id,kind:'project',targetId:other.project.id,parts:['manuscript']});const run=await chat.start(request);await chat.whenDone(run.runId);expect(seen[0]).toContain('Original source words.');expect(seen[0]).not.toContain('PRIVATE AUTHOR NOTES');chat.dispose();
  });
});
