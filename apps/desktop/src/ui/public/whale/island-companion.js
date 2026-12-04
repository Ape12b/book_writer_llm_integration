import * as THREE from './vendor/three.module.js';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {applyEnergy, energyUniforms, Wake} from './energy.js';
import {WhaleFlight, FLIGHT, angleDelta, unit, planTrip} from './flight.mjs';

const canvas=document.querySelector('#whale'),flight=new WhaleFlight();
const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'low-power'});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.35));renderer.setClearColor(0,0);
renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.25;
const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-6,6,5,-5,.1,100);
camera.position.set(0,0,30);camera.lookAt(0,0,0);
scene.add(new THREE.HemisphereLight(0xcce8ff,0x30444d,2.2));
const key=new THREE.DirectionalLight(0xe3f3ff,3.0);key.position.set(-3,5,8);scene.add(key);
const rim=new THREE.DirectionalLight(0x72cfec,1.5);rim.position.set(3,1,-4);scene.add(rim);
const origin=new THREE.Vector3(),anchor=new THREE.Group();scene.add(anchor);
const depthMaterial=new THREE.MeshBasicMaterial({colorWrite:false,depthWrite:true,alphaTest:.38,side:THREE.DoubleSide});
const occluder=new THREE.Mesh(new THREE.PlaneGeometry(10,10),depthMaterial);occluder.renderOrder=-2;scene.add(occluder);
const wake=new Wake(scene,240);
const CY=-.9,SLOPE=.68,DEPTH=1.35;
let ready=false,selected=false,paused=false,reduced=false,body,skin,head,mixer,rootBone,texture,alphaImage;
let last=0,clock=0,notifyClock=0,emitClock=0,lastVisits=0,lastMode='orbit',bank=0,history=[],lastHeading=null;
let config=null,loadedUrl=null,viewWidth=12,viewHeight=10,disposed=false,cloudId=0,drawCount=0,dirty=true;
const emitters=[],clouds=[],X=new THREE.Vector3(1,0,0),up=new THREE.Vector3(0,1,0);
const post=(type,data={})=>parent.postMessage({type,...data},'*');
const world=q=>new THREE.Vector3(q[0],CY+SLOPE*q[1],-DEPTH*q[1]).add(origin);
const direction=t=>new THREE.Vector3(t[0],SLOPE*t[1],-DEPTH*t[1]).normalize();
const projected=p=>{const a=p.clone().project(camera);return {x:(a.x+1)/2,y:(1-a.y)/2};};
function status(message){post('storysutra:whale-status',{selected,mode:flight.mode,message});}

function resize(){
 if(!config)return;
 const ppu=config.islandRect.width*innerWidth/10;
 viewWidth=innerWidth/ppu;viewHeight=innerHeight/ppu;
 camera.left=-viewWidth/2;camera.right=viewWidth/2;camera.top=viewHeight/2;camera.bottom=-viewHeight/2;camera.updateProjectionMatrix();
 origin.set((config.islandRect.left+config.islandRect.width/2-.5)*viewWidth,
  (.5-config.islandRect.top-config.islandRect.height/2)*viewHeight,0);
 occluder.position.copy(origin);renderer.setSize(innerWidth,innerHeight,false);
 wake.material.uniforms.pixelRatio.value=renderer.getPixelRatio();
 if(ready){anchor.position.copy(world(flight.pose.p));body.updateMatrixWorld(true);for(const cloud of clouds)cloud.points.position.copy(world(cloud.point));wake.clear();publish();}
 dirty=true;
}
async function configure(value){
 if(!value||!value.islandRect||!Number.isFinite(value.islandRect.width)||value.islandRect.width<=0)return;
 config=value;paused=Boolean(value.paused);reduced=Boolean(value.reduced);resize();
 if(value.islandUrl&&value.islandUrl!==loadedUrl){
  loadedUrl=value.islandUrl;
  try{
   const next=await new THREE.TextureLoader().loadAsync(value.islandUrl);
   if(disposed){next.dispose();return;}texture?.dispose();texture=next;texture.colorSpace=THREE.SRGBColorSpace;
   depthMaterial.map=texture;depthMaterial.needsUpdate=true;dirty=true;
   const c=document.createElement('canvas');c.width=Math.min(512,texture.image.width);c.height=Math.round(texture.image.height*c.width/texture.image.width);
   const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(texture.image,0,0,c.width,c.height);
   try{alphaImage={width:c.width,height:c.height,pixels:ctx.getImageData(0,0,c.width,c.height).data};}catch{alphaImage=null;}
  }catch(error){post('storysutra:whale-error',{message:'The whale’s island outline could not load.'});}
 }
}
function solidAt(x,y){
 if(!config||!alphaImage)return false;
 const r=config.islandRect,u=(x-r.left)/r.width,v=(y-r.top)/r.height;
 if(u<0||u>1||v<0||v>1)return false;
 const ix=Math.min(alphaImage.width-1,Math.floor(u*alphaImage.width)),iy=Math.min(alphaImage.height-1,Math.floor(v*alphaImage.height));
 return alphaImage.pixels[(iy*alphaImage.width+ix)*4+3]>110;
}
function setSelected(value){selected=Boolean(value);dirty=true;status(selected?'Whale selected. Choose a nearby point ahead of it.':'The whale is circling your island.');}
function screenTarget(x,y){return [(x-.5)*viewWidth-origin.x,((.5-y)*viewHeight-origin.y-CY)/SLOPE];}
const raycaster=new THREE.Raycaster();
function pointer(x,y){
 if(!ready||!config||!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1||y<0||y>1)return;
 raycaster.setFromCamera(new THREE.Vector2(x*2-1,1-y*2),camera);
 const hit=raycaster.intersectObject(skin,false)[0];
 if(hit&&!(hit.point.z<0&&solidAt(x,y))){setSelected(!selected);return;}
 if(!selected)return;
 if(reduced){status('Whale motion is paused in display preferences.');return;}
 if(solidAt(x,y)){status('Choose open space around the island.');return;}
 choose(screenTarget(x,y));
}
function choose(target){
 if(!selected||paused||reduced||!ready)return {ok:false,reason:'Select the whale first.'};
 const result=flight.target(target);
 if(!result.ok){status(result.reason);return result;}
 for(const cloud of clouds)if(!cloud.passed)cloud.passed=clock;
 addCloud(target);post('storysutra:whale-target',{target});status('A little mist. Your whale is on its way.');return result;
}
function candidates(){
 const p=flight.pose.p,t=flight.pose.t,r=unit(p),result=[];
 for(const d of [1.2,1.8,2.4])for(const outward of [0,.3,-.3]){
  const point=[p[0]+t[0]*d+r[0]*outward,p[1]+t[1]*d+r[1]*outward];
  if(planTrip({...flight.pose,theta:flight.theta},point).ok)result.push(point);
 }
 return result;
}
function addCloud(point){
 const count=64,positions=new Float32Array(count*3),seeds=new Float32Array(count),sizes=new Float32Array(count);
 for(let i=0;i<count;i++){positions.set([(Math.random()-.5)*.75,(Math.random()-.5)*.30,(Math.random()-.5)*.35],i*3);seeds[i]=Math.random()*100;sizes[i]=22+Math.random()*43;}
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
 geometry.setAttribute('seed',new THREE.BufferAttribute(seeds,1));geometry.setAttribute('size',new THREE.BufferAttribute(sizes,1));
 const material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,depthTest:true,uniforms:{age:{value:0},fade:{value:1},pixelRatio:{value:renderer.getPixelRatio()}},
  vertexShader:`attribute float seed;attribute float size;uniform float age;uniform float pixelRatio;varying float vSeed;void main(){vSeed=seed;vec3 p=position;p.x+=sin(age*.34+seed)*.10;p.y+=sin(age*.42+seed*2.)*.06;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);gl_PointSize=size*pixelRatio;}`,
  fragmentShader:`uniform float age;uniform float fade;varying float vSeed;void main(){vec2 p=gl_PointCoord-.5;float r=length(p*vec2(.8,1.3));float w=sin(p.x*19.+vSeed+age*.5)*sin(p.y*15.-age*.3+vSeed);float a=exp(-r*r*16.)*smoothstep(.0,.45,.5-r)*(.65+.35*w);gl_FragColor=vec4(.63,.82,.91,a*.075*fade);}`});
 const points=new THREE.Points(geometry,material);points.position.copy(world(point));points.frustumCulled=false;scene.add(points);
 clouds.push({id:++cloudId,point:[...point],born:clock,passed:0,points});
 while(clouds.length>3){const cloud=clouds.shift();scene.remove(cloud.points);cloud.points.geometry.dispose();cloud.points.material.dispose();}
}
function updateClouds(){
 for(let i=clouds.length-1;i>=0;i--){const c=clouds[i],age=clock-c.born,fade=c.passed?Math.max(0,1-(clock-c.passed)/3):Math.min(1,age/.8);
  c.points.material.uniforms.age.value=age;c.points.material.uniforms.fade.value=fade;c.points.position.copy(world(c.point));
  if(fade===0&&c.passed){scene.remove(c.points);c.points.geometry.dispose();c.points.material.dispose();clouds.splice(i,1);}
 }
}
function sampleHistory(age){
 const wanted=clock-age;
 for(let i=history.length-1;i>=0;i--)if(history[i].at<=wanted)return history[i];
 return history[0];
}
const spineNames=['DEF_spine_01','DEF_spine_02','DEF_spine_03','DEF_spine_04','DEF_spine_05','DEF_tail_stock_01','DEF_tail_stock_02','DEF_tail_stock_03','DEF_tail_stock_04'];
let spine=[],fins=[];
function animatePose(dt){
 mixer.setTime(clock*.72);rootBone.position.set(0,0,0);rootBone.quaternion.identity();
 const heading=Math.atan2(flight.pose.t[1],flight.pose.t[0]);
 history.push({at:clock,heading});while(history.length>1&&history[1].at<clock-6)history.shift();
 const turn=lastHeading===null?0:angleDelta(heading,lastHeading)/Math.max(dt,.001);lastHeading=heading;
 const desiredBank=THREE.MathUtils.clamp(-turn*.5,-.20,.20);bank=THREE.MathUtils.damp(bank,desiredBank,2.0,dt);
 anchor.position.copy(world(flight.pose.p));anchor.quaternion.setFromUnitVectors(X,direction(flight.pose.t));
 anchor.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(X,bank));
 // Apply small incremental lag bends to the existing animated skeleton, never scaling bones.
 body.position.set(0,0,0);anchor.updateMatrixWorld(true);let previous=heading;
 for(let i=0;i<spine.length;i++){
  const older=sampleHistory(.22+i*.22);if(!older)continue;
  const difference=THREE.MathUtils.clamp(angleDelta(older.heading,previous),-.055,.055);previous=older.heading;
  const parentQ=spine[i].parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  const axis=up.clone().applyQuaternion(parentQ);spine[i].quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis,difference));
  spine[i].updateMatrixWorld(true);
 }
 for(const bone of fins){const side=bone.name.includes('_L_')?1:-1;bone.rotation.y+=side*bank*.20;}
 body.updateMatrixWorld(true);skin.skeleton.update();
 // The nose follows the path; the body and tail follow behind it instead of sliding their centre to the target.
 const localHead=body.worldToLocal(head.getWorldPosition(new THREE.Vector3()));body.position.copy(localHead).multiplyScalar(-1.85);
 body.updateMatrixWorld(true);skin.skeleton.update();
 energyUniforms.uTime.value=clock;energyUniforms.uEnergy.value=selected?.24:.10;energyUniforms.uGold.value=.6;energyUniforms.uFlow.value=1.1;
 emitClock+=dt;if(dt>0&&emitClock>.10){for(const index of emitters)wake.emit(skin.getVertexPosition(index,new THREE.Vector3()).applyMatrix4(skin.matrixWorld),'mist');emitClock=0;}
 wake.update(dt,.65);updateClouds();
 if(flight.visits!==lastVisits){lastVisits=flight.visits;const c=clouds.find(c=>!c.passed);if(c)c.passed=clock;status('Through the mist. Returning to the island’s orbit.');}
 if(flight.mode!==lastMode){if(flight.mode==='orbit')status(selected?'Back in orbit. Choose another point ahead.':'The whale is circling your island.');lastMode=flight.mode;}
}
function publish(){
 if(!ready)return;
 const nose=projected(anchor.position),tail=projected(world(flight.pose.p).addScaledVector(direction(flight.pose.t),-1.85));
 post('storysutra:whale-position',{nose,tail,selected,mode:flight.mode});
}
async function init(){
 try{
  const gltf=await new GLTFLoader().loadAsync('./assets/whale.glb');if(disposed)return;
  body=gltf.scene;anchor.add(body);body.scale.setScalar(1.85);
  skin=body.getObjectByProperty('isSkinnedMesh',true);head=body.getObjectByName('DEF_head');rootBone=body.getObjectByName('Whale_Web_Root');
  if(!skin||!head||!rootBone)throw Error('The bundled whale skeleton is incomplete.');
  applyEnergy(skin);skin.frustumCulled=false;skin.boundingSphere=new THREE.Sphere(new THREE.Vector3(),4);
  mixer=new THREE.AnimationMixer(body);mixer.clipAction(gltf.animations[0]).play();
  spine=spineNames.map(name=>body.getObjectByName(name)).filter(Boolean);
  fins=['DEF_pectoral_L_01','DEF_pectoral_L_02','DEF_pectoral_R_01','DEF_pectoral_R_02'].map(name=>body.getObjectByName(name));
  const targets=[[.0762,-.1216,-.289],[.0623,-.126,.289],[-.418,.013,-.125],[-.417,.013,.125]],vertices=skin.geometry.attributes.position;
  for(const p of targets){let best=0,distance=Infinity;for(let i=0;i<vertices.count;i++){const d=(vertices.getX(i)-p[0])**2+(vertices.getY(i)-p[1])**2+(vertices.getZ(i)-p[2])**2;if(d<distance){distance=d;best=i;}}emitters.push(best);}
  ready=true;animatePose(0);resize();publish();post('storysutra:whale-ready');requestAnimationFrame(tick);
 }catch(error){console.error(error);post('storysutra:whale-error',{message:'The whale could not load. Return to the hub to try again.'});}
}
function tick(now){
 if(disposed)return;const dt=Math.min(.05,(now-(last||now))/1000);last=now;
 const active=ready&&config&&!paused&&!reduced&&!document.hidden;
 if(active){clock+=dt;flight.update(dt);animatePose(dt);}
 if(ready&&config&&!document.hidden&&(active||dirty)){renderer.render(scene,camera);drawCount++;dirty=false;notifyClock+=dt;if(notifyClock>.08){notifyClock=0;publish();}}
 requestAnimationFrame(tick);
}
addEventListener('message',event=>{
 if(event.source!==parent||!event.data||typeof event.data.type!=='string')return;
 const d=event.data;
 if(d.type==='storysutra:whale-config')void configure(d.config);
 else if(d.type==='storysutra:whale-pointer')pointer(d.x,d.y);
 else if(d.type==='storysutra:whale-select')setSelected(d.selected);
 else if(d.type==='storysutra:whale-key'&&selected){
  if(d.key==='Escape'){setSelected(false);return;}
  // A keyboard destination is a forward, outward point, checked by the same planner as a mouse click.
  if(d.key==='Enter'||d.key===' '){
   const target=candidates()[0];if(target)choose(target);else status('Keep following the whale; a gentle destination will open up ahead.');
  }
 }
});
addEventListener('resize',resize);
addEventListener('visibilitychange',()=>{dirty=true;last=performance.now();});
addEventListener('pagehide',()=>{disposed=true;wake.clear();renderer.dispose();renderer.forceContextLoss();});
function measureOcclusion(){
 const size=renderer.getDrawingBufferSize(new THREE.Vector2()),pixels=new Uint8Array(size.x*size.y*4),gl=renderer.getContext();
 const count=()=>{renderer.render(scene,camera);gl.readPixels(0,0,size.x,size.y,gl.RGBA,gl.UNSIGNED_BYTE,pixels);let total=0;for(let i=3;i<pixels.length;i+=4)if(pixels[i]>2)total++;return total;};
 const visible=occluder.visible;occluder.visible=true;const withOcclusion=count();occluder.visible=false;const withoutOcclusion=count();occluder.visible=visible;renderer.render(scene,camera);
 return {withOcclusion,withoutOcclusion};
}
window.__islandWhale={getState:()=>({...flight.snapshot(),ready,selected,paused,reduced,clock,bank,
 nose:ready?projected(anchor.position):null,tail:ready?projected(world(flight.pose.p).addScaledVector(direction(flight.pose.t),-1.85)):null,
 head:head?.getWorldPosition(new THREE.Vector3()).toArray(),anchor:anchor.position.toArray(),outlineLoaded:Boolean(texture),behindIsland:anchor.position.z<0&&solidAt(projected(anchor.position).x,projected(anchor.position).y),
 clouds:clouds.map(c=>({point:c.point,passed:Boolean(c.passed)})),drawCount,skinVertices:skin?.geometry.attributes.position.count,
 particles:wake.live.length,drawCalls:renderer.info.render.calls,gpuResources:{...renderer.info.memory},
 boneQuaternions:spine.map(b=>b.quaternion.toArray())}),
 // These use the same guarded commands as the host's accessible controls.
 select:setSelected,chooseTarget:choose,projectTarget:p=>projected(world(p)),screenTarget,measureOcclusion,
 getCandidates:candidates};
post('storysutra:whale-frame');init();
