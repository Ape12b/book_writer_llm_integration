import * as THREE from './vendor/three.module.js';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {EffectComposer} from './vendor/postprocessing/EffectComposer.js';
import {RenderPass} from './vendor/postprocessing/RenderPass.js';
import {UnrealBloomPass} from './vendor/postprocessing/UnrealBloomPass.js';
import {OutputPass} from './vendor/postprocessing/OutputPass.js';
import {applyEnergy,energyUniforms,Wake} from './energy.js';
import {Soundscape} from './sound.js';
import {createShipSketch} from './intro.js';
const $=s=>document.querySelector(s),clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x)),smooth=x=>{x=clamp(x);return x*x*(3-2*x)};
const companion=new URLSearchParams(location.search).has('companion');
const meditation=new URLSearchParams(location.search).has('meditation');
const reduced=new URLSearchParams(location.search).has('still')||matchMedia('(prefers-reduced-motion:reduce)').matches,params=new URLSearchParams(location.search);
const introMode=params.has('intro')&&!companion&&!meditation;
let shipSketch;
if(introMode){
 document.body.classList.add('intro-mode');document.title='Prose & Plunder · Board the ship';
 $('#ocean').setAttribute('aria-label','The original luminous whale swims around an appearing gold engraving of a pirate ship.');
 $('h1.sr').textContent='Prose & Plunder';
 if(window.parent!==window)document.body.classList.add('embedded-intro');
}
if(params.has('capture'))document.body.classList.add('capture');
let renderer,scene,camera,composer,bloom,model,mixer,skin,clip,duration=24.166667,ready=false,started=false,playing=false,time=0,last=0,emitClock=0,nextEmission=.05,word,trail,tip,dust,background,posterTime=6.0;
const atmosphereDefaults=Object.freeze({pace:.7,energy:.1,gold:.8,flow:1.45,mist:.9,music:.48,calls:.32});
const settings={...atmosphereDefaults},preferenceKey='storysutra.atmosphere.v1';
try{const saved=JSON.parse(localStorage.getItem(preferenceKey)||'{}');for(const id of Object.keys(settings)){const input=$('#'+id),value=saved[id];if(typeof value==='number'&&Number.isFinite(value))settings[id]=clamp(value,Number(input.min),Number(input.max));}}catch{}
function saveAtmosphere(){try{localStorage.setItem(preferenceKey,JSON.stringify(settings))}catch{}}
function showAtmosphere(){for(const id of Object.keys(settings)){$('#'+id).value=settings[id];$('#'+id+'-value').value=['pace','flow'].includes(id)?settings[id].toFixed(2)+'×':Math.round(settings[id]*100)+'%';}}
const sound=new Soundscape();sound.mute(true);sound.loaded.catch(()=>{});let wake,emitters=[],lastEmitters=[],fps=60,frameCount=0,fpsClock=0;
let lastTitleReveal=-1;
function publishTitleReveal(progress){
 if(companion||meditation||window.parent===window)return;
 const value=Math.round(clamp(progress)*1000)/1000;
 if(value===lastTitleReveal)return;
 lastTitleReveal=value;
 window.parent.postMessage({type:'storysutra:title-reveal',progress:value},'*');
}
function makeWord(){
 const canvas=document.createElement('canvas');canvas.width=2048;canvas.height=512;const c=canvas.getContext('2d');c.font=introMode?'400 190px Georgia':'300 190px Outfit';c.textAlign='center';c.textBaseline='middle';c.fillStyle='white';const title=introMode?'Prose & Plunder':'Prose & Plunder';c.fillText(title,1024,252);const measure=c.measureText(title).width;
 const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
 const material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{map:{value:texture},reveal:{value:1.5},intro:{value:20}},vertexShader:`varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,fragmentShader:`uniform sampler2D map;uniform float reveal;uniform float intro;varying vec2 v;void main(){float alpha=texture2D(map,v).a*(1.-smoothstep(reveal-.003,reveal+.003,v.x));float pulse=exp(-pow((v.x-reveal)/.025,2.))*2.;gl_FragColor=vec4(vec3(1.,.70,.38)*(1.0+pulse),alpha);}`});
 word=new THREE.Mesh(new THREE.PlaneGeometry(2.35*2048/measure,2.35*512/measure),material);word.position.set(0,.15,-.5);word.userData.textBounds=[.5-measure/4096,.5+measure/4096];scene.add(word);
 if(introMode)word.quaternion.copy(camera.quaternion);
}
function makeTrail(){
 const points=[[-1.7,1.1,-.35],[-.8,1.2,-.35],[-.5,.75,-.35],[-1.2,.4,-.35],[-1.1,.12,-.35],[-.55,-.20,-.35],[0,-.14,-.35],[.55,.4,-.35],[1.25,.75,-.35]].map(p=>new THREE.Vector3(...p));
 const path=new THREE.CatmullRomCurve3(points);const material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,uniforms:{head:{value:0},length:{value:.43},opacity:{value:0},time:{value:0},seed:{value:0}},vertexShader:`varying float u;uniform float time;uniform float seed;void main(){u=uv.x;vec3 p=position;p.x+=.009*sin(u*110.+time*.7+seed*5.)+.005*sin(u*223.-time*1.4+seed);p.y+=.011*cos(u*88.-time*.9+seed*3.);p.z+=.012*sin(u*73.+time*.6+seed*2.);gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,fragmentShader:`uniform float head;uniform float length;uniform float opacity;uniform float time;uniform float seed;varying float u;void main(){if(u>head||u<head-length)discard;float age=clamp((u-head+length)/length,0.,1.);float noise=.5+.5*sin(u*197.+seed*21.-time*.7)*sin(u*83.+time*.4+seed);float broken=smoothstep(.15,.72,noise);gl_FragColor=vec4(vec3(2.5,1.5,.55),pow(age,.9)*broken*opacity*.42);}`});trail=new THREE.Mesh(new THREE.TubeGeometry(path,240,.0028,5,false),material);trail.userData.path=path;
 for(let i=1;i<3;i++){const m=material.clone();m.uniforms={...material.uniforms,seed:{value:i}};trail.add(new THREE.Mesh(trail.geometry,m));}
 scene.add(trail);tip=new THREE.Mesh(new THREE.SphereGeometry(.010,10,8),new THREE.MeshBasicMaterial({color:new THREE.Color(5,3.2,1.3)}));tip.visible=false;scene.add(tip);
}
function makeBackground(texture){
 const material=new THREE.ShaderMaterial({depthWrite:false,uniforms:{map:{value:texture},time:{value:0}},vertexShader:`varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,fragmentShader:`uniform sampler2D map;uniform float time;varying vec2 v;void main(){vec3 base=texture2D(map,v).rgb;float ray=pow(max(0.,1.-length((v-vec2(.5,1.1))*vec2(1.7,1.))),3.);float n=sin(v.x*17.+v.y*8.+time*.04)*sin(v.y*21.-time*.03);gl_FragColor=vec4(base*.8+vec3(.006,.018,.026)*ray+vec3(.001,.003,.005)*n,1.);}`});background=new THREE.Mesh(new THREE.PlaneGeometry(1,1),material);background.renderOrder=-10;scene.add(background);
 const positions=[],sizes=[];for(let i=0;i<180;i++){positions.push((Math.random()-.5)*8,(Math.random()-.5)*5,-1-Math.random()*5);sizes.push(.5+Math.random()*2);}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('size',new THREE.Float32BufferAttribute(sizes,1));dust=new THREE.Points(g,new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,uniforms:{time:{value:0}},vertexShader:`attribute float size;uniform float time;varying float a;void main(){vec3 p=position;p.y+=sin(time*.025+position.x)*.08;p.x+=cos(time*.03+position.y)*.05;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);gl_PointSize=size;a=.2+size*.12;}`,fragmentShader:`varying float a;void main(){float f=max(0.,1.-length(gl_PointCoord-.5)*2.);gl_FragColor=vec4(vec3(.2,.5,.6),a*f*f);}`}));scene.add(dust);
}
function resize(){
 const w=innerWidth,h=innerHeight,aspect=w/h;let width=w<680?3.65:5.8,height=width/aspect;if(height<2.9){height=2.9;width=height*aspect;}
 renderer.setSize(w,h,false);composer.setSize(w,h);camera.left=-width/2;camera.right=width/2;camera.top=height/2;camera.bottom=-height/2;camera.updateProjectionMatrix();
 if(introMode){
  const up=new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion),centre=new THREE.Vector3(0,0,-.5);
  word.position.copy(centre).addScaledVector(up,height*.29);
  word.scale.setScalar(Math.min(3.15,width*.84)/2.35);
  shipSketch?.position.copy(centre).addScaledVector(up,-height*.015);
  shipSketch?.scale.setScalar(Math.min(3,width*.74,height*.47/.72));
 }
 const direction=camera.getWorldDirection(new THREE.Vector3());background.position.copy(camera.position).addScaledVector(direction,20);background.quaternion.copy(camera.quaternion);background.scale.set(width*1.04,height*1.04,1);if(companion){camera.left=-.8;camera.right=.8;camera.top=.6;camera.bottom=-.6;camera.updateProjectionMatrix();}wake.material.uniforms.pixelRatio.value=renderer.getPixelRatio();
}
function bindEmitters(){
 const targets=[[.0762,-.1216,-.289],[.0623,-.126,.289],[-.418,.013,-.125],[-.417,.013,.125]];const a=skin.geometry.attributes.position;
 emitters=targets.map(p=>{let min=Infinity,index=0;for(let i=0;i<a.count;i++){const d=(a.getX(i)-p[0])**2+(a.getY(i)-p[1])**2+(a.getZ(i)-p[2])**2;if(d<min){min=d;index=i;}}return index});
}
function updateScene(t,dt=0){
 const poseTime=started?t:posterTime;
 mixer.setTime(poseTime);if(companion){const root=model.getObjectByName('Whale_Web_Root');root.position.set(0,0,0);root.rotation.set(0,0,0);}model.updateMatrixWorld(true);skin.skeleton.update();
 energyUniforms.uTime.value=t;energyUniforms.uEnergy.value=settings.energy;energyUniforms.uGold.value=settings.gold;energyUniforms.uFlow.value=settings.flow;
 const intro=started?t:20,progress=smooth((intro-1.7)/2.6),bounds=word.userData.textBounds;
 publishTitleReveal(!started||intro>5?1:progress);
 word.material.uniforms.reveal.value=!started||intro>5?1.5:THREE.MathUtils.lerp(bounds[0]-.01,bounds[1]+.01,progress);
 word.material.uniforms.intro.value=intro;
 if(introMode){
  const still=!started||reduced;
  word.material.uniforms.reveal.value=still||intro>=2.1?1.5:THREE.MathUtils.lerp(bounds[0]-.01,bounds[1]+.01,smooth((intro-.3)/1.8));
  shipSketch.material.uniforms.reveal.value=still?1.15:THREE.MathUtils.lerp(-.08,1.15,smooth((intro-1.1)/4.2));
 }
 const head=clamp(intro/5.6),visible=!introMode&&!companion&&!meditation&&started&&intro<9;trail.visible=visible;tip.visible=!introMode&&!companion&&!meditation&&started&&intro<6.2;trail.material.uniforms.head.value=head;trail.material.uniforms.time.value=intro;trail.material.uniforms.opacity.value=Math.pow(clamp((9-intro)/3.4),1.3)*smooth(intro/.6);tip.position.copy(trail.userData.path.getPointAt(head));tip.position.x+=.009*Math.sin(head*110+intro*.7)+.005*Math.sin(head*223-intro*1.4);tip.position.y+=.011*Math.cos(head*88-intro*.9);tip.position.z+=.012*Math.sin(head*73+intro*.6);tip.scale.setScalar(clamp((6.2-intro)/.7)*smooth(intro/.6));
 const current=emitters.map(index=>skin.getVertexPosition(index,new THREE.Vector3()).applyMatrix4(skin.matrixWorld));
 if(playing&&dt>0){
  emitClock+=dt;
  if(emitClock>nextEmission){
   for(let i=0;i<current.length;i++){const v=lastEmitters[i]?current[i].clone().sub(lastEmitters[i]).multiplyScalar(1/Math.max(dt,.001)):new THREE.Vector3();if(settings.mist>0&&Math.random()>.32){wake.emit(current[i],'mist',v);if(Math.random()<.18)wake.emit(current[i],'mist',v);}}
   if(tip.visible){wake.emit(tip.position,'gold');if(Math.random()>.4)wake.emit(tip.position,'gold');}
   emitClock=0;nextEmission=.045+Math.random()*.05;
  }
 }
 lastEmitters=current;wake.update(dt,settings.mist);dust.material.uniforms.time.value=reduced?0:t;background.material.uniforms.time.value=reduced?0:t;
 const phase=t%duration;$('#timeline').value=phase;$('#timeline-value').value=phase.toFixed(1)+'s';if(companion)renderer.render(scene,camera);else composer.render();
}
function showError(text){$('#error').hidden=false;$('#error').textContent=text;if(!ready){publishTitleReveal(1);if(introMode)document.body.classList.add('scene-failed');}}
function syncPlaybackControl(){
 $('#start-label').textContent=playing?'Pause':'Resume';
 $('#start').setAttribute('aria-label',playing?'Pause whale animation':'Resume whale animation');
 $('#start').setAttribute('aria-pressed',String(playing));
}
async function start(){
 if(!ready)return;
 if(!started){started=true;time=0;wake.clear();lastEmitters=[];document.body.classList.add('started');$('#hint').hidden=true;$('#load').hidden=true;}
 playing=!playing;syncPlaybackControl();last=performance.now();
 if(playing&&!companion&&!sound.muted){try{await sound.start();if(!playing)await sound.pause()}catch(e){console.warn(e);showError('The whale is ready. Sound could not start; try Sound on again.')}}else await sound.pause();
}
function pause(){playing=false;syncPlaybackControl();sound.pause()}
function seek(t){time=Math.max(0,t);started=true;document.body.classList.add('started');wake.clear();lastEmitters=[];updateScene(time);}
function replay(){if(!ready)return;time=0;started=true;playing=true;last=performance.now();wake.clear();lastEmitters=[];document.body.classList.add('started');syncPlaybackControl();if(!sound.muted&&!companion)sound.start().then(()=>sound.restart()).catch(()=>{});updateScene(0)}
function settingsPanel(open){$('#panel').hidden=!open;$('#settings').setAttribute('aria-expanded',String(open));if(open)$('#close').focus();else $('#settings').focus()}
async function init(){
 try{
  renderer=new THREE.WebGLRenderer({canvas:$('#ocean'),antialias:true,alpha:companion,powerPreference:'high-performance'});renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.12;
  scene=new THREE.Scene();camera=new THREE.OrthographicCamera(-3,3,2,-2,.1,100);camera.position.set(0,3.1,8);camera.lookAt(0,0,-.5);
  scene.add(new THREE.HemisphereLight(0x9ed9f4,0x091b34,1.2));const key=new THREE.DirectionalLight(0xaedfff,2.0);key.position.set(-2,4,4);scene.add(key);const rim=new THREE.DirectionalLight(0x46cfff,2.4);rim.position.set(1,3,-4);scene.add(rim);const warm=new THREE.DirectionalLight(0xffd0a0,.5);warm.position.set(3,1,3);scene.add(warm);
  composer=new EffectComposer(renderer);composer.addPass(new RenderPass(scene,camera));bloom=new UnrealBloomPass(new THREE.Vector2(innerWidth,innerHeight),.58,.5,1.2);composer.addPass(bloom);composer.addPass(new OutputPass());
  const [gltf,texture]=await Promise.all([new GLTFLoader().loadAsync('./assets/whale.glb',e=>{if(e.total)$('#load').textContent=`Opening a passage… ${Math.round(e.loaded/e.total*100)}%`}),new THREE.TextureLoader().loadAsync('./assets/background.png'),document.fonts.load('300 250px Outfit')]);
  texture.colorSpace=THREE.SRGBColorSpace;model=gltf.scene;scene.add(model);
  if(introMode){shipSketch=await createShipSketch(camera);scene.add(shipSketch);}
  model.traverse(o=>{if(o.isSkinnedMesh){skin=o;applyEnergy(o)}});if(!skin)throw Error('Whale skeleton is missing');clip=gltf.animations[0];duration=clip.duration;$('#timeline').max=duration;mixer=new THREE.AnimationMixer(model);mixer.clipAction(clip).play();
  if(companion){mixer.setTime(6);const root=model.getObjectByName('Whale_Web_Root');root.position.set(0,0,0);root.rotation.set(0,0,0);model.updateMatrixWorld(true);skin.skeleton.update();skin.computeBoundingBox();const bounds=skin.boundingBox.clone().applyMatrix4(skin.matrixWorld),size=bounds.getSize(new THREE.Vector3()),fit=1.25/Math.max(size.x,size.y,size.z);model.scale.multiplyScalar(fit);model.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-fit);camera.position.set(0,1.2,7);camera.lookAt(0,0,0);}makeWord();makeTrail();makeBackground(texture);wake=new Wake(scene,reduced?600:1100);if(companion){document.body.classList.add('companion');word.visible=false;trail.visible=false;tip.visible=false;background.visible=false;dust.visible=false;started=true;playing=!reduced;renderer.setClearColor(0x000000,0);}bindEmitters();resize();ready=true;$('#load').hidden=true;$('#start').disabled=false;$('#restart').disabled=false;$('#start-label').textContent='Preview journey';
  if(params.has('autoplay')&&!companion&&!reduced&&!params.has('t')){started=true;playing=true;time=0;last=performance.now();document.body.classList.add('started');}
  if(params.has('t')){started=true;time=Number(params.get('t'));document.body.classList.add('started');}
  syncPlaybackControl();
  if(meditation){document.body.classList.add('meditation-mode');word.visible=false;trail.visible=false;tip.visible=false;started=true;playing=false;time=0;}
  updateScene(time);addEventListener('resize',()=>{resize();updateScene(time)});requestAnimationFrame(tick);
  window.__storysutra={ready:true,start,replay,pause,seek,play:()=>{if(!playing)start()},getState:()=>({ready,started,playing,time,phase:time%duration,loop:Math.floor(time/duration),duration,settings:{...settings},audio:sound.state(),emitters:emitters.length,particles:wake.live.length,emissionRegions:skin.userData.energyRegions,oldestMist:Math.max(0,...wake.live.filter(p=>p.mist).map(p=>p.age)),maximumMistLifetime:Math.max(0,...wake.live.filter(p=>p.mist).map(p=>p.life)),fps,drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles}),getDiagnostics:()=>{skin.computeBoundingBox();return {box:skin.boundingBox.clone().applyMatrix4(skin.matrixWorld),root:model.getObjectByName('Whale_Web_Root').getWorldPosition(new THREE.Vector3()),meshMatrix:skin.matrixWorld.toArray(),modelMatrix:model.matrixWorld.toArray()}},getLoopPose:()=>{model.updateMatrixWorld(true);return {bones:Array.from(skin.skeleton.boneMatrices),root:model.getObjectByName('Whale_Web_Root').matrixWorld.toArray()}},setEnergy:v=>{settings.energy=v;energyUniforms.uEnergy.value=v;updateScene(time)}};
  if(meditation)window.parent.postMessage({type:'storysutra:meditation-ready'},'*');
 }catch(error){console.error(error);$('#load').hidden=true;$('#start-label').textContent='Unavailable';showError('The scene could not load. Reload to try again.');window.__storysutra={ready:false,error:String(error)};if(meditation)window.parent.postMessage({type:'storysutra:meditation-error'},'*')}
}
function tick(now){
 const delta=last?Math.min((now-last)/1000,.05):0;last=now;if(playing)time+=delta*settings.pace;frameCount++;fpsClock+=delta;if(fpsClock>2){fps=frameCount/fpsClock;frameCount=0;fpsClock=0;}
 if(ready)updateScene(time,playing?delta:0);requestAnimationFrame(tick);
}
$('#start').onclick=start;$('#restart').onclick=replay;$('#settings').onclick=()=>settingsPanel($('#panel').hidden);$('#close').onclick=()=>settingsPanel(false);addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#panel').hidden)settingsPanel(false)});
$('#sound').onclick=async()=>{sound.mute(!sound.muted);$('#sound').setAttribute('aria-pressed',String(!sound.muted));$('#sound-label').textContent=sound.muted?'Sound off':'Sound on';$('#sound').setAttribute('aria-label',sound.muted?'Enable sound':'Mute sound');if(!sound.muted&&playing){try{await sound.start()}catch{showError('Sound is unavailable. Try reloading the page.')}}};
for(const id of ['pace','energy','gold','flow','mist','music','calls'])$('#'+id).oninput=e=>{settings[id]=Number(e.target.value);$('#'+id+'-value').value=['pace','flow'].includes(id)?settings[id].toFixed(2)+'×':Math.round(settings[id]*100)+'%';saveAtmosphere();if(['music','calls'].includes(id))sound.setVolumes(settings.music,settings.calls);if(ready)updateScene(time)};
$('#timeline').oninput=e=>{pause();seek(Number(e.target.value))};$('#reset').onclick=()=>{Object.assign(settings,atmosphereDefaults);showAtmosphere();saveAtmosphere();sound.setVolumes(settings.music,settings.calls);if(ready)updateScene(time)};
let restorePlaying=false;document.addEventListener('visibilitychange',()=>{if(document.hidden){restorePlaying=playing;pause()}else if(restorePlaying){restorePlaying=false;start()}});
showAtmosphere();sound.setVolumes(settings.music,settings.calls);init();
addEventListener('message',event=>{
 if(!meditation||event.source!==window.parent)return;
 if(event.data?.type==='storysutra:meditation-status'&&ready)window.parent.postMessage({type:'storysutra:meditation-ready'},'*');
 if(event.data?.type==='storysutra:meditation-playback'&&typeof event.data.paused==='boolean'&&ready){playing=!event.data.paused&&!reduced;last=performance.now();}
});



addEventListener('pagehide',()=>{playing=false;sound.pause();sound.ctx?.close();renderer?.dispose();renderer?.forceContextLoss();});
