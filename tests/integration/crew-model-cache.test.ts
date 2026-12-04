import {describe,expect,it,vi} from 'vitest';
// @ts-expect-error The vendored Three runtime intentionally ships as JavaScript.
import * as THREE from '../../apps/desktop/src/ui/public/whale/vendor/three.module.js';
// @ts-expect-error The standalone scene cache is a browser JavaScript module.
import {createCrewModelCache} from '../../apps/desktop/src/ui/public/crew/model-cache.js';
// @ts-expect-error These standalone scene resource helpers are browser JavaScript.
import {prepareCrewModel,releaseCrewGpu,disposeResources} from '../../apps/desktop/src/ui/public/crew/resources.js';

const deferred=()=>{let resolve!:(value:unknown)=>void,reject!:(reason:unknown)=>void;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const turn=async()=>{await Promise.resolve();await Promise.resolve();};
const fakePrepare=(decoded:unknown,id:string)=>({id,decoded});

describe('bounded CPU-only Crew cache',()=>{
 it('deduplicates parallel selected/prewarm requests and serializes all three decodes',async()=>{
  const waits=new Map<string,ReturnType<typeof deferred>>(),order:string[]=[];let live=0,peak=0;
  const loadModel=vi.fn(async(id:string)=>{order.push(id);peak=Math.max(peak,++live);const wait=deferred();waits.set(id,wait);try{return await wait.promise;}finally{live--;}});
  const prepareModel=vi.fn(fakePrepare),disposeModel=vi.fn(),cache=createCrewModelCache({loadModel,prepareModel,disposeModel});
  const preload=cache.preloadCrewModels();await turn();
  const first=cache.getCrewModel('prisoner'),same=cache.getCrewModel('prisoner');expect(first).toBe(same);
  expect(order).toEqual(['captain']);expect(cache.getCrewCacheState().pendingIds).toEqual(['prisoner','banshee']);
  waits.get('captain')!.resolve({scene:'captain'});await turn();await turn();
  expect(order).toEqual(['captain','prisoner']);waits.get('prisoner')!.resolve({scene:'prisoner'});await first;await turn();
  waits.get('banshee')!.resolve({scene:'banshee'});const results=await preload;
  expect(results.every((r:PromiseSettledResult<unknown>)=>r.status==='fulfilled')).toBe(true);expect(peak).toBe(1);
  const state=cache.getCrewCacheState();expect(state).toMatchObject({modelCount:3,fetchCount:3,parseCount:3,loadingId:null,pendingIds:[]});
  await cache.getCrewModel('captain');await cache.preloadCrewModels({priority:'banshee'});
  expect(loadModel).toHaveBeenCalledTimes(3);expect(prepareModel).toHaveBeenCalledTimes(3);
  cache.disposeCrewCache();expect(disposeModel).toHaveBeenCalledTimes(3);
 });
 it('lets an explicitly selected queued model overtake idle preloads without duplicate fetching',async()=>{
  const first=deferred(),order:string[]=[];
  const cache=createCrewModelCache({loadModel:async(id:string)=>{order.push(id);return id==='captain'?first.promise:{id};},prepareModel:fakePrepare,disposeModel:vi.fn()});
  const preload=cache.preloadCrewModels();await turn();const selected=cache.getCrewModel('banshee');
  first.resolve({id:'captain'});await selected;await preload;
  expect(order).toEqual(['captain','banshee','prisoner']);cache.disposeCrewCache();
 });
 it('shares one failed fetch and allows a later request to retry only that model',async()=>{
  const loadModel=vi.fn().mockRejectedValueOnce(new Error('Temporary failure')).mockResolvedValue({scene:'retry'});
  const cache=createCrewModelCache({loadModel,prepareModel:fakePrepare,disposeModel:vi.fn()});
  const first=cache.getCrewModel('captain'),same=cache.getCrewModel('captain');expect(first).toBe(same);
  await expect(first).rejects.toThrow('Temporary failure');expect(cache.getCrewCacheState().failedIds).toEqual(['captain']);
  const recovered=await cache.getCrewModel('captain');expect(recovered.id).toBe('captain');
  expect(cache.getCrewCacheState()).toMatchObject({modelCount:1,fetchCount:2,parseCount:1,failedIds:[]});cache.disposeCrewCache();
 });
 it('rejects queued/active callers at shutdown and disposes an unabortable late decode',async()=>{
  const wait=deferred(),disposeModel=vi.fn();let signal:AbortSignal|undefined;
  const cache=createCrewModelCache({loadModel:async(_id:string,_base:string,activeSignal:AbortSignal)=>{signal=activeSignal;return wait.promise;},prepareModel:fakePrepare,disposeModel});
  const first=cache.getCrewModel('captain'),firstResult=first.catch((e:Error)=>e.message);await turn();
  const queued=cache.getCrewModel('banshee'),queuedResult=queued.catch((e:Error)=>e.message);
  cache.disposeCrewCache();expect(signal?.aborted).toBe(true);expect(await firstResult).toContain('closed');expect(await queuedResult).toContain('closed');
  const late={scene:'late'};wait.resolve(late);await turn();await turn();expect(disposeModel).toHaveBeenCalledWith(late);
  await expect(cache.getCrewModel('prisoner')).rejects.toThrow('closed');expect(cache.getCrewCacheState().modelCount).toBe(0);
 });
 it('disposes a decode rejected during preparation and keeps the queue usable',async()=>{
  const decoded={scene:'bad'},disposeModel=vi.fn(),prepareModel=vi.fn().mockImplementationOnce(()=>{throw new Error('Invalid geometry');}).mockImplementation(fakePrepare);
  const cache=createCrewModelCache({loadModel:async()=>decoded,prepareModel,disposeModel});
  await expect(cache.getCrewModel('captain')).rejects.toThrow('Invalid geometry');expect(disposeModel).toHaveBeenCalledWith(decoded);
  expect((await cache.getCrewModel('captain')).id).toBe('captain');cache.disposeCrewCache();
 });
});

describe('cached Crew resources',()=>{
 it('drops unused maps before GPU use, preserves CPU data across renderer release, and closes bitmaps only on final eviction',()=>{
  const normalBitmap={width:1024,height:1024,close:vi.fn()},colorBitmap={width:1024,height:1024,close:vi.fn()},roughBitmap={width:1024,height:1024,close:vi.fn()};
  const normal=new THREE.Texture(normalBitmap),color=new THREE.Texture(colorBitmap),rough=new THREE.Texture(roughBitmap);
  const material=new THREE.MeshStandardMaterial({normalMap:normal,map:color,roughnessMap:rough}),geometry=new THREE.BoxGeometry(1,2,1),mesh=new THREE.Mesh(geometry,material),scene=new THREE.Group();scene.add(mesh);
  const normalDispose=vi.spyOn(normal,'dispose'),geometryDispose=vi.spyOn(geometry,'dispose');
  const resource=prepareCrewModel({scene,scenes:[scene]},'prisoner');
  expect(resource).toMatchObject({id:'prisoner',meshes:1,triangles:12,retainedTextures:1,discardedTextures:2});
  expect(resource.pivot.scale.x).toBe(1.25);expect(colorBitmap.close).toHaveBeenCalledTimes(1);expect(roughBitmap.close).toHaveBeenCalledTimes(1);expect(normalBitmap.close).not.toHaveBeenCalled();
  const host=new THREE.Scene();host.add(resource.pivot);releaseCrewGpu(resource);
  expect(host.children).toHaveLength(0);expect(resource.pivot.children).toContain(scene);expect(scene.children).toContain(mesh);
  expect(normalDispose).toHaveBeenCalledTimes(1);expect(geometryDispose).toHaveBeenCalledTimes(1);expect(normalBitmap.close).not.toHaveBeenCalled();expect(geometry.attributes.position.array.length).toBeGreaterThan(0);
  host.add(resource.pivot);expect(resource.pivot.children[0].children[0]).toBe(mesh);
  disposeResources(resource);expect(normalBitmap.close).toHaveBeenCalledTimes(1);expect(resource.pivot.children).toHaveLength(0);
  disposeResources(resource);expect(normalBitmap.close).toHaveBeenCalledTimes(1);
 });
});
