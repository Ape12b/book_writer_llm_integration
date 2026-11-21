(function(root){
'use strict';
const FORMS=['Witch cat','Ninja cat','Halloween cat'],DURATION=24,POSITION={x:327,y:677};
function sample(seconds){const t=((seconds%DURATION)+DURATION)%DURATION,segment=Math.floor(t/8),local=t%8,burst=local>=6,progress=burst?(local-6)/2:0,effectFrame=burst?Math.min(7,Math.floor(progress*8)):-1,form=(segment+(effectFrame>=3?1:0))%3;return{t,local,form,pose:!burst&&local>=3.2&&local<3.45?1:0,effectFrame,progress,catVisible:effectFrame<2||effectFrame>4,label:burst?`Transforming: ${FORMS[segment]} to ${FORMS[(segment+1)%3]}`:FORMS[form]};}
function create(){const canvas=document.createElement('canvas');canvas.width=1672;canvas.height=941;canvas.className='cat-canvas';canvas.setAttribute('aria-hidden','true');const ctx=canvas.getContext('2d'),cats=new Image(),burst=new Image();cats.src='cat/cat-forms.png';burst.src='cat/transformation-burst.png';const loaded=Promise.all([cats.decode(),burst.decode()]);
function draw(seconds,idle=true){const state=sample(seconds);ctx.clearRect(0,0,1672,941);if(!cats.complete||!cats.naturalWidth||!burst.complete||!burst.naturalWidth)return state;const w=cats.naturalWidth/3,h=cats.naturalHeight/2,size=.17;ctx.save();ctx.translate(POSITION.x,POSITION.y);if(idle&&state.effectFrame<0)ctx.scale(1,1+Math.sin(state.t*2)*.012);if(state.catVisible)ctx.drawImage(cats,state.form*w,state.pose*h,w,h,-w*.54*size,-h*.977*size,w*size,h*size);ctx.restore();
if(state.effectFrame>=0){const ew=burst.naturalWidth/4,eh=burst.naturalHeight/2,f=state.effectFrame,s=.36;ctx.save();ctx.translate(POSITION.x,POSITION.y-43);ctx.drawImage(burst,f%4*ew,Math.floor(f/4)*eh,ew,eh,-ew*s/2,-eh*s/2,ew*s,eh*s);ctx.restore();}return state;}
return{canvas,loaded,draw};}
root.NocturneCat={sample,create,DURATION,POSITION,FORMS};
})(globalThis);
