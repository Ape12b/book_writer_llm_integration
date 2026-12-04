import {GLTFLoader} from '../whale/vendor/GLTFLoader.js';
import {CREW_MODEL_IDS,prepareCrewModel,disposeResources} from './resources.js';
import {configureCrewModelCodecs} from './model-codecs.js';

const baseFor=value=>new URL(value??'./crew/assets/',typeof document==='undefined'?import.meta.url:document.baseURI).href;
const closedError=()=>new Error('The Crew model cache is closed.');
/** Injectable for deterministic lifecycle tests; production keeps exactly three IDs. */
export function createCrewModelCache({loadModel,prepareModel=prepareCrewModel,disposeModel=disposeResources,meshoptDecoder=null,dracoLoader=null}={}){
 const entries=new Map(),failures=new Map(),attempts=Object.fromEntries(CREW_MODEL_IDS.map(id=>[id,0]));
 const fetchCounts={...attempts},parseCounts={...attempts};
 let queue=[],active=null,scheduled=false,closed=false;
 const defaultLoad=async(id,baseUrl,signal)=>{
  const response=await fetch(new URL(`${id}.glb`,baseUrl),{signal,cache:'force-cache'});
  if(!response.ok)throw new Error(`Crew model request failed (${response.status}).`);
  const bytes=await response.arrayBuffer();if(signal.aborted)throw closedError();
  const loader=new GLTFLoader();
  const releaseCodecs=await configureCrewModelCodecs(loader,bytes,{meshoptDecoder,dracoLoader});
  signal.addEventListener('abort',releaseCodecs,{once:true});
  try{if(signal.aborted)throw closedError();return await loader.parseAsync(bytes,baseUrl);}
  finally{signal.removeEventListener('abort',releaseCodecs);releaseCodecs();}
 };
 const load=loadModel??defaultLoad;
 async function drain(){
  if(active||closed)return;
  while(queue.length&&!closed){
   const entry=queue.shift();active=entry;entry.status='loading';attempts[entry.id]++;
   let decoded=null,resource=null;
   try{
    fetchCounts[entry.id]++;
    decoded=await load(entry.id,entry.baseUrl,entry.controller.signal);
    if(closed||entry.controller.signal.aborted){disposeModel(decoded);decoded=null;throw closedError();}
    parseCounts[entry.id]++;resource=prepareModel(decoded,entry.id);decoded=null;
    if(closed){disposeModel(resource);resource=null;throw closedError();}
    entry.resource=resource;entry.status='ready';failures.delete(entry.id);entry.resolve(resource);
   }catch(error){
    if(decoded)disposeModel(decoded);if(resource&&entry.resource!==resource)disposeModel(resource);
    if(entries.get(entry.id)===entry)entries.delete(entry.id);
    entry.status='error';if(!closed)failures.set(entry.id,error instanceof Error?error.message:'Crew model unavailable.');entry.reject(error);
   }finally{active=null;}
  }
 }
 function schedule(){if(scheduled||closed)return;scheduled=true;queueMicrotask(()=>{scheduled=false;void drain();});}
 function request(id,options={},priority=true){
  if(!CREW_MODEL_IDS.includes(id))return Promise.reject(new Error('Unknown bundled crew member.'));
  if(closed)return Promise.reject(closedError());
  const existing=entries.get(id);
  if(existing){
   if(priority&&existing.status==='queued'){queue=queue.filter(item=>item!==existing);queue.unshift(existing);}
   return existing.promise;
  }
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  let baseUrl;try{baseUrl=baseFor(options.baseUrl);}catch(error){reject(error);return promise;}
  const entry={id,baseUrl,controller:new AbortController(),status:'queued',resource:null,promise,resolve,reject};
  entries.set(id,entry);if(priority)queue.unshift(entry);else queue.push(entry);schedule();return promise;
 }
 return{
  getCrewModel:(id,options)=>request(id,options,true),
  preloadCrewModels:({baseUrl,priority='captain'}={})=>{
   const order=CREW_MODEL_IDS.includes(priority)?[priority,...CREW_MODEL_IDS.filter(id=>id!==priority)]:[...CREW_MODEL_IDS];
   return Promise.allSettled(order.map(id=>request(id,{baseUrl},false)));
  },
  getCrewCacheState:()=>({disposed:closed,fetchCount:Object.values(fetchCounts).reduce((a,b)=>a+b,0),parseCount:Object.values(parseCounts).reduce((a,b)=>a+b,0),models:CREW_MODEL_IDS.map(id=>({id,state:closed?'disposed':entries.get(id)?.status??(failures.has(id)?'error':'empty'),fetchCount:fetchCounts[id],parseCount:parseCounts[id]})),modelCount:[...entries.values()].filter(entry=>entry.status==='ready').length,cachedIds:[...entries.values()].filter(entry=>entry.status==='ready').map(entry=>entry.id),loadingId:active?.id??null,pendingIds:queue.map(entry=>entry.id),failedIds:[...failures.keys()],attempts:{...attempts}}),
  disposeCrewCache:()=>{
   if(closed)return;closed=true;active?.controller.abort();active?.reject(closedError());
   for(const entry of queue){entry.controller.abort();entry.reject(closedError());}
   queue=[];
   for(const entry of entries.values())if(entry.resource)disposeModel(entry.resource);
   entries.clear();failures.clear();
  }
 };
}
const shared=createCrewModelCache();
export const getCrewModel=(id,options)=>shared.getCrewModel(id,options);
export const preloadCrewModels=options=>shared.preloadCrewModels(options);
export const getCrewCacheState=()=>shared.getCrewCacheState();
export const disposeCrewCache=()=>shared.disposeCrewCache();
