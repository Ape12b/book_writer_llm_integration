import { pngDataBytes, REGION_LIMITS } from './pdfRegion';

export interface OcrProgress { label:string; fraction:number }
export interface LocalOcrResult { text:string; confidence:number; engine:'tesseract.js 7.0.0'; language:'eng' }
interface WorkerLike {
  postMessage(message:unknown, transfer?:Transferable[]):void;
  terminate():void;
  addEventListener(type:string,handler:EventListener):void;
  removeEventListener(type:string,handler:EventListener):void;
}
export interface OcrOptions { signal?:AbortSignal; onProgress?(progress:OcrProgress):void }
const cancelled = () => new DOMException('Text extraction cancelled. Your region image is still available.','AbortError');
let active=false;

/** A single bounded crop, one cancellable CPU worker, no URL/image or CDN input.
 * Termination releases the engine even when cancellation happens during startup.
 * createWorker's high-level promise exposes its worker only after startup, so the
 * small adapter below uses the pinned upstream worker protocol instead. */
export async function extractLocalText(dataUrl:string, options:OcrOptions={}, makeWorker:(url:URL)=>WorkerLike = url=>new Worker(url)):Promise<LocalOcrResult> {
  if (options.signal?.aborted) throw cancelled();
  if (active) throw new Error('Another region is being extracted. Cancel it or wait for it to finish.');
  const bytes=pngDataBytes(dataUrl);
  active=true;
  let worker:WorkerLike | null=null;
  let pending:((reason:unknown)=>void)|null=null;
  let timedOut=false;
  let sequence=0;
  const controller=new AbortController();
  const abort=()=>{ worker?.terminate(); pending?.(timedOut ? new Error('Local text extraction took too long. The region image can still be saved.') : cancelled()); controller.abort(); };
  const timer=setTimeout(()=>{timedOut=true;abort();},60_000);
  options.signal?.addEventListener('abort',abort,{once:true});
  try {
    const base=new URL('./ocr/',document.baseURI);
    worker=makeWorker(new URL('pp-ocr-worker.js',base));
    const job=(action:string,payload:unknown,transfer?:Transferable[]):Promise<unknown> => new Promise((resolve,reject)=>{
      if (controller.signal.aborted || options.signal?.aborted) { reject(cancelled()); return; }
      const jobId=`pp-ocr-${++sequence}`;
      const current=worker!;
      const cleanup=()=>{ current.removeEventListener('message',message); current.removeEventListener('error',error); pending=null; };
      const fail=(reason:unknown)=>{cleanup();reject(reason);};
      const message:EventListener=event=>{
        const packet=(event as MessageEvent).data;
        if (!packet || packet.jobId!==jobId || packet.action!==action) return;
        if (packet.status==='progress') {
          const fraction=Number(packet.data?.progress);
          options.onProgress?.({label:action==='recognize'?'Recognizing selected region…':'Preparing local English OCR…',fraction:Number.isFinite(fraction)?Math.max(0,Math.min(1,fraction)):0});
        } else if (packet.status==='resolve') { cleanup();resolve(packet.data); }
        else if (packet.status==='reject') fail(new Error('Local text extraction failed. Your region image can still be saved.'));
      };
      const error:EventListener=()=>fail(new Error('Local OCR is unavailable. Your region image can still be saved for later.'));
      pending=fail;
      current.addEventListener('message',message); current.addEventListener('error',error);
      try { current.postMessage({workerId:'pp-local-ocr',jobId,action,payload},transfer); } catch (reason) { fail(reason); }
    });
    await job('load',{options:{lstmOnly:true,corePath:new URL('tesseract-core-lstm.wasm.js',base).href,logging:false}});
    await job('loadLanguage',{langs:'eng',options:{cacheMethod:'none',gzip:true,lstmOnly:true}});
    await job('initialize',{langs:'eng',oem:1,config:{}});
    await job('setParameters',{params:{preserve_interword_spaces:'1',user_defined_dpi:'150'}});
    const output=await job('recognize',{image:bytes,options:{},output:{text:true}},[bytes.buffer]) as {text?:unknown;confidence?:unknown};
    const text=typeof output?.text==='string'?output.text.trim():'';
    if (!text) throw new Error('No text was found. You can save the region image or try a clearer, smaller area.');
    if (text.length>REGION_LIMITS.maxRawText) throw new Error('This region contains too much text. Save its image or select a smaller area.');
    const confidence=Number(output.confidence);
    return {text,confidence:Number.isFinite(confidence)?Math.max(0,Math.min(100,confidence)):0,engine:'tesseract.js 7.0.0',language:'eng'};
  } finally {
    clearTimeout(timer); options.signal?.removeEventListener('abort',abort); worker?.terminate(); active=false;
  }
}
