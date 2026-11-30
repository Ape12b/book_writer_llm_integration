'use strict';
(() => {
 const $ = (id) => document.getElementById(id);
 const canvas=$('island'),ctx=canvas.getContext('2d',{alpha:true});
 const N=120, BASE_SECONDS=90, cache=new Map(), reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let saved={};try{saved=JSON.parse(localStorage.getItem('storysutra.hub.preferences')||'{}')||{};}catch{}
 let speed=Number.isFinite(saved.speed)?Math.max(.25,Math.min(4,saved.speed)):1;
 let direction=saved.reverse?-1:1, angle=0, playing=!reduced.matches, dragging=false,last=0,lastPaint='',hasDrawn=false,previousFocus=null,toastTimer;
 let firstImage=null,dialogPaused=false;
 const wrap=(v,m)=>((v%m)+m)%m;
 function persist(){try{localStorage.setItem('storysutra.hub.preferences',JSON.stringify({speed,reverse:direction<0}));}catch{}}
 function notify(text){$('toast').textContent=text;$('toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('visible'),2600);}
 function updateControls(){
  $('speed').value=String(speed);$('speed-value').value=`${speed}×`;$('speed').setAttribute('aria-valuetext',`${speed} times normal speed, ${(BASE_SECONDS/speed).toFixed(0)} seconds per turn`);
  $('turn-duration').value=`${(BASE_SECONDS/speed).toFixed(0)}s / turn`;
  $('rotation-status').textContent=dragging?'Exploring':!playing?'Orbit paused':speed>1?'Brisk orbit':speed<1?'Gentle orbit':'Slow orbit';
  $('play-toggle').setAttribute('aria-label',playing?'Pause rotation':'Resume rotation');$('play-toggle').setAttribute('aria-pressed',String(!playing));$('play-toggle').querySelector('use').setAttribute('href',playing?'#i-pause':'#i-play');
  $('reverse').setAttribute('aria-pressed',String(direction<0));$('reverse').title=direction<0?'Reverse rotation · currently clockwise':'Reverse rotation · currently counterclockwise';
  if($('reduce-motion'))$('reduce-motion').checked=!playing;
 }
 function setPlaying(value){playing=value;last=0;updateControls();}
 function setSpeed(value){speed=Math.round(Math.max(.25,Math.min(4,value))*4)/4;persist();updateControls();}
 function reset(){angle=0;direction=1;setSpeed(1);lastPaint='';updateControls();notify('Island view and speed reset');}
 function getFrame(i){
  i=wrap(i,N);const existing=cache.get(i);
  if(existing){cache.delete(i);cache.set(i,existing);return existing.complete&&existing.naturalWidth?existing:null;}
  const img=new Image();img.decoding='async';cache.set(i,img);
  while(cache.size>18)cache.delete(cache.keys().next().value);
  img.onload=()=>{if(i===0&&!firstImage)firstImage=img;lastPaint='';};
  img.onerror=()=>{cache.delete(i);if(i===0&&!hasDrawn){$('world-loading').querySelector('span:last-child').textContent='The island views could not load. Please reopen this folder’s index.html.';}};
  img.src=`assets/turntable/view_${String(i).padStart(3,'0')}.webp`;
  return null;
 }
 function paint(){
  const frame=wrap(angle,360)/360*N,a=Math.floor(frame),b=(a+1)%N,t=frame-a;
  const A=getFrame(a),B=getFrame(b),key=`${a}:${t.toFixed(3)}:${!!A}:${!!B}`;
  getFrame(wrap(a+2*direction,N));
  if(key===lastPaint)return;lastPaint=key;
  if(!A&&!B&&!firstImage)return;
  ctx.clearRect(0,0,768,768);
  if(A&&B){ctx.globalAlpha=1-t;ctx.drawImage(A,0,0,768,768);ctx.globalCompositeOperation='lighter';ctx.globalAlpha=t;ctx.drawImage(B,0,0,768,768);ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;}
  else ctx.drawImage(A||B||firstImage,0,0,768,768);
  if(!hasDrawn){hasDrawn=true;$('world-loading').hidden=true;}
  canvas.dataset.angle=wrap(angle,360).toFixed(3);canvas.dataset.cachedViews=String(cache.size);
 }
 function tick(time){
  const dt=last?Math.min((time-last)/1000,.5):0;last=time;
  if(playing&&!dragging&&!dialogPaused&&!document.hidden)angle=wrap(angle+dt*360/BASE_SECONDS*speed*direction,360);
  if(!document.hidden&&document.body.dataset.scene==='island')paint();requestAnimationFrame(tick);
 }
 $('speed').addEventListener('input',e=>setSpeed(Number(e.target.value)));
 $('play-toggle').addEventListener('click',()=>setPlaying(!playing));
 $('reverse').addEventListener('click',()=>{direction*=-1;persist();updateControls();});
 $('reset').addEventListener('click',reset);
 let pointerId=null,px=0,startX=0,startY=0,moved=false;
 canvas.addEventListener('pointerdown',e=>{if(e.button!==0)return;pointerId=e.pointerId;px=startX=e.clientX;startY=e.clientY;moved=false;dragging=true;canvas.setPointerCapture(e.pointerId);canvas.classList.add('dragging');updateControls();});
 canvas.addEventListener('pointermove',e=>{if(e.pointerId!==pointerId)return;if(e.pointerType==='touch'&&!moved&&Math.abs(e.clientY-startY)>Math.abs(e.clientX-startX)+8){endDrag(e);return;}if(Math.abs(e.clientX-startX)>3)moved=true;angle=wrap(angle-(e.clientX-px)*.38,360);px=e.clientX;lastPaint='';});
 function endDrag(e){if(e.pointerId!==pointerId)return;try{canvas.releasePointerCapture(e.pointerId);}catch{}pointerId=null;dragging=false;canvas.classList.remove('dragging');last=0;updateControls();}
 canvas.addEventListener('pointerup',endDrag);canvas.addEventListener('pointercancel',endDrag);canvas.addEventListener('lostpointercapture',e=>{if(pointerId!==null)endDrag(e);});
 canvas.addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight',' ','Home','+','-'].includes(e.key))e.preventDefault();if(e.key==='ArrowLeft')angle-=6;if(e.key==='ArrowRight')angle+=6;if(e.key===' ')setPlaying(!playing);if(e.key==='Home')reset();if(e.key==='+')setSpeed(speed+.25);if(e.key==='-')setSpeed(speed-.25);lastPaint='';});
 document.addEventListener('visibilitychange',()=>{last=0;});reduced.addEventListener('change',e=>{if(e.matches)setPlaying(false);});
 const panels={
  write:{title:'The writing studio',icon:'quill',eyebrow:'CRAFT YOUR TALES',description:'A home for the stories only you can tell. This is a placeholder for the writing workspace.',rows:[['Manuscripts','Draft, organize chapters, and find your voice.'],['World & characters','Keep the people, places, and details together.'],['Writing sessions','Set a gentle goal and settle into your flow.']]},
  read:{title:'Your story library',icon:'book',eyebrow:'IMMERSE IN STORIES',description:'Step into another world. This is a placeholder for the library and reading workspace.',rows:[['Your bookshelf','A place for your books and saved stories.'],['Continue reading','Pick up where you left off.'],['Notes & highlights','Collect the passages that stay with you.']]},
  analytics:{title:'Your creative rhythm',icon:'chart',eyebrow:'TRACK YOUR FLOW',description:'A thoughtful view of your writing journey. Charts on the hub are illustrative; no reading or writing activity is being tracked in this prototype.',rows:[['Writing activity','Words, sessions, and time in flow.'],['Goals & milestones','Small steps toward something wonderful.'],['Story insights','Explore patterns across your work.']]},
  connections:{title:'Your AI companions',icon:'orbit',eyebrow:'INSPIRATION, CONNECTED',description:'A placeholder for managing model providers and assistants. No accounts are connected and no requests are sent.',rows:[['Model connections','Connect OpenAI, Claude, Gemini, or a local model.'],['Creative companions','Choose an assistant for the way you work.'],['Knowledge & context','Give your companions the right references.']]},
  help:{title:'Make yourself at home',icon:'help',eyebrow:'A SMALL GUIDE',description:'This hub is an interactive visual prototype. The four workspaces are placeholders; your existing application and data are unchanged.',html:'<ul class="help-list"><li><b>Explore the island</b><br>Drag left or right. With the island focused, use <kbd>←</kbd> and <kbd>→</kbd> to turn.</li><li><b>Find your pace</b><br>Use the speed slider from 0.25× to 4×. The default orbit takes 90 seconds.</li><li><b>Take a breath</b><br>Pause, reverse, or reset with the controls below the island. Press <kbd>Space</kbd> while the island is focused to pause.</li><li><b>Reduced motion</b><br>System reduced-motion preferences start the island paused. You can also pause it in Display preferences.</li></ul>'},
  notifications:{title:'A quiet moment',icon:'bell',eyebrow:'NOTIFICATIONS',description:'There are no notifications in this prototype.',rows:[['All caught up','Your creative world is ready whenever you are.']]},
  profile:{title:'Welcome, Apratim',icon:'spark',eyebrow:'YOUR CORNER OF THE WORLD',description:'Profile placeholder. This preview does not access or change account details.',rows:[['Apratim Bajpai','Personal workspace'],['Account & preferences','Profile settings will live here.']]},
  settings:{title:'A world at your pace',icon:'spark',eyebrow:'DISPLAY PREFERENCES',description:'These controls affect only this hub preview. Speed and direction are remembered locally in this browser.',html:'<label class="preference-row"><span>Pause automatic rotation<small>You can still drag the island to explore.</small></span><input id="reduce-motion" type="checkbox"></label><label class="preference-row"><span>Reverse orbit<small>Let your world turn the other way.</small></span><input id="reverse-setting" type="checkbox"></label><div class="preference-row"><span>Default orbit<small>90 seconds per full turn at 1× speed.</small></span><button id="reset-settings" class="gold-button">Reset speed</button></div>'}
 };
 const dialog=$('workspace-dialog');
 function openPanel(id,trigger){
  const p=panels[id];if(!p)return;previousFocus=trigger||document.activeElement;dialogPaused=true;
  $('dialog-title').textContent=p.title;$('dialog-description').textContent=p.description;$('dialog-eyebrow').textContent=p.eyebrow;$('dialog-icon').querySelector('use').setAttribute('href',`#i-${p.icon}`);
  $('dialog-content').innerHTML=p.html||`<div class="placeholder-list">${p.rows.map(([title,desc])=>`<div class="placeholder-row"><span><b>${title}</b><small>${desc}</small></span><span class="placeholder-badge">${['help','notifications','profile','settings'].includes(id)?'Preview':'Coming soon'}</span></div>`).join('')}</div>`;
  $('dialog-note').textContent=['write','read','analytics','connections'].includes(id)?'Workspace placeholder · Your data is unchanged':'Local preview · No account connection';
  if(id==='settings'){
   $('reduce-motion').checked=!playing;$('reduce-motion').addEventListener('change',e=>setPlaying(!e.target.checked));
   $('reverse-setting').checked=direction<0;$('reverse-setting').addEventListener('change',e=>{direction=e.target.checked?-1:1;persist();updateControls();});
   $('reset-settings').addEventListener('click',()=>{setSpeed(1);notify('Orbit speed reset to 90 seconds per turn');});
  }
  dialog.dataset.panel=id;if(!dialog.open)dialog.showModal();$('close-dialog').focus();
 }
 function closePanel(){dialog.close();}
 document.querySelectorAll('[data-panel]').forEach(el=>el.addEventListener('click',()=>openPanel(el.dataset.panel,el)));
 document.querySelectorAll('[data-home]').forEach(el=>el.addEventListener('click',()=>{if(dialog.open)closePanel();window.scrollTo({top:0,behavior:reduced.matches?'instant':'smooth'});notify('Welcome to your hub');}));
 document.querySelector('.brand').addEventListener('click',e=>{e.preventDefault();if(dialog.open)closePanel();window.scrollTo({top:0,behavior:reduced.matches?'instant':'smooth'});});
 $('close-dialog').addEventListener('click',closePanel);$('back-to-hub').addEventListener('click',closePanel);
 dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closePanel();}});
 dialog.addEventListener('close',()=>{dialogPaused=false;last=0;previousFocus?.focus();});
 window.storysutraHub={getState:()=>({angle,speed,playing,direction,dialogPaused,dragging}),setAngle:(value)=>{angle=wrap(value,360);lastPaint='';},setPlaying,setSpeed,reset};
 document.body.dataset.scene='windmill';updateControls();requestAnimationFrame(tick);
})();
