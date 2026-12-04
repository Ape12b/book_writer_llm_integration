import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BansheeContext } from './bansheeStore';

type Store = typeof import('./bansheeStore');
let store:Store;
const registrations:(()=>void)[]=[];
const keep=(release:()=>void)=>{registrations.push(release);return release;};
const book=(id:string,text:string):BansheeContext=>({
  place:{kind:'book',itemId:id},placeTitle:`Book ${id}`,host:'reader',go:vi.fn(),
  selection:{kind:'book',text},onClearSelection:vi.fn(),returnPath:`/library/read/${id}`
});
const story=(id:string):BansheeContext=>({
  place:{kind:'project',projectId:id},placeTitle:`Story ${id}`,host:'writer',go:vi.fn(),
  selection:null,onClearSelection:vi.fn(),returnPath:`/writing/${id}/manuscript`
});

beforeEach(async()=>{vi.resetModules();store=await import('./bansheeStore');});
afterEach(()=>{
  for(const release of registrations.splice(0).reverse())release();
  store.closeBanshee();store.setBansheePhase('idle');
  vi.restoreAllMocks();vi.unstubAllGlobals();
});

describe('Banshee context and launcher lifetime',()=>{
  it('routes an explicit selection action to its matching inline host without opening the library launcher',()=>{
    const local=vi.fn(),libraryLauncher=vi.fn();
    keep(store.registerBansheeContext(()=>({...book('one','A later DOM selection.'),openLocal:local})));
    keep(store.registerBansheeLauncher(libraryLauncher));
    const selection={kind:'book' as const,text:'The passage snapshotted by the menu.'};
    store.openBanshee({place:{kind:'book',itemId:'one'},mode:'discuss',action:'explain',selection});
    expect(local).toHaveBeenCalledOnce();expect(libraryLauncher).not.toHaveBeenCalled();
    expect(store.getBansheeState()).toMatchObject({open:false,nonce:1,request:{action:'explain',selection}});
    const releaseInline=keep(store.registerInlineBanshee());
    expect(store.getBansheeState().request.selection?.text).toBe(selection.text);
    expect(store.getBansheeState().nonce).toBe(1);releaseInline();
  });
  it('opens a workspace conversation without a project and does not inherit a reader selection',()=>{
    const local=vi.fn();keep(store.registerBansheeContext(()=>({...book('one','Not part of general chat.'),openLocal:local})));
    store.openBanshee({place:{kind:'workspace'},mode:'discuss'});
    expect(local).not.toHaveBeenCalled();
    expect(store.getBansheeState()).toMatchObject({open:true,request:{place:{kind:'workspace'}}});
    expect(store.getBansheeState().request.selection).toBeUndefined();
  });
  it('reads the latest registered host live and removes stale host selection after cleanup',()=>{
    const first=book('one','Private passage from the first book.');
    const releaseFirst=keep(store.registerBansheeContext(()=>first));
    let latest=book('two','A passage in the second book.');
    const releaseLatest=keep(store.registerBansheeContext(()=>latest));
    expect(store.currentBansheeContext()).toBe(latest);
    latest={...latest,selection:{kind:'book',text:'A newly selected passage.'}};
    expect(store.currentBansheeContext()?.selection?.text).toBe('A newly selected passage.');
    releaseLatest();
    expect(store.currentBansheeContext()).toBe(first);
    releaseFirst();
    expect(store.currentBansheeContext()).toBeNull();
  });

  it('does not let an older host cleanup remove the new project context',()=>{
    const releaseBook=keep(store.registerBansheeContext(()=>book('one','Old book selection.')));
    const project=story('new-project');
    const releaseProject=keep(store.registerBansheeContext(()=>project));
    releaseBook();releaseBook();
    expect(store.currentBansheeContext()).toBe(project);
    expect(store.currentBansheeContext()?.selection).toBeNull();
    releaseProject();
    expect(store.currentBansheeContext()).toBeNull();
  });

  it('opens only the latest local launcher and restores the host fallback when launchers leave',()=>{
    const local=vi.fn(),first=vi.fn(),latest=vi.fn();
    keep(store.registerBansheeContext(()=>({...story('one'),openLocal:local})));
    const removeFirst=keep(store.registerBansheeLauncher(first));
    const removeLatest=keep(store.registerBansheeLauncher(latest));
    store.openBanshee();
    expect(latest).toHaveBeenCalledOnce();expect(first).not.toHaveBeenCalled();expect(local).not.toHaveBeenCalled();
    expect(store.getBansheeState().open).toBe(false);
    removeLatest();store.openBanshee();expect(first).toHaveBeenCalledOnce();
    removeFirst();store.openBanshee();expect(local).toHaveBeenCalledOnce();
    expect(store.getBansheeState().open).toBe(false);
  });

  it('an explicit reference request bypasses local launchers without inheriting a book selection',()=>{
    const local=vi.fn(),launcher=vi.fn();
    keep(store.registerBansheeContext(()=>({...book('old-book','An unrelated selected passage.'),openLocal:local})));
    keep(store.registerBansheeLauncher(launcher));
    const request={place:{kind:'project' as const,projectId:'destination-story'},placeTitle:'Destination story',host:'journal' as const,referenceNoteId:'reference-one',draftText:'Explore this reference.'};
    store.openBanshee(request);
    expect(local).not.toHaveBeenCalled();expect(launcher).not.toHaveBeenCalled();
    expect(store.getBansheeState()).toMatchObject({open:true,request,nonce:1});
    expect(store.getBansheeState().request).not.toHaveProperty('selection');
    store.closeBanshee();
    expect(store.getBansheeState()).toMatchObject({open:false,request:{}});
    store.openBanshee({mode:'guide'});
    expect(store.getBansheeState()).toMatchObject({open:true,request:{mode:'guide'},nonce:2});
    expect(store.getBansheeState().request.referenceNoteId).toBeUndefined();
  });

  it('repeated explicit requests get a new nonce so the existing surface can receive them',()=>{
    store.openBanshee({draftText:'First question.'});
    const before=store.getBansheeState();
    store.openBanshee({draftText:'Second question.'});
    expect(store.getBansheeState().nonce).toBe(before.nonce+1);
    expect(store.getBansheeState().request.draftText).toBe('Second question.');
  });

  it('counts independently mounted inline surfaces and tolerates repeated cleanup',()=>{
    store.openBanshee({mode:'find'});
    const first=keep(store.registerInlineBanshee()),second=keep(store.registerInlineBanshee());
    expect(store.getBansheeState()).toMatchObject({open:false,inlineCount:2});
    first();first();expect(store.getBansheeState().inlineCount).toBe(1);
    second();expect(store.getBansheeState().inlineCount).toBe(0);
  });

  it('keeps stable snapshots without changes and stops notifying released subscribers',()=>{
    const listener=vi.fn(),release=keep(store.subscribeBanshee(listener)),initial=store.getBansheeState();
    store.setBansheePhase('idle');
    expect(store.getBansheeState()).toBe(initial);expect(listener).not.toHaveBeenCalled();
    store.setBansheePhase('working');expect(listener).toHaveBeenCalledOnce();
    release();store.setBansheePhase('ready');
    expect(listener).toHaveBeenCalledOnce();expect(store.getBansheeState().phase).toBe('ready');
  });
});

function audioFixture(state:'running'|'suspended'='running') {
  const values=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)});
  const page={hidden:false};vi.stubGlobal('document',page);
  const oscillators:{disconnect:ReturnType<typeof vi.fn>;onended:(()=>void)|null}[]=[];
  const gains:{disconnect:ReturnType<typeof vi.fn>}[]=[];
  const context={state,currentTime:1,destination:{},resume:vi.fn(async()=>{context.state='running';}),
    createOscillator:vi.fn(()=>{const oscillator={type:'',frequency:{value:0},connect:vi.fn(),disconnect:vi.fn(),start:vi.fn(),stop:vi.fn(),onended:null as (()=>void)|null};oscillators.push(oscillator);return oscillator;}),
    createGain:vi.fn(()=>{const gain={gain:{setValueAtTime:vi.fn(),linearRampToValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};gains.push(gain);return gain;})};
  const constructor=vi.fn(function(){return context;});vi.stubGlobal('AudioContext',constructor);
  const clock=vi.spyOn(Date,'now').mockReturnValue(10_000);
  return {page,context,constructor,oscillators,gains,clock};
}

describe('Banshee chime gates and node cleanup',()=>{
  it('allocates audio only following a gesture, reuses one context and disconnects finished nodes',async()=>{
    const audio=audioFixture();
    await store.playBansheeChime();expect(audio.constructor).not.toHaveBeenCalled();
    await store.playBansheeChime(true);expect(audio.constructor).toHaveBeenCalledOnce();expect(audio.oscillators).toHaveLength(2);
    for(const oscillator of audio.oscillators)oscillator.onended?.();
    expect(audio.oscillators.every(oscillator=>oscillator.disconnect.mock.calls.length===1)).toBe(true);
    expect(audio.gains.every(gain=>gain.disconnect.mock.calls.length===1)).toBe(true);
    audio.clock.mockReturnValue(10_500);await store.playBansheeChime();expect(audio.oscillators).toHaveLength(2);
    audio.clock.mockReturnValue(11_000);await store.playBansheeChime();expect(audio.constructor).toHaveBeenCalledOnce();expect(audio.oscillators).toHaveLength(4);
  });

  it('does not initialize a device while muted, hidden or in a refuge experience',async()=>{
    const audio=audioFixture(),refuge=await import('../pp/refuge');
    store.setChimeEnabled(false);await store.playBansheeChime(true);
    store.setChimeEnabled(true);audio.page.hidden=true;await store.playBansheeChime(true);
    audio.page.hidden=false;refuge.setRefuge({open:true});await store.playBansheeChime(true);
    refuge.setRefuge({open:false,whale:true});await store.playBansheeChime(true);
    expect(audio.constructor).not.toHaveBeenCalled();
    refuge.setRefuge({whale:false});
  });

  it('honors this session’s mute setting when preference storage is unavailable',async()=>{
    const audio=audioFixture();
    vi.stubGlobal('localStorage',{getItem:()=>{throw new Error('Storage unavailable');},setItem:()=>{throw new Error('Storage unavailable');}});
    store.setChimeEnabled(false);
    expect(store.chimeEnabled()).toBe(false);
    await store.playBansheeChime(true);expect(audio.constructor).not.toHaveBeenCalled();
    store.setChimeEnabled(true);expect(store.chimeEnabled()).toBe(true);
  });

  it('does not let an older stored preference override a mute that could not be persisted',async()=>{
    const audio=audioFixture();
    vi.stubGlobal('localStorage',{getItem:()=> 'true',setItem:()=>{throw new Error('Storage quota exceeded');}});
    expect(store.chimeEnabled()).toBe(true);
    store.setChimeEnabled(false);
    expect(store.chimeEnabled()).toBe(false);
    await store.playBansheeChime(true);expect(audio.constructor).not.toHaveBeenCalled();
  });

  it('rechecks mute after an asynchronous device resume before creating any sound nodes',async()=>{
    const audio=audioFixture('suspended');let finishResume!:()=>void;
    audio.context.resume.mockImplementation(()=>new Promise<void>(resolve=>{finishResume=()=>{audio.context.state='running';resolve();};}));
    const pending=store.playBansheeChime(true);
    store.setChimeEnabled(false);finishResume();await pending;
    expect(audio.oscillators).toHaveLength(0);
  });
});
