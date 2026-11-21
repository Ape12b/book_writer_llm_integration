import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import { join } from 'node:path';
import { isCommandName } from '@nocturne/domain';
import { openStore, probeSqlite, type Store } from '@nocturne/storage';
import { createCommands, dispatch } from './commands';
import { runUiSmoke } from './smoke-ui';

const isSmoke = process.env.NOCTURNE_SMOKE === '1';
if (isSmoke) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const devUrl = process.env.ELECTRON_RENDERER_URL;

function appInfo() {
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    platform: process.platform
  };
}

let commands: ReturnType<typeof createCommands>;
let store: Store;

function registerIpc(): void {
  ipcMain.handle('nocturne:invoke', (event, command: unknown, payload: unknown) => {
    // Only our own window's top frame may call commands.
    const url = event.senderFrame?.url ?? '';
    const trusted = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!trusted || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Untrusted IPC sender');
    }
    if (!isCommandName(command)) throw new Error('Unknown command');
    return dispatch(commands, command, payload);
  });
}
function hardenSession(): void {
  // Deny every permission request by default; features opt in explicitly later.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (e, url) => {
      const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
      if (!allowed) e.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}

async function createWindow(): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: !isSmoke,
    backgroundColor: '#12102b',
    title: 'Nocturne',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Smoke runs must not be throttled as if the window were hidden.
      backgroundThrottling: !isSmoke
    }
  });
  // Smoke runs need a really focused window: inactive windows do not dispatch focus events.
  if (isSmoke) { win.show(); win.focus(); win.webContents.focus(); }
  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}

/** Exercises the real renderer -> preload -> IPC -> storage path. Phase 'write' then 'read' in a second process proves restart durability. */
async function runSmoke(win: BrowserWindow): Promise<void> {
  const requested = process.env.NOCTURNE_SMOKE_PHASE ?? 'write';
  if (['a', 'b', 'c', 'noart'].includes(requested)) {
    const checks = await runUiSmoke(win, requested);
    console.log('NOCTURNE_SMOKE_RESULT ' + JSON.stringify({ phase: requested, checks }));
    return;
  }
  const phase = requested === 'read' ? 'read' : 'write';
  const script = `(async () => {
    const n = window.nocturne;
    for (let i = 0; i < 100 && !document.querySelector('h1'); i++) await new Promise((r) => setTimeout(r, 100));
    const out = { heading: document.querySelector('h1')?.textContent, nodeLeak: typeof require + typeof process };
    out.info = await n.invoke('app:info');
    if (${JSON.stringify(phase)} === 'write') {
      out.created = await n.invoke('project:create', { title: 'Smoke project', clientRequestId: 'smoke-1' });
      out.createdAgain = await n.invoke('project:create', { title: 'Smoke project', clientRequestId: 'smoke-1' });
      out.settingSet = await n.invoke('settings:set', { key: 'ui.reducedMotion', value: 'on' });
      out.badSetting = await n.invoke('settings:set', { key: 'ui.reducedMotion', value: 'nope' });
    }
    out.projects = await n.invoke('project:list');
    out.settings = await n.invoke('settings:getAll');
    return out;
  })()`;
  const result: Record<string, unknown> = { phase, sqlite: probeSqlite(), dataDir: store.dataDir };
  result.renderer = await win.webContents.executeJavaScript(script);
  console.log('NOCTURNE_SMOKE_RESULT ' + JSON.stringify(result));
}

function dataDirectory(): string {
  return process.env.NOCTURNE_DATA_DIR || join(app.getPath('userData'), 'NocturneData');
}

app.whenReady().then(async () => {
  try {
    store = openStore(dataDirectory());
  } catch (err) {
    console.error('Could not open data directory', err);
    app.exit(1);
    return;
  }
  commands = createCommands({ store, appInfo });
  hardenSession();
  registerIpc();
  const win = await createWindow();
  if (isSmoke) {
    try {
      await runSmoke(win);
      store.close();
      app.exit(0);
    } catch (err) {
      console.error('NOCTURNE_SMOKE_FAILED', err);
      app.exit(1);
    }
  }
});

app.on('before-quit', () => {
  try {
    store?.close();
  } catch {
    /* already closed */
  }
});
app.on('window-all-closed', () => app.quit());