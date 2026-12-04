import * as THREE from '../whale/vendor/three.module.js';
import {GLTFLoader} from '../whale/vendor/GLTFLoader.js';
import {EffectComposer} from '../whale/vendor/postprocessing/EffectComposer.js';
import {RenderPass} from '../whale/vendor/postprocessing/RenderPass.js';
import {UnrealBloomPass} from '../whale/vendor/postprocessing/UnrealBloomPass.js';
import {OutputPass} from '../whale/vendor/postprocessing/OutputPass.js';
import {afterPaint,wheelZoom} from '../shared/viewport-motion.js';

const $=selector=>document.querySelector(selector);
const allowed=new Set(['read','write','library','crew','insights','meditate','reflect']);
let reduced=matchMedia('(prefers-reduced-motion:reduce)').matches,paused=false,manualPaused=false,ready=false,clock=0,last=0;
let renderer,scene,camera,composer,pivot,moon,moonPending,sourceBox,sourceCenter,shipSize,raf=0,disposed=false;
let cancelArrival=null,arrivalTimer=0,arrivalPending=false;
let glow=.7;
try{const saved=Number(localStorage.getItem('pp.ship.glow.v1'));if(localStorage.getItem('pp.ship.glow.v1')!==null&&Number.isFinite(saved))glow=THREE.MathUtils.clamp(saved,0,1.8);}catch{}
const anchors={lookout:[.48,.68,.50],captain:[.83,.18,.73],hold:[.50,.15,.72],deck:[.33,.16,.73],brig:[.22,.12,.72]};
const materials=[];
let yaw=0,pitch=0,zoom=1,drag=null;
const clampPitch=value=>THREE.MathUtils.clamp(value,-.5,.5);
function publishView(){parent.postMessage({type:'plunder:ship-view',view:{yaw,pitch,zoom,glow,manualPaused}},'*');}
function rotate(deltaYaw,deltaPitch=0){yaw+=deltaYaw;pitch=clampPitch(pitch+deltaPitch);document.body.classList.add('has-rotated');render();publishView();}
function resetView(){yaw=0;pitch=0;setZoom(1);}
function setZoom(value){zoom=THREE.MathUtils.clamp(value,.7,1.8);if(camera){camera.zoom=zoom;camera.updateProjectionMatrix();}render();publishView();}
$('#ship').addEventListener('wheel',event=>{
 if(!ready||event.ctrlKey||event.metaKey||!event.deltaY)return;
 event.preventDefault();setZoom(wheelZoom(zoom,event.deltaY,event.deltaMode,innerHeight));
},{passive:false});
$('#rotate-left').addEventListener('click',()=>rotate(-Math.PI/12));
$('#rotate-right').addEventListener('click',()=>rotate(Math.PI/12));
$('#reset-view').addEventListener('click',resetView);
$('#ship').addEventListener('pointerdown',event=>{
 if(!event.isPrimary||event.button!==0)return;
 drag={id:event.pointerId,x:event.clientX,y:event.clientY};
 $('#ship').setPointerCapture(event.pointerId);$('#ship').classList.add('dragging');
});
$('#ship').addEventListener('pointermove',event=>{
 if(!drag||drag.id!==event.pointerId)return;
 const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
 drag.x=event.clientX;drag.y=event.clientY;
 if(dx||dy){event.preventDefault();rotate(dx*.007,dy*.004);}
});
const finishDrag=event=>{if(drag?.id!==event.pointerId)return;drag=null;$('#ship').classList.remove('dragging');if($('#ship').hasPointerCapture(event.pointerId))$('#ship').releasePointerCapture(event.pointerId);};
for(const name of ['pointerup','pointercancel','lostpointercapture'])$('#ship').addEventListener(name,finishDrag);
$('#ship').addEventListener('keydown',event=>{
 const steps={ArrowLeft:[-.12,0],ArrowRight:[.12,0],ArrowUp:[0,-.06],ArrowDown:[0,.06]};
 if(event.key==='Home'){event.preventDefault();resetView();}
 else if(['+','=','-','_'].includes(event.key)){event.preventDefault();setZoom(zoom*(['+','='].includes(event.key)?1.1:1/1.1));}
 else if(steps[event.key]){event.preventDefault();rotate(...steps[event.key]);}
});
const lines=Object.fromEntries(Object.keys(anchors).map(name=>{
 const path=document.createElementNS('http://www.w3.org/2000/svg','path');
 const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');dot.setAttribute('r','3.5');
 $('#leaders').append(path,dot);return[name,{path,dot}];
}));
for(const button of document.querySelectorAll('[data-room]'))button.addEventListener('click',()=>{
 const destination=button.dataset.room;if(allowed.has(destination))parent.postMessage({type:'plunder:ship-enter',destination},'*');
});
const syncGlow=()=>{$('#glow').value=String(Math.round(glow*100));$('#glow-value').value=`${Math.round(glow*100)}%`;};
$('#glow').addEventListener('input',event=>{glow=Number(event.target.value)/100;syncGlow();try{localStorage.setItem('pp.ship.glow.v1',String(glow));}catch{}render();publishView();});
const syncMotion=()=>{const button=$('#pause-scene');button.disabled=reduced;button.textContent=reduced?'Still scene':manualPaused?'Resume scene':'Pause scene';button.setAttribute('aria-pressed',String(reduced||manualPaused));};
$('#pause-scene').addEventListener('click',()=>{manualPaused=!manualPaused;last=0;syncMotion();syncArrivalMotion();render();publishView();});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&$('.ship-atmosphere').open){$('.ship-atmosphere').open=false;$('.ship-atmosphere summary').focus();}});
document.addEventListener('pointerdown',event=>{if(!event.target.closest('.ship-atmosphere'))$('.ship-atmosphere').open=false;});
addEventListener('message',event=>{if(event.source!==parent||event.data?.type!=='plunder:ship-config')return;reduced=event.data.reduced===true;paused=event.data.paused===true;last=0;if(reduced)clock=0;const view=event.data.view;if(view&&Number.isFinite(view.yaw)&&Number.isFinite(view.pitch)&&Number.isFinite(view.glow)){yaw=THREE.MathUtils.clamp(view.yaw,-1000,1000);pitch=clampPitch(view.pitch);glow=THREE.MathUtils.clamp(view.glow,0,1.8);zoom=Number.isFinite(view.zoom)?THREE.MathUtils.clamp(view.zoom,.7,1.8):1;if(camera){camera.zoom=zoom;camera.updateProjectionMatrix();}manualPaused=view.manualPaused===true;document.body.classList.toggle('has-rotated',Math.abs(yaw)+Math.abs(pitch)>.001);syncGlow();}syncMotion();syncArrivalMotion();render();});
syncMotion();
syncGlow();
function finishArrival(){clearTimeout(arrivalTimer);arrivalTimer=0;if(!disposed&&ready)document.body.dataset.scene='ready';}
function syncArrivalMotion(){
 Object.assign(document.body.dataset,{reduced:String(reduced),paused:String(paused||manualPaused),hidden:String(document.hidden)});
 if((reduced||paused||manualPaused)&&document.body.dataset.scene==='materializing')finishArrival();
}
function revealShip(){
 cancelArrival?.();cancelArrival=null;
 if(disposed||!ready)return;
 if(document.hidden){arrivalPending=true;return;}
 arrivalPending=false;
 cancelArrival=afterPaint(()=>{
  cancelArrival=null;if(disposed||!ready)return;
  if(document.hidden){arrivalPending=true;return;}
  syncArrivalMotion();
  // The default WebGL drawing buffer may have been discarded during the paint
  // wait, especially in still/paused mode. Refresh it in the reveal frame.
  render();
  if(reduced||paused||manualPaused)finishArrival();
  else{document.body.dataset.scene='materializing';arrivalTimer=setTimeout(finishArrival,900);}
 });
}
syncArrivalMotion();

// The supplied moon is rendered offline in Blender. Only its small PNG is used
// here, in the existing renderer. A quiet gradient remains if the image is absent.
function createMoon(){
 const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 if(!ctx)return null;
 const face=ctx.createRadialGradient(75,49,4,64,64,58);
 face.addColorStop(0,'#d9dfd4');face.addColorStop(.84,'#8eaaa7');face.addColorStop(.91,'rgba(142,170,167,.75)');face.addColorStop(1,'rgba(142,170,167,0)');
 ctx.fillStyle=face;ctx.fillRect(0,0,128,128);
 const prepareTexture=texture=>{texture.colorSpace=THREE.SRGBColorSpace;texture.generateMipmaps=false;texture.minFilter=THREE.LinearFilter;return texture;};
 const fallback=prepareTexture(new THREE.CanvasTexture(canvas));
 const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:fallback,color:0xffffff,opacity:.9,depthWrite:false,toneMapped:false}));
 // Feather the PNG's circular edge and add a faint halo in this same sprite.
 // The outer margin/corners stay transparent; no extra texture or blur pass.
 sprite.material.onBeforeCompile=shader=>{
  shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
   #ifdef USE_MAP
    float moonRadius=length(vMapUv-vec2(.5));
    float moonSurfaceAlpha=diffuseColor.a*(1.-smoothstep(.425,.465,moonRadius));
    float moonHazeAlpha=.035*opacity*(1.-smoothstep(.435,.495,moonRadius))*(1.-moonSurfaceAlpha);
    float moonAlpha=moonSurfaceAlpha+moonHazeAlpha;
    diffuseColor.rgb=(diffuseColor.rgb*moonSurfaceAlpha+vec3(.34,.46,.45)*moonHazeAlpha)/max(moonAlpha,.0001);
    diffuseColor.a=moonAlpha;
   #endif`);
 };
 sprite.material.customProgramCacheKey=()=> 'plunder-moon-feather-v1';
 sprite.name='moon-backdrop';sprite.userData.imageSource='gradient';
 moonPending=new THREE.TextureLoader().load('./assets/moon.png',texture=>{
  moonPending=null;
  if(disposed){texture.dispose();return;}
  const previous=sprite.material.map;
  sprite.material.map=prepareTexture(texture);sprite.material.needsUpdate=true;
  sprite.userData.imageSource='blender';previous?.dispose();render();
 },undefined,()=>{moonPending?.dispose();moonPending=null;});
 return sprite;
}

function resize(){
 if(!renderer)return;
 const width=innerWidth,height=innerHeight,aspect=width/Math.max(1,height);
 const ratio=Math.min(devicePixelRatio,1,Math.sqrt(1440000/Math.max(1,width*height)));
 renderer.setPixelRatio(ratio);composer.setPixelRatio(ratio);
 const viewHeight=Math.max(3.25,4.8/aspect),viewWidth=viewHeight*aspect;
 renderer.setSize(width,height,false);composer.setSize(width,height);
 camera.left=-viewWidth/2;camera.right=viewWidth/2;camera.top=viewHeight/2;camera.bottom=-viewHeight/2;camera.updateProjectionMatrix();
 if(moon){
  // Upper-right sky, clear of the Lookout card at desktop aspect ratios.
  moon.position.set(viewWidth*(aspect>=1.4?.135:.08),viewHeight*.33,-10).applyQuaternion(camera.quaternion).add(camera.position);
  moon.scale.setScalar(Math.min(viewHeight*.34,viewWidth*.28));
 }
 render();
}
function updateLeaders(){
 if(!pivot||!sourceBox)return;
 pivot.updateMatrixWorld(true);
 for(const[name,uv]of Object.entries(anchors)){
  const point=new THREE.Vector3(sourceBox.min.x+shipSize.x*uv[0],sourceBox.min.y+shipSize.y*uv[1],sourceBox.min.z+shipSize.z*uv[2]).sub(sourceCenter);
  pivot.localToWorld(point).project(camera);
  const x=(point.x*.5+.5)*innerWidth,y=(-point.y*.5+.5)*innerHeight;
  const rect=document.querySelector(`[data-anchor="${name}"]`).getBoundingClientRect();
  const labelX=rect.left>innerWidth*.5?rect.left:rect.right,labelY=rect.top+rect.height*.5;
  const middle=(x+labelX)*.5;
  lines[name].path.setAttribute('d',`M${x},${y} L${middle},${labelY} L${labelX},${labelY}`);
  lines[name].dot.setAttribute('cx',String(x));lines[name].dot.setAttribute('cy',String(y));
 }
}
function render(){
 if(!ready)return;
 if(pivot){pivot.position.y=reduced?0:Math.sin(clock*.37)*.013;pivot.rotation.set(pitch,yaw,reduced?0:Math.sin(clock*.22)*.0035);}
 for(const material of materials)material.emissiveIntensity=material.userData.shipBaseEmission*glow*(reduced?1:1+Math.sin(clock*.58)*.035);
 updateLeaders();composer.render();
}
async function init(){
 try{
  renderer=new THREE.WebGLRenderer({canvas:$('#ship'),antialias:false,powerPreference:'low-power'});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1));renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
  scene=new THREE.Scene();scene.background=new THREE.Color('#050f17');
  camera=new THREE.OrthographicCamera(-3,3,2,-2,.01,100);camera.position.set(1.6,.78,5.5);camera.lookAt(0,.05,0);
  scene.add(new THREE.HemisphereLight(0xbfcfcf,0x0d191c,1.65));
  for(const[color,intensity,position]of [[0xd7e1dc,2.9,[1,3,4]],[0x86b5bc,1.6,[-3,1,-2]],[0xe2bc85,.75,[3,.8,-1]]]){const light=new THREE.DirectionalLight(color,intensity);light.position.set(...position);scene.add(light);}
  moon=createMoon();if(moon)scene.add(moon);
  composer=new EffectComposer(renderer);composer.addPass(new RenderPass(scene,camera));composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth,innerHeight),.28,.3,1.0));composer.addPass(new OutputPass());
  const gltf=await new GLTFLoader().loadAsync('./assets/spectral-pinnace.glb');
  if(disposed){releaseGraph(gltf.scene);return;}
  const ship=gltf.scene;ship.updateMatrixWorld(true);sourceBox=new THREE.Box3().setFromObject(ship);shipSize=sourceBox.getSize(new THREE.Vector3());sourceCenter=sourceBox.getCenter(new THREE.Vector3());
  ship.position.sub(sourceCenter);pivot=new THREE.Group();pivot.add(ship);pivot.scale.setScalar(2.65/shipSize.y);scene.add(pivot);
  ship.traverse(object=>{if(!object.isMesh)return;object.frustumCulled=false;for(const material of Array.isArray(object.material)?object.material:[object.material]){material.userData.shipBaseEmission=material.emissiveIntensity??1;materials.push(material);}});
  // Compile model materials while the compositor animates the mist, then draw
  // the complete postprocessed scene before starting its visible transition.
  if(renderer.compileAsync)await renderer.compileAsync(scene,camera);
  if(disposed)return;
  ready=true;$('#scene-status').textContent='';resize();revealShip();parent.postMessage({type:'plunder:ship-ready'},'*');
  window.__plunderShip={getState:()=>({ready,reduced,paused,glow,time:clock,yaw,pitch,zoom,arrival:document.body.dataset.scene,moon:!!moon,moonSource:moon?.userData.imageSource??'none',waterEffect:false,meshCount:materials.length,triangles:renderer.info.render.triangles,drawCalls:renderer.info.render.calls})};
  raf=requestAnimationFrame(tick);
 }catch(error){if(disposed)return;ready=false;document.body.dataset.scene='error';console.error('Ship scene failed',error);$('#scene-status').textContent='The ship scene could not load. The room buttons are still available.';parent.postMessage({type:'plunder:ship-error'},'*');window.__plunderShip={getState:()=>({ready:false,error:String(error)})};}
}
function tick(now){if(disposed)return;const dt=last?Math.min((now-last)/1000,.05):0;last=now;if(!paused&&!manualPaused&&!reduced&&!document.hidden){clock+=dt;render();}raf=requestAnimationFrame(tick);}
addEventListener('resize',resize);
document.addEventListener('visibilitychange',()=>{last=0;syncArrivalMotion();if(!document.hidden&&arrivalPending)revealShip();});
function releaseGraph(graph){const geometries=new Set(),mats=new Set(),textures=new Set();graph?.traverse(object=>{if(object.geometry)geometries.add(object.geometry);if(object.material)for(const m of Array.isArray(object.material)?object.material:[object.material])mats.add(m);});for(const m of mats)for(const value of Object.values(m))if(value?.isTexture)textures.add(value);for(const t of textures){t.source?.data?.close?.();t.dispose();}for(const m of mats)m.dispose();for(const g of geometries)g.dispose();}
addEventListener('pagehide',()=>{disposed=true;ready=false;cancelArrival?.();cancelArrival=null;clearTimeout(arrivalTimer);cancelAnimationFrame(raf);moonPending?.dispose();moonPending=null;releaseGraph(scene);materials.length=0;for(const pass of composer?.passes??[])pass.dispose?.();composer?.dispose();renderer?.dispose();renderer?.forceContextLoss();});
init();
