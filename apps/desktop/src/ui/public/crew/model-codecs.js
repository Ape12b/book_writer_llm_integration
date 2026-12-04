const MESHOPT_EXTENSIONS=['EXT_meshopt_compression','KHR_meshopt_compression'];
const DRACO_EXTENSION='KHR_draco_mesh_compression';
/** Read just the GLB JSON chunk; leave the potentially large BIN chunk untouched. */
export function getCrewModelCompression(bytes){
 const view=new DataView(bytes);
 if(view.byteLength<20||view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2)throw new Error('Crew model is not a valid glTF 2 GLB.');
 const total=view.getUint32(8,true),length=view.getUint32(12,true);
 if(total!==view.byteLength||view.getUint32(16,true)!==0x4e4f534a||length>total-20)throw new Error('Crew model has an invalid GLB JSON chunk.');
 const json=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,length)).replace(/\u0000+$/,''));
 const extensions=new Set([...(json.extensionsUsed??[]),...(json.extensionsRequired??[])]);
 return{meshopt:MESHOPT_EXTENSIONS.some(name=>extensions.has(name)),draco:extensions.has(DRACO_EXTENSION)};
}

/** Import codecs only for assets declaring compression. No worker/renderer for plain GLBs. */
export function createCrewCodecSupport({loadMeshopt=()=>import('./vendor/meshopt_decoder.module.js'),loadDraco=()=>import('./draco-loader.js')}={}){
 let meshoptPending=null,dracoPending=null;
 const getMeshopt=()=>meshoptPending??=Promise.resolve().then(loadMeshopt).then(async({MeshoptDecoder})=>{
  if(!MeshoptDecoder?.supported)throw new Error('Meshopt compressed Crew models require WebAssembly.');
  await MeshoptDecoder.ready;return MeshoptDecoder;
 }).catch(error=>{meshoptPending=null;throw error;});
 const getDraco=()=>dracoPending??=Promise.resolve().then(loadDraco).catch(error=>{dracoPending=null;throw error;});
 return{
  configure:async(loader,bytes,{meshoptDecoder=null,dracoLoader=null}={})=>{
   const compression=getCrewModelCompression(bytes);let ownedDraco=null;
   try{
    if(compression.meshopt)loader.setMeshoptDecoder(meshoptDecoder??await getMeshopt());
    if(compression.draco){
     if(!dracoLoader){const {CrewDracoLoader}=await getDraco();ownedDraco=new CrewDracoLoader();dracoLoader=ownedDraco;}
     loader.setDRACOLoader(dracoLoader);
    }
    // A Draco worker is bounded to this one serial parse and released before the next asset.
    return()=>ownedDraco?.dispose();
   }catch(error){ownedDraco?.dispose();throw error;}
  }
 };
}
const shared=createCrewCodecSupport();
export const configureCrewModelCodecs=(loader,bytes,options)=>shared.configure(loader,bytes,options);
