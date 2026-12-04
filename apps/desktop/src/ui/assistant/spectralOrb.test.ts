import { describe,expect,it } from 'vitest';
import { drawSpectralOrb, normalizedAmplitude, SPECTRAL_LAYERS, spectralModeForPhase, type SpectralOrbOptions } from './spectralOrb';

interface Gradient {kind:'linear'|'radial';args:number[];stops:{at:number;color:string}[];addColorStop(at:number,color:string):void}
type Segment={kind:'move'|'line';x:number;y:number}|{kind:'arc';x:number;y:number;radius:number};
interface PaintedPath {operation:'fill'|'stroke';segments:Segment[];closed:boolean;style:string|Gradient;width:number;composite:string}
function recordingContext(){
  const paths:PaintedPath[]=[],gradients:Gradient[]=[],clears:number[][]=[];
  let segments:Segment[]=[],closed=false;
  const stack:{fillStyle:string|Gradient;strokeStyle:string|Gradient;lineWidth:number;globalCompositeOperation:string;lineCap:string}[]=[];
  const gradient=(kind:Gradient['kind'],args:number[]):Gradient=>{
    const value:Gradient={kind,args,stops:[],addColorStop(at,color){expect(Number.isFinite(at)&&at>=0&&at<=1).toBe(true);this.stops.push({at,color});}};
    gradients.push(value);return value;
  };
  const ctx={
    fillStyle:'' as string|Gradient,strokeStyle:'' as string|Gradient,lineWidth:1,lineCap:'butt',globalCompositeOperation:'source-over',
    clearRect(...args:number[]){clears.push(args);},
    save(){stack.push({fillStyle:this.fillStyle,strokeStyle:this.strokeStyle,lineWidth:this.lineWidth,lineCap:this.lineCap,globalCompositeOperation:this.globalCompositeOperation});},
    restore(){const saved=stack.pop();if(!saved)throw new Error('Unbalanced canvas restore');Object.assign(this,saved);},
    createRadialGradient(...args:number[]){return gradient('radial',args);},createLinearGradient(...args:number[]){return gradient('linear',args);},
    beginPath(){segments=[];closed=false;},closePath(){closed=true;},
    moveTo(x:number,y:number){segments.push({kind:'move',x,y});},lineTo(x:number,y:number){segments.push({kind:'line',x,y});},
    arc(x:number,y:number,radius:number){expect(Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(radius)&&radius>=0).toBe(true);segments.push({kind:'arc',x,y,radius});},
    fill(){paths.push({operation:'fill',segments:[...segments],closed,style:this.fillStyle,width:this.lineWidth,composite:this.globalCompositeOperation});},
    stroke(){paths.push({operation:'stroke',segments:[...segments],closed,style:this.strokeStyle,width:this.lineWidth,composite:this.globalCompositeOperation});}
  };
  return {ctx:ctx as unknown as CanvasRenderingContext2D,raw:ctx,paths,gradients,clears,stack};
}
const state=(patch:Partial<SpectralOrbOptions>={}):SpectralOrbOptions=>({mode:'idle',amplitude:0,wispiness:.75,layers:{...SPECTRAL_LAYERS},...patch});
const ribbons=(paths:PaintedPath[])=>paths.filter(path=>path.operation==='fill'&&path.closed&&path.segments.some(segment=>segment.kind==='line'));
const smoke=(paths:PaintedPath[])=>paths.filter(path=>path.operation==='stroke'&&path.segments.some(segment=>segment.kind==='line'));

describe('spectral orb state and amplitude boundaries',()=>{
  it.each([[-.5,0],[0,0],[.37,.37],[1,1],[8,1],[NaN,0],[Infinity,0],[-Infinity,0]])('normalizes amplitude %s without propagating invalid geometry',(input,expected)=>{
    expect(normalizedAmplitude(input)).toBe(expected);
  });
  it('keeps urgent/active phases ahead of incidental hover and maps quiet interaction states',()=>{
    expect(spectralModeForPhase('attention',true)).toBe('outburst');
    expect(spectralModeForPhase('outburst')).toBe('outburst');
    for(const phase of ['working','speaking','active'])expect(spectralModeForPhase(phase,true)).toBe('active');
    for(const phase of ['ready','listening','focused','hover'])expect(spectralModeForPhase(phase)).toBe('hover');
    expect(spectralModeForPhase('idle',true)).toBe('hover');
    expect(spectralModeForPhase('idle')).toBe('idle');
    expect(spectralModeForPhase('unrecognized')).toBe('idle');
  });
});

describe('complete spectral drawing',()=>{
  it('retains three distinct luminous ribbons with wider diffused under-trails, including secondary gossamer',()=>{
    const drawn=recordingContext();
    drawSpectralOrb(drawn.ctx,64,.65,state({layers:{coreGlow:false,ectoplasmRibbons:true,sonarRing:false,driftingMotes:false}}));
    const corePaths=ribbons(drawn.paths),smokePaths=smoke(drawn.paths);
    expect(corePaths).toHaveLength(3);expect(smokePaths).toHaveLength(3);
    const centerY=(path:PaintedPath)=>path.segments.reduce((sum,point)=>sum+point.y,0)/path.segments.length;
    const centers=corePaths.map(centerY).sort((a,b)=>a-b);
    expect(centers[1]!-centers[0]!).toBeGreaterThan(2);expect(centers[2]!-centers[1]!).toBeGreaterThan(2);
    for(let index=0;index<3;index++){
      expect(smokePaths[index]!.width).toBeGreaterThan(5);
      expect(smokePaths[index]!.style).toMatchObject({kind:'linear'});
      expect(corePaths[index]!.style).toMatchObject({kind:'linear'});
      expect(corePaths[index]!.segments.every(point=>Number.isFinite(point.x)&&Number.isFinite(point.y))).toBe(true);
    }
    const alpha=(path:PaintedPath)=>Number(/,\s*([\d.]+)\)$/.exec((path.style as Gradient).stops.find(stop=>stop.at===.5)!.color)?.[1]);
    expect(alpha(corePaths[1]!)).toBeLessThan(alpha(corePaths[0]!));
    expect(drawn.raw.globalCompositeOperation).toBe('source-over');expect(drawn.stack).toHaveLength(0);
  });
  it('draws core glow, sonar and drifting motes alongside the full ribbons instead of replacing them',()=>{
    const drawn=recordingContext();drawSpectralOrb(drawn.ctx,64,1.2,state());
    expect(drawn.clears).toEqual([[0,0,64,64]]);
    expect(drawn.gradients.filter(item=>item.kind==='radial')).toHaveLength(2);
    expect(ribbons(drawn.paths)).toHaveLength(3);expect(smoke(drawn.paths)).toHaveLength(3);
    expect(drawn.paths.some(path=>path.operation==='stroke'&&path.segments.some(point=>point.kind==='arc'&&point.radius>5))).toBe(true);
    expect(drawn.paths.filter(path=>path.operation==='fill'&&path.segments.some(point=>point.kind==='arc'&&point.radius<4)).length).toBeGreaterThanOrEqual(6);
    expect(drawn.paths.every(path=>path.composite==='lighter')).toBe(true);
  });
  it('disabling layers clears old pixels and leaves no residual painted paths',()=>{
    const drawn=recordingContext();drawSpectralOrb(drawn.ctx,96,2,state({layers:{coreGlow:false,ectoplasmRibbons:false,sonarRing:false,driftingMotes:false}}));
    expect(drawn.clears).toEqual([[0,0,96,96]]);expect(drawn.paths).toHaveLength(0);expect(drawn.gradients).toHaveLength(0);expect(drawn.stack).toHaveLength(0);
  });
  it('keeps all luminous ribbons and a secondary gossamer trail while low wispiness reduces primary smoke',()=>{
    const drawn=recordingContext(),full=recordingContext();
    drawSpectralOrb(drawn.ctx,64,0,state({wispiness:0,layers:{coreGlow:false,ectoplasmRibbons:true,sonarRing:false,driftingMotes:false}}));
    drawSpectralOrb(full.ctx,64,0,state({layers:{coreGlow:false,ectoplasmRibbons:true,sonarRing:false,driftingMotes:false}}));
    expect(ribbons(drawn.paths)).toHaveLength(3);expect(smoke(drawn.paths).length).toBeGreaterThan(0);expect(smoke(drawn.paths).length).toBeLessThan(smoke(full.paths).length);
  });
  it('is deterministic for a paused snapshot and responds to a later energy/amplitude state',()=>{
    const first=recordingContext(),same=recordingContext(),energized=recordingContext();
    drawSpectralOrb(first.ctx,64,0,state());drawSpectralOrb(same.ctx,64,0,state());drawSpectralOrb(energized.ctx,64,0,state({mode:'active',amplitude:normalizedAmplitude(.9)}));
    expect(JSON.parse(JSON.stringify(same.paths))).toEqual(JSON.parse(JSON.stringify(first.paths)));
    const outer=(drawn:ReturnType<typeof recordingContext>)=>drawn.gradients.find(item=>item.kind==='radial')!.args[5]!;
    expect(outer(energized)).toBeGreaterThan(outer(first));
    expect(ribbons(energized.paths).map(path=>path.segments)).not.toEqual(ribbons(first.paths).map(path=>path.segments));
  });
});
