import { describe, expect, it, vi } from 'vitest';
// Static viewer code is browser-native JavaScript; the boot guard leaves these boundary helpers DOM-free.
// @ts-expect-error The bundled browser module intentionally has no TypeScript declaration.
import { CREW_ZOOM_LIMITS, CREW_MATERIALIZE_MS, interpolateCrewPose, crewZoomForWheel, createCrewRevealGate, createCrewRequestGate, parseCrewConfig, settleCrewRequest } from '../public/crew/scene.js';

const parentWindow = {};
const config = { type:'plunder:crew-config', character:'captain', reduced:false, paused:false };

describe('crew viewer message boundary', () => {
  it('accepts only its embedding parent and preserves the requested pause and reduced-motion states', () => {
    expect(parseCrewConfig({ source:parentWindow, data:{ ...config, reduced:true, paused:true } }, parentWindow)).toEqual({ character:'captain', reduced:true, paused:true });
    expect(parseCrewConfig({ source:{}, data:config }, parentWindow)).toBeNull();
    expect(parseCrewConfig({ source:null, data:config }, parentWindow)).toBeNull();
  });
  it('rejects malformed characters, remote assets, extra fields and inherited configuration', () => {
    const inherited = Object.create(config);
    for (const data of [null, [], inherited, { ...config, character:['captain'] }, { ...config, character:{ toString:() => 'captain' } }, { ...config, character:'constructor' }, { ...config, character:'../captain' }, { ...config, type:'plunder:ship-enter' }, { ...config, model:'https://outside.example/model.glb' }, { ...config, paused:0 }, { ...config, reduced:'false' }, { type:config.type, character:'captain' }]) expect(parseCrewConfig({ source:parentWindow, data }, parentWindow)).toBeNull();
  });
});

describe('crew selection resource lifetime', () => {
  it('keeps the latest selection when an earlier model finishes loading later', async () => {
    const gate = createCrewRequestGate();
    const accept = vi.fn(), discard = vi.fn();
    let finishFirst!: () => void;
    const firstModel = { name:'first', dispose:vi.fn() }, secondModel = { name:'second', dispose:vi.fn() };
    discard.mockImplementation((model: typeof firstModel) => model.dispose());
    const firstToken = gate.next();
    const pending = new Promise<void>(resolve => { finishFirst = resolve; }).then(() => settleCrewRequest(gate, firstToken, firstModel, accept, discard));
    const secondToken = gate.next();
    expect(settleCrewRequest(gate, secondToken, secondModel, accept, discard)).toBe(true);
    finishFirst();
    expect(await pending).toBe(false);
    expect(accept).toHaveBeenCalledExactlyOnceWith(secondModel);
    expect(firstModel.dispose).toHaveBeenCalledOnce();
    expect(secondModel.dispose).not.toHaveBeenCalled();
  });
  it('disposes a model completing after the gallery closes and cannot revive a closed viewer', () => {
    const gate = createCrewRequestGate(), token = gate.next();
    const resource = { dispose:vi.fn() }, accept = vi.fn();
    const discard = (model: typeof resource) => model.dispose();
    gate.close();
    expect(settleCrewRequest(gate, token, resource, accept, discard)).toBe(false);
    expect(resource.dispose).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
    expect(gate.isCurrent(gate.next())).toBe(false);
  });
});

describe('crew wheel zoom', () => {
  it('matches the button zoom step and reverses without a jump', () => {
    const closer=crewZoomForWheel(CREW_ZOOM_LIMITS.initial,-100);
    expect(closer).toBeCloseTo(CREW_ZOOM_LIMITS.initial*CREW_ZOOM_LIMITS.step);
    expect(crewZoomForWheel(closer,100)).toBeCloseTo(CREW_ZOOM_LIMITS.initial);
  });
  it('normalizes line and page wheel units and bounds trackpad bursts', () => {
    expect(crewZoomForWheel(1,3,1)).toBeCloseTo(crewZoomForWheel(1,48,0));
    expect(crewZoomForWheel(1,1,2,600)).toBeCloseTo(crewZoomForWheel(1,240,0));
    expect(crewZoomForWheel(1,-100000)).toBeCloseTo(crewZoomForWheel(1,-240));
  });
  it('never exceeds the existing inspection bounds and ignores invalid deltas', () => {
    expect(crewZoomForWheel(CREW_ZOOM_LIMITS.max,-100)).toBe(CREW_ZOOM_LIMITS.max);
    expect(crewZoomForWheel(CREW_ZOOM_LIMITS.min,100)).toBe(CREW_ZOOM_LIMITS.min);
    for(const delta of [NaN,Infinity,-Infinity,0])expect(crewZoomForWheel(1,delta)).toBe(1);
    expect(crewZoomForWheel(NaN,0)).toBe(CREW_ZOOM_LIMITS.initial);
  });
});

describe('crew camera handoff', () => {
  it('eases back to the inspection pose over the same 400ms as materialization', () => {
    const from={yaw:1,pitch:.4,zoom:2.4},to={yaw:-.45,pitch:0,zoom:1.15};
    expect(CREW_MATERIALIZE_MS).toBe(400);
    expect(interpolateCrewPose(from,to,0)).toEqual(from);
    for(const progress of [1,2]){
      const end=interpolateCrewPose(from,to,progress);
      expect(end.yaw).toBeCloseTo(to.yaw);expect(end.pitch).toBe(to.pitch);expect(end.zoom).toBe(to.zoom);
    }
    const half=interpolateCrewPose(from,to,.5);
    expect(half.zoom).toBeGreaterThan(to.zoom);expect(half.zoom).toBeLessThan((from.zoom+to.zoom)/2);
    expect(half.pitch).toBeGreaterThan(0);expect(half.pitch).toBeLessThan(from.pitch);
  });
  it('takes the shortest rotation across the yaw wrap instead of spinning around the statue', () => {
    const from={yaw:Math.PI-.05,pitch:0,zoom:1},to={yaw:-Math.PI+.05,pitch:0,zoom:1};
    const halfway=interpolateCrewPose(from,to,.5),end=interpolateCrewPose(from,to,1);
    expect(halfway.yaw-from.yaw).toBeGreaterThan(0);expect(halfway.yaw-from.yaw).toBeLessThan(.1);
    expect(Math.sin(end.yaw)).toBeCloseTo(Math.sin(to.yaw));expect(Math.cos(end.yaw)).toBeCloseTo(Math.cos(to.yaw));
  });
});

function revealHarness() {
  let sequence=0,visible=true;
  const frames=new Map<number,()=>void>(),reveal=vi.fn();
  const gate=createCrewRevealGate({
    schedule:(callback:()=>void)=>{const id=++sequence;frames.set(id,callback);return id;},
    cancel:(id:number)=>{frames.delete(id);},canReveal:()=>visible,reveal
  });
  const take=()=>{const next=frames.entries().next().value;if(!next)throw new Error('No scheduled frame');frames.delete(next[0]);return next[1];};
  return {gate,reveal,frames,take,paint:()=>take()(),visibility:(value:boolean)=>{visible=value;}};
}

describe('crew first-frame presentation', () => {
  it('keeps the poster through the rendered frame and the next paint, then reveals only once', () => {
    const h=revealHarness();
    h.gate.afterDraw();h.gate.afterDraw();expect(h.frames.size).toBe(1);
    h.paint();expect(h.reveal).not.toHaveBeenCalled();expect(h.frames.size).toBe(1);
    h.paint();expect(h.reveal).toHaveBeenCalledOnce();
    h.gate.afterDraw();expect(h.frames.size).toBe(0);
  });
  it('cannot reveal the old character when selection changes between paint callbacks', () => {
    const h=revealHarness();h.gate.afterDraw();h.paint();const stale=h.take();
    h.gate.reset();h.gate.afterDraw();stale();expect(h.reveal).not.toHaveBeenCalled();
    h.paint();h.paint();expect(h.reveal).toHaveBeenCalledOnce();
  });
  it('waits for a visible unpaused frame and can resume after a hidden paint boundary', () => {
    const h=revealHarness();h.visibility(false);h.gate.afterDraw();expect(h.frames.size).toBe(0);
    h.visibility(true);h.gate.afterDraw();h.paint();h.visibility(false);h.paint();
    expect(h.reveal).not.toHaveBeenCalled();
    h.visibility(true);h.gate.afterDraw();h.paint();h.paint();expect(h.reveal).toHaveBeenCalledOnce();
  });
  it('cancels pending reveal work on suspension or close without reviving a closed viewer', () => {
    const h=revealHarness();h.gate.afterDraw();h.gate.cancelPending();expect(h.frames.size).toBe(0);
    h.gate.afterDraw();const stale=h.take();h.gate.close();stale();
    h.gate.reset();h.gate.afterDraw();expect(h.frames.size).toBe(0);expect(h.reveal).not.toHaveBeenCalled();
  });
});
