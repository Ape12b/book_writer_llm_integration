import * as THREE from './vendor/three.module.js';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {applyEnergy,energyUniforms,Wake} from './energy.js';
import {SwimRound,bodyAxes,heading} from './swim-physics.mjs';
import {SPINE_LIMITS,spinePose} from './swim-articulation.mjs';

const idle=new URLSearchParams(location.search).has('idle'),round=new SwimRound();
const renderer=new THREE.WebGLRenderer({canvas:document.querySelector('#swim'),alpha:true,antialias:true,powerPreference:'low-power'});
renderer.setPixelRatio(Math.min(devicePixelRatio,idle?1.2:1.5));renderer.setClearColor(0,0);
renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.1;
const scene=new THREE.Scene();if(!idle)scene.fog=new THREE.FogExp2(0x142439,.012);
const camera=idle?new THREE.OrthographicCamera(-2,2,1.2,-1.2,.1,100):new THREE.PerspectiveCamera(44,1,.1,160);
scene.add(new THREE.HemisphereLight(0xb9e1f2,0x182333,2));
const light=new THREE.DirectionalLight(0xe4f2ff,2.5);light.position.set(-3,7,6);scene.add(light);
const rim=new THREE.DirectionalLight(0x4ca6d1,2);rim.position.set(4,2,-8);scene.add(rim);
const actor=new THREE.Group();scene.add(actor);const wake=new Wake(scene,idle?0:180);
let body,skin,rootBone,rootRest,ready=false,last=0,visualTime=0,notify=0,paused=false,reduced=false,dirty=true,disposed=false;
let fins=[],tailBones=[],emitters=[],emission=0,latest,frames=0;
let spine=[],head,rest=[],articulation,midBodySamples=[];
const ringObjects=new Map(),post=(type,data={})=>parent.postMessage({type,...data},'*');
const X=new THREE.Vector3(1,0,0),Y=new THREE.Vector3(0,1,0),Z=new THREE.Vector3(0,0,1);
const vector=p=>new THREE.Vector3(p.x,p.y,p.z);
const cameraTarget=new THREE.Vector3(),cameraLocation=new THREE.Vector3();
let cameraReady=false;

function resize(){const w=innerWidth,h=innerHeight;renderer.setSize(w,h,false);
 if(idle){camera.top=1.15;camera.bottom=-1.15;camera.left=-1.15*w/h;camera.right=1.15*w/h;}
 else camera.aspect=w/h;camera.updateProjectionMatrix();wake.material.uniforms.pixelRatio.value=renderer.getPixelRatio();dirty=true;}
function materialForRing(){return new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,
 uniforms:{time:{value:0},opacity:{value:1},pixelRatio:{value:renderer.getPixelRatio()},success:{value:0}},
 vertexShader:`attribute float size;attribute float seed;uniform float time;uniform float pixelRatio;uniform float success;varying float vSeed;void main(){vSeed=seed;vec3 p=position;p.xy*=1.+success*.3;p.x+=sin(time*.8+seed)*.025;p.y+=cos(time*.6+seed)*.025;vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;gl_PointSize=clamp(size*pixelRatio*18./max(5.,-mv.z),1.,32.);}`,
 fragmentShader:`uniform float time;uniform float opacity;varying float vSeed;void main(){vec2 p=gl_PointCoord-.5;float r=length(p);float core=exp(-r*r*80.);float rays=pow(max(0.,1.-abs(p.x)*30.),2.)*exp(-abs(p.y)*8.)+pow(max(0.,1.-abs(p.y)*30.),2.)*exp(-abs(p.x)*8.);float glow=exp(-r*r*15.)*.13;float pulse=.8+.2*sin(time*1.1+vSeed);gl_FragColor=vec4(1.,.71,.19,(core+rays*.42+glow)*opacity*pulse);}`});}
function makeRing(gate){
 const group=new THREE.Group();group.position.copy(vector(gate.center));group.quaternion.setFromUnitVectors(Z,vector(gate.normal));
 const geometry=new THREE.BufferGeometry(),count=reduced?150:340,positions=[],seeds=[],sizes=[];
 for(let i=0;i<count;i++){const angle=i/count*Math.PI*2,radius=gate.radius+(Math.random()-.5)*.19;positions.push(Math.cos(angle)*radius,Math.sin(angle)*radius,(Math.random()-.5)*.10);seeds.push(Math.random()*90);sizes.push(Math.random()<.12?11+Math.random()*7:3+Math.random()*5);}
 geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute('seed',new THREE.Float32BufferAttribute(seeds,1));geometry.setAttribute('size',new THREE.Float32BufferAttribute(sizes,1));
 const sparkles=new THREE.Points(geometry,materialForRing());sparkles.frustumCulled=false;group.add(sparkles);
 const hoop=new THREE.Mesh(new THREE.TorusGeometry(gate.radius,.018,5,100),new THREE.MeshBasicMaterial({color:0xe7af48,transparent:true,opacity:.22,depthWrite:false}));group.add(hoop);scene.add(group);
 ringObjects.set(gate.id,{group,sparkles,hoop});
}
function updateRings(state){
 for(const gate of state.gates){if(!ringObjects.has(gate.id))makeRing(gate);const item=ringObjects.get(gate.id);
  const ended=gate.ended===null?0:Math.min(1,(state.elapsed-gate.ended)/1.3),birth=Math.min(1,(state.elapsed-gate.born)/.65);
  item.sparkles.material.uniforms.time.value=visualTime;item.sparkles.material.uniforms.opacity.value=(1-ended)*(gate.status==='miss'?.25:1)*birth;
  item.sparkles.material.uniforms.success.value=gate.status==='hit'?ended:0;item.hoop.material.opacity=.20*(1-ended)*birth;
 }
 for(const [id,item]of ringObjects)if(!state.gates.some(g=>g.id===id)){
  scene.remove(item.group);item.group.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});ringObjects.delete(id);
 }
}
let stars;
function makeStars(){
 if(idle)return;const positions=[],colors=[];for(let i=0;i<180;i++){positions.push((Math.random()-.5)*75,(Math.random()-.5)*30,(Math.random()-.5)*90);colors.push(...(i%5===0?[.7,.51,.25]:[.15,.29,.4]));}
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
 stars=new THREE.Points(geometry,new THREE.PointsMaterial({size:.055,vertexColors:true,transparent:true,opacity:.7,depthWrite:false}));scene.add(stars);
}
function rotateBone(bone,axis,angle){const parentQ=bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();bone.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis.clone().applyQuaternion(parentQ),angle));bone.updateMatrixWorld(true);}
function pose(dt){
 const state=round.snapshot(),axes=bodyAxes(state.yaw,state.pitch,state.roll),f=vector(axes.f),right=vector(axes.r),up=vector(axes.u);
 // Start from the true inverse-bind rest pose every frame: no baked wave plus additive over-bending.
 for(const item of rest){item.bone.position.copy(item.position);item.bone.quaternion.copy(item.quaternion);item.bone.scale.copy(item.scale);}
 actor.position.copy(vector(state.position));actor.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(f,up,right));
 actor.updateMatrixWorld(true);
 articulation=spinePose(state);
 rotateBone(head,right,articulation.headPitch);
 for(let i=0;i<spine.length;i++){
  const joint=articulation.joints[i];rotateBone(spine[i],up,joint.yaw);rotateBone(spine[i],right,joint.pitch);rotateBone(spine[i],f,joint.twist);
 }
 for(const bone of fins){const side=bone.name.includes('_L_')?-1:1;
  rotateBone(bone,f,state.rollDemand*.35-side*state.elevator*.18);
  rotateBone(bone,right,state.elevator*.30);
 }
 body.updateMatrixWorld(true);skin.skeleton.update();
 energyUniforms.uTime.value=visualTime;energyUniforms.uEnergy.value=.12;energyUniforms.uGold.value=.7;energyUniforms.uFlow.value=1;
 const p=vector(state.position);
 if(idle){camera.position.copy(p).addScaledVector(right,-6).addScaledVector(f,-.5).addScaledVector(Y,1.35);camera.lookAt(p);}
 else{
  const compact=innerHeight<750;
  // Follow position but keep a level horizon; pitch influences the view gently, not as a rigid cockpit.
  const horizontal=vector(heading(state.yaw)),viewForward=vector(heading(state.yaw,state.pitch*.28));
  const desired=p.clone().addScaledVector(horizontal,compact?-8.6:-8).addScaledVector(Y,2.7),look=p.clone().addScaledVector(viewForward,compact?4.5:5).addScaledVector(Y,.2);
  const blend=cameraReady?1-Math.exp(-dt*3):1;cameraLocation.lerp(desired,blend);cameraTarget.lerp(look,blend);camera.position.copy(cameraLocation);camera.lookAt(cameraTarget);cameraReady=true;
  stars.position.copy(p);updateRings(state);
  emission+=dt;if(emission>.12&&dt>0){for(const index of emitters)wake.emit(skin.getVertexPosition(index,new THREE.Vector3()).applyMatrix4(skin.matrixWorld),'mist');emission=0;}
  wake.update(dt,.45);
 }
 latest=state;
}
function sendState(){if(idle)return;post('storysutra:swim-state',{state:round.snapshot()});}
function start(){if(!ready)return;round.start();visualTime=0;cameraReady=false;wake.clear();for(const item of ringObjects.values()){scene.remove(item.group);item.group.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});}ringObjects.clear();pose(0);dirty=true;sendState();}
function pause(){round.pause();dirty=true;sendState();}
function resume(){round.resume();last=performance.now();dirty=true;sendState();}
addEventListener('message',e=>{
 if(e.source!==parent||!e.data)return;const data=e.data;
 if(data.type==='storysutra:swim-config'){paused=Boolean(data.paused);reduced=Boolean(data.reduced);dirty=true;}
 else if(data.type==='storysutra:swim-start')start();
 else if(data.type==='storysutra:swim-pause')pause();
 else if(data.type==='storysutra:swim-resume')resume();
 else if(data.type==='storysutra:swim-controls')round.setControls(data.controls??{});
});
addEventListener('resize',resize);addEventListener('visibilitychange',()=>{if(document.hidden&&!idle&&round.phase==='running')pause();last=performance.now();dirty=true;});
addEventListener('pagehide',()=>{disposed=true;round.setControls({left:false,right:false,up:false,down:false,tail:false});renderer.dispose();renderer.forceContextLoss();});
async function init(){try{
 const gltf=await new GLTFLoader().loadAsync('./assets/whale.glb');if(disposed)return;body=gltf.scene;actor.add(body);body.scale.setScalar(3.72);body.position.x=-.12;
 skin=body.getObjectByProperty('isSkinnedMesh',true);rootBone=body.getObjectByName('Whale_Web_Root');skin.frustumCulled=false;applyEnergy(skin);
 skin.skeleton.pose();rootRest=rootBone.quaternion.clone();
 rest=skin.skeleton.bones.map(bone=>({bone,position:bone.position.clone(),quaternion:bone.quaternion.clone(),scale:bone.scale.clone()}));
 spine=SPINE_LIMITS.names.map(name=>body.getObjectByName(name));head=body.getObjectByName('DEF_head');
 fins=['DEF_pectoral_L_01','DEF_pectoral_R_01'].map(name=>body.getObjectByName(name));
 tailBones=['DEF_tail_stock_02','DEF_tail_stock_03','DEF_tail_stock_04'].map(name=>body.getObjectByName(name));
 body.updateMatrixWorld(true);skin.skeleton.update();
 const points=skin.geometry.attributes.position;
 const midCandidates=[];for(let i=0;i<points.count;i++)if(points.getX(i)>-.14&&points.getX(i)<.26&&Math.abs(points.getZ(i))<.08)midCandidates.push(i);
 const step=Math.max(1,Math.floor(midCandidates.length/64));
 for(let i=0;i<midCandidates.length&&midBodySamples.length<64;i+=step){const index=midCandidates[i];midBodySamples.push({index,neutral:skin.getVertexPosition(index,new THREE.Vector3()).clone()});}
 for(const target of [[.08,-.12,-.289],[.08,-.12,.289],[-.42,.01,0]]){
  let best=0,distance=Infinity;for(let i=0;i<points.count;i++){const d=(points.getX(i)-target[0])**2+(points.getY(i)-target[1])**2+(points.getZ(i)-target[2])**2;if(d<distance){distance=d;best=i;}}emitters.push(best);
 }
 makeStars();if(idle)round.start();ready=true;resize();pose(0);post('storysutra:swim-ready',{idle});sendState();requestAnimationFrame(tick);
 }catch(e){console.error(e);post('storysutra:swim-error',{message:'The whale could not load. Return to the hub and try again.'});}}
function tick(now){if(disposed)return;const elapsed=Math.max(0,(now-(last||now))/1000);last=now;
 const active=ready&&!paused&&!document.hidden&&(idle?!reduced:round.phase==='running');
 if(active){if(idle)round.integrate(Math.min(elapsed,.05));else round.tick(elapsed);visualTime+=Math.min(elapsed,.1);pose(Math.min(elapsed,.1));dirty=true;notify+=elapsed;if(notify>.10||round.phase==='finished'){notify=0;sendState();}}
 if(ready&&!document.hidden&&dirty){renderer.render(scene,camera);frames++;dirty=false;}
 requestAnimationFrame(tick);}
function midBodyDeformation(){
 let squared=0,max=0,ySum=0;
 for(const sample of midBodySamples){const deformed=skin.getVertexPosition(sample.index,new THREE.Vector3()),d=deformed.distanceTo(sample.neutral)*body.scale.x;squared+=d*d;max=Math.max(max,d);ySum+=(deformed.y-sample.neutral.y)*body.scale.x;}
 return {samples:midBodySamples.length,meanY:ySum/Math.max(1,midBodySamples.length),rms:Math.sqrt(squared/Math.max(1,midBodySamples.length)),max};
}
// Read-only visual QA: isolate the actual skinned pose in profile, then restore the game view.
function poseInspection(){
 const p=vector(round.position),r=new THREE.Vector3(Math.cos(round.yaw),0,Math.sin(round.yaw));
 const inspection=new THREE.PerspectiveCamera(36,innerWidth/innerHeight,.1,100);
 inspection.position.copy(p).addScaledVector(r,7).addScaledVector(Y,1.3);inspection.lookAt(p);
 const others=scene.children.filter(o=>o!==actor&&!o.isLight).map(o=>({o,visible:o.visible}));
 const color=renderer.getClearColor(new THREE.Color()),alpha=renderer.getClearAlpha();
 try{for(const item of others)item.o.visible=false;renderer.setClearColor(0x112033,1);renderer.render(scene,inspection);return renderer.domElement.toDataURL('image/png');}
 finally{for(const item of others)item.o.visible=item.visible;renderer.setClearColor(color,alpha);renderer.render(scene,camera);}
}
window.__whaleSwim={getPoseInspection:poseInspection,getBodyScreenBounds:()=>{
 const bounds={left:Infinity,top:Infinity,right:-Infinity,bottom:-Infinity};
 for(let i=0;i<skin.geometry.attributes.position.count;i++){
  const p=skin.getVertexPosition(i,new THREE.Vector3()).applyMatrix4(skin.matrixWorld).project(camera);
  const x=(p.x+1)*innerWidth/2,y=(1-p.y)*innerHeight/2;
  bounds.left=Math.min(bounds.left,x);bounds.right=Math.max(bounds.right,x);bounds.top=Math.min(bounds.top,y);bounds.bottom=Math.max(bounds.bottom,y);
 }return bounds;
},getState:()=>({ready,idle,paused,reduced,frames,...round.snapshot(),vertices:skin?.geometry.attributes.position.count,
 rig:{root:rootBone?.quaternion.toArray(),up:Y.clone().applyQuaternion(actor.quaternion).toArray(),fins:fins.map(b=>b.quaternion.toArray()),tail:tailBones.map(b=>b.quaternion.toArray()),
  articulation,midBody:midBodyDeformation(),spine:spine.map(b=>({name:b.name,angle:b.quaternion.angleTo(rest.find(item=>item.bone===b).quaternion),length:b.position.length(),restLength:rest.find(item=>item.bone===b).position.length()}))},resources:{rings:ringObjects.size,particles:wake.live.length,drawCalls:renderer.info.render.calls,...renderer.info.memory}})};
post('storysutra:swim-frame',{idle});init();
