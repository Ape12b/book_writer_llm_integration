'use strict';
const layers=[['01-sky','Sky & aurora'],['02-mountains','Mountains'],['03-water','Water & reflections'],['04-terrain','Terrain & trees'],['05-buildings','Buildings'],['06-animals','Animals']];
const stage=document.querySelector('.stage'),boxes=[],preloads=[];
const sky=document.createElement('div');sky.className='sky-stack';
function asset(file,parent,cls=''){const img=document.createElement('img');img.src='sky/'+file+'.png';img.alt='';img.className=cls;parent.append(img);preloads.push(img.decode());return img;}
asset('sky-base',sky);
const ribbons=document.createElement('div');ribbons.className='aurora-stack';sky.append(ribbons);
const frames=Array.from({length:4},(_,i)=>asset('aurora-0'+(i+1),ribbons,'sky-frame'));
const clouds=document.createElement('div');clouds.className='cloud-belt';sky.append(clouds);
// Preload even the CSS cloud texture, so no animation starts with missing imagery.
const cloudImage=new Image();cloudImage.src='sky/clouds.png';preloads.push(cloudImage.decode());
const owl=NocturneOwl.create();preloads.push(owl.loaded);const animals=document.createElement('div');animals.className='animals-stack';const cat=NocturneCat.create();preloads.push(cat.loaded);animals.append(cat.canvas,owl.canvas);
const water=NocturneWater.create();preloads.push(water.loaded);
layers.forEach(([file,title],i)=>{const visual=i===0?sky:i===2?water.canvas:i===5?animals:document.createElement('img');if(i&&i!==2&&i!==5){visual.src=file+'.png';visual.alt=title;}stage.append(visual);const row=document.createElement('div');row.className='control';const box=document.createElement('input');box.type='checkbox';box.checked=true;box.id='layer-'+i;const label=document.createElement('label');label.htmlFor=box.id;label.textContent=title;const solo=document.createElement('button');solo.textContent='Solo';solo.setAttribute('aria-label','Show only '+title);box.onchange=()=>visual.hidden=!box.checked;boxes.push({box,visual});solo.onclick=()=>showOnly(i);const link=document.createElement('a');link.href=file+'.png';link.download=file+'.png';link.textContent='PNG';link.setAttribute('aria-label','Download '+title+' original layer');row.append(box,label,solo,link);document.querySelector('.controls').append(row);});
function showOnly(index){boxes.forEach(({box,visual},i)=>{box.checked=i===index;visual.hidden=i!==index;});}
document.querySelector('#all').onclick=()=>boxes.forEach(({box,visual})=>{box.checked=true;visual.hidden=false;});
document.querySelector('#none').onclick=()=>boxes.forEach(({box,visual})=>{box.checked=false;visual.hidden=true;});
document.querySelector('#sky-only').onclick=()=>showOnly(0);
const pause=document.querySelector('#pause'),reduced=document.querySelector('#reduced'),cloudToggle=document.querySelector('#cloud-toggle'),speed=document.querySelector('#speed'),status=document.querySelector('#sky-status');
const preference=matchMedia('(prefers-reduced-motion: reduce)');reduced.checked=preference.matches;
let paused=false,ready=false,failed=false,elapsed=0,owlElapsed=0,catElapsed=0,waterElapsed=0,lastWaterFrame=-1,last=null;
function sync(){pause.textContent=paused?'Resume scene':'Pause scene';pause.setAttribute('aria-pressed',String(paused));clouds.hidden=!cloudToggle.checked;status.textContent=failed?'A sky asset could not load. Reload the preview.':!ready?'Loading sky assets…':reduced.checked?'Reduced motion · static sky':paused?'Sky paused':`Aurora loop · ${24/Number(speed.value)} seconds`;}
pause.onclick=()=>{paused=!paused;sync();};reduced.onchange=sync;cloudToggle.onchange=sync;speed.onchange=sync;
preference.addEventListener('change',event=>{reduced.checked=event.matches;sync();});
function frameWeights(seconds){const phase=((seconds%24)+24)%24/6,index=Math.floor(phase),u=phase-index,eased=u*u*(3-2*u);const weights=[0,0,0,0];weights[index]=1-eased;weights[(index+1)%4]=eased;return weights;}
const owlToggle=document.querySelector('#owl-toggle'),owlTimeline=document.querySelector('#owl-timeline'),owlTime=document.querySelector('#owl-time'),owlStatus=document.querySelector('#owl-status');
document.querySelector('#owl-replay').onclick=()=>{owlElapsed=0;paused=false;owlToggle.checked=true;sync();};owlTimeline.oninput=()=>{owlElapsed=Number(owlTimeline.value);paused=true;sync();};
const catToggle=document.querySelector('#cat-toggle'),catTimeline=document.querySelector('#cat-timeline'),catTime=document.querySelector('#cat-time'),catStatus=document.querySelector('#cat-status');
document.querySelector('#cat-transform').onclick=()=>{catElapsed=Math.floor(catElapsed/8)*8+6;paused=false;catToggle.checked=true;sync();};document.querySelector('#cat-replay').onclick=()=>{catElapsed=0;paused=false;catToggle.checked=true;sync();};catTimeline.oninput=()=>{catElapsed=Number(catTimeline.value);paused=true;sync();};
const waterToggle=document.querySelector('#water-toggle'),waterStrength=document.querySelector('#water-strength'),waterOutput=document.querySelector('#water-strength-value');document.querySelector('#water-only').onclick=()=>showOnly(2);waterStrength.oninput=()=>{waterOutput.value=Number(waterStrength.value).toFixed(1)+'×';lastWaterFrame=-1;};waterToggle.onchange=()=>{lastWaterFrame=-1;};
function render(now){const dt=last===null?0:Math.min((now-last)/1000,.1);last=now;if(ready&&!paused&&!reduced.checked&&!document.hidden){if(!sky.hidden)elapsed+=dt*Number(speed.value);if(owlToggle.checked&&!animals.hidden)owlElapsed+=dt*Number(speed.value);if(catToggle.checked&&!animals.hidden)catElapsed+=dt*Number(speed.value);if(waterToggle.checked&&!water.canvas.hidden)waterElapsed+=dt*Number(speed.value);}const t=reduced.checked?0:elapsed;const weights=frameWeights(t);frames.forEach((img,i)=>{img.style.opacity=String(weights[i]);});clouds.style.backgroundPositionX=`${(t/100%1)*stage.clientWidth}px`;const owlSeconds=reduced.checked||!owlToggle.checked?0:owlElapsed;const state=owl.draw(owlSeconds);owlTimeline.value=String(state.t);owlTime.value=state.t.toFixed(1)+' s';if(owlStatus.textContent!==state.label)owlStatus.textContent=state.label;const catSeconds=reduced.checked||!catToggle.checked?0:catElapsed;const catState=cat.draw(catSeconds,!reduced.checked&&catToggle.checked);catTimeline.value=String(catState.t);catTime.value=catState.t.toFixed(1)+' s';if(catStatus.textContent!==catState.label)catStatus.textContent=catState.label;const waterTime=reduced.checked?0:waterElapsed;const waterFrame=Math.floor(waterTime*30);const waterActive=waterToggle.checked&&!reduced.checked;if(!water.canvas.hidden&&(lastWaterFrame!==waterFrame||water.canvas.dataset.active!==String(waterActive))){water.draw(waterTime,Number(waterStrength.value),waterActive);lastWaterFrame=waterFrame;water.canvas.dataset.active=String(waterActive);}requestAnimationFrame(render);}
document.addEventListener('visibilitychange',()=>{last=null;});
Promise.all(preloads).then(()=>{ready=true;sync();},()=>{failed=true;sync();});sync();requestAnimationFrame(render);



