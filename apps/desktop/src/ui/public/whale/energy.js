import * as THREE from './vendor/three.module.js';
export const energyUniforms={uEnergy:{value:1},uGold:{value:.8},uTime:{value:0},uFlow:{value:1},uGoldPoints:{value:Array.from({length:9},()=>new THREE.Vector3())}};
const functions=`
varying vec3 vWhaleRest;
varying float vWhaleFin;
uniform float uEnergy;uniform float uGold;uniform float uTime;uniform float uFlow;
uniform vec3 uGoldPoints[9];
vec3 hash33(vec3 p){p=fract(p*vec3(.1031,.103,.0973));p+=dot(p,p.yxz+33.33);return fract((p.xxy+p.yxx)*p.zyx);}
float noise3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(dot(hash33(i),vec3(.333)),dot(hash33(i+vec3(1,0,0)),vec3(.333)),f.x),mix(dot(hash33(i+vec3(0,1,0)),vec3(.333)),dot(hash33(i+vec3(1,1,0)),vec3(.333)),f.x),f.y),mix(mix(dot(hash33(i+vec3(0,0,1)),vec3(.333)),dot(hash33(i+vec3(1,0,1)),vec3(.333)),f.x),mix(dot(hash33(i+vec3(0,1,1)),vec3(.333)),dot(hash33(i+vec3(1,1,1)),vec3(.333)),f.x),f.y),f.z);}
vec2 cells(vec3 p){vec3 b=floor(p),f=fract(p);float a=9.,c=9.;for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)for(int z=-1;z<=1;z++){vec3 g=vec3(float(x),float(y),float(z));float d=length(g+hash33(b+g)-f);if(d<a){c=a;a=d;}else c=min(c,d);}return vec2(a,c-a);}
`;
export function applyEnergy(mesh){
 const points=mesh.geometry.attributes.position;
 const normals=mesh.geometry.attributes.normal,indices=mesh.geometry.attributes.skinIndex,weights=mesh.geometry.attributes.skinWeight;
 const finBones=new Set(mesh.skeleton.bones.map((b,i)=>/pectoral|fluke/.test(b.name)?i:-1));const mask=new Float32Array(points.count);
 for(let i=0;i<points.count;i++)for(let j=0;j<4;j++)if(finBones.has(indices.getComponent(i,j)))mask[i]+=weights.getComponent(i,j);
 mesh.geometry.setAttribute('whaleFin',new THREE.BufferAttribute(mask,1));
 mesh.userData.energyRegions={finVertices:Array.from(mask).filter(v=>v>.45).length,bodyVertices:Array.from(mask).filter(v=>v<=.45).length,goldAccents:9};
 const goldTargets=[[.04,-.10,.045],[.10,-.10,-.045],[.16,-.10,.06],[.22,-.09,-.055],[.27,-.085,.04],[.32,-.07,-.035],[.36,-.06,.025],[.40,-.045,-.02],[.435,-.02,.018]];
 for(let k=0;k<goldTargets.length;k++){
  const target=goldTargets[k];let min=Infinity,index=0;for(let i=0;i<points.count;i++){if(normals.getY(i)>-.12)continue;const d=(points.getX(i)-target[0])**2+(points.getY(i)-target[1])**2+(points.getZ(i)-target[2])**2;if(d<min){min=d;index=i;}}energyUniforms.uGoldPoints.value[k].fromBufferAttribute(points,index);
 }
 const original=mesh.material;const source=Array.isArray(original)?original[0]:original;
 const material=new THREE.MeshPhysicalMaterial({map:source.map,normalMap:source.normalMap,roughnessMap:source.roughnessMap,metalnessMap:source.metalnessMap,roughness:source.roughness,metalness:source.metalness,clearcoat:.18,clearcoatRoughness:.25,color:source.color.clone()});
 material.normalScale.copy(source.normalScale??new THREE.Vector2(1,1));
 material.onBeforeCompile=shader=>{
  Object.assign(shader.uniforms,energyUniforms);
  shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vWhaleRest;\nattribute float whaleFin;\nvarying float vWhaleFin;').replace('#include <begin_vertex>','#include <begin_vertex>\nvWhaleRest=position;vWhaleFin=whaleFin;');
  shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\n'+functions).replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
  vec3 p=vWhaleRest;float clock=uTime*uFlow;float finMask=smoothstep(.45,.94,vWhaleFin);
  if(finMask>.001&&uEnergy>.001){
  // Elliptical circulation in the longitudinal/vertical body plane.
  vec2 ring=vec2(p.x/.52,(p.y-.018)/.16);float a=clock*.18;ring=mat2(cos(a),-sin(a),sin(a),cos(a))*ring;
  vec3 field=vec3(ring.x*4.,ring.y*2.3,p.z*13.);
  field+=vec3(noise3(p*12.+clock*.18)-.5,noise3(p.zxy*11.-clock*.13)-.5,noise3(p.yxz*9.+clock*.11)-.5)*.75;
  vec2 cell=cells(field);float veins=1.-smoothstep(.022,.075,cell.y);
  float inner=1.-smoothstep(.055,.17,cell.y);float cloud=pow(smoothstep(.40,.67,noise3(p*18.+vec3(clock*.12,0.,-clock*.08))),2.);
  float fin=smoothstep(.11,.25,abs(p.z));float rim=pow(1.-abs(dot(normal,normalize(vViewPosition))),2.6);
  float current=.66+.20*sin(clock*.72+p.x*8.-p.y*13.);
  vec3 blue=vec3(.015,.30,.66);vec3 cyan=vec3(.025,.80,1.);vec3 white=vec3(.48,.92,1.);
  vec3 energy=blue*(.12+.18*cloud)+cyan*(veins*.52+rim*.7)+white*(inner*.15+cloud*.18+fin*.07)*current;
  diffuseColor.rgb*=mix(vec3(1.),vec3(.15,.45,.65),finMask*clamp(uEnergy*.35,0.,.6));
  totalEmissiveRadiance+=energy*uEnergy*1.3*finMask;
  }
  float goldBits=0.;for(int j=0;j<9;j++){float d=length(p-uGoldPoints[j]);goldBits+=exp(-d*d/0.000018)+.10*exp(-d*d/0.00010);}
  totalEmissiveRadiance+=vec3(1.,.46,.075)*goldBits*uGold*2.8;
 `);
 };
 material.customProgramCacheKey=()=> 'storysutra-fin-glow-gold-v2';mesh.material=material;return material;
}

export class Wake {
 constructor(scene,max=1000){
  this.max=max;this.cursor=0;this.live=[];this.elapsed=0;this.positions=new Float32Array(max*3);this.colors=new Float32Array(max*3);this.sizes=new Float32Array(max);this.alpha=new Float32Array(max);this.angles=new Float32Array(max);this.seeds=new Float32Array(max);this.kinds=new Float32Array(max);this.positions.fill(999);
  const g=this.geometry=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(this.positions,3));g.setAttribute('color',new THREE.BufferAttribute(this.colors,3));g.setAttribute('size',new THREE.BufferAttribute(this.sizes,1));g.setAttribute('opacity',new THREE.BufferAttribute(this.alpha,1));
  g.setAttribute('angle',new THREE.BufferAttribute(this.angles,1));g.setAttribute('seed',new THREE.BufferAttribute(this.seeds,1));g.setAttribute('kind',new THREE.BufferAttribute(this.kinds,1));
  this.material=new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,vertexColors:true,uniforms:{pixelRatio:{value:1},time:{value:0}},vertexShader:`attribute float size;attribute float opacity;attribute float angle;attribute float seed;attribute float kind;varying vec3 c;varying float a;varying vec3 detail;uniform float pixelRatio;void main(){c=color;a=opacity;detail=vec3(angle,seed,kind);vec4 mv=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mv;gl_PointSize=size*pixelRatio;}`,fragmentShader:`varying vec3 c;varying float a;varying vec3 detail;uniform float time;float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}void main(){vec2 uv=(gl_PointCoord-.5)*2.;float f;if(detail.z>.5){f=pow(max(0.,1.-dot(uv,uv)),2.);}else{float ca=cos(detail.x),sa=sin(detail.x);vec2 q=mat2(ca,-sa,sa,ca)*uv;float bend=.13*sin(q.x*7.+detail.y+time*.8);float ribbon=exp(-pow((q.y+bend)*8.,2.))*pow(max(0.,1.-q.x*q.x),2.);float grain=n(q*vec2(9.,17.)+detail.y+vec2(time*.17,-time*.11));f=ribbon*smoothstep(.22,.72,grain);}gl_FragColor=vec4(c,a*f);}`});
  this.points=new THREE.Points(g,this.material);this.points.frustumCulled=false;scene.add(this.points);
 }
 emit(p,kind='mist',velocity=new THREE.Vector3()){
  const id=this.cursor++%this.max;const mist=kind==='mist';const life=mist?3.8+Math.random()*2.3:2.8+Math.random()*1.5;
  const phase=Math.random()*6.28;this.live=this.live.filter(x=>x.id!==id);this.live.push({id,p:p.clone().add(new THREE.Vector3((Math.random()-.5)*.018,(Math.random()-.5)*.018,(Math.random()-.5)*.018)),v:velocity.clone().multiplyScalar(.08).add(new THREE.Vector3((Math.random()-.5)*.065,.01+Math.random()*.035,(Math.random()-.5)*.065)),age:0,life,mist,phase});
  this.sizes[id]=mist?22+Math.random()*30:1.3+Math.random()*2.4;this.colors.set(mist?[.25,.62,.82]:[1.,.62,.25],id*3);this.angles[id]=phase;this.seeds[id]=Math.random()*100;this.kinds[id]=mist?0:1;
 }
 update(dt,intensity){
  this.elapsed+=dt;this.material.uniforms.time.value=this.elapsed;
  for(const r of this.live){r.age+=dt;const u=r.age/r.life;if(u>=1){this.alpha[r.id]=0;this.positions[r.id*3]=999;continue;}
   const damping=Math.exp(-dt*.35);r.v.multiplyScalar(damping);r.v.x+=(Math.sin(r.p.y*7+r.age*1.1+r.phase)*.044+Math.sin(r.age*3.2+r.phase)*.016)*dt;r.v.y+=Math.cos(r.p.z*8-r.age*.8+r.phase)*dt*.025;r.v.z+=Math.sin(r.p.x*8+r.age*.9+r.phase)*dt*.045;r.p.addScaledVector(r.v,dt);this.positions.set(r.p.toArray(),r.id*3);this.angles[r.id]=r.phase+.3*Math.sin(r.age*1.3+r.phase);const birth=clamp01(r.age/.18),fade=Math.pow(1-u,1.6);this.alpha[r.id]=birth*fade*(r.mist?.065*intensity:.8);
  }
  this.live=this.live.filter(r=>r.age<r.life);for(const key of ['position','opacity','size','color','angle','seed','kind'])this.geometry.attributes[key].needsUpdate=true;
 }
 clear(){this.live=[];this.alpha.fill(0);this.positions.fill(999);this.geometry.attributes.opacity.needsUpdate=true;this.geometry.attributes.position.needsUpdate=true;}
}
const clamp01=x=>Math.min(1,Math.max(0,x));
