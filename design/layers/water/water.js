(function(root){
'use strict';
const WIDTH=1672,HEIGHT=941,TOP=690,LOOP=32,TAU=Math.PI*2;
function displacement(y,seconds,strength=1){const phase=TAU*seconds/LOOP,depth=Math.max(0,Math.min(1,(y-TOP)/(HEIGHT-TOP))),amplitude=(.45+.55*depth)*strength;return{x:(Math.sin(y*.079+phase*3)*2.4+Math.sin(y*.031-phase*2)*1.2)*amplitude,y:Math.sin(y*.047+phase*2)*1.1*amplitude};}
function create(){const canvas=document.createElement('canvas');canvas.width=WIDTH;canvas.height=HEIGHT;canvas.className='water-canvas';canvas.setAttribute('aria-label','Gently rippling lake with moving building reflections');const ctx=canvas.getContext('2d'),surface=document.createElement('canvas');surface.width=WIDTH;surface.height=HEIGHT;const paint=surface.getContext('2d'),image=new Image();image.src='03-water.png';const loaded=image.decode();let previous=null;
function draw(seconds,strength=.8,animated=true){if(!image.complete||!image.naturalWidth)return;const signature=[seconds,strength,animated].join(':');if(signature===previous)return;previous=signature;ctx.clearRect(0,0,WIDTH,HEIGHT);ctx.drawImage(image,0,0,WIDTH,HEIGHT);if(!animated||strength===0)return;
paint.clearRect(0,0,WIDTH,HEIGHT);const sx=image.naturalWidth/WIDTH,sy=image.naturalHeight/HEIGHT;
// Distort the texture in narrow bands; reflections and water move together.
for(let y=TOP;y<HEIGHT;y+=2){const d=displacement(y,seconds,strength),band=Math.min(2,HEIGHT-y),sourceY=Math.max(0,Math.min(HEIGHT-band,y+d.y));paint.drawImage(image,0,sourceY*sy,image.naturalWidth,band*sy,d.x,y,WIDTH,band);}
ctx.drawImage(surface,0,0);
// Low-contrast horizontal glints; deterministic phases avoid random flicker.
ctx.save();ctx.globalCompositeOperation='screen';const phase=TAU*seconds/LOOP;
for(let i=0;i<60;i++){const x=350+(i*127)%1010,y=706+(i*43)%225,wave=.5+.5*Math.sin(phase*(1+i%3)+i*2.399),depth=(y-TOP)/(HEIGHT-TOP);ctx.strokeStyle=`rgba(169,255,239,${(.025+.085*wave)*strength})`;ctx.lineWidth=.65+depth*.45;ctx.beginPath();ctx.ellipse(x+Math.sin(phase*2+i)*4*strength,y,5+(i%7)*2+depth*7,.4+depth*.5,0,Math.PI*1.05,Math.PI*1.95);ctx.stroke();}
for(const [i,x] of [518,620,671,830,980].entries()){for(let j=0;j<5;j++){const y=727+j*12+i%2*4,pulse=.5+.5*Math.sin(phase*2+i*1.7+j);ctx.strokeStyle=`rgba(255,224,134,${(.025+.09*pulse)*strength})`;ctx.lineWidth=.8;const d=displacement(y,seconds,strength);ctx.beginPath();ctx.moveTo(x+d.x-4-j,y);ctx.lineTo(x+d.x+5+j,y+.3);ctx.stroke();}}
ctx.restore();
// Original alpha is the fixed shoreline mask: highlights cannot reach land.
ctx.globalCompositeOperation='destination-in';ctx.drawImage(image,0,0,WIDTH,HEIGHT);ctx.globalCompositeOperation='source-over';}
return{canvas,loaded,draw};}
root.NocturneWater={create,displacement,WIDTH,HEIGHT,LOOP};
})(globalThis);
