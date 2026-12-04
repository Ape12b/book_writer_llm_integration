import { app, BrowserWindow, dialog, ipcMain, net, session, shell } from 'electron';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { isCommandName, type ExportFormat } from '@nocturne/domain';
import { ChatService, ConnectionTester, KnowledgeService, JournalSummaryService } from '@nocturne/ai';
import { DocxService, EpubSearchRunner, EpubService, ExportService, ImportService, PdfAssets, PdfRunner, StagingService } from '@nocturne/documents';
import { loadExportManuscript, openStore, probeSqlite, type Store } from '@nocturne/storage';
import { createCommands, dispatch } from './commands';
import { testClock } from './test-clock';
import { safeStorageCipher } from './credentials';
import { GroveRuntime } from './grove';
import { createExternalLinkGate, testOpener } from './external-links';
import { createBooksSearchProbe } from './books-search-connection';
import { appendFileSync } from 'node:fs';
import { installCloseGuard, type CloseGuard } from './close-guard';
import { runUiSmoke } from './smoke-ui';
import { resolveSmokeMode } from './smoke-guard';
import { packagedUserDataDir, rendererDevUrl } from './runtime-paths';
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
// A packaged build never talks to a dev server: an inherited ELECTRON_RENDERER_URL must not widen the trusted origins
// (isTrusted below) or replace the bundled UI. Only unpackaged runs (npm run dev) honor it.
const devUrl = rendererDevUrl(app.isPackaged, process.env);
// Installed builds keep their data under %APPDATA%\Nocturne, separate from the unpackaged development profile
// (%APPDATA%\@nocturne\desktop). NOCTURNE_DATA_DIR still overrides only the database/files folder (see dataDirectory()).
if (app.isPackaged) app.setPath('userData', packagedUserDataDir(app.getPath('appData')));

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
let staging: StagingService;
let grove: GroveRuntime;
let summaries:JournalSummaryService|undefined;
let knowledge: KnowledgeService;
let chat: ChatService;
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
/** Where the import-staging folder or file comes from. Production shows the native picker; the smoke test swaps in fixed paths. */
const stagingPicker = {
  pick: async (mode: 'folder' | 'file'): Promise<string | null> => {
    const options = mode === 'folder'
      ? { title: 'Choose a folder to import', properties: ['openDirectory'] as 'openDirectory'[] }
      : {
          title: 'Choose a document to import', properties: ['openFile'] as 'openFile'[],
          filters: [{ name: 'Word, Markdown and text (DOCX, MD, TXT)', extensions: ['docx', 'md', 'markdown', 'txt'] }, { name: 'All files', extensions: ['*'] }]
        };
    const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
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
const externalLinks = createExternalLinkGate(testOpener(app.isPackaged, process.env, (f, l) => appendFileSync(f, l)) ?? ((url) => shell.openExternal(url)));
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
      // Only the registered documentation pages (field help) open in the browser; see external-links.ts.
      externalLinks.handle(url);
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
    title: 'Plunder & Prose',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Installed builds do not expose the developer tools (F12 / Ctrl+Shift+I / View menu).
      devTools: !app.isPackaged,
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
  if (['a', 'b', 'b1', 'c', 'noart', 'v1', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'l1', 'l2', 'l3', 'l4', 'i1', 'i2', 'r1', 'r2', 'c1', 'c2', 'c3', 'p1', 'p2', 'd1', 'd2', 'g1', 'g2', 'g3', 's1', 's2', 'n1', 'n2', 'k1', 'k2', 't1', 't2'].includes(requested)) {
    const checks = await runUiSmoke(win, requested, { store, closeGuard: closeGuard!, isolatedDataDir: smokeDataDir!, imports, importPicker, stagingPicker, staging, exportPicker, pdfRunner: pdfRunner!, commands, grove, chat, knowledge, externalLinks });
    if (checks.some((c) => !c.ok)) await diag?.capture('failed checks: ' + checks.filter((c) => !c.ok).map((c) => c.name).join('; '));
    console.log('NOCTURNE_SMOKE_RESULT ' + JSON.stringify({ phase: requested, packaged: app.isPackaged, checks }));
    return;
  }
  const phase = requested === 'read' ? 'read' : 'write';
  const script = `(async () => {
    const n = window.nocturne;
    for (let i = 0; i < 100 && !document.querySelector('h1'); i++) await new Promise((r) => setTimeout(r, 100));
    const out = { heading: document.querySelector('h1')?.textContent ?? document.title, nodeLeak: typeof require + typeof process };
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
  const result: Record<string, unknown> = { phase, packaged: app.isPackaged, sqlite: probeSqlite(), dataDir: store.dataDir };
  result.renderer = await win.webContents.executeJavaScript(script);
  console.log('NOCTURNE_SMOKE_RESULT ' + JSON.stringify(result));
}

function dataDirectory(): string {
  return smokeDataDir ?? (process.env.NOCTURNE_DATA_DIR || join(app.getPath('userData'), 'NocturneData'));
}

app.whenReady().then(async () => {
  try {
    store = openStore(dataDirectory(), { cipher: safeStorageCipher });
  } catch (err) {
    console.error('Could not open data directory', err);
    app.exit(1);
    return;
  }
  imports = new ImportService(store);
  staging = new StagingService(store);
  // Plans live in memory only: one left by an earlier session is dropped, and a half-finished apply loses its unowned originals.
  const stagingRecovered = staging.recover();
  if (stagingRecovered.discarded + stagingRecovered.interrupted > 0) console.warn('[nocturne] unfinished import preview(s) discarded');
  if (stagingRecovered.filesPending > 0) console.warn(`[nocturne] ${stagingRecovered.filesPending} leftover import file(s) could not be removed yet; retrying at the next import or start`);
  // Connection tests are the only network requests the app makes, and only when the user presses Test connection.
  grove = new GroveRuntime(store, new ConnectionTester());
  const recovered = imports.recoverInterrupted();
  if (recovered.jobs > 0) console.warn(`[nocturne]  interrupted import(s) cleaned up`);
  // The worker file is built next to this one (electron.vite.config.ts); the search never runs on this thread.
  epubSearch = new EpubSearchRunner(join(__dirname, 'epub-find-worker.js'));
  // PDF.js support files come from the installed pdfjs-dist package; the PDF worker thread is built next to this file.
  const pdfAssets = new PdfAssets(dirname(createRequire(__filename).resolve('pdfjs-dist/package.json')));
  pdfRunner = new PdfRunner(join(__dirname, 'pdf-worker.js'), pdfAssets.dirs());
  const epubService = new EpubService();
  const docxService = new DocxService();
  // Indexing reads sources and sends text to the embedding service ONLY when one is configured, the assistant is approved for the
  // source and the user confirmed that destination; every send re-checks (see packages/ai/src/knowledge/service.ts).
  knowledge = new KnowledgeService({ store, epub: epubService, docx: docxService, pdf: pdfRunner, tester: grove.tester });
  grove.knowledge = knowledge;
  const interrupted = knowledge.recover();
  if (interrupted > 0) console.warn('[nocturne] interrupted indexing job(s) marked failed (resumable)');
  // Contextual assistance: every request re-checks approvals before retrieval and again before it is sent (see packages/ai/src/chat/service.ts).
  chat = new ChatService({ store, knowledge });
  summaries=new JournalSummaryService({store,isForegroundBusy:()=>chat.hasActiveRuns()});
  const unfinished = chat.recover();
  if (unfinished > 0) console.warn('[nocturne] interrupted assistant answer(s) kept as incomplete');
  // Persisted word counts (derived data): documents without a fresh count (first start after the upgrade, or a counting-rules change) are recounted in the
  // background, a batch at a time. Until then those documents read as stale; reading and writing are not affected.
  void store.counts.catchUp().catch((err: unknown) => console.warn('[nocturne] background word count rebuild failed', String(err)));
  // Persisted lore mention index (derived data): the same catch-up for documents without a fresh index (first start after the upgrade, a mention
  // contract version change, or lore edited while the app was closed).
  void store.mentions.catchUp().catch((err: unknown) => console.warn('[nocturne] background mention index rebuild failed', String(err)));
  commands = createCommands({ now: testClock(app.isPackaged, process.env) ?? undefined, store, appInfo, imports, grove, knowledge, chat, summaries, epub: epubService, docx: docxService, exports: new ExportService({ load: (id) => loadExportManuscript(store.projects, store.documents, id, store.acts) }), pickExportPath: (f, n) => exportPicker.pick(f, n), pdf: { runner: pdfRunner, assets: pdfAssets }, epubSearch: { search: (a, r, q) => epubSearch!.search(a, r, q), cancel: () => epubSearch?.cancel() }, pickImportFiles: () => importPicker.pick(), openBooksSearch: (u) => externalLinks.openBooksSearch(u), isOnline: () => net.isOnline(), checkBooksSearchReachable: createBooksSearchProbe((url, init) => net.fetch(url, init)), staging, pickStagingPath: (m) => stagingPicker.pick(m) });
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
  summaries?.dispose();
  chat?.dispose();
  staging?.discardAll();
  knowledge?.dispose();
  epubSearch?.dispose();
  pdfRunner?.dispose();
  try {
    store?.close();
  } catch {
    /* already closed */
  }
});
app.on('window-all-closed', () => app.quit());
