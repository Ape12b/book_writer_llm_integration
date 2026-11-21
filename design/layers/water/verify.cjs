const assert=require('node:assert/strict');
require('./water.js');
const water=globalThis.NocturneWater;
for(let y=690;y<=941;y+=3){for(let t=0;t<32;t+=.17){const a=water.displacement(y,t,1.5),b=water.displacement(y,t+32,1.5);assert(Number.isFinite(a.x)&&Number.isFinite(a.y));assert(Math.abs(a.x)<=5.400001);assert(Math.abs(a.y)<=1.650001);assert(Math.abs(a.x-b.x)<1e-10);assert(Math.abs(a.y-b.y)<1e-10);const zero=water.displacement(y,t,0);assert(zero.x===0&&zero.y===0);}}
const calls=[],contexts=[];
function context(){const ctx={clearRect(){},drawImage(...args){calls.push(args);},save(){},restore(){},beginPath(){},ellipse(){},stroke(){},moveTo(){},lineTo(){},composites:[]};Object.defineProperty(ctx,'globalCompositeOperation',{set(value){ctx.composites.push(value);}});contexts.push(ctx);return ctx;}
global.document={createElement(){const ctx=context();return{setAttribute(){},getContext(){return ctx;}};}};
global.Image=class{constructor(){this.complete=true;this.naturalWidth=1672;this.naturalHeight=941;}decode(){return Promise.resolve();}};
const renderer=water.create();renderer.draw(3,.8,true);
const bands=calls.filter(args=>args.length===9);
assert.equal(bands.length,126);
for(const [,sx,sy,sw,sh,dx,dy,dw,dh] of bands){assert([sx,sy,sw,sh,dx,dy,dw,dh].every(Number.isFinite));assert(sy>=0&&sy+sh<=941);assert(dy>=690&&dy+dh<=941);}
assert(contexts[0].composites.includes('destination-in'));
assert.equal(contexts[0].composites.at(-1),'source-over');
const previous=calls.length;renderer.draw(3,.8,true);assert.equal(calls.length,previous);
renderer.draw(0,.8,false);assert.equal(calls.length,previous+1);
console.log('PASS: wave bounds, seamless period, zero strength, render sampling, shoreline mask, static mode and unchanged-frame skip');
