/* Run with the repository's existing Electron runtime. No existing app data used. */
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');
const output=path.join(__dirname,'verification');fs.mkdirSync(output,{recursive:true});
app.setPath('userData',path.join(output,'electron-test-profile'));
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 let win;const errors=[];
 try{
  win=new BrowserWindow({width:1536,height:1024,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
  win.webContents.on('console-message',(event)=>{if(event.level==='error')errors.push(event.message);});
  await win.loadFile(path.join(__dirname,'index.html'));
  const run=(code)=>win.webContents.executeJavaScript(code);
  // The test has no on-screen window: emulate a visible document for animation checks.
  await run(`void Object.defineProperty(document,'hidden',{get:()=>false,configurable:true})`);
  await run(`new Promise((resolve,reject)=>{let count=0;const timer=setInterval(()=>{if(document.querySelector('#world-loading').hidden){clearInterval(timer);resolve(true)}else if(++count>100){clearInterval(timer);reject(new Error('Island asset did not load'))}},100)})`);
  await run(`document.getElementById('play-toggle').click()`);
  await run(`document.getElementById('reset').click();document.getElementById('toast').classList.remove('visible')`);
  await new Promise(r=>setTimeout(r,500));
  const initial=await run(`({angle:+document.querySelector('#island').dataset.angle,paused:document.querySelector('#play-toggle').getAttribute('aria-pressed'),scroll:document.documentElement.scrollWidth,width:innerWidth})`);
  assert.equal(initial.paused,'true');assert.ok(initial.scroll<=initial.width,'Desktop horizontal overflow');
  fs.writeFileSync(path.join(output,'hub-desktop.png'),(await win.webContents.capturePage()).toPNG());
  for(const panel of ['write','read','analytics','connections','help','notifications','profile','settings']){
   const state=await run(`(()=>{document.querySelector('[data-panel="${panel}"]').click();let d=document.querySelector('dialog');return {open:d.open,panel:d.dataset.panel,title:document.getElementById('dialog-title').textContent}})()`);
   assert.equal(state.open,true);assert.equal(state.panel,panel);assert.ok(state.title);
   if(panel==='write')fs.writeFileSync(path.join(output,'writing-placeholder.png'),(await win.webContents.capturePage()).toPNG());
   await run(`document.getElementById('close-dialog').click()`);
  }
  await run(`document.getElementById('speed').value='4';document.getElementById('speed').dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('play-toggle').click()`);
  const start=await run(`+document.querySelector('#island').dataset.angle`);
  await new Promise(r=>setTimeout(r,1100));
  const fast=await run(`({angle:+document.querySelector('#island').dataset.angle,duration:document.querySelector('#turn-duration').value,speed:document.querySelector('#speed-value').value})`);
  assert.equal(fast.duration,'23s / turn');assert.equal(fast.speed,'4×');assert.ok((fast.angle-start+360)%360>10,'Fast rotation should advance');
  await run(`document.getElementById('reverse').click()`);const reverseStart=await run(`+document.querySelector('#island').dataset.angle`);await new Promise(r=>setTimeout(r,600));const reverseEnd=await run(`+document.querySelector('#island').dataset.angle`);assert.ok((reverseStart-reverseEnd+360)%360>4,'Reverse should decrease angle');
  await run(`document.getElementById('play-toggle').click()`);const pauseStart=await run(`+document.querySelector('#island').dataset.angle`);await new Promise(r=>setTimeout(r,400));const pauseEnd=await run(`+document.querySelector('#island').dataset.angle`);assert.equal(pauseStart,pauseEnd);
  const beforeKeys=pauseEnd;await run(`document.getElementById('island').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`);await new Promise(r=>setTimeout(r,100));const afterKeys=await run(`+document.querySelector('#island').dataset.angle`);assert.ok(Math.abs((afterKeys-beforeKeys+360)%360-6)<.01);
  await run(`document.getElementById('island').focus()`);const beforeDrag=await run(`+document.querySelector('#island').dataset.angle`);win.webContents.sendInputEvent({type:'mouseDown',x:760,y:430,button:'left',clickCount:1});win.webContents.sendInputEvent({type:'mouseMove',x:840,y:430,movementX:80,movementY:0});win.webContents.sendInputEvent({type:'mouseUp',x:840,y:430,button:'left',clickCount:1});await new Promise(r=>setTimeout(r,150));const afterDrag=await run(`+document.querySelector('#island').dataset.angle`);assert.ok((beforeDrag-afterDrag+360)%360>20,'Dragging must rotate the island');
  await run(`document.getElementById('reset').click()`);
  win.setContentSize(1366,768);await new Promise(r=>setTimeout(r,300));const laptop=await run(`({height:innerHeight,scroll:document.documentElement.scrollHeight,width:innerWidth,scrollWidth:document.documentElement.scrollWidth})`);assert.ok(laptop.scrollWidth<=laptop.width,'Laptop horizontal overflow');assert.ok(laptop.scroll<=laptop.height+2,'Laptop layout should fit without vertical scrolling');fs.writeFileSync(path.join(output,'hub-laptop.png'),(await win.webContents.capturePage()).toPNG());
  await win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await win.reload();
  await new Promise(r=>setTimeout(r,500));assert.equal(await run(`document.getElementById('play-toggle').getAttribute('aria-pressed')`),'true');
  win.setContentSize(390,844);await new Promise(r=>setTimeout(r,500));
  const mobile=await run(`({scroll:document.documentElement.scrollWidth,width:innerWidth,portals:document.querySelectorAll('.portal').length})`);assert.ok(mobile.scroll<=mobile.width,'Mobile horizontal overflow');assert.equal(mobile.portals,4);
  fs.writeFileSync(path.join(output,'hub-mobile.png'),(await win.webContents.capturePage()).toPNG());
  assert.equal(errors.length,0,JSON.stringify(errors));
  fs.writeFileSync(path.join(output,'checks.json'),JSON.stringify({passed:true,desktop:initial,laptop,mobile,speed:fast,checks:['four menu placeholders','utility panels','4x rotation','reverse','pause','keyboard turn','pointer drag rotates island','reduced motion starts paused','desktop laptop and mobile layout','local asset load'],consoleErrors:errors},null,2));
  console.log('HUB CHECKS PASSED');win.destroy();app.exit(0);
 }catch(e){console.error(e);if(win)win.destroy();app.exit(1);}
});
