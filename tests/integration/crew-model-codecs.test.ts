import {describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
// @ts-expect-error Standalone browser scene codec support intentionally ships as JavaScript.
import {createCrewCodecSupport,getCrewModelCompression} from '../../apps/desktop/src/ui/public/crew/model-codecs.js';
// @ts-expect-error The vendored Three decoder adapter is a browser JavaScript module.
import {CrewDracoLoader} from '../../apps/desktop/src/ui/public/crew/draco-loader.js';

function glb(extensionsUsed:string[]=[],extensionsRequired:string[]=[]){
 const json=new TextEncoder().encode(JSON.stringify({asset:{version:'2.0'},extensionsUsed,extensionsRequired}));
 const length=(json.length+3)&~3,bytes=new ArrayBuffer(20+length),view=new DataView(bytes);
 view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,bytes.byteLength,true);view.setUint32(12,length,true);view.setUint32(16,0x4e4f534a,true);
 new Uint8Array(bytes,20).fill(32);new Uint8Array(bytes,20,json.length).set(json);return bytes;
}
const loader=()=>({setMeshoptDecoder:vi.fn(),setDRACOLoader:vi.fn()});
const vendor=new URL('../../apps/desktop/src/ui/public/crew/vendor/',import.meta.url);

describe('lazy local Crew codecs',()=>{
 it('never imports a codec for uncompressed models and recognizes both Meshopt extensions',async()=>{
  const loadMeshopt=vi.fn(),loadDraco=vi.fn(),support=createCrewCodecSupport({loadMeshopt,loadDraco}),target=loader();
  const release=await support.configure(target,glb());release();
  expect(loadMeshopt).not.toHaveBeenCalled();expect(loadDraco).not.toHaveBeenCalled();expect(target.setDRACOLoader).not.toHaveBeenCalled();
  expect(getCrewModelCompression(glb(['EXT_meshopt_compression']))).toEqual({meshopt:true,draco:false});
  expect(getCrewModelCompression(glb([],['KHR_meshopt_compression','KHR_draco_mesh_compression']))).toEqual({meshopt:true,draco:true});
  expect(()=>getCrewModelCompression(new ArrayBuffer(19))).toThrow('valid');
  const invalid=glb();new DataView(invalid).setUint32(12,1000000,true);expect(()=>getCrewModelCompression(invalid)).toThrow('JSON');
 });
 it('deduplicates lazy Meshopt initialization, awaits readiness, and decodes an official sequence vector',async()=>{
  // @ts-expect-error The matching official Meshopt WASM decoder is vendored JavaScript.
  const loadMeshopt=vi.fn(()=>import('../../apps/desktop/src/ui/public/crew/vendor/meshopt_decoder.module.js'));
  const support=createCrewCodecSupport({loadMeshopt}),first=loader(),second=loader();
  const releases=await Promise.all([support.configure(first,glb(['EXT_meshopt_compression'])),support.configure(second,glb(['KHR_meshopt_compression']))]);
  expect(loadMeshopt).toHaveBeenCalledTimes(1);
  const decoder=first.setMeshoptDecoder.mock.calls[0]![0];expect(second.setMeshoptDecoder.mock.calls[0]![0]).toBe(decoder);
  // Official meshoptimizer v1.1 decoder test vector, MIT (vendor/MESHOPT-LICENSE.txt).
  const encoded=new Uint8Array([0xd1,0x00,0x04,0xcd,0x01,0x04,0x07,0x98,0x1f,0,0,0,0]);
  const decoded=await decoder.decodeGltfBufferAsync(6,4,encoded,'INDICES');
  expect([...new Uint32Array(decoded.buffer)]).toEqual([0,1,51,2,49,1000]);
  releases.forEach((release:()=>void)=>release());
 });
 it('retries failed lazy imports and disposes owned Draco loaders without disposing injected ones',async()=>{
  const dispose=vi.fn(),construct=vi.fn();class Decoder{constructor(){construct();}dispose=dispose;}
  const loadDraco=vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue({CrewDracoLoader:Decoder});
  const support=createCrewCodecSupport({loadDraco}),target=loader(),bytes=glb(['KHR_draco_mesh_compression']);
  await expect(support.configure(target,bytes)).rejects.toThrow('temporary');
  const release=await support.configure(target,bytes);expect(construct).toHaveBeenCalledTimes(1);release();expect(dispose).toHaveBeenCalledTimes(1);
  const external={dispose:vi.fn()},externalRelease=await support.configure(loader(),bytes,{dracoLoader:external});externalRelease();expect(external.dispose).not.toHaveBeenCalled();
 });
 it('uses one static same-origin Draco worker and rejects pending jobs on disposal',async()=>{
  class StaticWorker{
   static created:StaticWorker[]=[];url:string;_callbacks:Record<string,{reject:(error:Error)=>void}>={};terminate=vi.fn();postMessage=vi.fn();addEventListener=vi.fn();
   constructor(url:string){this.url=url;StaticWorker.created.push(this);}
  }
  vi.stubGlobal('Worker',StaticWorker);
  try{
   const decoder=new CrewDracoLoader();vi.spyOn(decoder,'_loadLibrary').mockResolvedValue(new ArrayBuffer(4));
   const worker=await decoder._getWorker(1,100);expect(decoder.workerLimit).toBe(1);expect(StaticWorker.created).toHaveLength(1);
   expect(worker.url).toMatch(/\/vendor\/draco\/draco-worker\.js$/);expect(worker.url).not.toContain('blob:');
   const reject=vi.fn();worker._callbacks['1']={reject};decoder.dispose();
   expect(reject).toHaveBeenCalledWith(expect.any(Error));expect(worker.terminate).toHaveBeenCalledTimes(1);expect(decoder.workerPool).toHaveLength(0);
   await expect(decoder._initDecoder()).rejects.toThrow('closed');
  }finally{vi.unstubAllGlobals();}
 });
 it('runs the actual static Draco worker and local WASM on the official Khronos Box buffer',async()=>{
  const workerUrl=new URL('draco/draco-worker.js',vendor);
  let resolve!:(value:any)=>void;const result=new Promise<any>(yes=>{resolve=yes;});
  const context=createContext({console,WebAssembly,TextDecoder,setTimeout,clearTimeout,URL,location:{href:workerUrl.href},postMessage:resolve});
  context.self=context;
  context.importScripts=(path:string)=>runInContext(readFileSync(new URL(path,workerUrl),'utf8'),context);
  runInContext(readFileSync(workerUrl,'utf8'),context);
  const wasm=readFileSync(new URL('draco/draco_decoder.wasm',vendor));
  const binary=wasm.buffer.slice(wasm.byteOffset,wasm.byteOffset+wasm.byteLength);
  // Khronos glTF-Sample-Assets Box/glTF-Draco/Box.bin, Cesium 2017, CC BY 4.0; see vendor/README.md.
  const source=Buffer.from('RFJBQ08CAgEBAAAACAwBCwAAA19bCgEBEFUEXOONRgL/AAAAAQABAAkDAAECAQEJAwAAAwEBAQADAwEwARADACSWEwokBAAAAAD/BwAAAAAAvwAAAL8AAAC/AACAPwsGAwEBAQEBQAEA/wAAAH8AAAD/AqFBCAAA','base64');
  context.onmessage({data:{type:'init',decoderConfig:{wasmBinary:binary}}});
  context.onmessage({data:{type:'decode',id:1,buffer:source.buffer.slice(source.byteOffset,source.byteOffset+source.byteLength),taskConfig:{attributeIDs:{normal:0,position:1},attributeTypes:{normal:'Float32Array',position:'Float32Array'},useUniqueIDs:true}}});
  const message=await result;expect(message.type).toBe('decode');expect(message.geometry.index.array).toHaveLength(36);
  expect(message.geometry.attributes.map((attribute:any)=>[attribute.name,attribute.count,attribute.itemSize])).toEqual([['normal',24,3],['position',24,3]]);
  expect([...message.geometry.attributes[1].array].every(Number.isFinite)).toBe(true);
 });
});
