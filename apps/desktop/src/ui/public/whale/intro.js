import * as THREE from './vendor/three.module.js';

// A transparent engraving occupies the original orbit centre, so the whale
// continues passing both behind and in front of the ship without new tracks.
export async function createShipSketch(camera) {
 const map=await new THREE.TextureLoader().loadAsync('./assets/ship-sketch.svg');
 map.colorSpace=THREE.SRGBColorSpace;
 const material=new THREE.ShaderMaterial({
  transparent:true,depthWrite:false,uniforms:{map:{value:map},reveal:{value:0}},
  vertexShader:`varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`uniform sampler2D map;uniform float reveal;varying vec2 v;
   void main(){vec4 ink=texture2D(map,v);float edge=v.x*.72+(1.-v.y)*.28;
    float appear=1.-smoothstep(reveal-.045,reveal+.015,edge);
    float glint=exp(-pow((edge-reveal)/.017,2.))*.75;
    gl_FragColor=vec4(ink.rgb*(1.15+glint),ink.a*appear);
    if(gl_FragColor.a<.015)discard;}`
 });
 const sketch=new THREE.Mesh(new THREE.PlaneGeometry(1,.72),material);
 sketch.quaternion.copy(camera.quaternion);
 return sketch;
}
