// One sequential CPU-only import/readback pass through the app's real services.
import {createServer} from 'vite';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)),workspace=path.resolve(here,'../..');
const server=await createServer({configFile:false,root:here,logLevel:'error',optimizeDeps:{noDiscovery:true,include:[]},
  resolve:{alias:{'@nocturne/domain':path.join(workspace,'packages/domain/src/index.ts'),'@nocturne/storage':path.join(workspace,'packages/storage/src/index.ts'),'@nocturne/documents':path.join(workspace,'packages/documents/src/index.ts')}},
  server:{middlewareMode:true,watch:null},appType:'custom'});
try {const module=await server.ssrLoadModule(path.join(here,'verify_imports.ts'));await module.verify();}
finally {await server.close();}
