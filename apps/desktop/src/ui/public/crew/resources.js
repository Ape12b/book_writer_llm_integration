import * as THREE from '../whale/vendor/three.module.js';

export const CREW_MODEL_IDS=Object.freeze(['captain','prisoner','banshee']);
const finalized=new WeakSet();
function texturesOf(material,into){
 for(const value of Object.values(material))if(value?.isTexture)into.add(value);
 for(const uniform of Object.values(material.uniforms??{}))if(uniform?.value?.isTexture)into.add(uniform.value);
}
function resourcesOf(resource){
 const roots=[...new Set(resource.roots??resource.scenes??(resource.scene?[resource.scene]:[]))];
 const geometries=new Set(),materials=new Set(resource.originalMaterials??[]),textures=new Set(),skeletons=new Set();
 for(const root of roots)root.traverse(object=>{
  if(object.geometry)geometries.add(object.geometry);
  if(object.skeleton)skeletons.add(object.skeleton);
  for(const material of Array.isArray(object.material)?object.material:object.material?[object.material]:[])materials.add(material);
 });
 for(const material of materials)texturesOf(material,textures);
 return{roots,geometries,materials,textures,skeletons};
}
/** Free one renderer's allocations but keep CPU arrays, bitmaps and scene graphs reusable. */
export function releaseCrewGpu(resource){
 if(!resource||finalized.has(resource))return;
 const owned=resourcesOf(resource);
 resource.pivot?.removeFromParent();for(const root of owned.roots)root.removeFromParent();
 for(const skeleton of owned.skeletons)skeleton.dispose();
 for(const texture of owned.textures)texture.dispose();
 for(const material of owned.materials)material.dispose();
 for(const geometry of owned.geometries)geometry.dispose();
 // Preserve normalized pivot ownership after detaching it from a renderer scene.
 if(resource.pivot&&owned.roots[0])resource.pivot.add(owned.roots[0]);
}
/** Destructive eviction, for final app shutdown or a rejected/stale load only. */
export function disposeResources(resource){
 if(!resource||finalized.has(resource))return;
 const owned=resourcesOf(resource);releaseCrewGpu(resource);finalized.add(resource);
 const bitmaps=new Set();for(const texture of owned.textures)if(texture.source?.data?.close)bitmaps.add(texture.source.data);
 for(const bitmap of bitmaps)bitmap.close();
 for(const root of owned.roots){root.removeFromParent();root.clear();}
 resource.pivot?.removeFromParent();resource.pivot?.clear();
}

/** Scene-only stone overrides; supplied GLB material data on disk is unchanged. */
export function overrideMaterials(model){
 const originals=new Set(),clones=new Map();
 model.traverse(object=>{
  if(!object.isMesh||!object.material)return;
  const replacement=material=>{
   originals.add(material);if(clones.has(material))return clones.get(material);
   const copy=material.isMeshStandardMaterial?material.clone():new THREE.MeshStandardMaterial({side:material.side,normalMap:material.normalMap??null});
   for(const[key,value]of Object.entries(copy))if(value?.isTexture&&key!=='normalMap')copy[key]=null;
   copy.vertexColors=false;copy.transparent=false;copy.opacity=1;copy.alphaMap=null;copy.alphaTest=0;
   copy.metalness=0;copy.roughness=.92;copy.normalScale?.set(.35,.35);
   if(copy.isMeshPhysicalMaterial){copy.transmission=0;copy.clearcoat=0;copy.sheen=0;copy.iridescence=0;copy.anisotropy=0;}
   copy.color.set('#a5ada7');copy.emissive.set('#000000');copy.emissiveIntensity=0;copy.needsUpdate=true;
   clones.set(material,copy);return copy;
  };
  object.material=Array.isArray(object.material)?object.material.map(replacement):replacement(object.material);
  object.castShadow=false;object.receiveShadow=false;
 });
 const old=new Set(),retained=new Set(),retainedBitmaps=new Set(),unusedBitmaps=new Set();
 for(const material of originals)texturesOf(material,old);
 for(const material of clones.values())texturesOf(material,retained);
 for(const texture of retained)if(texture.source?.data)retainedBitmaps.add(texture.source.data);
 for(const texture of old)if(!retained.has(texture)){
  if(texture.source?.data?.close&&!retainedBitmaps.has(texture.source.data))unusedBitmaps.add(texture.source.data);
  texture.dispose();
 }
 for(const bitmap of unusedBitmaps)bitmap.close();for(const material of originals)material.dispose();
 return{retainedTextures:retained.size,discardedTextures:old.size-retained.size};
}

export function prepareCrewModel(gltf,id){
 if(!CREW_MODEL_IDS.includes(id))throw new Error('Unknown bundled crew member.');
 const model=gltf.scene;model.updateMatrixWorld(true);
 const box=new THREE.Box3().setFromObject(model),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
 const dimension=Math.max(size.x,size.y,size.z);
 if(!Number.isFinite(dimension)||dimension<=0)throw new Error('The model has no visible geometry.');
 const textureInfo=overrideMaterials(model),pivot=new THREE.Group();
 model.position.sub(center);pivot.add(model);pivot.scale.setScalar(2.5/dimension);
 let triangles=0,meshes=0;const geometries=new Set(),skeletons=new Set();
 model.traverse(object=>{if(object.isMesh){meshes++;geometries.add(object.geometry);if(object.skeleton)skeletons.add(object.skeleton);triangles+=(object.geometry.index?.count??object.geometry.attributes.position?.count??0)/3;}});
 return{id,pivot,radius:size.length()*.5*pivot.scale.x,roots:gltf.scenes??[model],triangles,meshes,geometryCount:geometries.size,skeletonCount:skeletons.size,...textureInfo};
}
