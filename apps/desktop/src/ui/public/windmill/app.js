import {mountWindmill} from './windmill-scene.js';
let view,pendingId=null,failed=false,activeId=null;
function launch(id){
 pendingId=id;
 if(failed){parent.postMessage({type:'storysutra:windmill-unavailable',id},'*');return;}
 if(!view||activeId===id)return;
 activeId=id;view.setPaused(false);view.setSpinning(true);
 parent.postMessage({type:'storysutra:windmill-spinning',id},'*');
}
addEventListener('message',event=>{
 if(event.source!==parent||event.data?.type!=='storysutra:windmill-launch'||!Number.isSafeInteger(event.data.id))return;
 launch(event.data.id);
});
try { view=await mountWindmill(document.querySelector('canvas'));view.setOrbit(0);view.setPaused(true);document.querySelector('canvas').setAttribute('aria-busy','false');window.__windmillReady=true;window.__windmillView=view;if(pendingId!==null)launch(pendingId); }
catch(error){failed=true;console.error(error);document.querySelector('canvas').setAttribute('aria-busy','false');document.querySelector('#error').hidden=false;if(pendingId!==null)launch(pendingId);}
addEventListener('pagehide',()=>view?.dispose());
