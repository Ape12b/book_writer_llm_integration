// Isolated v1: real renderer/GLBs and native wheel input; no extra renderer or WebGL context.
import type { BrowserWindow } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SmokeContext } from './smoke-ui';
import { assertSmokeDataDir } from './smoke-guard';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke, reloadSmokeApp } from './smoke-navigation';
import { createSceneModelDelay } from './smoke-scene-delay';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const SHIP = '.ship-hub-stage iframe[title="Ship navigation"]';
const CREW = '[data-crew-viewport].crew-viewer';
interface Snapshot { status: string; opacity: number; overlay: number; committed: boolean; models: number; visibleModels: number; modelIds: string[]; draws: number; triangles: number; renders: number; zoom: number; yaw: number; pitch: number; reduced: string; paused: string; transition: string; animation: string; animationName: string; character: string; viewerId: string; fetches: number; parses: number; compiles: number; uploads: number; materializing: boolean; materializationDuration: number; memory:{textures:number;geometries:number}|null; resourceBudget:{textures:number;geometries:number;normalMaps:number}|null }

export async function runSceneArrivalSmoke(win: BrowserWindow, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  assertSmokeDataDir(ctx.isolatedDataDir);
  if (resolve(ctx.store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Scene smoke refused: store is not the isolated smoke directory.');
  const wc = win.webContents, delays = createSceneModelDelay(1000), shots = process.env.NOCTURNE_SHOT_DIR;
  const rendererErrors:string[]=[],expectedContextErrors:string[]=[];
  let contextLossInjected=false;
  const consoleMessage=(...args:unknown[])=>{
    const first=args[0] as {level?:unknown;message?:string;sourceId?:string}|undefined;
    const details=first&&typeof first==='object'&&'message'in first?first:{level:args[1],message:String(args[2]??''),sourceId:String(args[4]??'')};
    if(details.level!=='error'&&details.level!==3)return;
    const message=String(details.message??'');
    if(contextLossInjected&&/CONTEXT_LOST_WEBGL|THREE\.WebGLRenderer:\s*Context Lost/i.test(message))expectedContextErrors.push(message);
    else rendererErrors.push(`${message} (${details.sourceId??''})`);
  };
  wc.on('console-message',consoleMessage);
  if (shots) mkdirSync(shots, { recursive: true });
  const js = <T = unknown>(code: string) => wc.executeJavaScript(code) as Promise<T>;
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name: `[v1] ${name}`, ok, detail });
  const wait = async (predicate: () => Promise<unknown> | unknown, label: string, timeout = 30000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await predicate()) return; await sleep(25); }
    throw new Error('Timed out waiting for ' + label);
  };
  const must = (code: string, label: string, timeout?: number) => wait(() => js<boolean>(`!!(${code})`), label, timeout);
  const shot = async (name: string) => { const image = await wc.capturePage(); if (shots) writeFileSync(join(shots, `v1-${name}.png`), image.toPNG()); return image; };
  const click = async (selector: string) => {
    await must(`document.querySelector(${JSON.stringify(selector)})`, selector);
    const point = await js<{ x: number; y: number }>(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(point.x), y: Math.round(point.y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(point.x), y: Math.round(point.y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(point.x), y: Math.round(point.y), button: 'left', clickCount: 1 });
    await sleep(30);
  };
  const read = (kind: 'ship' | 'crew') => js<Snapshot>(`(()=>{
    const f=${kind === 'ship' ? `document.querySelector(${JSON.stringify(SHIP)})` : 'null'},d=f?f.contentDocument:document,w=f?f.contentWindow:window;
    const root=${kind === 'ship' ? 'd?.body' : `document.querySelector(${JSON.stringify(CREW)})`};if(!root)return null;
    const c=root.querySelector(${JSON.stringify(kind === 'ship' ? '#ship' : '#crew-canvas')}),m=root.querySelector('#render-state')?.dataset??{},s=${kind === 'ship' ? 'w.__plunderShip' : 'w.__plunderCrew'}?.getState?.()??{};
    const a=root.querySelector('.ship-arrival,.crew-atmosphere'),mist=root.querySelector('.model-arrival__mist i,.crew-mist');
    const css=e=>e?w.getComputedStyle(e):null;
    let modelIds=[];try{modelIds=JSON.parse(m.modelIds??'[]');}catch{}
    let memory=null;try{memory=JSON.parse(m.memory??'null');}catch{}
    let resourceBudget=null;try{resourceBudget=JSON.parse(m.resourceBudget??'null');}catch{}
    return{status:root.dataset.scene??root.dataset.status??m.status,opacity:Number(css(c)?.opacity??0),overlay:css(a)?.display==='none'?0:Number(css(a)?.opacity??0),committed:m.firstFrameCommitted==='true',models:Number(m.modelCount??s.meshCount??0),visibleModels:Number(m.visibleModelCount??0),modelIds,draws:Number(m.drawCalls??s.drawCalls??0),triangles:Number(m.renderedTriangles??s.triangles??0),renders:Number(m.renderCount??s.renderCount??0),zoom:Number(m.zoom??s.zoom??1),yaw:Number(m.yaw??s.yaw??0),pitch:Number(m.pitch??s.pitch??0),reduced:root.dataset.reduced??m.reduced,paused:root.dataset.paused??m.paused,transition:css(c)?.transitionDuration??'',animation:css(mist)?.animationPlayState??'',animationName:css(mist)?.animationName??'',character:m.character??'',viewerId:m.viewerId??'',fetches:Number(m.fetchCount??0),parses:Number(m.parseCount??0),compiles:Number(m.compileCount??0),uploads:Number(m.uploadWarmCount??0),materializing:m.materializing==='true'||root.dataset.materializing==='true',materializationDuration:Number(m.materializationDuration??root.dataset.materializationDuration??0),memory,resourceBudget};
  })()`);
  const wheel = async (kind: 'ship' | 'crew', deltaY: number, count: number) => {
    const point = await js<{ x: number; y: number }>(`(()=>{const f=${kind === 'ship' ? `document.querySelector(${JSON.stringify(SHIP)})` : 'null'},d=f?f.contentDocument:document,c=d.querySelector(${JSON.stringify(kind === 'ship' ? '#ship' : `${CREW} #crew-canvas`)}).getBoundingClientRect(),r=f?.getBoundingClientRect();return{x:(r?.x??0)+(f?.clientLeft??0)+c.x+c.width/2,y:(r?.y??0)+(f?.clientTop??0)+c.y+c.height/2};})()`);
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(point.x), y: Math.round(point.y) });
    for (let index = 0; index < count; index++) { wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(point.x), y: Math.round(point.y), deltaX: 0, deltaY, canScroll: true }); await sleep(35); }
    await sleep(80);
  };
  wc.session.webRequest.onBeforeRequest({ urls: ['file:///*.glb', '*://*/*.glb'] }, (details, callback) => {
    if (details.webContentsId !== wc.id) { callback({ cancel: false }); return; }
    if(details.url.includes('/ship/assets/'))delays.request(details.url, callback);
    else callback({cancel:false}); // Crew CPU prewarming is allowed to finish naturally before its gallery opens.
  });
  try {
    win.setContentSize(1280, 720);
    ctx.store.settings.set('ui.reducedMotion', 'off'); ctx.store.settings.set('ui.animationPaused', false);
    await reloadSmokeApp(win);
    await must(`document.querySelector('.opening-board')`, 'Board the ship', 30000);
    check('the visual phase starts at the actual Board the ship control', true);
    await click('.opening-board');
    await wait(() => delays.records.some(item => item.url.includes('/ship/assets/')), 'the delayed ship GLB');
    const shipLoading = await read('ship');
    check('ship mist covers the canvas while its GLB is held for one second', shipLoading.status === 'loading' && shipLoading.opacity === 0 && shipLoading.overlay > .9, shipLoading);
    await shot('ship-loading');
    await must(`document.querySelector(${JSON.stringify(SHIP)})?.contentDocument?.body?.dataset.scene==='materializing'`, 'the first painted ship reveal', 60000);
    const shipReveal = await read('ship');
    check('the ship starts revealing only after a model draw', shipReveal.models > 0 && shipReveal.draws > 0 && shipReveal.triangles > 0, shipReveal);
    await shot('ship-reveal');
    await must(`document.querySelector(${JSON.stringify(SHIP)})?.contentDocument?.body?.dataset.scene==='ready'`, 'the settled ship');
    await sleep(100); const shipReady = await read('ship');
    check('the ready ship is visible and its loading veil has gone', shipReady.opacity > .95 && shipReady.overlay === 0, shipReady); await shot('ship-ready');
    await wheel('ship', 120, 12); const shipIn = await read('ship');
    await wheel('ship', -120, 18); const shipOut = await read('ship');
    check('native wheel input zooms the ship in and out within 0.7–1.8 bounds', shipIn.zoom > shipReady.zoom && shipIn.zoom <= 1.8 && shipOut.zoom < shipIn.zoom && shipOut.zoom >= .7, { shipReady, shipIn, shipOut });
    await click('.cursed-crew-entry');
    await must(`document.querySelector(${JSON.stringify(CREW)})?.querySelector('#crew-canvas')`, 'the native crew viewport');
    await must(`['loading','ready','error'].includes(document.querySelector(${JSON.stringify(CREW)})?.dataset.status)`, 'crew initialization status');
    check('opening the gallery releases the ship and mounts one native canvas without a character iframe', await js<boolean>(`!document.querySelector(${JSON.stringify(SHIP)})&&document.querySelectorAll(${JSON.stringify(CREW)}).length===1&&document.querySelectorAll(${JSON.stringify(`${CREW} #crew-canvas`)}).length===1&&!document.querySelector('.crew-display iframe')`));
    const captainEntry = await read('crew');
    check('the crew arrival uses no JPG poster or opaque loading box', await js<boolean>(`(()=>{const root=document.querySelector(${JSON.stringify(CREW)}),veil=root.querySelector('.crew-atmosphere');return !root.querySelector('img,video,#crew-poster')&&getComputedStyle(root).backgroundColor==='rgba(0, 0, 0, 0)'&&(!veil||getComputedStyle(veil).backgroundColor==='rgba(0, 0, 0, 0)');})()`));
    check('a cold crew frame stays concealed; an already-warmed frame is allowed to materialize immediately', captainEntry.status === 'loading' ? captainEntry.opacity < .05 && !captainEntry.committed : captainEntry.status === 'ready' && (captainEntry.materializing || captainEntry.committed), captainEntry);
    await shot('captain-entry');
    await wait(async()=>{const state=await read('crew');return state.status==='ready'&&state.models===3&&state.uploads>=3&&state.committed&&!state.materializing;},'all three resident, compiled and upload-warmed crew models',60000);
    const captainReady = await read('crew');
    check('the ready Captain uses three warmed residents with one visible model and a committed draw', captainReady.character==='captain'&&captainReady.models===3&&captainReady.visibleModels===1&&JSON.stringify([...captainReady.modelIds].sort())===JSON.stringify(['banshee','captain','prisoner'])&&captainReady.fetches===3&&captainReady.parses===3&&captainReady.compiles>0&&captainReady.uploads===3&&captainReady.committed&&captainReady.draws>0&&captainReady.triangles>0&&captainReady.opacity>.95&&!!captainReady.viewerId, captainReady);
    const boundedMemory=(state:Snapshot)=>!!state.memory&&!!state.resourceBudget&&state.resourceBudget.normalMaps===3&&Number.isFinite(state.resourceBudget.textures)&&state.resourceBudget.textures>=3&&Number.isFinite(state.resourceBudget.geometries)&&state.resourceBudget.geometries>0&&Number.isFinite(state.memory.textures)&&state.memory.textures>=3&&state.memory.textures<=state.resourceBudget.textures&&Number.isFinite(state.memory.geometries)&&state.memory.geometries>0&&state.memory.geometries<=state.resourceBudget.geometries;
    check('resident crew GPU memory stays within its actual geometry, normal-map and skeleton budget',boundedMemory(captainReady),{memory:captainReady.memory,resourceBudget:captainReady.resourceBudget});
    await js(`(()=>{const canvas=document.querySelector(${JSON.stringify(`${CREW} #crew-canvas`)});window.__v1CrewIdentity={canvas,context:canvas.getContext('webgl2')};})()`);
    await shot('captain-ready');
    const sameResidentWork=(state:Snapshot)=>state.viewerId===captainReady.viewerId&&state.models===3&&state.visibleModels===1&&state.fetches===captainReady.fetches&&state.parses===captainReady.parses&&state.compiles===captainReady.compiles&&state.uploads===captainReady.uploads&&!!state.memory&&!!captainReady.memory&&state.memory.textures<=captainReady.memory.textures&&state.memory.geometries<=captainReady.memory.geometries;
    const sameCanvas=()=>js<boolean>(`(()=>{const canvas=document.querySelector(${JSON.stringify(`${CREW} #crew-canvas`)});return !!canvas&&canvas===window.__v1CrewIdentity.canvas&&canvas.getContext('webgl2')===window.__v1CrewIdentity.context;})()`);
    let settled=captainReady;
    for(const id of ['prisoner','banshee','captain']){
      await click('#crew-tab-'+id);
      await wait(async()=>{const state=await read('crew');return state.character===id&&state.materializing;},`${id} 400ms materialization annotation`,2000);
      const materializing=await read('crew');
      check(`${id} starts a 400ms materialization in the existing viewport`,materializing.materializationDuration===400&&materializing.models===3&&materializing.visibleModels===1&&await sameCanvas(),materializing);
      await shot(`${id}-materializing`);
      await wait(async()=>{const state=await read('crew');return state.character===id&&state.status==='ready'&&state.committed&&!state.materializing&&state.opacity>.95;},`${id} fully visible after materialization`,5000);
      settled=await read('crew');
      check(`${id} switches without another GLB fetch, parse, compile, upload or canvas`,sameResidentWork(settled)&&boundedMemory(settled)&&await sameCanvas(),settled);
      await shot(`${id}-ready`);
    }
    const scrollBefore = await js<string>(`JSON.stringify([document.scrollingElement.scrollTop,document.querySelector('.crew-gallery .pp-drawer-body').scrollTop,document.querySelector('.crew-story').scrollTop])`);
    await wheel('crew', 120, 12); const crewIn = await read('crew');
    await wheel('crew', -120, 18); const crewOut = await read('crew');
    const scrollAfter = await js<string>(`JSON.stringify([document.scrollingElement.scrollTop,document.querySelector('.crew-gallery .pp-drawer-body').scrollTop,document.querySelector('.crew-story').scrollTop])`);
    check('native wheel input zooms the character within 0.7–2.4 without scrolling the gallery', crewIn.zoom > settled.zoom && crewIn.zoom <= 2.4 && crewOut.zoom < crewIn.zoom && crewOut.zoom >= .7 && scrollAfter === scrollBefore, { crewIn, crewOut, scrollBefore, scrollAfter });
    await click(`${CREW} [data-view="left"]`);
    await click(`${CREW} [data-view="reset"]`);
    await wait(async()=>{const state=await read('crew');return Math.abs(state.zoom-1.15)<.01&&Math.abs(state.yaw+.45)<.01&&Math.abs(state.pitch)<.01;},'the reset camera pose',3000);
    check('Reset view restores the bounded Captain camera without rewarming its model',sameResidentWork(await read('crew'))&&await sameCanvas());
    await click('#crew-tab-bloodforger');
    await must(`document.querySelector('.crew-film-stage video')&&document.querySelector(${JSON.stringify(CREW)})`, 'the film beside the still-mounted viewer');
    await wait(async()=>{const state=await read('crew');return state.paused==='true';},'the hidden crew renderer to pause');
    await sleep(500);const filmStart=await read('crew');await sleep(500);const filmEnd=await read('crew');
    check('the film tab keeps the same warmed canvas paused without a WebGL render loop',filmEnd.viewerId===captainReady.viewerId&&filmEnd.models===3&&filmEnd.renders===filmStart.renders&&filmEnd.fetches===captainReady.fetches&&filmEnd.parses===captainReady.parses&&await sameCanvas(),{filmStart,filmEnd});
    await click('#crew-tab-captain');
    await wait(async()=>{const state=await read('crew');return state.status==='ready'&&state.paused==='false'&&!state.materializing&&state.opacity>.95;},'the same crew viewport after returning from the film',5000);
    check('returning from the film retains the canvas and all warmed resources',sameResidentWork(await read('crew'))&&await sameCanvas());
    ctx.store.settings.set('ui.reducedMotion', 'on'); await reloadSmokeApp(win);
    await must(`document.querySelector('.opening-board')`, 'the reduced-motion opening'); await click('.opening-board');
    await must(`document.querySelector(${JSON.stringify(SHIP)})?.contentDocument?.body?.dataset.reduced==='true'`, 'reduced-motion ship configuration');
    const reducedLoading = await read('ship');
    check('reduced-motion arrival pauses mist and removes canvas transitions', reducedLoading.reduced === 'true' && reducedLoading.transition.split(',').every(value => Number.parseFloat(value) === 0) && (reducedLoading.animationName === 'none' || reducedLoading.animation.split(',').every(value => value.trim() === 'paused')), reducedLoading);
    await must(`document.querySelector(${JSON.stringify(SHIP)})?.contentDocument?.body?.dataset.scene==='ready'`, 'the still ship first frame', 60000);
    const reducedReady = await read('ship'); await shot('ship-reduced-ready');
    check('the still ship retains a real model draw when its veil disappears', reducedReady.opacity > .95 && reducedReady.overlay === 0 && reducedReady.models > 0 && reducedReady.draws > 0 && reducedReady.triangles > 0, reducedReady);
    await click('.cursed-crew-entry');
    await wait(async()=>{if(!(await js<boolean>(`!!document.querySelector(${JSON.stringify(CREW)})`)))return false;const state=await read('crew');return state.status==='ready'&&state.models===3&&state.uploads>=3&&state.committed&&!state.materializing;},'the reduced-motion warmed crew viewer',60000);
    const reducedCrew=await read('crew');await shot('crew-reduced-ready');
    check('reduced-motion crew remains a real visible model with no materialization or mist animation',reducedCrew.reduced==='true'&&reducedCrew.opacity>.95&&reducedCrew.visibleModels===1&&reducedCrew.draws>0&&reducedCrew.triangles>0&&reducedCrew.transition.split(',').every(value=>Number.parseFloat(value)===0)&&(reducedCrew.animationName==='none'||reducedCrew.animation.split(',').every(value=>value.trim()==='paused')),reducedCrew);
    await sleep(400);const reducedCrewStill=await read('crew');
    check('the settled crew viewer does not keep a background WebGL render loop',reducedCrewStill.renders===reducedCrew.renders,{before:reducedCrew.renders,after:reducedCrewStill.renders});
    check('reduced-motion crew keeps GPU residency within its actual resource budget',boundedMemory(reducedCrewStill),{memory:reducedCrewStill.memory,resourceBudget:reducedCrewStill.resourceBudget});
    check('normal ship and crew loading produces no texture-load, CSP or JavaScript console errors',rendererErrors.length===0,[...rendererErrors]);
    const canLoseContext=await js<boolean>(`!!document.querySelector(${JSON.stringify(`${CREW} #crew-canvas`)}).getContext('webgl2')?.getExtension('WEBGL_lose_context')`);
    if(canLoseContext){
      contextLossInjected=true;
      await js(`document.querySelector(${JSON.stringify(`${CREW} #crew-canvas`)}).getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()`);
      await wait(async()=>{const state=await read('crew');return state.status==='error';},'an honest context-loss error',5000);
      const lost=await read('crew');
      await click('#crew-tab-prisoner');
      await must(`document.querySelector('#crew-tab-prisoner')?.getAttribute('aria-selected')==='true'`,'the other character tab after context loss');
      await sleep(450);const afterLostSwitch=await read('crew');await sleep(300);const afterLostStill=await read('crew');
      check('switching character after context loss remains an honest error, conceals the blank canvas and does not spin',afterLostSwitch.status==='error'&&!afterLostSwitch.committed&&afterLostSwitch.opacity<.05&&afterLostStill.status==='error'&&afterLostStill.renders===afterLostSwitch.renders,{lost,afterLostSwitch,afterLostStill});
      await shot('crew-context-loss');
    }else console.log('SMOKE_NOTE WEBGL_lose_context is unavailable; native context-loss injection was not exercised.');
    await click('.crew-gallery .academy-button');
    await must(`!document.querySelector(${JSON.stringify(CREW)})&&document.querySelector(${JSON.stringify(SHIP)})`,'the gallery to close and release its renderer');
    // The Library releases the 3D scene; audit the canonical workspace header at supported desktop sizes.
    await navigateSmoke(win, 'library');
    await must(`document.querySelector('.hold-topbar.pp-navigation-header .pp-nav-button')`, 'the shared workspace navbar');
    await wait(()=>delays.records.every(item=>item.releasedAt!==null),'the held ship requests to finish',5000);
    check('the loading probe delayed only ship assets by at least one second, leaving crew prewarming natural', delays.records.length >= 2 && delays.records.every(item => item.url.includes('/ship/assets/')&&item.releasedAt !== null && item.releasedAt - item.heldAt >= 990), delays.records);
    for (const [width, height] of [[1280, 720], [1366, 768], [1440, 900], [1920, 1080]]) {
      win.setContentSize(width!, height!);
      await must(`innerWidth===${width}&&innerHeight===${height}`, `${width}×${height} viewport`);
      await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))`);
      const layout = await js<{ count: number; visible: boolean; noOverflow: boolean; icons: number; monoline: boolean }>(`(()=>{
        const header=document.querySelector('.hold-topbar.pp-navigation-header'),h=header.getBoundingClientRect(),buttons=[...header.querySelectorAll('.hold-header-actions .pp-nav-button')],icons=[...header.querySelectorAll('.pp-nav-icon')];
        const inside=(r,o)=>r.left>=o.left-1&&r.top>=o.top-1&&r.right<=o.right+1&&r.bottom<=o.bottom+1;
        return{count:buttons.length,visible:buttons.every(button=>{const r=button.getBoundingClientRect();return r.width>0&&r.height>0&&inside(r,h)&&inside(r,{left:0,top:0,right:innerWidth,bottom:innerHeight})&&button.scrollWidth<=button.clientWidth+1;}),noOverflow:document.documentElement.scrollWidth<=innerWidth+1&&document.body.scrollWidth<=innerWidth+1,icons:icons.length,monoline:icons.every(icon=>Number.parseFloat(getComputedStyle(icon).strokeWidth)===1.5)};
      })()`);
      check(`workspace navbar fits ${width}×${height} with four visible controls and consistent 1.5px icons`, layout.count === 4 && layout.visible && layout.noOverflow && layout.icons >= 4 && layout.monoline, layout);
      await shot(`navbar-${width}x${height}`);
    }
    await click('.hold-header-actions .pp-nav-popover > summary');
    await must(`document.querySelector('.hold-header-actions .pp-nav-popover[open]')`, 'the Navigate menu');
    check('Navigate still opens all four existing workspace destinations', await js<boolean>(`document.querySelectorAll('.hold-header-actions .pp-nav-popover[open] [data-destination]').length===4`));
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await must(`!document.querySelector('.hold-header-actions .pp-nav-popover[open]')`, 'Navigate to close on Escape');
    check('Escape closes Navigate and preserves focus on its control', await js<boolean>(`document.activeElement?.matches('.hold-header-actions .pp-nav-popover > summary')===true`));
    check('the entire arrival run has no unexpected renderer errors; only deliberate WebGL context loss is exempt',rendererErrors.length===0,{unexpected:rendererErrors,expectedContextLoss:expectedContextErrors});
    return checks;
  } finally { delays.dispose(); wc.session.webRequest.onBeforeRequest(null); wc.off('console-message',consoleMessage); }
}

/** Isolated b1: real Brig controls and a naturally completed 60-second reflection, without forged game state. */
export async function runBrigRefugeSmoke(win:BrowserWindow,ctx:SmokeContext,checks:Check[]):Promise<Check[]> {
  assertSmokeDataDir(ctx.isolatedDataDir);
  if(resolve(ctx.store.dataDir).toLowerCase()!==resolve(ctx.isolatedDataDir).toLowerCase())throw new Error('Brig smoke requires the isolated store.');
  const wc=win.webContents,shots=process.env.NOCTURNE_SHOT_DIR;
  if(shots)mkdirSync(shots,{recursive:true});
  const js=<T=unknown>(code:string)=>wc.executeJavaScript(code) as Promise<T>;
  const check=(name:string,ok:boolean,detail?:unknown)=>checks.push({name:`[b1] ${name}`,ok,detail});
  const must=async(code:string,label:string,timeout=20000,interval=60)=>{
    const until=Date.now()+timeout;
    while(Date.now()<until){if(await js<boolean>(`!!(${code})`))return;await sleep(interval);}
    throw new Error('Timed out waiting for '+label);
  };
  const shot=async(name:string)=>{if(shots)writeFileSync(join(shots,`b1-${name}.png`),(await wc.capturePage()).toPNG());};
  const click=async(selector:string,label?:string,frameSelector?:string)=>{
    const point=await js<{x:number;y:number}|null>(`(()=>{
      const frame=${frameSelector?`document.querySelector(${JSON.stringify(frameSelector)})`:'null'},doc=frame?frame.contentDocument:document;
      const elements=[...doc.querySelectorAll(${JSON.stringify(selector)})];
      const element=${label?`elements.find(el=>el.textContent.trim()===${JSON.stringify(label)})`:'elements[0]'};
      if(!element||element.disabled)return null;element.scrollIntoView({block:'nearest'});
      const r=element.getBoundingClientRect(),f=frame?.getBoundingClientRect();if(!r.width||!r.height)return null;
      return{x:r.x+r.width/2+(f?.x??0)+(frame?.clientLeft??0),y:r.y+r.height/2+(f?.y??0)+(frame?.clientTop??0)};
    })()`);
    if(!point)throw new Error('No visible enabled control: '+selector+' '+(label??''));
    await ensureWindowFocus(win,20000);
    const x=Math.round(point.x),y=Math.round(point.y);
    wc.sendInputEvent({type:'mouseMove',x,y});wc.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});wc.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});await sleep(60);
  };
  const openBrig=async()=>{
    await must(`document.querySelector(${JSON.stringify(SHIP)})?.contentDocument?.querySelector('[data-room="reflect"]')`,'the ship’s Brig hotspot');
    const until=Date.now()+20000;
    while(Date.now()<until){
      if(await js<boolean>(`!!document.querySelector('.brig-room[open]')`))return;
      await click('[data-room="reflect"]',undefined,SHIP);await sleep(160);
    }
    throw new Error('The real ship hotspot did not open the Brig.');
  };
  ctx.store.settings.set('ui.reducedMotion','off');ctx.store.settings.set('ui.animationPaused',false);
  win.setContentSize(1280,720);await reloadSmokeApp(win);
  await must(`document.querySelector('.opening-board')`,'Board the ship');await click('.opening-board');await openBrig();
  for(const[width,height]of [[1280,720],[1366,768],[1440,900],[1920,1080]]){
    win.setContentSize(width!,height!);await must(`innerWidth===${width}&&innerHeight===${height}`,'the Brig viewport size');
    await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    const layout=await js<{count:number;fits:boolean;overflow:boolean}>(`(()=>{
      const header=document.querySelector('.brig-navigation .pp-navigation-header'),h=header.getBoundingClientRect(),buttons=[...header.querySelectorAll('.hold-header-actions .pp-nav-button')];
      const room=document.querySelector('.brig-room'),horizontal=getComputedStyle(room).overflowX;
      return{count:buttons.length,fits:buttons.every(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=h.left-1&&r.right<=h.right+1&&r.top>=h.top-1&&r.bottom<=h.bottom+1&&el.scrollWidth<=el.clientWidth+1;}),overflow:document.documentElement.scrollWidth>innerWidth+1||(['auto','scroll'].includes(horizontal)&&room.scrollWidth>room.clientWidth+1)};
    })()`);
    check(`Brig shared navigation fits ${width}×${height}`,layout.count===4&&layout.fits&&!layout.overflow,layout);await shot(`brig-${width}x${height}`);
  }
  await click('.brig-motion');await must(`document.querySelector('.brig-room')?.dataset.still==='true'`,'paused Brig');
  check('Pause scene stops the Brig and offers Resume',await js<boolean>(`document.querySelector('.brig-motion').textContent==='Resume scene'&&document.querySelector('.brig-motion').getAttribute('aria-pressed')==='true'`));
  await click('.brig-motion');await must(`document.querySelector('.brig-room')?.dataset.still==='false'`,'resumed Brig');
  check('Resume scene restores the existing environment',await js<boolean>(`document.querySelector('.brig-motion').textContent==='Pause scene'`));
  await click('.brig-navigation .pp-nav-button','Preferences');await must(`document.querySelector('.preferences-dialog[open]')`,'Brig preferences callback');
  check('Brig Preferences opens the real shared dialog',await js<boolean>(`!!document.querySelector('.preferences-dialog #prefs-title')&&!document.querySelector('.brig-room[open]')`));
  await click('.preferences-dialog [aria-label="Close preferences"]');await openBrig();
  await click('.brig-navigation .pp-nav-popover > summary');await must(`document.querySelector('.brig-navigation .pp-nav-popover[open]')`,'Brig Navigate');
  check('Brig Navigate offers the existing four workspaces',await js<boolean>(`document.querySelectorAll('.brig-navigation .pp-nav-popover[open] [data-destination]').length===4`));
  await click('.brig-navigation [data-destination="library"]');await must(`location.hash==='#/library'&&document.querySelector('.hold-library')&&!document.querySelector('.brig-room[open]')`,'Brig Navigate opening The Hold');
  const work=await js<string>(`JSON.stringify([location.hash,document.querySelector('.shell>.content').scrollTop])`);
  await click('.hold-header-actions .pp-breath');await must(`document.querySelector('.pp-breath-choices')`,'Take a breath choices');
  check('Take a breath offers exactly Meditate and Reflect',await js<boolean>(`JSON.stringify([...document.querySelectorAll('.pp-breath-choices button')].map(el=>el.textContent))===JSON.stringify(['Meditate','Reflect'])`));
  await click('.pp-breath-choices button','Meditate');await must(`document.querySelector('[data-testid="refuge-layer"] .meditation-picker')`,'Meditate duration picker');
  check('Meditate opens the existing four duration choices',await js<boolean>(`document.querySelectorAll('.meditation-picker .duration-choice').length===4&&!document.querySelector('.whale-swim-game')`));
  await click('.meditation-picker-close');await must(`!document.querySelector('[data-testid="refuge-layer"]')`,'returning from meditation');
  await click('.hold-header-actions .pp-breath');await must(`document.querySelector('.pp-breath-choices')`,'refuge choices again');await click('.pp-breath-choices button','Reflect');
  await must(`document.querySelector('.whale-swim-game[data-phase="ready"] .swim-start:not(:disabled)')`,'the real Reflect game to be ready',45000);
  const noVerse=()=>js<boolean>(`!document.querySelector('[data-testid="reflection-verse"]')`);
  check('Reflect ready state has no verse or meaning',await noVerse()&&!await js<boolean>(`!!document.querySelector('[data-testid="reflection-meaning"]')`));
  const startedAt=Date.now();await click('.swim-start');await must(`document.querySelector('.whale-swim-game[data-phase="running"]')`,'the reflection round to start');
  check('the running reflection keeps the verse hidden',await noVerse());
  await click('.swim-header > button:last-child');await must(`document.querySelector('.whale-swim-game[data-phase="paused"]')`,'the paused reflection');
  check('pausing reflection does not reveal the verse',await noVerse());
  await click('.swim-card-actions .swim-start');await must(`document.querySelector('.whale-swim-game[data-phase="running"]')`,'reflection to resume');
  await must(`document.querySelector('.whale-swim-game[data-phase="finished"] [data-testid="reflection-verse"]')`,'natural 60-second reflection completion',85000,250);
  const finished=await js<{sanskrit:string;meaning:string;source:string}>(`({sanskrit:document.querySelector('[data-testid="reflection-verse"] [lang="sa"]').textContent,meaning:document.querySelector('[data-testid="reflection-meaning"]').textContent,source:document.querySelector('[data-testid="reflection-source"]').textContent})`);
  check('only natural completion reveals Sanskrit, its meaning and the curated source',Date.now()-startedAt>=59000&&/[\u0900-\u097f]/.test(finished.sanskrit)&&finished.meaning.trim().length>30&&finished.source.trim().length>5,finished);await shot('reflection-finished');
  for(const[width,height]of [[1280,720],[1366,768],[1440,900],[1920,1080]]){
    win.setContentSize(width!,height!);await must(`innerWidth===${width}&&innerHeight===${height}`,'the completed reflection viewport');
    await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    check(`completed reflection text and actions fit ${width}×${height}`,await js<boolean>(`(()=>{
      const card=document.querySelector('.swim-card'),items=[card,document.querySelector('[data-testid="reflection-meaning"]'),document.querySelector('[data-testid="reflection-source"]'),...card.querySelectorAll('.swim-card-actions button')];
      return items.every(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;})&&document.documentElement.scrollWidth<=innerWidth+1;
    })()`));await shot(`reflection-finished-${width}x${height}`);
  }
  await click('.swim-start');await must(`document.querySelector('.whale-swim-game[data-phase="running"]')`,'replaying the existing game');check('replay immediately hides the completed verse',await noVerse());
  await click('.swim-header > button:first-child');await must(`!document.querySelector('[data-testid="refuge-layer"]')&&document.querySelector('.hold-library')`,'Return to work');
  await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  check('Return to work restores the library route, scroll and active workspace',await js<string>(`JSON.stringify([location.hash,document.querySelector('.shell>.content').scrollTop])`)===work&&await js<boolean>(`!document.querySelector('.shell>.content').inert`));
  return checks;
}
