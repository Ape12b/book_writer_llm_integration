import * as THREE from '../whale/vendor/three.module.js';
import { getCrewModel, preloadCrewModels, getCrewCacheState } from './model-cache.js';
import { CREW_MODEL_IDS, releaseCrewGpu } from './resources.js';

const CHARACTERS=Object.freeze({captain:'the Captain',prisoner:'the Prisoner',banshee:'the Banshee'});
const CONFIG_KEYS=new Set(['type','character','reduced','paused']);
export const CREW_ZOOM_LIMITS=Object.freeze({min:.7,max:2.4,step:1.15,initial:1.15});
export const CREW_MATERIALIZE_MS=400;
const defaultYaw=id=>id==='captain'?-.45:0;
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));

export function crewZoomForWheel(current,deltaY,deltaMode=0,pageHeight=800){
 const value=Number.isFinite(current)?current:CREW_ZOOM_LIMITS.initial;
 if(!Number.isFinite(deltaY)||!deltaY)return clamp(value,.7,2.4);
 const unit=deltaMode===1?16:deltaMode===2?Math.max(1,Number.isFinite(pageHeight)?pageHeight:800):1;
 return clamp(value*Math.exp(-clamp(deltaY*unit,-240,240)*Math.log(1.15)/100),.7,2.4);
}
export function parseCrewConfig(event,parentWindow){
 if(event?.source!==parentWindow)return null;const data=event.data;
 if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!CONFIG_KEYS.has(key)))return null;
 if(![...CONFIG_KEYS].every(key=>Object.hasOwn(data,key))||data.type!=='plunder:crew-config'||!CREW_MODEL_IDS.includes(data.character))return null;
 if(typeof data.reduced!=='boolean'||typeof data.paused!=='boolean')return null;
 return{character:data.character,reduced:data.reduced,paused:data.paused};
}
// Boundary helpers retained for resource-lifetime regression tests and standalone callers.
export function createCrewRequestGate(){let revision=0,closed=false;return{next:()=>++revision,isCurrent:token=>!closed&&token===revision,close:()=>{closed=true;revision++;}};}
export function settleCrewRequest(gate,token,resource,accept,discard){if(!gate.isCurrent(token)){discard(resource);return false;}accept(resource);return true;}
export function createCrewRevealGate({schedule,cancel,canReveal,reveal}){
 let revision=0,frame=0,presented=false,closed=false;
 const cancelPending=()=>{revision++;if(frame)cancel(frame);frame=0;};
 return{afterDraw(){if(closed||presented||frame||!canReveal())return;const token=revision;frame=schedule(()=>{if(closed||token!==revision)return;frame=0;if(!canReveal())return;frame=schedule(()=>{if(closed||token!==revision)return;frame=0;if(!canReveal())return;presented=true;reveal();});});},cancelPending,reset(){cancelPending();presented=false;},close(){cancelPending();closed=true;}};
}
export function interpolateCrewPose(from,to,progress){
 const t=1-Math.pow(1-clamp(progress,0,1),3),delta=Math.atan2(Math.sin(to.yaw-from.yaw),Math.cos(to.yaw-from.yaw));
 return{yaw:from.yaw+delta*t,pitch:from.pitch+(to.pitch-from.pitch)*t,zoom:from.zoom+(to.zoom-from.zoom)*t};
}

let activeViewer=null,viewerSequence=0;
/** One native canvas/scene per open gallery. All three cached groups stay mounted through every tab. */
export function createCrewViewer(container,options={}){
 activeViewer?.destroy();
 const $=selector=>container.querySelector(selector),canvas=$('#crew-canvas'),metadata=$('#render-state');
 if(!canvas||!metadata)throw new Error('Crew viewport markup is incomplete.');
 const buttons=[...container.querySelectorAll('[data-view]')],cleanup=[],models=new Map(),uploaded=new Set(),waiters=new Set(),frameWaiters=new Map();
 const viewerId=`crew-${++viewerSequence}`;
 let character=CREW_MODEL_IDS.includes(options.character)?options.character:'captain',reduced=options.reduced===true,paused=options.paused===true,disposed=false,status='loading';
 let renderer=null,scene=null,camera=null,current=null,frame=0,lastFrame=0,initializing=false,compiled=false;
 let drawCount=0,compileCount=0,drag=null,materialization=null,orbit=null,fault=null,pendingActivation=false;
 let pose={yaw:defaultYaw(character),pitch:0,zoom:CREW_ZOOM_LIMITS.initial};
 const baseUrl=options.baseUrl??new URL('./crew/assets/',document.baseURI).href;
 const visible=()=>!disposed&&!paused&&!document.hidden;
 const listen=(target,type,handler,settings)=>{target.addEventListener(type,handler,settings);cleanup.push(()=>target.removeEventListener(type,handler,settings));};
 function getState(){
  const cache=getCrewCacheState();
  const resourceBudget=[...models.values()].reduce((total,resource)=>({geometries:total.geometries+resource.geometryCount,textures:total.textures+resource.retainedTextures+resource.skeletonCount,normalMaps:total.normalMaps+resource.retainedTextures}),{geometries:0,textures:0,normalMaps:0});
  // Three r187 also uploads one shared 16x16 DFG lookup for stone PBR materials.
  resourceBudget.rendererLutTextures=models.size?1:0;resourceBudget.textures+=resourceBudget.rendererLutTextures;
  return{viewerId,character,status,reduced,paused,modelCount:models.size,modelIds:[...models.keys()],visibleModelCount:[...models.values()].filter(model=>model.pivot.visible).length,
   fetchCount:cache.fetchCount,parseCount:cache.parseCount,compileCount,uploadWarmCount:uploaded.size,renderCount:drawCount,firstFrameCommitted:status==='ready',zoom:pose.zoom,yaw:pose.yaw,pitch:pose.pitch,
   drawCalls:renderer?.info.render.calls??0,renderedTriangles:renderer?.info.render.triangles??0,materializing:!!materialization,materializationDuration:reduced?0:CREW_MATERIALIZE_MS,cameraResetElapsed:orbit?.elapsed??CREW_MATERIALIZE_MS,memory:renderer?{...renderer.info.memory}:null,resourceBudget,cache};
 }
 function sync(){
  const state=getState();for(const[key,value]of Object.entries(state))if(!['memory','resourceBudget','cache','modelIds'].includes(key))metadata.dataset[key]=String(value);
  metadata.dataset.modelIds=JSON.stringify(state.modelIds);
  metadata.dataset.memory=JSON.stringify(state.memory);
  metadata.dataset.resourceBudget=JSON.stringify(state.resourceBudget);
  Object.assign(container.dataset,{character,status,reduced:String(reduced),paused:String(paused),hidden:String(document.hidden),materializing:String(!!materialization)});
 }
 function setStatus(next,message=''){
  if(disposed)return;status=next;container.setAttribute('aria-busy',String(next==='loading'));
  const text=$('#status-message');if(text)text.textContent=message;
  const retry=$('#retry-model');if(retry)retry.hidden=next!=='error';
  for(const button of buttons)button.disabled=next!=='ready';
  canvas.setAttribute('aria-hidden',String(next!=='ready'));canvas.tabIndex=next==='ready'?0:-1;
  sync();options.onStatus?.({character,status:next,...(message?{message}:{})});
 }
 function waitUntilVisible(){if(disposed)return Promise.resolve(false);if(visible())return Promise.resolve(true);return new Promise(resolve=>waiters.add(resolve));}
 function resumeWaiters(){if(visible())for(const done of [...waiters]){waiters.delete(done);done(true);}}
 function nextFrame(){return new Promise(resolve=>{const ticket=requestAnimationFrame(()=>{frameWaiters.delete(ticket);resolve(!disposed);});frameWaiters.set(ticket,resolve);});}
 function fitCamera(resource=current){
  if(!camera||!resource)return;const rect=canvas.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const aspect=Math.max(.1,rect.width/rect.height),vertical=THREE.MathUtils.degToRad(camera.fov),horizontal=2*Math.atan(Math.tan(vertical/2)*aspect);
  const distance=resource.radius/Math.sin(Math.min(vertical,horizontal)/2)*1.08/pose.zoom;
  camera.aspect=aspect;camera.near=.01;camera.far=Math.max(100,distance*10);camera.position.set(0,resource.radius*.025,distance);camera.lookAt(0,0,0);camera.updateProjectionMatrix();
 }
 function graphicsLost(){
  fault=new Error('Graphics context interrupted.');cancelAnimationFrame(frame);frame=0;stopMaterialization();
  setStatus('error','The 3D view was interrupted. Close and reopen the gallery to restore it.');$('#retry-model').hidden=true;
 }
 function draw(){
  if(!renderer||!scene||!camera||!current||disposed)return false;
  if(renderer.getContext().isContextLost()){graphicsLost();return false;}
  try{current.pivot.rotation.set(pose.pitch,pose.yaw,0,'YXZ');fitCamera();renderer.render(scene,camera);drawCount++;sync();return true;}
  catch(error){fault=error;setStatus('error','This 3D view could not be displayed. Try again.');return false;}
 }
 function tick(now){
  frame=0;if(!visible())return;
  if(orbit){orbit.elapsed+=lastFrame?Math.min(now-lastFrame,50):0;pose=interpolateCrewPose(orbit.from,orbit.to,orbit.elapsed/CREW_MATERIALIZE_MS);if(orbit.elapsed>=CREW_MATERIALIZE_MS){pose={...orbit.to};orbit=null;}}
  lastFrame=now;draw();if(orbit)frame=requestAnimationFrame(tick);
 }
 function scheduleDraw(){if(disposed||!visible()||frame)return;frame=requestAnimationFrame(tick);}
 function resize(){
  if(!renderer||!visible())return;const rect=canvas.getBoundingClientRect();if(!rect.width||!rect.height)return;
  if(canvas.width!==Math.floor(rect.width)||canvas.height!==Math.floor(rect.height))renderer.setSize(rect.width,rect.height,false);
  fitCamera();scheduleDraw();
 }
 function stopMaterialization(){if(!materialization)return;const animation=materialization;materialization=null;animation.onfinish=null;animation.cancel();}
 function materialize(){
  stopMaterialization();if(reduced||!canvas.animate){sync();return;}
  materialization=canvas.animate([{opacity:0,transform:'scale(.985)'},{opacity:1,transform:'scale(1)'}],{duration:CREW_MATERIALIZE_MS,easing:'cubic-bezier(.2,.7,.2,1)'});
  const animation=materialization;animation.onfinish=()=>{if(materialization===animation){materialization=null;sync();}};
  if(!visible())animation.pause();sync();
 }
 function showOnly(id){for(const[key,resource]of models)resource.pivot.visible=key===id;}
 function activate(id,animate=true){
  if(disposed||!models.has(id)||!uploaded.has(id))return;
  if(!visible()){character=id;pendingActivation=true;return;}
  pendingActivation=false;
  character=id;current=models.get(id);showOnly(id);
  canvas.setAttribute('aria-label',`Petrified body of ${CHARACTERS[id]}. Drag to rotate. Scroll to zoom. Arrow keys rotate, plus and minus zoom, Home resets the view.`);
  const target={yaw:defaultYaw(id),pitch:0,zoom:CREW_ZOOM_LIMITS.initial};
  const moving=Math.abs(Math.atan2(Math.sin(target.yaw-pose.yaw),Math.cos(target.yaw-pose.yaw)))>1e-5||Math.abs(target.pitch-pose.pitch)>1e-5||Math.abs(target.zoom-pose.zoom)>1e-5;
  orbit=animate&&!reduced&&moving?{from:{...pose},to:target,elapsed:0}:null;
  if(!orbit)pose=target;lastFrame=0;
  // Draw in the same frame that reveals the default non-preserved WebGL buffer.
  if(!draw())return;setStatus('ready');materialize();scheduleDraw();
 }
 function initializeRenderer(){
  if(renderer)return true;
  try{
   renderer=new THREE.WebGLRenderer({canvas,antialias:false,alpha:true,powerPreference:'low-power'});
   if(renderer.getContext().isContextLost())throw new Error('Graphics context unavailable.');
   renderer.setClearColor(0x000000,0);renderer.setPixelRatio(1);renderer.shadowMap.enabled=false;
   renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1;
   scene=new THREE.Scene();camera=new THREE.PerspectiveCamera(32,1,.01,100);camera.up.set(0,1,0);
   scene.add(new THREE.HemisphereLight(0xd5e2df,0x07131a,1.4));
   const key=new THREE.DirectionalLight(0xffe7cd,2.7);key.position.set(-3,5,6);scene.add(key);
   const rim=new THREE.DirectionalLight(0x8bcfc5,1.25);rim.position.set(4,2,-3);scene.add(rim);resize();return true;
  }catch(error){fault=error;renderer?.dispose();renderer=null;setStatus('error','The 3D view is unavailable on this device. Try again.');return false;}
 }
 async function loadModels(){
  if(disposed||initializing)return;initializing=true;setStatus('loading','Gathering the cursed crew…');
  try{
   if(!initializeRenderer())return;
   const results=await preloadCrewModels({baseUrl,priority:character});if(disposed)return;
   const added=[];
   for(const result of results)if(result.status==='fulfilled'&&!models.has(result.value.id)){const resource=result.value;resource.pivot.visible=false;models.set(resource.id,resource);scene.add(resource.pivot);added.push(resource);}
   sync();if(!models.size)throw new Error('No crew model could be loaded.');
   if(!await waitUntilVisible()||disposed)return;
   // compileAsync calls compile once for every mounted group, including invisible ones.
   if(!compiled){compileCount++;await renderer.compileAsync(scene,camera);compiled=true;}
   else for(const resource of added){if(disposed)return;compileCount++;await renderer.compileAsync(resource.pivot,camera,scene);}
   if(disposed)return;const previous={...pose};
   for(const resource of models.values())if(!uploaded.has(resource.id)){
    if(!await waitUntilVisible()||disposed)return;
    showOnly(resource.id);current=resource;pose={yaw:defaultYaw(resource.id),pitch:0,zoom:CREW_ZOOM_LIMITS.initial};
    // Compilation alone does not upload geometry/textures. Warm each group once behind mist.
    if(!draw())throw fault??new Error('Crew warm-up failed.');uploaded.add(resource.id);sync();if(!await nextFrame()||disposed)return;
   }
   pose=previous;
   if(!models.has(character)){showOnly(null);current=null;setStatus('error',`The portrait of ${CHARACTERS[character]} could not load. Try again.`);return;}
   activate(character,false);
  }catch(error){if(!disposed){fault=error;setStatus('error','The crew could not be prepared. Try again.');}}
  finally{initializing=false;}
 }
 function selectCharacter(next){
  if(disposed||!CREW_MODEL_IDS.includes(next)||next===character&&status==='ready')return;
  if(drag)finishDrag({pointerId:drag.id});character=next;stopMaterialization();
  if(uploaded.has(next)){activate(next,true);return;}
  setStatus('loading','Gathering the cursed crew…');
  // Promote an already queued selection; no duplicate fetch or decode is created.
  void getCrewModel(next,{baseUrl}).catch(()=>undefined);void loadModels();
 }
 function changeView(action){
  if(!current||status!=='ready'||disposed)return;if(action==='reset'){activate(character,true);return;}orbit=null;
  if(action==='left')pose.yaw-=Math.PI/12;if(action==='right')pose.yaw+=Math.PI/12;
  if(action==='in')pose.zoom=clamp(pose.zoom*1.15,.7,2.4);if(action==='out')pose.zoom=clamp(pose.zoom/1.15,.7,2.4);
  pose.yaw=Math.atan2(Math.sin(pose.yaw),Math.cos(pose.yaw));sync();scheduleDraw();
 }
 function configure(next){
  if(disposed)return;reduced=next.reduced===true;paused=next.paused===true;
  if(reduced){if(orbit){pose={...orbit.to};orbit=null;}stopMaterialization();}
  if(!visible()){cancelAnimationFrame(frame);frame=0;lastFrame=0;materialization?.pause();}
  else{materialization?.play();resumeWaiters();if(pendingActivation)activate(character,true);resize();scheduleDraw();}
  if(CREW_MODEL_IDS.includes(next.character)&&next.character!==character)selectCharacter(next.character);sync();
 }
 const finishDrag=event=>{if(drag?.id!==event.pointerId)return;drag=null;canvas.classList.remove('dragging');if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);};
 for(const button of buttons)listen(button,'click',()=>changeView(button.dataset.view));
 listen($('#retry-model'),'click',()=>void loadModels());
 listen(canvas,'wheel',event=>{if(status!=='ready'||event.ctrlKey||event.metaKey||!event.deltaY)return;event.preventDefault();orbit=null;pose.zoom=crewZoomForWheel(pose.zoom,event.deltaY,event.deltaMode,canvas.clientHeight);sync();scheduleDraw();},{passive:false});
 listen(canvas,'keydown',event=>{const actions={ArrowLeft:'left',ArrowRight:'right',Home:'reset','+':'in','=':'in','-':'out','_':'out'};if(actions[event.key]){event.preventDefault();changeView(actions[event.key]);}else if(['ArrowUp','ArrowDown'].includes(event.key)&&current){event.preventDefault();orbit=null;pose.pitch=clamp(pose.pitch+(event.key==='ArrowUp'?-.08:.08),-.45,.45);scheduleDraw();}});
 listen(canvas,'pointerdown',event=>{if(status!=='ready'||!event.isPrimary||event.button!==0)return;orbit=null;drag={id:event.pointerId,x:event.clientX,y:event.clientY};canvas.setPointerCapture(event.pointerId);canvas.classList.add('dragging');});
 listen(canvas,'pointermove',event=>{if(!drag||drag.id!==event.pointerId)return;event.preventDefault();pose.yaw+=(event.clientX-drag.x)*.007;pose.pitch=clamp(pose.pitch+(event.clientY-drag.y)*.004,-.45,.45);drag.x=event.clientX;drag.y=event.clientY;scheduleDraw();});
 for(const type of ['pointerup','pointercancel','lostpointercapture'])listen(canvas,type,finishDrag);
 listen(document,'visibilitychange',()=>configure({character,reduced,paused}));
 listen(canvas,'webglcontextlost',event=>{event.preventDefault();if(!disposed)graphicsLost();});
 const observer=new ResizeObserver(resize);observer.observe(canvas);listen(window,'resize',resize);
 function destroy(){
  if(disposed)return;disposed=true;cancelAnimationFrame(frame);stopMaterialization();observer.disconnect();
  for(const[ticket,done]of frameWaiters){cancelAnimationFrame(ticket);done(false);}frameWaiters.clear();
  for(const done of waiters)done(false);waiters.clear();for(const remove of cleanup)remove();
  // Tab and film switches never release buffers. Gallery close frees GPU allocations,
  // while the bounded app cache keeps CPU arrays/normal bitmaps for a later reopening.
  for(const resource of models.values())releaseCrewGpu(resource);
  models.clear();uploaded.clear();scene?.clear();renderer?.renderLists.dispose();renderer?.dispose();renderer?.forceContextLoss();
  renderer=null;scene=null;camera=null;current=null;if(activeViewer===api)activeViewer=null;
 }
 const api={configure,destroy,getState};activeViewer=api;listen(window,'pagehide',destroy);sync();void loadModels();return api;
}

// Diagnostics-only standalone entry uses the exact same runtime as the React host.
if(typeof document!=='undefined'&&document.body?.hasAttribute('data-crew-standalone')){
 const container=document.querySelector('.crew-viewer'),requested=new URLSearchParams(location.search).get('character');
 const viewer=createCrewViewer(container,{character:CREW_MODEL_IDS.includes(requested)?requested:'captain',baseUrl:new URL('./assets/',location.href).href,onStatus:value=>parent.postMessage({type:'plunder:crew-status',...value},'*')});
 addEventListener('message',event=>{const config=parseCrewConfig(event,parent);if(config)viewer.configure(config);});
 document.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();parent.postMessage({type:'plunder:crew-close'},'*');}});
 window.__plunderCrew=viewer;parent.postMessage({type:'plunder:crew-ready'},'*');
}
