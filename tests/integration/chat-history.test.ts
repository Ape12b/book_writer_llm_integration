import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { ChatService,type KnowledgeService } from '@nocturne/ai';
import { CHAT_LIMITS,type ChatSendRequest,type RetrievedPassage } from '@nocturne/domain';
import { openStore,type Store } from '@nocturne/storage';
import { cleanupTempDirs,tempDir } from './helpers';

const stores:Store[]=[],services:ChatService[]=[];
afterEach(()=>{for(const chat of services.splice(0))chat.dispose();for(const store of stores.splice(0))store.close();cleanupTempDirs();});
const connectionInput={name:'Mock model',adapterType:'openai-compatible',endpoint:'http://127.0.0.1:1234/v1',modelId:'mock-model'} as const;
async function setup(){
 const store=openStore(join(tempDir(),'data'));stores.push(store);
 const connection=await store.connections.save(connectionInput),profile=store.assistants.ensureDefault(store.connections.list()).profile;
 const calls:{messages:{role:string;content:string}[];model:string}[]=[];
 let answer='A short mock answer.',beforeAnswer:(()=>void)|null=null;
 const fetch=vi.fn(async(_url:unknown,init?:RequestInit)=>{
  calls.push(JSON.parse(String(init?.body)));beforeAnswer?.();
  return new Response(`data: ${JSON.stringify({choices:[{delta:{content:answer},finish_reason:null}]})}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`,{headers:{'Content-Type':'text/event-stream'}});
 });
 const retrieve=vi.fn(async()=>({passages:[] as RetrievedPassage[],summary:'No sources.'}));
 const chat=new ChatService({store,knowledge:{retrieve,gateContext:(_profile:string,passages:RetrievedPassage[])=>({allowed:passages,withheld:[]})} as unknown as KnowledgeService,fetch});services.push(chat);
 const send=async(question:string,extra:Partial<ChatSendRequest>={})=>chat.whenDone((await chat.start({profileId:profile.id,place:{kind:'workspace'},mode:'ask',question,useSources:false,attachment:{kind:'none'},...extra})).runId);
 return{store,profile,connection,chat,calls,retrieve,send,setAnswer:(text:string)=>{answer=text;},beforeAnswer:(fn:()=>void)=>{beforeAnswer=fn;}};
}

describe('explicit bounded conversation history',()=>{
 it('replays the exact earlier pair for a follow-up only after explicit opt-in',async()=>{
  const w=await setup();await w.send('My pen name is Finch.');
  const follow=await w.send('What is my pen name?',{includeHistory:true});
  const messages=w.calls[1]!.messages,record=w.store.chat.sent(follow.assistantMessageId)!;
  expect(messages.map(m=>m.role)).toEqual(['system','user','assistant','user']);
  expect(messages[1]!.content).toContain('My pen name is Finch.');expect(messages[2]!.content).toBe('A short mock answer.');
  expect(record.history?.includedPairs).toBe(1);expect(record.history?.messages.map(m=>m.text)).toEqual(messages.slice(1,-1).map(m=>m.content));
  expect(record.binding).toMatchObject({connectionId:w.connection.id,connectionRevision:1,adapterType:'openai-compatible',modelId:'mock-model'});
  expect(record.binding?.endpointHash).toMatch(/^[0-9a-f]{64}$/);expect(JSON.stringify(record.binding)).not.toContain('127.0.0.1');
  await w.send('A separate question.',{includeHistory:false});expect(w.calls.at(-1)!.messages).toHaveLength(2);
  await w.send('Legacy request omits the option.');expect(w.calls.at(-1)!.messages).toHaveLength(2);
  expect(w.retrieve).not.toHaveBeenCalled();
 });
 it('limits replay to three completed pairs and 12000 exact content characters',async()=>{
  const w=await setup();for(let i=1;i<=5;i++)await w.send(`Question ${i}`);
  const follow=await w.send('Question 6',{includeHistory:true});
  const sent=w.store.chat.sent(follow.assistantMessageId)!,history=sent.history!;
  expect(history.includedPairs).toBe(3);expect(history.messages).toHaveLength(6);expect(w.calls.at(-1)!.messages).toHaveLength(8);
  expect(history.messages.filter(m=>m.role==='user').map(m=>m.text)).toEqual(['Question:\nQuestion 3','Question:\nQuestion 4','Question:\nQuestion 5']);
  w.setAnswer('a'.repeat(6000));for(let i=0;i<3;i++)await w.send(String(i)+'q'.repeat(3890));
  const bounded=await w.send('A short follow-up.',{includeHistory:true}),record=w.store.chat.sent(bounded.assistantMessageId)!.history!;
  expect(record.includedPairs).toBe(1);expect(record.messages.reduce((n,m)=>n+m.text.length,0)).toBeLessThanOrEqual(CHAT_LIMITS.maxHistoryChars);
  expect(record.omittedPairs).toBe(2);
 });
 it('does not replay legacy unbound, incomplete, failed or other-place messages',async()=>{
  const w=await setup(),first=await w.send('Legacy private context');
  const old=w.store.chat.sent(first.assistantMessageId)!;delete old.binding;w.store.chat.updateMessage(first.assistantMessageId,{sent:old});
  await w.send('No legacy replay',{includeHistory:true});expect(w.calls.at(-1)!.messages).toHaveLength(2);
  const project=w.store.projects.create({title:'Another conversation'}).project;
  await w.send('Different project',{place:{kind:'project',projectId:project.id},includeHistory:true});expect(w.calls.at(-1)!.messages).toHaveLength(2);
  const thread=w.chat.thread(w.profile.id,{kind:'workspace'}).threadId!;
  w.store.chat.addMessage(thread,{role:'user',text:'Never replay this unfinished pair',status:'complete'});
  w.store.chat.addMessage(thread,{role:'assistant',text:'An unfinished secret',status:'incomplete'});
  await w.send('Resume',{includeHistory:true});expect(JSON.stringify(w.calls.at(-1)!.messages)).not.toContain('unfinished');
 });
 it('does not replay a turn after its model or connection revision changes',async()=>{
  const w=await setup();await w.send('Old destination context');
  await w.store.connections.save({...connectionInput,id:w.connection.id,expectedRevision:w.connection.revision,endpoint:'http://127.0.0.1:1235/v1',modelId:'different-model'});
  await w.send('New destination question',{includeHistory:true});expect(w.calls.at(-1)!.messages).toHaveLength(2);expect(w.calls.at(-1)!.model).toBe('different-model');
 });
 it('rejects malformed opt-in rather than treating arbitrary values as permission',async()=>{
  const w=await setup();await expect(w.send('Hello',{includeHistory:'yes' as unknown as boolean})).rejects.toMatchObject({code:'VALIDATION'});expect(w.calls).toHaveLength(0);
 });
 it('replays approved Explain context, then excludes revoked source-derived turns and purges embedded history',async()=>{
  const w=await setup(),created=w.store.projects.create({title:'A mock manuscript'}),projectId=created.project.id;
  const quote='The lighthouse remembered the names of the drowned.';
  const doc=w.store.documents.create({projectId,parentId:created.firstDocumentId,kind:'scene',title:'Shore',editorJson:{type:'doc',content:[{type:'paragraph',attrs:{id:'source-paragraph'},content:[{type:'text',text:quote}]}]}});
  const grant=w.store.assistants.grant({profileId:w.profile.id,kind:'project',targetId:projectId,parts:['manuscript']}).grants[0]!;
  const place={kind:'project' as const,projectId};
  await w.send('',{place,mode:'explain',attachment:{kind:'manuscriptRange',projectId,documentId:doc.id,documentRevision:doc.revision,blockId:'source-paragraph',start:0,end:quote.length,text:quote}});
  const follow=await w.send('What feeling does that convey?',{place,includeHistory:true});
  expect(JSON.stringify(w.calls.at(-1)!.messages)).toContain(quote);
  const saved=w.store.chat.sent(follow.assistantMessageId)!;
  expect(saved.history?.includedPairs).toBe(1);expect(saved.sourceRefs).toContainEqual({kind:'project',targetId:projectId,part:'manuscript'});
  w.store.assistants.revoke(grant.id);
  await w.send('Continue without the source',{place,includeHistory:true});expect(JSON.stringify(w.calls.at(-1)!.messages)).not.toContain(quote);
  expect(w.store.chat.purgeSourceText(w.profile.id,'project',projectId)).toBeGreaterThanOrEqual(2);
  const purged=w.store.chat.sent(follow.assistantMessageId)!;
  expect(purged.history?.messages.every(m=>m.removed&&m.text==='')).toBe(true);expect(purged.sourceRefs?.every(ref=>ref.removed)).toBe(true);
  expect(JSON.stringify(purged.history)).not.toContain(quote);
 });
 it('omits deleted retrieved sources and stops an in-flight reply when a history source loses approval',async()=>{
  const w=await setup(),itemId=randomUUID();w.store.files.writeAtomic('originals/mock/book.epub','mock');
  w.store.library.createImported({itemId,sourceId:randomUUID(),title:'Mock book',author:'',format:'epub',contentHash:randomUUID(),originalName:'book.epub',managedPath:'originals/mock/book.epub',mediaType:'application/epub+zip',byteSize:4,originalModifiedAt:null,metadata:{notices:[]}});
  const grant=w.store.assistants.grant({profileId:w.profile.id,kind:'libraryItem',targetId:itemId}).grants[0]!;
  const passage={score:.99,text:'A private passage from a mock book.',citation:{id:randomUUID(),source:{kind:'libraryItem',targetId:itemId},sourceTitle:'Mock book',locationLabel:'Page one'}} as unknown as RetrievedPassage;
  w.retrieve.mockResolvedValue({passages:[passage],summary:'One mock passage'});
  await w.send('Explain the mock source',{useSources:true});
  w.beforeAnswer(()=>{w.store.assistants.revoke(grant.id);w.store.chat.purgeSourceText(w.profile.id,'libraryItem',itemId);});
  const interrupted=await w.send('A follow-up',{includeHistory:true});expect(interrupted.phase).toBe('discarded');expect(interrupted.text).toBe('');
  w.beforeAnswer(()=>undefined);
  w.store.assistants.grant({profileId:w.profile.id,kind:'libraryItem',targetId:itemId});
  w.store.db.prepare('UPDATE library_items SET deleted_at=? WHERE id=?').run(new Date().toISOString(),itemId);
  await w.send('The source is now unavailable',{includeHistory:true});expect(JSON.stringify(w.calls.at(-1)!.messages)).not.toContain(passage.text);
 });
});
