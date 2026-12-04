import {randomUUID} from 'node:crypto';
import {AppError,JOURNAL_SUMMARY_LIMITS as LIMITS,parseJournalSummaryTarget,type JournalSummaryRun,type JournalSummaryTarget,type JournalSummaryView} from '@nocturne/domain';
import type {Store,JournalSummarySource} from '@nocturne/storage';
import {streamChat,type StreamOptions} from './chat/stream';
import {ThinkFilter} from './chat/answer';
import {buildChatPrompt} from './chat/prompt';
import type {FetchLike} from './http';

interface SummaryDeps {store:Store;stream?:typeof streamChat;fetch?:FetchLike;isForegroundBusy?():boolean;debounceMs?:number;timeouts?:Pick<StreamOptions,'firstByteTimeoutMs'|'idleTimeoutMs'|'totalTimeoutMs'>}
interface Job {view:JournalSummaryRun;source:JournalSummarySource;profileId:string;controller:AbortController;done:Promise<void>;invalid?:AppError;automatic:boolean}
const terminal=(phase:JournalSummaryRun['phase'])=>phase==='done'||phase==='failed'||phase==='cancelled';
const part=(text:string,label:string)=>({text,label});
/** Complete selected-scope summarization, not top-k retrieval. Hover reads never enter this service's queue. */
export class JournalSummaryService {
  private jobs=new Map<string,Job>();private queue:Job[]=[];private running:Job|null=null;private disposed=false;
  private debounce=new Map<string,ReturnType<typeof setTimeout>>();private pumpTimer:ReturnType<typeof setTimeout>|null=null;
  constructor(private readonly deps:SummaryDeps){}
  private get store(){return this.deps.store;}
  summary(projectId:string,raw:unknown):JournalSummaryView{
    const target=parseJournalSummaryTarget(raw),source=this.store.authorJournal.identity(projectId,target),summary=this.store.authorJournal.summary(projectId,target);
    if(!summary)return {projectId,target,state:'missing',summary:null,reason:source.documents.some(d=>d.wordCount>0)?'No saved summary yet.':'No written text yet.'};
    let changed=summary.fingerprint!==source.fingerprint;
    const chosen=this.store.settings.get('journal.summaryProfileId');
    if(chosen){try{const profile=this.store.assistants.viewById(chosen);changed ||= summary.profileId!==chosen||summary.modelId!==profile.effectiveModelId||summary.profileRevision!==profile.profile.revision||summary.connectionRevision!==(profile.connection?this.store.connections.get(profile.connection.id).revision:0);}catch{changed=true;}}
    return {projectId,target,state:changed?'stale':'fresh',summary,reason:changed?'The manuscript or selected summary assistant changed. The last saved summary is kept.':null};
  }
  refresh(projectId:string,raw:unknown,force=false,automatic=false):JournalSummaryRun{
    if(this.disposed)throw new AppError('CANCELLED','Summary service is closed');
    if(!this.store.settings.get('journal.aiSummaries'))throw new AppError('PERMISSION','Enable AI summaries before generating one',{kind:'summaries_disabled'});
    const profileId=this.store.settings.get('journal.summaryProfileId');if(!profileId)throw new AppError('VALIDATION','Choose an existing assistant for summaries',{kind:'no_profile'});
    const profile=this.store.assistants.viewById(profileId);
    if(!profile.connection||!profile.effectiveModelId)throw new AppError('VALIDATION','The summary assistant needs a connection and model',{kind:'no_model'});
    this.store.assistants.authorize(profileId,{kind:'project',targetId:projectId,part:'manuscript'});
    const target=parseJournalSummaryTarget(raw),source=this.store.authorJournal.source(projectId,target);
    const existing=[...this.jobs.values()].find(j=>j.view.projectId===projectId&&j.view.target.kind===target.kind&&j.view.target.id===target.id&&!terminal(j.view.phase));
    if(existing)return {...existing.view};
    if(this.queue.length>=50)throw new AppError('CONTEXT_LIMIT','The summary queue is full. Wait for current work to finish');
    if(!source.documents.some(d=>d.text.trim()))throw new AppError('VALIDATION','This part of the manuscript has no text yet');
    const runId=randomUUID(),fresh=!force&&this.summary(projectId,target).state==='fresh';
    const view:JournalSummaryRun={runId,projectId,target,phase:fresh?'done':'queued',completed:0,total:0,message:fresh?'The saved summary is current.':'Waiting for the summary worker.',error:null};
    const job:Job={view,source,profileId,controller:new AbortController(),done:Promise.resolve(),automatic};this.jobs.set(runId,job);
    if(fresh)source.documents=[];
    if(!fresh){this.queue.push(job);this.pump();}
    for(const [id,old] of this.jobs){if(this.jobs.size<=100)break;if(terminal(old.view.phase))this.jobs.delete(id);}
    return {...view};
  }
  status(id:string):JournalSummaryRun{const job=this.jobs.get(id);if(!job)throw new AppError('NOT_FOUND','Summary job not found');return {...job.view};}
  cancel(id:string):{cancelled:boolean}{const job=this.jobs.get(id);if(!job||terminal(job.view.phase))return {cancelled:false};job.controller.abort();job.view.phase='cancelled';job.view.message='Summary cancelled. The last saved summary is kept.';if(job!==this.running)job.source.documents=[];return {cancelled:true};}
  interruptForChat():void{if(this.running){const projectId=this.running.view.projectId;this.cancel(this.running.view.runId);this.onSaved(projectId);}}
  settingsChanged():void{
    const enabled=this.store.settings.get('journal.aiSummaries'),automatic=this.store.settings.get('journal.autoRefresh');
    for(const j of this.jobs.values())if(!terminal(j.view.phase)&&(!enabled||j.automatic&&!automatic))this.cancel(j.view.runId);
    if(!enabled||!automatic){for(const timer of this.debounce.values())clearTimeout(timer);this.debounce.clear();}
  }
  /** Only already-requested/cached targets refresh automatically. Saving never opts a project into AI. */
  onSaved(projectId:string):void{
    if(this.disposed||!this.store.settings.get('journal.aiSummaries')||!this.store.settings.get('journal.autoRefresh'))return;
    const old=this.debounce.get(projectId);if(old)clearTimeout(old);
    const timer=setTimeout(()=>{
      this.debounce.delete(projectId);if(this.disposed||!this.store.settings.get('journal.aiSummaries')||!this.store.settings.get('journal.autoRefresh'))return;
      try{for(const target of this.store.authorJournal.cachedTargets(projectId)){try{if(this.summary(projectId,target).state==='stale')this.refresh(projectId,target,false,true);}catch{/* Grants, deleted targets and unavailable models leave the cache unchanged. */}}}catch{/* A removed project leaves no background work. */}
    },this.deps.debounceMs??4000);
    this.debounce.set(projectId,timer);timer.unref?.();
  }
  private pump():void{
    if(this.disposed||this.running)return;
    if(this.deps.isForegroundBusy?.()){
      if(!this.pumpTimer){this.pumpTimer=setTimeout(()=>{this.pumpTimer=null;this.pump();},1000);this.pumpTimer.unref?.();}return;
    }
    const next=this.queue.shift();if(!next)return;if(terminal(next.view.phase)){this.pump();return;}
    this.running=next;next.view.phase='running';
    next.done=this.execute(next).catch(error=>{
      if(next.controller.signal.aborted&&!next.invalid){next.view.phase='cancelled';next.view.message='Summary cancelled. The last saved summary is kept.';}
      else {next.view.phase='failed';next.view.error=error instanceof AppError?error.message:'Summary generation failed. The last saved summary is kept.';next.view.message=next.view.error;}
    }).finally(()=>{
      if(!this.disposed&&next.view.phase==='failed'){try{if(this.store.authorJournal.identity(next.view.projectId,next.view.target).fingerprint!==next.source.fingerprint)this.onSaved(next.view.projectId);}catch{/* A deleted target is never regenerated. */}}
      next.source.documents=[];this.running=null;if(!this.disposed)this.pump();
    });
  }
  private chunks(source:JournalSummarySource):{text:string;label:string}[]{
    const out:{text:string;label:string}[]=[];
    for(const document of source.documents){let rest=document.text,index=0;while(rest.length){let at=Math.min(rest.length,LIMITS.batchChars);if(at<rest.length){const space=rest.lastIndexOf(' ',at);if(space>at/2)at=space;}
      const text=rest.slice(0,at);rest=rest.slice(at);if(text.trim())out.push(part(text,`${document.title} · segment ${++index}`));}}
    return out;
  }
  private async execute(job:Job):Promise<void>{
    const started=Date.now();
    const store=this.store,view=store.assistants.viewById(job.profileId),connection=view.connection;
    if(!connection||!view.effectiveModelId)throw new AppError('VALIDATION','The summary assistant needs a connection and model');
    const profileRevision=view.profile.revision,conn=store.connections.get(connection.id),connectionRevision=conn.revision,modelId=view.effectiveModelId;
    const check=(source=false)=>{
      if(job.invalid)throw job.invalid;
      if(job.controller.signal.aborted||this.disposed)throw new AppError('CANCELLED','Summary cancelled');
      if(Date.now()-started>LIMITS.maxJobMs)throw new AppError('TIMEOUT','Summary time limit reached. The last saved summary is kept.');
      if(!store.settings.get('journal.aiSummaries')||store.settings.get('journal.summaryProfileId')!==job.profileId)throw new AppError('PERMISSION','Summary settings changed; no result was saved');
      store.assistants.authorize(job.profileId,{kind:'project',targetId:job.view.projectId,part:'manuscript'});
      const current=store.assistants.viewById(job.profileId),currentConnection=current.connection&&store.connections.get(current.connection.id);
      if(current.profile.revision!==profileRevision||current.connection?.id!==connection.id||currentConnection?.revision!==connectionRevision||current.effectiveModelId!==modelId)throw new AppError('CONFLICT','The summary assistant or its destination changed; no result was saved');
      if(source&&store.authorJournal.identity(job.view.projectId,job.view.target).fingerprint!==job.source.fingerprint)throw new AppError('CONFLICT','The manuscript changed during generation. The last saved summary is kept.');
    };
    let level=this.chunks(job.source),calls=level.length,n=level.length;
    while(n>1){n=Math.ceil(n/8);calls+=n;}
    if(calls>LIMITS.maxCalls)throw new AppError('CONTEXT_LIMIT',`This target needs more than ${LIMITS.maxCalls} bounded requests. Summarize a smaller chapter or scene.`);
    job.view.total=calls;
    const key=await store.connections.apiKey(connection.id);check(true);
    let rounds=0;
    while(level.length){
      const next:{text:string;label:string}[]=[];
      const groups=rounds===0?level.map(x=>[x]):Array.from({length:Math.ceil(level.length/8)},(_,i)=>level.slice(i*8,i*8+8));
      for(const group of groups){
        check(true);job.view.message=`Summarizing ${job.view.completed+1} of ${job.view.total} bounded segments…`;
        const combined=group.map(x=>`${x.label}\n${x.text}`).join('\n\n');
        const prompt=buildChatPrompt({instructions:view.profile.instructions,role:view.profile.role,mode:'summarize',question:`Summarize the supplied ${rounds===0?'manuscript segment':'ordered partial summaries'} in at most 70 words. Preserve the principal events, character changes and unresolved threads. Use only supplied facts. This is a cached author-navigation summary, not established lore. Cover the full supplied material; do not invent missing events. Return only the summary.`,passages:[],attachment:{label:job.source.title,text:combined}});
        const filter=new ThinkFilter();let text='',finished=false;
        const guardTimer=setInterval(()=>{try{check();}catch(error){job.invalid=error instanceof AppError?error:new AppError('PERMISSION','Summary approval changed');job.controller.abort();}},250);
        try{for await(const event of (this.deps.stream??streamChat)(conn.adapterType,{endpoint:conn.endpoint,modelId,apiKey:key},prompt.messages,{signal:job.controller.signal,fetch:this.deps.fetch,...this.deps.timeouts,temperature:0,maxTokens:Math.min(view.profile.maxOutputTokens??512,512)})){
          check();if(event.kind==='content')text+=filter.push(event.text).visible;
          if(event.kind==='finish')finished=event.clean&&event.reason!=='length';
          if(text.length>LIMITS.maxOutputChars)throw new AppError('CONTEXT_LIMIT','The model exceeded the brief summary limit; no partial summary was saved');
        }}finally{clearInterval(guardTimer);}
        text+=filter.end().visible;
        check(true);if(!finished||!text.trim()||text.length>LIMITS.maxOutputChars)throw new AppError('PROVIDER_UNAVAILABLE','The summary did not finish within its brief limit. The previous cached version is kept.');
        next.push(part(text.trim(),group.map(x=>x.label).join(' / ').slice(0,400)));job.view.completed++;
      }
      if(next.length===1){
        check(true);store.authorJournal.saveSummary(job.view.projectId,job.view.target,{text:next[0]!.text,generatedAt:new Date().toISOString(),profileId:job.profileId,modelId,profileRevision,connectionRevision,fingerprint:job.source.fingerprint,documentCount:job.source.documents.length,rulesVersion:1});
        job.view.phase='done';job.view.message='Summary saved locally. Every document in this target was covered.';return;
      }
      level=next;rounds++;
    }
  }
  async settled():Promise<void>{while(this.running||this.queue.some(j=>!terminal(j.view.phase))){if(this.running)await this.running.done;else await new Promise(resolve=>setTimeout(resolve,10));}}
  dispose():void{this.disposed=true;for(const job of this.jobs.values())if(!terminal(job.view.phase))this.cancel(job.view.runId);for(const timer of this.debounce.values())clearTimeout(timer);this.debounce.clear();if(this.pumpTimer)clearTimeout(this.pumpTimer);}
}
