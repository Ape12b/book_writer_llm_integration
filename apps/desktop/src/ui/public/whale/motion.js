import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
const $=s=>document.querySelector(s),clamp=x=>Math.min(1,Math.max(0,x)),smooth=x=>{x=clamp(x);return x*x*(3-2*x)},mix=(a,b,t)=>a+(b-a)*t;
const params=new URLSearchParams(location.search);if(params.has('capture'))document.body.classList.add('capture');
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
let config,lettering,renderer,scene,camera,model,mixer,action,materials=[],ready=false,playing=!reduced,time=0,last=0,paths=[];
const canvas=$('#whale');
function whaleTransform(t){
 let x=-2.9+1.32*t,y=-.43+.045*Math.sin(t*.75),z=0,yaw=-.16,roll=.045+.025*Math.sin(t*.65),scale=config.whaleScale,opacity=1;
 if(t>5.2){const u=smooth((t-5.2)/2.0);x=mix(3.964,2.0,u);y=mix(-.43,.12,u);z=mix(0,-1.4,u);yaw=mix(-.16,-2.1,u);roll=mix(.045,.13,u);scale=mix(config.whaleScale,2.0,u);
  if(t>7.2){const v=smooth((t-7.2)/2.8);x=mix(2,3.9,v);y=mix(.12,.52,v);z=mix(-1.4,-3.0,v);yaw=mix(-2.1,-3.55,v);scale=mix(2,1.35,v);opacity=1-smooth((t-8.0)/1.8)}
 }
 return {x,y,z,yaw,roll,scale,opacity};
}
function letteringAt(t){
 paths.forEach((p,i)=>{const progress=smooth((t-config.titleStart-i*config.letterStagger)/config.letterDrawDuration);p.style.strokeDashoffset=1-progress;p.style.strokeOpacity=1-smooth((progress-.72)/.28)*.45;p.style.fillOpacity=smooth((progress-.36)/.64)});
 const a=smooth((t-config.buttonStart)/.9);$('#enter').style.opacity=a;$('#enter').style.translate=`0 ${(1-a)*8}px`;$('#enter').disabled=a<.9;
}
function resize(){const w=innerWidth,h=innerHeight,aspect=w/h;renderer.setSize(w,h,false);const halfH=aspect<1?2.0:1.295;camera.left=-halfH*aspect;camera.right=halfH*aspect;camera.top=halfH;camera.bottom=-halfH;camera.updateProjectionMatrix()}
function setTime(t){
 time=Math.max(0,Math.min(config.duration,t));const visualTime=reduced?config.duration:time;letteringAt(visualTime);
 if(model){const p=whaleTransform(time);if(reduced){Object.assign(p,{x:0,y:-.7,z:0,yaw:-.15,roll:.025,scale:2.4,opacity:1})}
  model.position.set(p.x,p.y,p.z);model.rotation.set(0,p.yaw,p.roll);model.scale.setScalar(p.scale);for(const m of materials)m.opacity=p.opacity;
  mixer.setTime(reduced?0:time*config.swimSpeed);model.updateMatrixWorld(true);
 }
 $('#timeline').value=time;$('#time').value=time.toFixed(1)+'s';renderer?.render(scene,camera);
}
function restart(){document.body.classList.remove('entered');playing=true;$('#play').textContent='Pause';setTime(0);last=performance.now()}
async function init(){
 try{
 [config,lettering]=await Promise.all([fetch('./motion-config.json').then(r=>r.json()),fetch('./assets/lettering.json').then(r=>r.json())]);
 const svg=$('#title');svg.setAttribute('viewBox',`0 0 ${lettering.width} ${lettering.height}`);
 lettering.letters.forEach((letter,i)=>{const p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d',letter.path);p.setAttribute('pathLength','1');p.dataset.letter=letter.char;svg.append(p);paths.push(p)});
 renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'high-performance'});renderer.setPixelRatio(Math.min(devicePixelRatio,1.75));renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.35;
 scene=new THREE.Scene();camera=new THREE.OrthographicCamera(-2.3,2.3,1.295,-1.295,.01,100);camera.position.set(0,.13,7);camera.lookAt(0,0,0);
 scene.add(new THREE.HemisphereLight(0xc7e4eb,0x11232b,2.6));const key=new THREE.DirectionalLight(0xe7f6ff,3.5);key.position.set(1,3,5);scene.add(key);const rim=new THREE.DirectionalLight(0xe2c08a,1.2);rim.position.set(-3,1,-2);scene.add(rim);
 const gltf=await new GLTFLoader().loadAsync('./assets/whale.glb',e=>{if(e.total)$('#load').textContent=`Preparing your passage… ${Math.round(e.loaded/e.total*100)}%`});model=gltf.scene;scene.add(model);
 model.traverse(o=>{if(o.isMesh){const list=Array.isArray(o.material)?o.material:[o.material];list.forEach(m=>{m.transparent=true;m.depthWrite=true;materials.push(m)})}});
 mixer=new THREE.AnimationMixer(model);action=mixer.clipAction(THREE.AnimationClip.findByName(gltf.animations,'Slow_Swim'));action.play();
 resize();addEventListener('resize',()=>{resize();setTime(time)});ready=true;$('#load').hidden=true;setTime(params.has('t')?Number(params.get('t')):0);
 if(params.has('t')||params.has('capture'))playing=false;
 window.__storysutra={ready:true,seek:setTime,replay:restart,pause:()=>playing=false,play:()=>{playing=true;last=performance.now()},getState:()=>({time,playing,config:{...config},transform:whaleTransform(time)}),duration:config.duration};
 requestAnimationFrame(tick);
 }catch(error){console.error(error);$('#load').hidden=true;$('#error').hidden=false;$('#error').textContent='The introduction could not load. Please reload to try again.';window.__storysutra={ready:false,error:String(error)}}
}
function tick(now){if(!last)last=now;if(playing&&ready){setTime(time+Math.min((now-last)/1000,.1));if(time>=config.duration){playing=false;$('#play').textContent='Play'}}last=now;requestAnimationFrame(tick)}
$('#toggle').onclick=()=>{const open=$('#tools').hidden;$('#tools').hidden=!open;$('#toggle').setAttribute('aria-expanded',String(open))};
$('#play').onclick=()=>{playing=!playing;$('#play').textContent=playing?'Pause':'Play';last=performance.now();if(playing&&time>=config.duration)setTime(0)};
$('#restart').onclick=restart;$('#replay-small').onclick=restart;
$('#timeline').oninput=e=>{playing=false;$('#play').textContent='Play';setTime(Number(e.target.value))};
$('#rate').oninput=e=>{config.swimSpeed=Number(e.target.value);$('#rate-value').value=config.swimSpeed.toFixed(2);setTime(time)};
$('#title-time').oninput=e=>{config.titleStart=Number(e.target.value);$('#title-value').value=config.titleStart.toFixed(2)+'s';setTime(time)};
$('#enter').onclick=()=>{playing=false;document.body.classList.add('entered');dispatchEvent(new CustomEvent('storysutra:enter',{detail:{time}}))};
init();
