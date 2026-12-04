import { afterEach,describe,expect,it,vi } from 'vitest';
vi.mock('./spectralOrb',()=>({drawSpectralOrb:vi.fn()}));
import { drawSpectralOrb, type SpectralOrbOptions } from './spectralOrb';
import { mountSpectralCanvas } from './spectralCanvas';

class FakeQuery {
  listeners=new Set<()=>void>();
  once=new Set<()=>void>();
  constructor(readonly media:string){}
  addEventListener=vi.fn((_type:string,listener:()=>void,options?:{once?:boolean})=>{this.listeners.add(listener);if(options?.once)this.once.add(listener);});
  removeEventListener=vi.fn((_type:string,listener:()=>void)=>{this.listeners.delete(listener);this.once.delete(listener);});
  emit(){for(const listener of [...this.listeners]){if(this.once.has(listener)){this.listeners.delete(listener);this.once.delete(listener);}listener();}}
}
function browserHarness(cssWidth=64,dpr=1){
  const queued=new Map<number,FrameRequestCallback>(),queries:FakeQuery[]=[],windowListeners=new Map<string,Set<()=>void>>();
  const observers:{callback:()=>void;observe:(target:unknown)=>void;disconnect:()=>void}[]=[];
  let nextFrame=0,width=cssWidth;
  const request=vi.fn((callback:FrameRequestCallback)=>{queued.set(++nextFrame,callback);return nextFrame;});
  const cancel=vi.fn((id:number)=>{queued.delete(id);});
  const fakeWindow={devicePixelRatio:dpr,
    matchMedia:vi.fn((media:string)=>{const query=new FakeQuery(media);queries.push(query);return query;}),
    addEventListener:vi.fn((type:string,listener:()=>void)=>{const handlers=windowListeners.get(type)??new Set();handlers.add(listener);windowListeners.set(type,handlers);}),
    removeEventListener:vi.fn((type:string,listener:()=>void)=>{windowListeners.get(type)?.delete(listener);})};
  vi.stubGlobal('window',fakeWindow);vi.stubGlobal('requestAnimationFrame',request);vi.stubGlobal('cancelAnimationFrame',cancel);vi.stubGlobal('performance',{now:()=>1250});
  vi.stubGlobal('ResizeObserver',class{private record:{callback:()=>void;observe:(target:unknown)=>void;disconnect:()=>void};constructor(callback:()=>void){this.record={callback,observe:vi.fn((_target:unknown)=>undefined),disconnect:vi.fn(()=>undefined)};observers.push(this.record);}observe(target:unknown){this.record.observe(target);}disconnect(){this.record.disconnect();}});
  const context={setTransform:vi.fn()};
  const raw={width:64,height:64,clientWidth:cssWidth,dataset:{} as Record<string,string>,getContext:vi.fn(()=>context),getBoundingClientRect:()=>({width,height:width,left:0,top:0,right:width,bottom:width})};
  const canvas=raw as unknown as HTMLCanvasElement;
  const fireFrame=(time=2000)=>{const entry=queued.entries().next().value as [number,FrameRequestCallback]|undefined;if(!entry)throw new Error('No frame queued');queued.delete(entry[0]);entry[1](time);};
  const resize=()=>{for(const listener of [...windowListeners.get('resize')??[]])listener();};
  return {canvas,raw,context,window:fakeWindow,windowListeners,queued,queries,observers,request,cancel,fireFrame,resize,setWidth(value:number){width=value;}};
}
const options=(patch:Partial<SpectralOrbOptions>={}):SpectralOrbOptions=>({mode:'idle',amplitude:0,wispiness:.75,layers:{coreGlow:true,ectoplasmRibbons:true,sonarRing:true,driftingMotes:true},...patch});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});

describe('spectral 2D canvas lifecycle',()=>{
  it('sizes backing pixels for fractional DPR and repaints correctly after CSS resize and DPR changes',()=>{
    const browser=browserHarness(96,1.25),read=vi.fn(()=>options());
    const stop=mountSpectralCanvas(browser.canvas,read,false);
    expect(browser.raw.width).toBe(120);expect(browser.raw.height).toBe(120);expect(browser.context.setTransform).toHaveBeenLastCalledWith(1.25,0,0,1.25,0,0);
    browser.setWidth(80);browser.observers[0]!.callback();
    expect(browser.raw.width).toBe(100);expect(browser.raw.height).toBe(100);
    const originalQuery=browser.queries[0]!;browser.window.devicePixelRatio=2;originalQuery.emit();
    expect(browser.raw.width).toBe(160);expect(browser.raw.height).toBe(160);expect(browser.context.setTransform).toHaveBeenLastCalledWith(2,0,0,2,0,0);
    expect(originalQuery.listeners.size).toBe(0);expect(browser.queries.at(-1)!.media).toContain('2dppx');
    expect(browser.queued.size).toBe(1);stop();
  });
  it('bounds high-DPI allocation and handles invalid DPR or initially unmeasured width',()=>{
    const browser=browserHarness(1000,20);let stop=mountSpectralCanvas(browser.canvas,()=>options(),true);
    expect(browser.raw.width).toBe(2048);expect(browser.raw.height).toBe(2048);stop();
    browser.setWidth(0);browser.raw.clientWidth=48;browser.window.devicePixelRatio=NaN;
    stop=mountSpectralCanvas(browser.canvas,()=>options(),true);
    expect(browser.raw.width).toBe(48);expect(browser.context.setTransform).toHaveBeenLastCalledWith(1,0,0,1,0,0);stop();
  });
  it('maintains one RAF loop and reads current state/amplitude on every repaint',()=>{
    const browser=browserHarness(64,2);let latest=options();const read=vi.fn(()=>latest);
    const stop=mountSpectralCanvas(browser.canvas,read,false);
    latest=options({mode:'active',amplitude:.83});browser.fireFrame(2400);
    expect(vi.mocked(drawSpectralOrb).mock.calls.at(-1)).toEqual([browser.context,64,2.4,latest]);
    for(let index=0;index<5;index++){browser.resize();browser.fireFrame(2500+index*16);expect(browser.queued.size).toBe(1);}
    expect(browser.raw.dataset.renderCount).toBe(String(read.mock.calls.length));stop();expect(browser.queued.size).toBe(0);
  });
  it('pauses at one initial snapshot with no RAF, while explicit resize repaint reads the latest state',()=>{
    const browser=browserHarness();let latest=options();const stop=mountSpectralCanvas(browser.canvas,()=>latest,true);
    expect(drawSpectralOrb).toHaveBeenCalledOnce();expect(browser.request).not.toHaveBeenCalled();expect(vi.mocked(drawSpectralOrb).mock.calls[0]![2]).toBe(0);
    latest=options({mode:'outburst',amplitude:1});browser.setWidth(72);browser.observers[0]!.callback();
    expect(vi.mocked(drawSpectralOrb).mock.calls.at(-1)).toEqual([browser.context,72,0,latest]);expect(browser.request).not.toHaveBeenCalled();stop();
  });
  it('disconnects resize/DPR listeners and rejects stale callbacks after cleanup',()=>{
    const browser=browserHarness();const stop=mountSpectralCanvas(browser.canvas,()=>options(),false);
    const lateFrame=[...browser.queued.values()][0]!,lateResize=browser.observers[0]!.callback,lateWindowResize=[...browser.windowListeners.get('resize')??[]][0]!;
    const lateDpr=[...browser.queries[0]!.listeners][0]!;
    stop();const draws=vi.mocked(drawSpectralOrb).mock.calls.length,requests=browser.request.mock.calls.length,queries=browser.queries.length;
    lateFrame(5000);lateResize();lateWindowResize();browser.resize();lateDpr();
    expect(drawSpectralOrb).toHaveBeenCalledTimes(draws);expect(browser.request).toHaveBeenCalledTimes(requests);expect(browser.queued.size).toBe(0);
    expect(browser.observers[0]!.disconnect).toHaveBeenCalledOnce();expect(browser.queries).toHaveLength(queries);expect(browser.queries.every(query=>query.listeners.size===0)).toBe(true);
    expect(browser.window.removeEventListener).toHaveBeenCalledWith('resize',expect.any(Function));expect(browser.windowListeners.get('resize')?.size).toBe(0);
  });
  it('does not queue another frame if cleanup occurs during the current state read',()=>{
    const browser=browserHarness();let stop:()=>void=()=>undefined;let disposeOnRead=false;
    stop=mountSpectralCanvas(browser.canvas,()=>{if(disposeOnRead)stop();return options();},false);
    disposeOnRead=true;browser.fireFrame();expect(browser.queued.size).toBe(0);
  });
  it('allocates no observers, listeners or RAF when a 2D context is unavailable',()=>{
    const browser=browserHarness();browser.raw.getContext.mockReturnValueOnce(null as unknown as typeof browser.context);
    const stop=mountSpectralCanvas(browser.canvas,()=>options(),false);stop();
    expect(browser.observers).toHaveLength(0);expect(browser.queries).toHaveLength(0);expect(browser.window.addEventListener).not.toHaveBeenCalled();expect(browser.request).not.toHaveBeenCalled();expect(drawSpectralOrb).not.toHaveBeenCalled();
  });
});
