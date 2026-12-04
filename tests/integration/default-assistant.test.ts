import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatService, type KnowledgeService } from '@nocturne/ai';
import { DEFAULT_ASSISTANT_ID, parseChatPlace, placeKey } from '@nocturne/domain';
import { ChatRepository, MIGRATIONS, currentVersion, migrate, openDb, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, tempDir } from './helpers';

const stores:Store[]=[];
afterEach(()=>{for(const store of stores.splice(0))try{store.close();}catch{}cleanupTempDirs();});
const setup=()=>{const dir=join(tempDir(),'data'),store=openStore(dir);stores.push(store);return{store,dir};};
const local={name:'Local model',adapterType:'openai-compatible',endpoint:'http://127.0.0.1:1234/v1',modelId:'saved-model'} as const;
const okStream=()=>new Response('data: {"choices":[{"delta":{"content":"Hello there."},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});

describe('automatic app assistant',()=>{
  it('creates one stable unbound assistant with no instructions or grants, without creating starter presets',()=>{
    const {store}=setup();
    const first=store.assistants.ensureDefault([]),second=store.assistants.ensureDefault([]);
    expect(first.profile.id).toBe(DEFAULT_ASSISTANT_ID);
    expect(second).toEqual(first);
    expect(first.profile).toMatchObject({name:'Banshee',role:'',instructions:'',grants:[],connectionId:null,modelId:''});
    expect(store.assistants.list()).toHaveLength(1);
    expect(store.projects.list()).toHaveLength(0);
  });
  it('uses the saved model automatically, ignores empty connections, and preserves optional presets',async()=>{
    const {store,dir}=setup();
    const preset=store.assistants.create({name:'Optional editor',instructions:'Use British spelling.'});
    const connection=await store.connections.save(local);
    await store.connections.save({...local,name:'Unconfigured',modelId:''});
    const first=store.assistants.ensureDefault(store.connections.list());
    expect(first.connection?.id).toBe(connection.id);expect(first.effectiveModelId).toBe('saved-model');
    expect(store.assistants.get(preset.id)).toEqual(preset);
    store.close();const again=openStore(dir);stores.push(again);
    expect(again.assistants.ensureDefault(again.connections.list()).profile).toEqual(first.profile);
  });
  it('retains a usable connection unless explicitly changed; rebinding never grants private source access',async()=>{
    const {store}=setup();const localConnection=await store.connections.save(local);
    const first=store.assistants.ensureDefault(store.connections.list());
    const project=store.projects.create({title:'Private draft'}).project;
    store.assistants.grant({profileId:first.profile.id,kind:'project',targetId:project.id,parts:['manuscript']});
    const online=await store.connections.save({...local,name:'Hosted model',endpoint:'https://example.invalid/v1'});
    expect(store.assistants.ensureDefault(store.connections.list()).connection?.id).toBe(localConnection.id);
    store.settings.set('ai.defaultConnectionId',online.id);
    const changed=store.assistants.ensureDefault(store.connections.list(),store.settings.get('ai.defaultConnectionId'));
    expect(changed.connection?.id).toBe(online.id);expect(changed.scope.effective).toHaveLength(0);expect(changed.scope.needsConfirmation).toHaveLength(1);
    expect(changed.profile.grants[0]?.confirmedDestination).toBe('loopback');
  });
  it('recovers from a deleted model connection without creating another assistant or modifying presets',async()=>{
    const {store}=setup();const connection=await store.connections.save(local);
    const first=store.assistants.ensureDefault(store.connections.list());
    await store.connections.delete(connection.id);
    const next=await store.connections.save({...local,name:'Replacement',modelId:'replacement-model'});
    const recovered=store.assistants.ensureDefault(store.connections.list(),connection.id);
    expect(recovered.profile.id).toBe(first.profile.id);expect(recovered.connection?.id).toBe(next.id);
    expect(recovered.effectiveModelId).toBe('replacement-model');expect(recovered.profile.grants).toEqual([]);
  });
  it('reuses an explicitly configured model override without inheriting a preset role, instructions or grants',async()=>{
    const {store}=setup();const connection=await store.connections.save({...local,modelId:''});
    const preset=store.assistants.create({name:'Configured preset',connectionId:connection.id,modelId:'already-configured-model',instructions:'Optional instructions'});
    const view=store.assistants.ensureDefault(store.connections.list());
    expect(view.connection?.id).toBe(connection.id);expect(view.effectiveModelId).toBe('already-configured-model');
    expect(view.profile.instructions).toBe('');expect(view.profile.grants).toEqual([]);expect(store.assistants.get(preset.id)).toEqual(preset);
    const updated=await store.connections.save({...local,id:connection.id,expectedRevision:connection.revision,modelId:'new-connection-default'});
    expect(store.assistants.ensureDefault([updated]).effectiveModelId).toBe('new-connection-default');
  });
  it('avoids a known failed automatic candidate while honoring an explicitly selected retry',async()=>{
    const {store}=setup();const healthy=await store.connections.save(local),failed=await store.connections.save({...local,name:'Failed saved server'});
    const view=store.assistants.ensureDefault(store.connections.list(),null,[failed.id]);
    expect(view.connection?.id).toBe(healthy.id);
    expect(store.assistants.ensureDefault(store.connections.list(),failed.id,[failed.id]).connection?.id).toBe(failed.id);
  });
  it('answers app-wide chat with no project, no source grants and no embedding call',async()=>{
    const {store}=setup();await store.connections.save(local);
    const profile=store.assistants.ensureDefault(store.connections.list());
    const gateContext=vi.fn(()=>({allowed:[],withheld:[]})),retrieve=vi.fn();
    const fetch=vi.fn(async()=>new Response('data: {"choices":[{"delta":{"content":"Hello there."},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}}));
    const chat=new ChatService({store,knowledge:{gateContext,retrieve} as unknown as KnowledgeService,fetch});
    try{
      const request={profileId:profile.profile.id,place:{kind:'workspace'},mode:'ask',question:'Hello',useSources:false,attachment:{kind:'none'}};
      const started=await chat.start(request),finished=await chat.whenDone(started.runId);
      expect(finished.phase).toBe('done');expect(finished.text).toBe('Hello there.');expect(fetch).toHaveBeenCalledTimes(1);expect(retrieve).not.toHaveBeenCalled();
      expect(store.projects.list()).toHaveLength(0);
      expect(chat.thread(profile.profile.id,{kind:'workspace'}).messages.map(m=>m.role)).toEqual(['user','assistant']);
      expect(store.chat.listThreads()[0]).toMatchObject({placeKind:'workspace',placeId:'workspace',title:'Chat with Banshee'});
      const blocked=await chat.start({...request,useSources:true});
      expect((await chat.whenDone(blocked.runId)).phase).toBe('no_sources');expect(fetch).toHaveBeenCalledTimes(1);
      await expect(chat.start({...request,attachment:{kind:'bookSelection',itemId:randomUUID(),text:'Unapproved passage'}})).rejects.toMatchObject({code:'VALIDATION'});
      expect(fetch).toHaveBeenCalledTimes(1);
    }finally{chat.dispose();}
  });
  it('represents workspace as its own validated place',()=>{
    expect(parseChatPlace({kind:'workspace'})).toEqual({kind:'workspace'});expect(placeKey({kind:'workspace'})).toBe('workspace');
    expect(()=>parseChatPlace({kind:'other'})).toThrow();
  });
  it('uses an optional preset only for instructions, retaining the default model, thread and source permissions',async()=>{
    const {store}=setup();await store.connections.save(local);const base=store.assistants.ensureDefault(store.connections.list());
    const other=await store.connections.save({...local,name:'Preset server',endpoint:'https://example.invalid/v1',modelId:'other-model'});
    const preset=store.assistants.create({name:'Copy editor',role:'Editor',instructions:'Use British spelling.',connectionId:other.id,temperature:1.4,maxOutputTokens:16});
    const project=store.projects.create({title:'Unapproved draft'}).project;
    store.assistants.grant({profileId:preset.id,kind:'project',targetId:project.id,parts:['manuscript'],confirmDestination:'online'});
    const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>okStream());
    const chat=new ChatService({store,knowledge:{gateContext:()=>({allowed:[],withheld:[]})} as unknown as KnowledgeService,fetch});
    try{
      const request={profileId:base.profile.id,presetId:preset.id,place:{kind:'workspace'},mode:'ask',question:'Help me with a sentence',useSources:false,attachment:{kind:'none'}};
      const run=await chat.whenDone((await chat.start(request)).runId);expect(run.phase).toBe('done');
      const [url,init]=fetch.mock.calls[0]!,body=JSON.parse(String(init?.body));
      expect(String(url)).toContain('127.0.0.1:1234');expect(body.model).toBe('saved-model');expect(body.messages[0].content).toContain('Use British spelling.');
      expect(body.temperature).toBeUndefined();expect(body.max_tokens).toBeUndefined();
      expect(store.chat.listThreads()[0]?.profileId).toBe(base.profile.id);
      expect(store.chat.sent(run.assistantMessageId)).toMatchObject({profileName:'Banshee',presetId:preset.id,presetName:'Copy editor',modelId:'saved-model',usedSources:false,passages:[]});
      const blocked=await chat.whenDone((await chat.start({...request,useSources:true})).runId);
      expect(blocked.phase).toBe('no_sources');expect(fetch).toHaveBeenCalledTimes(1);expect(store.assistants.get(base.profile.id).grants).toEqual([]);
      await expect(chat.start({...request,presetId:randomUUID()})).rejects.toMatchObject({code:'NOT_FOUND'});
      expect(fetch).toHaveBeenCalledTimes(1);
    }finally{chat.dispose();}
  });
  it('discards an in-flight answer if its optional preset changes',async()=>{
    const {store}=setup();await store.connections.save(local);const base=store.assistants.ensureDefault(store.connections.list());
    const preset=store.assistants.create({name:'Instructions',instructions:'Initial wording.'});
    const fetch=vi.fn(async()=>{store.assistants.update(preset.id,preset.revision,{...preset,instructions:'Changed wording.'});return okStream();});
    const chat=new ChatService({store,knowledge:{gateContext:()=>({allowed:[],withheld:[]})} as unknown as KnowledgeService,fetch});
    try{
      const run=await chat.whenDone((await chat.start({profileId:base.profile.id,presetId:preset.id,place:{kind:'workspace'},mode:'ask',question:'Hello',useSources:false,attachment:{kind:'none'}})).runId);
      expect(run.phase).toBe('discarded');expect(run.text).toBe('');expect(run.message?.text).toBe('');expect(run.message?.note).toContain('preset changed');
    }finally{chat.dispose();}
  });
});

describe('workspace chat migration',()=>{
  it('preserves every existing message and rolls back a failed table rebuild atomically',()=>{
    const db=openDb(join(tempDir(),'migration.sqlite'));
    try{
      const old=MIGRATIONS.filter(m=>m.version<20);migrate(db,undefined,old);
      const id=randomUUID(),ts=new Date().toISOString();
      db.prepare('INSERT INTO assistant_profiles(id,name,role,instructions,connection_id,model_id,created_at,updated_at,revision) VALUES (?,?,?,?,NULL,?,?,?,1)').run(id,'Old helper','','','',ts,ts);
      const repository=new ChatRepository(db),place={kind:'project' as const,projectId:randomUUID()};
      const thread=repository.ensureThread(id,place,'Existing draft');
      const message=repository.addMessage(thread,{role:'assistant',text:'Existing answer',status:'complete',note:'preserve',meta:{mode:'ask',modelId:'old-model'}});
      const before=repository.message(message),migration=MIGRATIONS.find(m=>m.version===20)!;
      expect(()=>migrate(db,undefined,[...old,{...migration,after:()=>{throw new Error('Injected migration failure');}}])).toThrow('rolled back');
      expect(currentVersion(db)).toBe(19);expect(repository.message(message)).toEqual(before);
      migrate(db);expect(currentVersion(db)).toBe(20);expect(repository.message(message)).toEqual(before);
      expect(repository.threadId(id,place)).toBe(thread);expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const workspace=repository.ensureThread(id,{kind:'workspace'},'General');expect(workspace).not.toBe(thread);
      repository.deleteThread(thread);expect(repository.messages(thread)).toEqual([]);
    }finally{db.close();}
  });
});
