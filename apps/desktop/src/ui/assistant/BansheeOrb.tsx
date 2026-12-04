import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/AppState';
import { useReducedMotion } from '../pp/useReducedMotion';
import { useRefuge } from '../pp/refuge';
import type { SpiritPhase } from './bansheeStore';
import { chimeEnabled, playBansheeChime, setChimeEnabled } from './bansheeStore';
import { normalizedAmplitude, SPECTRAL_LAYERS, spectralModeForPhase, type SpectralOrbOptions } from './spectralOrb';
import { mountSpectralCanvas } from './spectralCanvas';
import './banshee.css';

/** Full Canvas 2D renderer from the supplied spectral test bench. No speech analyser is allocated. */
export function BansheeOrb({ phase='idle', small=false, audioAmplitude=0 }: { phase?:SpiritPhase; small?:boolean; audioAmplitude?:number }) {
  const app=useApp(), refuge=useRefuge();
  const reduced=useReducedMotion(app.settings['ui.reducedMotion']);
  const [hidden,setHidden]=useState(document.hidden);
  useEffect(()=>{const update=()=>setHidden(document.hidden);document.addEventListener('visibilitychange',update);return()=>document.removeEventListener('visibilitychange',update);},[]);
  const canvas=useRef<HTMLCanvasElement>(null),wrap=useRef<HTMLSpanElement>(null);
  const [hovered,setHovered]=useState(false);
  useEffect(()=>{
    const owner=wrap.current?.closest('button,a,[role="button"]');if(!owner)return;
    const update=()=>setHovered(owner.matches(':hover')||owner.contains(document.activeElement));
    for(const name of ['pointerenter','pointerleave','focusin','focusout'])owner.addEventListener(name,update);
    update();return()=>{for(const name of ['pointerenter','pointerleave','focusin','focusout'])owner.removeEventListener(name,update);};
  },[]);
  const paused=reduced||app.settings['ui.animationPaused']||hidden||refuge.open||refuge.whale;
  const mode=spectralModeForPhase(phase,hovered);
  const options=useRef<SpectralOrbOptions>({mode,amplitude:0,wispiness:.75,layers:SPECTRAL_LAYERS});
  options.current={mode,amplitude:normalizedAmplitude(audioAmplitude),wispiness:.75,layers:SPECTRAL_LAYERS};
  useEffect(()=>canvas.current?mountSpectralCanvas(canvas.current,()=>options.current,paused):undefined,[paused,small,paused?mode:null]);
  return <span ref={wrap} className={`banshee-orb${small?' banshee-orb-small':''}`} data-phase={phase} data-spectral-state={mode} data-paused={paused} aria-hidden="true">
    <span className="banshee-orb-fallback"/>
    <canvas ref={canvas} className="banshee-canvas" width={64} height={64}/>
  </span>;
}

export function BansheeSoundControl() {
  const [enabled,setEnabled]=useState(chimeEnabled);
  return <label className="banshee-sound-control"><input type="checkbox" checked={enabled} onChange={event=>{const value=event.target.checked;setEnabled(value);setChimeEnabled(value);if(value)void playBansheeChime(true);}}/> Chime</label>;
}
