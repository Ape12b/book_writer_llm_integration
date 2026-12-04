import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractLocalText } from './localOcr';

const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZQAAAAASUVORK5CYII=';
class FakeWorker {
  handlers=new Map<string,Set<EventListener>>();
  messages:Array<{action:string;payload:any;jobId:string}>=[];
  terminate=vi.fn();
  hold:string|null=null;
  reject:string|null=null;
  text='A passage from the sea.';
  addEventListener(type:string,handler:EventListener){const set=this.handlers.get(type)??new Set();set.add(handler);this.handlers.set(type,set);}
  removeEventListener(type:string,handler:EventListener){this.handlers.get(type)?.delete(handler);}
  emit(type:string,event:any){for(const handler of [...this.handlers.get(type)??[]])handler(event);}
  postMessage(message:{action:string;payload:any;jobId:string}){
    this.messages.push(message);
    if(this.hold===message.action)return;
    queueMicrotask(()=>this.emit('message',{data:{jobId:message.jobId,action:message.action,status:this.reject===message.action?'reject':'resolve',data:message.action==='recognize'?{text:this.text,confidence:94}:{}}}));
  }
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
describe('bounded local OCR lifecycle',()=>{
  it('uses only bundled worker/core inputs and terminates after recognition',async()=>{
    vi.stubGlobal('document',{baseURI:'file:///app/renderer/index.html'});
    const worker=new FakeWorker(), urls:URL[]=[];
    const result=await extractLocalText(png,{},url=>{urls.push(url);return worker;});
    expect(result).toMatchObject({text:'A passage from the sea.',language:'eng',engine:'tesseract.js 7.0.0'});
    expect(urls[0]!.href).toBe('file:///app/renderer/ocr/pp-ocr-worker.js');
    expect(worker.messages[0]!.payload.options.corePath).toBe('file:///app/renderer/ocr/tesseract-core-lstm.wasm.js');
    expect(worker.messages.map(message=>message.action)).toEqual(['load','loadLanguage','initialize','setParameters','recognize']);
    expect(worker.messages.at(-1)!.payload.image).toBeInstanceOf(Uint8Array);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect([...worker.handlers.values()].every(set=>set.size===0)).toBe(true);
  });
  it('cancels during startup, rejects concurrent jobs, and allows a clean retry',async()=>{
    vi.stubGlobal('document',{baseURI:'http://127.0.0.1:8783/index.html'});
    const worker=new FakeWorker();worker.hold='load';const controller=new AbortController();
    const pending=extractLocalText(png,{signal:controller.signal},()=>worker);
    const rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
    await expect(extractLocalText(png,{},()=>new FakeWorker())).rejects.toThrow(/Another region/);
    controller.abort();await rejected;
    expect(worker.terminate).toHaveBeenCalled();
    expect([...worker.handlers.values()].every(set=>set.size===0)).toBe(true);
    await expect(extractLocalText(png,{},()=>new FakeWorker())).resolves.toMatchObject({text:'A passage from the sea.'});
  });
  it('does not silently truncate long recognition or claim blank output succeeded',async()=>{
    vi.stubGlobal('document',{baseURI:'http://127.0.0.1:8783/index.html'});
    const worker=new FakeWorker();worker.text='x'.repeat(9000);
    await expect(extractLocalText(png,{},()=>worker)).resolves.toMatchObject({text:worker.text});
    worker.text='  ';await expect(extractLocalText(png,{},()=>worker)).rejects.toThrow(/No text/);
    const failing=new FakeWorker();failing.reject='initialize';
    await expect(extractLocalText(png,{},()=>failing)).rejects.toThrow(/image can still be saved/);
    expect(failing.terminate).toHaveBeenCalledOnce();
  });
  it('bounds startup duration and releases the worker after timeout',async()=>{
    vi.useFakeTimers();vi.stubGlobal('document',{baseURI:'http://127.0.0.1:8783/index.html'});
    const worker=new FakeWorker();worker.hold='load';
    const pending=extractLocalText(png,{},()=>worker);
    const rejected=expect(pending).rejects.toThrow(/too long/);
    await vi.advanceTimersByTimeAsync(60_000);await rejected;
    expect(worker.terminate).toHaveBeenCalled();
  });
});
