import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { isCommandName, type ExportFormat } from '@nocturne/domain';
import { DocxService, EpubSearchRunner, EpubService, ExportService, ImportService, PdfAssets, PdfRunner } from '@nocturne/documents';
import { loadExportManuscript, openStore, probeSqlite, type Store } from '@nocturne/storage';
import { createCommands, dispatch } from './commands';
import { installCloseGuard, type CloseGuard } from './close-guard';
import { runUiSmoke } from './smoke-ui';
import { resolveSmokeMode } from './smoke-guard';
import { installDiagnostics, type Diagnostics } from './smoke-diag';

// Smoke mode needs the explicit entry flag from scripts/smoke.mjs and a temp data directory; see smoke-guard.ts.
let smokeDataDir: string | null = null;
try {
  const mode = resolveSmokeMode(process.argv, process.env);
  if (mode.smoke) smokeDataDir = mode.dataDir;
  else if (mode.warning) console.warn('[nocturne] ' + mode.warning);
} catch (err) {
  console.error('NOCTURNE_SMOKE_REFUSED', err instanceof Error ? err.message : err);
  process.exit(1);
}
const isSmoke = smokeDataDir !== null;
let diag: Diagnostics | null = null;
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
let imports: ImportService;
let mainWindow: BrowserWindow | null = null;
/** Where import file paths come from. Production shows the native picker; the smoke test swaps in fixed paths (it cannot click an OS dialog). */
const importPicker = {
  pick: async (): Promise<string[]> => {
    const options = {
      title: 'Import books',
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
      filters: [{ name: 'Books and documents (EPUB, PDF, DOCX)', extensions: ['epub', 'pdf', 'docx'] }, { name: 'All files', extensions: ['*'] }]
    };
    const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return r.canceled ? [] : r.filePaths;
  }
};
/** Where the export destination comes from. Production shows the native Save dialog; the smoke test swaps in a fixed path. */
const exportPicker = {
  pick: async (format: ExportFormat, suggestedName: string): Promise<string | null> => {
    // eslint-disable-next-line no-control-regex
    const safe = suggestedName.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '').slice(0, 100) || 'manuscript';
    const options = {
      title: format === 'docx' ? 'Export manuscript as Word document' : 'Export manuscript as EPUB',
      defaultPath: `${safe}.${format}`,
      filters: [{ name: format === 'docx' ? 'Word document (*.docx)' : 'EPUB book (*.epub)', extensions: [format] }]
    };
    const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    return r.canceled || !r.filePath ? null : r.filePath;
  }
};
const isTrusted = (url: string): boolean => (devUrl ? url.startsWith(devUrl) : url.startsWith('file://'));

function registerIpc(): void {
  ipcMain.handle('nocturne:invoke', (event, command: unknown, payload: unknown) => {
    // Only our own window's top frame may call commands.
    const trusted = isTrusted(event.senderFrame?.url ?? '');
    if (!trusted || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Untrusted IPC sender');
    }
    if (!isCommandName(command)) throw new Error('Unknown command');
    return dispatch(commands, command, payload);
  });
}
function hardenSession(): void {
  // Deny every permission request by default; features opt in explicitly later.
  // The one exception is HTML fullscreen for our own pages (editor focus mode).
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) =>
    cb(perm === 'fullscreen' && isTrusted(details.requestingUrl || wc.getURL())));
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

let closeGuard: CloseGuard | null = null;
let epubSearch: EpubSearchRunner | null = null;
let pdfRunner: PdfRunner | null = null;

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
  mainWindow = win;
  closeGuard = installCloseGuard(win, isTrusted);
  if (isSmoke) diag = installDiagnostics(win, process.env.NOCTURNE_SMOKE_PHASE ?? 'write', () => store);
  if (devUrl) await win.loadURL(devUrl);
  else await win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}

/** Exercises the real renderer -> preload -> IPC -> storage path. Phase 'write' then 'read' in a second process proves restart durability. */
async function runSmoke(win: BrowserWindow): Promise<void> {
  const requested = process.env.NOCTURNE_SMOKE_PHASE ?? 'write';
  if (['a', 'b', 'c', 'noart', 'm1', 'm2', 'm3', 'm4', 'l1', 'l2', 'l3', 'l4', 'i1', 'i2', 'r1', 'r2', 'c1', 'c2', 'c3', 'p1', 'p2', 'd1', 'd2'].includes(requested)) {
    const checks = await runUiSmoke(win, requested, { store, closeGuard: closeGuard!, isolatedDataDir: smokeDataDir!, imports, importPicker, exportPicker, pdfRunner: pdfRunner! });
    if (checks.some((c) => !c.ok)) await diag?.capture('failed checks: ' + checks.filter((c) => !c.ok).map((c) => c.name).join('; '));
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
  return smokeDataDir ?? (process.env.NOCTURNE_DATA_DIR || join(app.getPath('userData'), 'NocturneData'));
}

app.whenReady().then(async () => {
  try {
    store = openStore(dataDirectory());
  } catch (err) {
    console.error('Could not open data directory', err);
    app.exit(1);
    return;
  }
  imports = new ImportService(store);
  const recovered = imports.recoverInterrupted();
  if (recovered.jobs > 0) console.warn(`[nocturne]  interrupted import(s) cleaned up`);
  // The worker file is built next to this one (electron.vite.config.ts); the search never runs on this thread.
  epubSearch = new EpubSearchRunner(join(__dirname, 'epub-find-worker.js'));
  // PDF.js support files come from the installed pdfjs-dist package; the PDF worker thread is built next to this file.
  const pdfAssets = new PdfAssets(dirname(createRequire(__filename).resolve('pdfjs-dist/package.json')));
  pdfRunner = new PdfRunner(join(__dirname, 'pdf-worker.js'), pdfAssets.dirs());
  commands = createCommands({ store, appInfo, imports, epub: new EpubService(), docx: new DocxService(), exports: new ExportService({ load: (id) => loadExportManuscript(store.projects, store.documents, id) }), pickExportPath: (f, n) => exportPicker.pick(f, n), pdf: { runner: pdfRunner, assets: pdfAssets }, epubSearch: { search: (a, r, q) => epubSearch!.search(a, r, q), cancel: () => epubSearch?.cancel() }, pickImportFiles: () => importPicker.pick() });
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
      await diag?.capture('exception: ' + String(err)).catch(() => undefined);
      app.exit(1);
    }
  }
});

app.on('before-quit', () => {
  epubSearch?.dispose();
  pdfRunner?.dispose();
  try {
    store?.close();
  } catch {
    /* already closed */
  }
});
app.on('window-all-closed', () => app.quit());
