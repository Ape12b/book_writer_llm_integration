import {DRACOLoader} from './vendor/DRACOLoader.js';

const WORKER_URL=new URL('./vendor/draco/draco-worker.js',import.meta.url).href;
const WASM_URL=new URL('./vendor/draco/draco_decoder.wasm',import.meta.url).href;
/** Same-origin classic worker adapter for the official r187 loader. No blob workers or eval. */
export class CrewDracoLoader extends DRACOLoader{
 constructor(manager){super(manager);this.setWorkerLimit(1);this.closed=false;}
 _initDecoder(){
  if(this.closed)return Promise.reject(new Error('The Crew Draco decoder is closed.'));
  if(this.decoderPending)return this.decoderPending;
  if(typeof WebAssembly!=='object')return Promise.reject(new Error('Draco compressed Crew models require WebAssembly.'));
  this.workerSourceURL=WORKER_URL;
  this.decoderPending=this._loadLibrary(WASM_URL,'arraybuffer').then(binary=>{
   if(this.closed)throw new Error('The Crew Draco decoder is closed.');
   this.decoderConfig.wasmBinary=binary;
  }).catch(error=>{this.decoderPending=null;throw error;});
  return this.decoderPending;
 }
 _getWorker(taskID,taskCost){
  return super._getWorker(taskID,taskCost).then(worker=>{
   if(this.closed){worker.terminate();throw new Error('The Crew Draco decoder is closed.');}
   if(!worker._crewErrorHandler){
    worker._crewErrorHandler=true;
    const fail=()=>{
     const error=new Error('The local Crew Draco decoder could not load or decode this model.');
     for(const callback of Object.values(worker._callbacks))callback.reject(error);
     worker.terminate();this.workerPool=this.workerPool.filter(item=>item!==worker);
    };
    worker.addEventListener('error',fail);worker.addEventListener('messageerror',fail);
   }
   return worker;
  });
 }
 dispose(){
  if(this.closed)return this;this.closed=true;
  for(const worker of this.workerPool)for(const callback of Object.values(worker._callbacks))callback.reject(new Error('The Crew Draco decoder is closed.'));
  // The upstream dispose revokes blob URLs; ours is a permanent same-origin file.
  this.workerSourceURL='';this.decoderConfig.wasmBinary=null;this.decoderPending=null;
  return super.dispose();
 }
}
