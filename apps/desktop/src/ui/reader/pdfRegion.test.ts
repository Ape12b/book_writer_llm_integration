import { describe, expect, it } from 'vitest';
import { cropGeometry, normalizeRegion, pngDataBytes, regionFromPercent, REGION_LIMITS } from './pdfRegion';

function png(width:number,height:number):string {
  const bytes=new Uint8Array(33);bytes.set([137,80,78,71,13,10,26,10]);bytes.set([73,72,68,82],12);
  const view=new DataView(bytes.buffer);view.setUint32(16,width);view.setUint32(20,height);
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}
describe('PDF region geometry',()=>{
  it('records reverse drags and clamps an outside pointer to the displayed page',()=>{
    const rect=normalizeRegion({x:90,y:80},{x:-20,y:20},{width:100,height:100})!;
    expect(rect).toMatchObject({x:0,y:.2,width:.9});expect(rect.height).toBeCloseTo(.6);
    expect(normalizeRegion({x:4,y:4},{x:4,y:9},{width:100,height:100})).toBeNull();
    expect(normalizeRegion({x:0,y:0},{x:10,y:10},{width:0,height:100})).toBeNull();
    expect(normalizeRegion({x:NaN,y:0},{x:10,y:10},{width:100,height:100})).toBeNull();
  });
  it('keeps the same source rectangle across display scale and density changes',()=>{
    const one=normalizeRegion({x:100,y:160},{x:400,y:480},{width:600,height:800})!;
    const zoomed=normalizeRegion({x:250,y:400},{x:1000,y:1200},{width:1500,height:2000})!;
    expect(zoomed).toEqual(one);
    expect(cropGeometry(one,{width:1200,height:1600})).toEqual({x:200,y:320,width:600,height:640,outputWidth:600,outputHeight:640});
  });
  it('bounds independent OCR canvas allocations while retaining the full region aspect',()=>{
    const crop=cropGeometry({x:0,y:0,width:1,height:1},{width:8000,height:4000});
    expect(crop.outputWidth*crop.outputHeight).toBeLessThanOrEqual(REGION_LIMITS.maxPixels);
    expect(crop.outputWidth/crop.outputHeight).toBeCloseTo(2,2);
    expect(crop.width).toBe(8000);
    expect(()=>cropGeometry({x:.9,y:0,width:.2,height:1},{width:100,height:100})).toThrow();
  });
  it('validates the keyboard coordinate alternative without accepting off-page or empty areas',()=>{
    expect(regionFromPercent({x:10,y:20,width:80,height:30})).toEqual({x:.1,y:.2,width:.8,height:.3});
    expect(regionFromPercent({x:50,y:20,width:80,height:30})).toBeNull();
    expect(regionFromPercent({x:0,y:0,width:0,height:100})).toBeNull();
  });
});
describe('local crop payload boundary',()=>{
  it('accepts only bounded PNG data, never URLs or a misleading MIME type',()=>{
    expect(pngDataBytes(png(300,200)).byteLength).toBe(33);
    for (const value of ['https://outside.example/image.png','file:///private.png','data:image/jpeg;base64,AAAA','data:image/png;base64,@@@=']) expect(()=>pngDataBytes(value)).toThrow();
    expect(()=>pngDataBytes(png(4000,4000))).toThrow(/pixel limit/);
    expect(()=>pngDataBytes(png(0,200))).toThrow();
  });
});
