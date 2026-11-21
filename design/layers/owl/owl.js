(function(root){
'use strict';
const HOME={x:826,y:310},DEST={x:1375,y:222},DURATION=20;
const mix=(a,b,t)=>a+(b-a)*t,smooth=t=>t*t*(3-2*t);
function line(a,b,u){return{x:mix(a.x,b.x,u),y:mix(a.y,b.y,u)};}
function curve(a,b,c,d,t){const s=1-t;return{x:s*s*s*a.x+3*s*s*t*b.x+3*s*t*t*c.x+t*t*t*d.x,y:s*s*s*a.y+3*s*s*t*b.y+3*s*t*t*c.y+t*t*t*d.y};}
function sample(seconds){const t=((seconds%DURATION)+DURATION)%DURATION;let p=HOME,frame=0,opacity=1,scale=1,rotation=0,spark=0,label='Resting on the classroom roof';
 if(t>=3&&t<3.8){const u=(t-3)/.8;p=line(HOME,{x:855,y:260},u*u);frame=u<.3?1:2;rotation=-.12*Math.sin(u*Math.PI);label='Taking off';}
 else if(t>=3.8&&t<8.8){const u=(t-3.8)/5;p=curve({x:855,y:260},{x:950,y:60},{x:1200,y:75},{x:1320,y:190},u);frame=[2,3,4,3][Math.floor((t-3.8)*8)%4];rotation=mix(-.13,.12,u);label='Flying to the divination tower';}
 else if(t>=8.8&&t<10){const u=(t-8.8)/1.2;p=line({x:1320,y:190},DEST,smooth(u));frame=u<.6?6:7;rotation=.08*(1-u);label='Landing on the tower';}
 else if(t>=10&&t<13.8){p=DEST;frame=t<10.4?7:0;label='Resting on the tower';}
 else if(t>=13.8&&t<15){const u=(t-13.8)/1.2;p=DEST;opacity=1-smooth(u);scale=1-.5*u;spark=Math.sin(u*Math.PI);label='Vanishing in a shimmer';}
 else if(t>=15&&t<15.6){p=HOME;opacity=0;label='Returning through the hidden passage';}
 else if(t>=15.6&&t<17){const u=(t-15.6)/1.4;p=HOME;opacity=smooth(u);scale=.5+.5*u;spark=Math.sin(u*Math.PI);label='Reappearing at the classroom';}
 return{...p,t,frame,opacity,scale,rotation,spark,label};
}
function create(){const canvas=document.createElement('canvas');canvas.width=1672;canvas.height=941;canvas.className='owl-canvas';canvas.setAttribute('aria-hidden','true');const ctx=canvas.getContext('2d'),sheet=new Image();sheet.src='owl/owl-sprites.png';const loaded=sheet.decode();
 // Full sheet cells; anchors follow each pose's feet rather than its bounding box.
 const anchors=[[.59,.83],[.64,.83],[.56,.79],[.58,.76],[.60,.69],[.59,.63],[.56,.78],[.59,.81]];
 function draw(seconds){ctx.clearRect(0,0,1672,941);const state=sample(seconds);if(!sheet.complete||!sheet.naturalWidth)return state;const w=sheet.naturalWidth/4,h=sheet.naturalHeight/2,f=state.frame,a=anchors[f],size=.23;ctx.save();ctx.translate(state.x,state.y);ctx.rotate(state.rotation);ctx.scale(state.scale,state.scale);ctx.globalAlpha=state.opacity;ctx.drawImage(sheet,f%4*w,Math.floor(f/4)*h,w,h,-a[0]*w*size,-a[1]*h*size,w*size,h*size);ctx.restore();
 if(state.spark>0){ctx.save();ctx.globalCompositeOperation='lighter';for(let i=0;i<26;i++){const angle=i*2.399,spread=12+state.spark*(18+i%7*3),x=state.x+Math.cos(angle+state.t)*spread,y=state.y-30+Math.sin(angle)*spread;ctx.globalAlpha=state.spark*(.35+i%3*.2);ctx.fillStyle=i%3?'#c6a0ff':'#fff1b3';ctx.shadowColor='#b780ff';ctx.shadowBlur=9;const r=i%4===0?2.2:1.2;ctx.beginPath();ctx.moveTo(x-r,y);ctx.lineTo(x,y-r*2);ctx.lineTo(x+r,y);ctx.lineTo(x,y+r*2);ctx.closePath();ctx.fill();}ctx.restore();}return state;}
 return{canvas,loaded,draw};}
root.NocturneOwl={sample,create,DURATION,HOME,DEST};
})(globalThis);
