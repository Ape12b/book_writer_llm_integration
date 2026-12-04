import { useSyncExternalStore } from 'react';
import type { ChatMode, ChatPlace } from '@nocturne/domain';
import type { HostSelection, SidebarProps } from './AssistantSidebar';
import { getRefuge } from '../pp/refuge';

export type SpiritPhase = 'idle' | 'working' | 'ready' | 'attention';
export interface BansheeRequest {
  place?: ChatPlace; placeTitle?: string; host?: 'reader' | 'writer' | 'journal' | 'insights';
  referenceNoteId?: string; draftText?: string; mode?: 'discuss' | 'find' | 'guide';
  /** A user explicitly invoked a selection action. The text is snapshotted before menu focus changes it. */
  action?: ChatMode; selection?: HostSelection;
}
export type BansheeContext = Omit<SidebarProps, 'onClose' | 'draftRequest' | 'surface'> & { openLocal?(): void };
interface SpiritState { open: boolean; request: BansheeRequest; nonce: number; inlineCount: number; phase: SpiritPhase }
let state: SpiritState = { open:false, request:{}, nonce:0, inlineCount:0, phase:'idle' };
const listeners = new Set<() => void>();
const contexts = new Map<symbol, () => BansheeContext>();
const launchers = new Map<symbol, () => void>();
const inline = new Set<symbol>();
const notify = (patch: Partial<SpiritState>) => { state = {...state,...patch}; for (const listener of listeners) listener(); };
export const subscribeBanshee = (listener: () => void) => { listeners.add(listener); return () => {listeners.delete(listener);}; };
export const getBansheeState = () => state;
export const useBansheeState = () => useSyncExternalStore(subscribeBanshee, getBansheeState, getBansheeState);
export function registerBansheeContext(read: () => BansheeContext) {
  const token=Symbol(); contexts.set(token,read); return () => {contexts.delete(token);};
}
export const currentBansheeContext = (): BansheeContext | null => [...contexts.values()].at(-1)?.() ?? null;
export function registerBansheeLauncher(open:()=>void) {const token=Symbol();launchers.set(token,open);return()=>{launchers.delete(token);};}
export function openBanshee(request:BansheeRequest = {}) {
  const context=currentBansheeContext();
  if(request.action&&context?.openLocal&&request.place&&JSON.stringify(context.place)===JSON.stringify(request.place)){
    notify({open:false,request,nonce:state.nonce+1});context.openLocal();return;
  }
  if(!request.place&&!request.referenceNoteId&&!request.draftText&&!request.mode&&!request.action&&!request.selection&&launchers.size){[...launchers.values()].at(-1)?.();return;}
  if (!request.place && !request.referenceNoteId && !request.draftText && !request.mode && !request.action && !request.selection && context?.openLocal) {
    context.openLocal(); return;
  }
  notify({open:true,request,nonce:state.nonce+1});
}
export const closeBanshee = () => notify({open:false,request:{}});
export function registerInlineBanshee() {
  const token=Symbol(); inline.add(token); notify({inlineCount:inline.size,open:false});
  return () => {inline.delete(token);notify({inlineCount:inline.size});};
}
export const setBansheePhase = (phase: SpiritPhase) => { if (state.phase!==phase) notify({phase}); };

const CHIME_KEY='pp.banshee.chime.v1';
let sessionChime:boolean|undefined;
export function chimeEnabled() { if(sessionChime!==undefined)return sessionChime;try{return localStorage.getItem(CHIME_KEY)!=='false';}catch{return true;} }
export function setChimeEnabled(enabled:boolean) { sessionChime=enabled;try{localStorage.setItem(CHIME_KEY,String(enabled));}catch{/* Session still works. */} }
let sound: AudioContext | null=null;
let lastChime=0;
/** A quiet synthesized chime; no audio asset, speech or remote service. Resume only on a user gesture. */
export async function playBansheeChime(userGesture=false) {
  if (!chimeEnabled() || document.hidden || getRefuge().open || getRefuge().whale || Date.now()-lastChime<800) return;
  try {
    if (!sound) { if (!userGesture) return; sound=new AudioContext(); }
    if (sound.state==='suspended') {if(!userGesture)return;await sound.resume();}
    if (sound.state!=='running' || !chimeEnabled() || document.hidden || getRefuge().open || getRefuge().whale || Date.now()-lastChime<800) return;
    lastChime=Date.now(); const start=sound.currentTime;
    for(const [frequency,delay] of [[880,0],[1320,.075]] as const) {
      const oscillator=sound.createOscillator(), gain=sound.createGain(); oscillator.type='sine';oscillator.frequency.value=frequency;
      gain.gain.setValueAtTime(0,start+delay);gain.gain.linearRampToValueAtTime(.024,start+delay+.012);gain.gain.exponentialRampToValueAtTime(.0001,start+delay+.42);
      oscillator.connect(gain);gain.connect(sound.destination);oscillator.start(start+delay);oscillator.stop(start+delay+.45);
      oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    }
  } catch {/* Sound never blocks a question or an edit. */}
}
