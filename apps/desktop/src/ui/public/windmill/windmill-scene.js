import * as THREE from '../whale/vendor/three.module.js';
import { GLTFLoader } from '../whale/vendor/GLTFLoader.js';

/** Framework-neutral scene. React can mount it in an effect and call dispose on unmount. */
export async function mountWindmill(canvas,{onState=()=>{},onStats=()=>{},assetUrl=new URL('./assets/windmill.glb',import.meta.url).href}={}){
 const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'high-performance'});
 renderer.setClearColor(0x000000,0);renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.outputColorSpace=THREE.SRGBColorSpace;
 renderer.toneMapping=THREE.AgXToneMapping;renderer.toneMappingExposure=1.05;
 renderer.shadowMap.enabled=false;renderer.shadowMap.type=THREE.PCFShadowMap;
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(31,1,.1,100);
 camera.position.set(6.4,4.6,4.8);camera.lookAt(0,1.6,0);
 scene.add(new THREE.HemisphereLight(0xc2dcff,0x39291c,1.2));
 function sun(color,intensity,position,shadow=false){const light=new THREE.DirectionalLight(color,intensity);light.position.set(...position);light.target.position.set(0,1.3,0);scene.add(light,light.target);light.castShadow=shadow;if(shadow){light.shadow.mapSize.set(2048,2048);Object.assign(light.shadow.camera,{left:-3,right:3,top:4,bottom:-2,near:.1,far:20});light.shadow.normalBias=.008;light.shadow.bias=-.00005;}return light;}
 sun(0xffe1b0,4.2,[-3,6,5],true);sun(0xa9c9ff,.8,[5,3,-4]);sun(0xffc7a2,2.2,[-2,4,-4]);
 const orbit=new THREE.Group();orbit.name='World_Orbit';scene.add(orbit);
 let model;try{model=(await new GLTFLoader().loadAsync(assetUrl)).scene;}catch(error){renderer.dispose();renderer.forceContextLoss();throw error;}
 orbit.add(model);const rotor=model.getObjectByName('Windmill_Rotor_Pivot');if(!rotor)throw Error('The rotor pivot is missing from the runtime model');
 const axis=new THREE.Vector3(...rotor.userData.spin_axis_gltf).normalize();const initialRotation=rotor.quaternion.clone();
 let totalTriangles=0;model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;totalTriangles+=(o.geometry.index?o.geometry.index.count:o.geometry.attributes.position.count)/3;if(o.material.name?.includes('Projected'))o.material=new THREE.MeshBasicMaterial({map:o.material.map,vertexColors:!!o.geometry.attributes.color});for(const m of Array.isArray(o.material)?o.material:[o.material]){m.normalScale?.set(0,0);if(m.isMeshStandardMaterial){m.metalness=.05;m.metalnessMap=null;m.roughness=.85;m.roughnessMap=null;}if(m.map)m.map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());}}});
 const platform=new THREE.Mesh(new THREE.CylinderGeometry(1.72,1.81,.15,64),new THREE.MeshStandardMaterial({color:0x404044,roughness:.85}));platform.position.y=-.10;platform.receiveShadow=true;platform.castShadow=true;orbit.add(platform);
 const ground=new THREE.Mesh(new THREE.CylinderGeometry(1.69,1.69,.025,64),new THREE.MeshStandardMaterial({color:0x52614b,roughness:.95}));ground.position.y=-.016;ground.receiveShadow=true;orbit.add(ground);
 const ring=new THREE.Mesh(new THREE.TorusGeometry(1.72,.009,6,96),new THREE.MeshStandardMaterial({color:0xa68554,metalness:.6,roughness:.5}));ring.rotation.x=Math.PI/2;ring.position.y=-.04;orbit.add(ring);
 const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2(),spinRotation=new THREE.Quaternion();
 let spinning=false,spinAngle=0,spinVelocity=0,raf=0,disposed=false,visible=true,last=0,frames=0,statsStart=performance.now(),fps=0;
 const state={angle:0,active:true,paused:false};
 function emit(){onState({spinning,spinAngle,spinVelocity,totalTriangles,axis:axis.toArray()});}
 function toggle(){spinning=!spinning;emit();return spinning;}
 function resize(){const rect=canvas.getBoundingClientRect();if(!rect.width||!rect.height)return;renderer.setSize(rect.width,rect.height,false);camera.aspect=rect.width/rect.height;camera.updateProjectionMatrix();}
 const resizeObserver=new ResizeObserver(resize);resizeObserver.observe(canvas);resize();
 function pick(clientX,clientY){const rect=canvas.getBoundingClientRect();pointer.set((clientX-rect.left)/rect.width*2-1,-(clientY-rect.top)/rect.height*2+1);scene.updateMatrixWorld(true);raycaster.setFromCamera(pointer,camera);return raycaster.intersectObject(model,true).length>0;}
 function frame(now){if(disposed)return;const dt=last?Math.min((now-last)/1000,.5):0;last=now;
  if(visible&&!document.hidden){
   orbit.rotation.y=state.angle*Math.PI/180;
   if(!state.paused){const target=spinning?Math.PI*.4:0;spinVelocity+=(target-spinVelocity)*(1-Math.exp(-dt*4));spinAngle+=spinVelocity*dt;rotor.quaternion.copy(initialRotation).multiply(spinRotation.setFromAxisAngle(axis,spinAngle));}
   renderer.render(scene,camera);frames++;
   if(now-statsStart>1000){fps=frames*1000/(now-statsStart);frames=0;statsStart=now;onStats({fps,triangles:totalTriangles,drawCalls:renderer.info.render.calls,textures:renderer.info.memory.textures,geometries:renderer.info.memory.geometries,width:canvas.width,height:canvas.height});}
  }
  raf=requestAnimationFrame(frame);
 }
 raf=requestAnimationFrame(frame);emit();
 function onVisibility(){last=0;}document.addEventListener('visibilitychange',onVisibility);
 return {toggle,setSpinning(value){spinning=value;emit();},setOrbit(angle){state.angle=angle;},setPaused(value){state.paused=value;},setVisible(value){visible=value;last=0;},pick,getState(){return {spinning,spinAngle,spinVelocity,orbitAngle:state.angle,totalTriangles,axis:axis.toArray(),pivotPosition:rotor.position.toArray(),fps,drawCalls:renderer.info.render.calls,textures:renderer.info.memory.textures,canvasSize:[canvas.width,canvas.height]};},projectHub(){scene.updateMatrixWorld(true);const pos=rotor.getWorldPosition(new THREE.Vector3()).project(camera);const rect=canvas.getBoundingClientRect();return {x:rect.left+(pos.x+1)/2*rect.width,y:rect.top+(1-pos.y)/2*rect.height};},dispose(){if(disposed)return;disposed=true;cancelAnimationFrame(raf);resizeObserver.disconnect();document.removeEventListener('visibilitychange',onVisibility);const geometries=new Set(),materials=new Set(),textures=new Set();scene.traverse(o=>{if(o.geometry)geometries.add(o.geometry);if(o.material)for(const m of Array.isArray(o.material)?o.material:[o.material])materials.add(m);});for(const m of materials)for(const value of Object.values(m))if(value?.isTexture)textures.add(value);for(const t of textures){t.source?.data?.close?.();t.dispose();}for(const m of materials)m.dispose();for(const g of geometries)g.dispose();renderer.dispose();renderer.forceContextLoss();}};
}
