const {app,BrowserWindow,protocol,net,session}=require('electron');
const path=require('node:path');const fs=require('node:fs');const {pathToFileURL}=require('node:url');
const ROOT=__dirname,verify=process.argv.includes('--verify');
app.setName('StorySutra Interactive Study');app.setPath('userData',path.join(ROOT,verify?`verification-profile-${process.pid}`:'runtime-profile'));
protocol.registerSchemesAsPrivileged([{scheme:'storysutra',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}}]);
if(verify&&!process.argv.includes('--hardware')){app.commandLine.appendSwitch('use-angle','swiftshader');app.commandLine.appendSwitch('enable-unsafe-swiftshader');}
app.whenReady().then(async()=>{
 protocol.handle('storysutra',request=>{
  const url=new URL(request.url);if(url.host!=='hub'||request.method!=='GET')return new Response('Not allowed',{status:403});
  let decoded;try{decoded=decodeURIComponent(url.pathname);}catch{return new Response('Bad request',{status:400});}
  const target=path.resolve(ROOT,'.'+decoded);if(target!==ROOT&&!target.startsWith(ROOT+path.sep))return new Response('Not allowed',{status:403});
  const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.glb':'model/gltf-binary','.webp':'image/webp'};
  const file=target===ROOT?path.join(ROOT,'index.html'):target,type=types[path.extname(file)];
  if(!type||decoded.includes('profile')||decoded.includes('node_modules'))return new Response('Not allowed',{status:403});
  try{return new Response(fs.readFileSync(file),{headers:{'content-type':type}});}catch{return new Response('Not found',{status:404});}
 });
 session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 const win=new BrowserWindow({width:1536,height:1024,minWidth:850,minHeight:660,show:!verify,backgroundColor:'#111d2a',title:'StorySutra · Interactive Windmill',autoHideMenuBar:true,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:verify}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',(event,url)=>{if(!url.startsWith('storysutra://hub/'))event.preventDefault();});
 const errors=[],requests=[];
 win.webContents.on('console-message',e=>{if(e.level==='error')errors.push(e.message);});
 session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{requests.push(details.url);callback({cancel:!details.url.startsWith('storysutra://hub/')&&!details.url.startsWith('blob:')&&!details.url.startsWith('data:')});});
 await win.loadURL('storysutra://hub/index.html');
 if(verify){try{await require('./verify.cjs')({win,app,errors,requests});win.destroy();app.exit(0);}catch(error){console.error(error);win.destroy();app.exit(1);}}
}).catch(error=>{console.error(error);app.exit(1);});
app.on('window-all-closed',()=>app.quit());
