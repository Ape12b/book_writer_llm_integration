// Records the real development app's renderer, not a mockup. Local demo data only.
import {launch,sleep,repo} from './lib.mjs';
import {createServer} from 'node:http';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const root=resolve('artifacts/demo-video');mkdirSync(root,{recursive:true});
const app=await launch({dataDir:resolve('.preview-tools/video-demo-data2'),port:9381,scale:'1'});
await app.send('Emulation.setDeviceMetricsOverride',{width:1600,height:900,deviceScaleFactor:1,mobile:false});
await app.waitFor('!!document.querySelector(".stage")',30000);
let recording=null,busy=false,frames=[],counter=0;
const timer=setInterval(async()=>{if(!recording||busy)return;busy=true;try{const {data}=await app.send('Page.captureScreenshot',{format:'jpeg',quality:85});const f=join(root,recording,`${String(counter++).padStart(6,'0')}.jpg`);writeFileSync(f,Buffer.from(data,'base64'));frames.push({file:f,time:Date.now()})}catch(e){console.error(e.message)}finally{busy=false}},125);
const server=createServer(async(req,res)=>{let b='';for await(const x of req)b+=x;try{const q=JSON.parse(b||'{}');let result;
 if(q.action==='ui')result=await app.ui();
 else if(q.action==='eval')result=await app.eval(q.code);
 else if(q.action==='click')result=await app.click(q.selector);
 else if(q.action==='text')result=await app.clickText(q.text,q.scope||'button');
 else if(q.action==='type')result=await app.type(q.text);
 else if(q.action==='paste')result=await app.paste(q.text);
 else if(q.action==='key')result=await app.key(q.key,q.opts||{});
 else if(q.action==='start'){mkdirSync(join(root,q.name),{recursive:true});frames=[];counter=0;recording=q.name;result='recording';}
 else if(q.action==='stop'){const name=recording;recording=null;while(busy)await sleep(50);writeFileSync(join(root,name,'frames.json'),JSON.stringify(frames));result={frames:frames.length};}
 else if(q.action==='shot'){const {data}=await app.send('Page.captureScreenshot',{format:'png'});writeFileSync(join(root,'preview.png'),Buffer.from(data,'base64'));result='saved';}
 else if(q.action==='quit'){clearInterval(timer);await app.quit();server.close();result='closed';}
 else throw Error('unknown action');
 res.end(JSON.stringify({ok:true,result}));
 }catch(e){console.error(e);res.end(JSON.stringify({ok:false,error:e.message}))}});
server.listen(9382,'127.0.0.1',()=>console.log('DEMO_READY'));
