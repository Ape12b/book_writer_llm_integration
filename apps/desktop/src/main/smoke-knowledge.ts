// Task 12 smoke phase g3: capabilities, the unsaved-changes dialog, the Knowledge tab (embedding settings, indexing, retrieval, citations,
// way back) in the REAL renderer with real IPC, SQLite, extraction and HTTP. Input is injected through Electron
// (webContents.sendInputEvent / insertText): synthetic input delivered to the renderer, not real OS-level input.
//
// The model servers are MOCKS: small HTTP servers started here on 127.0.0.1 that imitate an OpenAI-compatible API (a deterministic
// word-hash embedding, a canned chat answer). They prove that the app sends real requests, shows honest states and enforces its rules.
// They say nothing about a real model; live checks are separate (tests/live, docs/VALIDATION_LOG.md).
import { app, BrowserWindow } from 'electron';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SmokeContext } from './smoke-ui';
import { ensureWindowFocus } from './smoke-diag';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Seen { method: string; url: string; body: string }
interface Mock { url: string; seen: Seen[]; close(): Promise<void> }

const DIM = 32;
function hashVec(text: string): number[] {
  const v = new Array<number>(DIM).fill(0);
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 2)) {
    let h = 2166136261;
    for (const c of w) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    v[h % DIM]! += 1;
  }
  return v;
}

/** MOCK OpenAI-compatible server. `chatStatus` decides whether chat completions succeed. */
async function startMock(models: string[], chatStatus: () => number): Promise<Mock> {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') };
      seen.push(s);
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (s.method === 'GET' && s.url === '/v1/models') return json(200, { data: models.map((id) => ({ id })) });
      if (s.url === '/v1/chat/completions') return chatStatus() === 200 ? json(200, { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }) : json(chatStatus(), { error: { message: 'the model crashed' } });
      if (s.url === '/v1/embeddings') {
        const b = JSON.parse(s.body) as { input: string[] };
        return json(200, { data: b.input.map((t, index) => ({ index, embedding: hashVec(t) })) });
      }
      json(404, { error: 'not found' });
    });
  });
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  const p = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${p}`, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

const para = (text: string) => ({ type: 'paragraph', attrs: { id: crypto.randomUUID() }, content: [{ type: 'text', text }] });
const docOf = (...texts: string[]) => ({ type: 'doc' as const, content: texts.map(para) });

export async function runKnowledgeSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  const wc = win.webContents;
  const { store } = ctx;
  const shots = process.env.NOCTURNE_SHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const js = <T = unknown>(code: string): Promise<T> =>
    (wc.executeJavaScript(code) as Promise<T>).catch((err) => { console.error('SMOKE_JS_ERROR in: ' + code.slice(0, 240) + ' :: ' + String(err).slice(0, 200)); throw err; });
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name: `[${phase}] ${name}`, ok, detail });
  const until = async (code: string, ms = 10000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await js<boolean>(`!!(${code})`)) return true; await sleep(80); }
    return false;
  };
  const must = async (code: string, what: string, ms = 10000): Promise<void> => { if (!(await until(code, ms))) throw new Error('Timed out after ' + ms + 'ms waiting for ' + what); };
  const shot = async (name: string) => { if (shots) writeFileSync(join(shots, `${phase}-${name}.png`), (await wc.capturePage()).toPNG()); };
  const mouseClick = async (x: number, y: number) => {
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    await sleep(160);
  };
  const realClick = async (sel: string, text?: string) => {
    const c = await js<{ x: number; y: number } | null>(`(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((x) => x.getClientRects().length > 0 && !x.disabled);
      const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim().includes(${JSON.stringify(text)}))`};
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!c) throw new Error('Nothing enabled and visible to click for ' + sel + (text ? ' "' + text + '"' : ''));
    await mouseClick(c.x, c.y);
  };
  const insert = async (t: string) => { await ensureWindowFocus(win); wc.insertText(t); await sleep(160); };
  const type = async (sel: string, t: string) => {
    await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); })()`);
    if (t === '') { await ensureWindowFocus(win); wc.sendInputEvent({ type: 'keyDown', keyCode: 'Delete' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Delete' }); await sleep(120); } else await insert(t);
  };
  const key = async (keyCode: string) => { await ensureWindowFocus(win); wc.sendInputEvent({ type: 'keyDown', keyCode }); wc.sendInputEvent({ type: 'keyUp', keyCode }); await sleep(200); };
  const setSelect = (sel: string, value: string) => js(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const hash = () => js<string>('location.hash');
  const text = (sel: string) => js<string>(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
  const dialogOpen = () => js<boolean>(`!!document.querySelector('[data-testid="unsaved-dialog"]')`);
  const openGrove = async () => {
    await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent.trim() === 'Grove').click()`);
    await must(`document.getElementById('workspace-heading')?.textContent === 'Grove' && document.querySelector('[data-grove-summary]')`, 'the Grove workspace');
    await must(`document.querySelector('.grove .grove-list')`, 'the Grove lists to load');
  };
  const tab = async (name: string) => {
    await js(`document.getElementById('tab-${name}').click()`);
    await must(`location.hash === '#/grove/${name}' && document.querySelector('[data-grove-tab="${name}"]')`, `the ${name} tab`);
  };
  const selectConnection = async (name: string) => {
    await realClick('[data-connection]', name);
    await must(`document.getElementById('conn-form-heading')?.textContent.startsWith(${JSON.stringify(name)})`, 'the form of ' + name);
  };
  const capState = (k: string) => js<string>(`document.querySelector('[data-capability="${k}"]')?.dataset.capState ?? ''`);
  const capText = (k: string) => text(`[data-capability="${k}"]`);

  if (phase !== 'g3') throw new Error('unknown phase ' + phase);
  if (store.connections.list().length !== 0) throw new Error('g3 needs a fresh data directory');

  let chatStatus = 200;
  const chat = await startMock(['chat-m', 'embed-m'], () => chatStatus);
  const broken = await startMock(['chat-m'], () => 500);
  const embed = await startMock(['embed-m', 'chat-m'], () => 200);
  const epubFixture = resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'epub', 'the-lantern-orchard.epub');
  if (!existsSync(epubFixture)) throw new Error('The EPUB fixture is missing: ' + epubFixture);
  try {
    // ---- data the renderer sees after the reload ----
    const proj = store.projects.create({ title: 'Smoke Observatory' });
    const scene = store.documents.create({ projectId: proj.project.id, kind: 'scene', parentId: proj.firstDocumentId, title: 'The Clock Gate', editorJson: docOf('The clock gate of the observatory opens at dusk for the lamplighters.', 'Nobody remembers who built the gate.') });
    store.documents.create({ projectId: proj.project.id, kind: 'scene', parentId: proj.firstDocumentId, title: 'Harbour', editorJson: docOf('Fishing boats carry lanterns into the harbour before the tide turns.') });
    store.lore.create({ projectId: proj.project.id, type: 'concept', title: 'Zebra Protocol', body: 'The secret zebra protocol is never to be shared with anyone.' });
    const chatConn = await store.connections.save({ name: 'Chat mock', adapterType: 'openai-compatible', endpoint: chat.url + '/v1', modelId: 'chat-m' });
    await store.connections.save({ name: 'Broken chat', adapterType: 'openai-compatible', endpoint: broken.url + '/v1', modelId: 'chat-m' });
    await store.connections.save({ name: 'Embed mock', adapterType: 'openai-compatible', endpoint: embed.url + '/v1', modelId: '' });
    await store.connections.save({ name: 'LAN embed', adapterType: 'openai-compatible', endpoint: 'http://192.168.50.20:1234/v1', modelId: '' });
    const helper = store.assistants.create({ name: 'Helper', connectionId: chatConn.id });
    store.assistants.grant({ profileId: helper.id, kind: 'project', targetId: proj.project.id, parts: ['manuscript', 'lore'] });
    ctx.imports.start([epubFixture]);
    await ctx.imports.whenIdle();
    const book = store.library.list({ kind: 'imported' })[0]!;
    await wc.reload();
    await must(`document.querySelector('.statusbar')?.dataset.sceneStatus === 'ready'`, 'the Academy', 30000);

    // ---- 1. Capabilities are separate and honest ----
    await openGrove();
    await tab('connections');
    await selectConnection('Chat mock');
    await realClick('[data-action="test-connection"]');
    await must(`document.querySelector('.test-result')?.dataset.state === 'available'`, 'a model list result', 20000);
    check('a model list is shown as discovery only: "Models listed"', (await capState('discovery')) === 'verified' && (await capText('discovery')).includes('Models listed'), await capText('discovery'));
    check('generation and embedding stay "Not tested" after the model list', (await capState('generation')) === 'untested' && (await capState('embedding')) === 'untested');
    check('the model list made NO generation or embedding request', chat.seen.every((s) => s.method === 'GET' && s.url === '/v1/models'), chat.seen.map((s) => `${s.method} ${s.url}`));
    check('the summary does not say the model works', (await text('[data-grove-summary]')).includes('No connection has been shown to generate text yet'), await text('[data-grove-summary]'));
    await shot('capabilities-discovery-only');
    await realClick('[data-action="test-generation"]');
    await must(`document.querySelector('[data-capability="generation"]')?.dataset.capState === 'verified'`, 'generation verified', 20000);
    const gen = chat.seen.find((s) => s.url === '/v1/chat/completions');
    check('Test generation sent one real tiny request (small token limit, fixed text, no book content)', !!gen && JSON.parse(gen.body).max_tokens === 8 && !/lantern|gate|zebra/i.test(gen.body), gen?.body);
    check('after a real generation the summary says so', (await text('[data-grove-summary]')).includes('verified for generation'), await text('[data-grove-summary]'));
    // NF-05: Detect shows each existing test result against the model it used, separately from listing and loaded state.
    await realClick('[data-action="detect-models"]');
    await must(`!!document.querySelector('[data-discovery-table]')`, 'the detected models', 20000);
    check('Detect models shows the passed generation test on the model it used, and everything else as not tested', (await js<string>(`document.querySelector('[data-model-row=\"chat-m\"] [data-cell=\"generation\"]').textContent`)) === 'passed' && (await js<string>(`document.querySelector('[data-model-row=\"embed-m\"] [data-cell=\"generation\"]').textContent`)) === 'not tested' && (await js<boolean>(`[...document.querySelectorAll('[data-cell=\"embedding\"]')].every((c) => c.textContent === 'not tested')`)) && (await js<boolean>(`[...document.querySelectorAll('[data-cell=\"loaded\"]')].every((c) => c.textContent === 'Unknown')`)));
    await selectConnection('Broken chat');
    await realClick('[data-action="test-connection"]');
    await must(`document.querySelector('.test-result')?.dataset.state === 'available'`, 'broken: model list result', 20000);
    await realClick('[data-action="test-generation"]');
    await must(`document.querySelector('[data-capability="generation"]')?.dataset.capState === 'failed'`, 'generation failed', 20000);
    check('a server that lists models but fails to generate: discovery verified, generation failed (never "works")', (await capState('discovery')) === 'verified' && (await capText('generation')).includes('Generation failed'), await capText('generation'));
    await realClick('[data-action="detect-models"]');
    await must(`!!document.querySelector('[data-discovery-table]')`, 'the detected models of the broken server', 20000);
    check('a failed generation test is shown as failed on its model, not as working', (await js<string>(`document.querySelector('[data-model-row=\"chat-m\"] [data-cell=\"generation\"]').textContent`)) === 'failed');
    await selectConnection('Embed mock');
    await realClick('[data-action="test-connection"]');
    await must(`document.querySelector('.test-result')?.dataset.state === 'unconfigured'`, 'embed mock list result', 20000);
    check('Test embedding needs a model name before it can be pressed', await js<boolean>(`document.querySelector('[data-action="test-embedding"]').disabled`));
    await type('#embed-test-model', 'embed-m');
    await realClick('[data-action="test-embedding"]');
    await must(`document.querySelector('[data-capability="embedding"]')?.dataset.capState === 'verified'`, 'embedding verified', 20000);
    check('a real embedding request verified embeddings and shows the vector length', (await capText('embedding')).includes(`${DIM} numbers`), await capText('embedding'));
    check('the embedding test sent only fixed phrases', embed.seen.filter((s) => s.url === '/v1/embeddings').every((s) => !/lantern|gate|zebra|observatory/i.test(s.body)));
    await realClick('[data-action="detect-models"]');
    await must(`!!document.querySelector('[data-discovery-table]')`, 'the detected models for the embedding mock', 20000);
    check('a passed embedding test is shown on the embedding model only; no generation test is credited', (await js<string>(`document.querySelector('[data-model-row=\"embed-m\"] [data-cell=\"embedding\"]').textContent`)) === 'passed' && (await js<string>(`document.querySelector('[data-model-row=\"chat-m\"] [data-cell=\"embedding\"]').textContent`)) === 'not tested' && (await js<boolean>(`[...document.querySelectorAll('[data-cell=\"generation\"]')].every((c) => c.textContent === 'not tested')`)));
    await shot('capabilities');

    // ---- 2. Unsaved changes: Save / Discard / Stay ----
    await selectConnection('Chat mock');
    await type('#conn-name', 'Chat mock edited');
    check('the form shows the unsaved edit', (await text('#conn-form-heading')).includes('unsaved changes'));
    await js(`document.querySelector('.academy-button').click()`);
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the unsaved-changes dialog');
    check('leaving with unsaved edits asks first and names the form', (await text('[data-testid="unsaved-dialog"]')).includes('Connection “Chat mock”'), await text('[data-testid="unsaved-dialog"]'));
    check('the dialog is a native modal and focus starts on "Save and leave"', await js<boolean>(`!!document.querySelector('dialog[open]') && document.activeElement?.dataset.action === 'unsaved-save'`), await js(`document.activeElement?.outerHTML.slice(0, 120)`));
    await shot('unsaved-dialog');
    await key('Tab'); await key('Tab'); await key('Tab'); await key('Tab');
    check('Tab keeps focus inside the dialog', await js<boolean>(`!!document.activeElement?.closest('dialog')`), await js(`document.activeElement?.outerHTML.slice(0, 120)`));
    await key('Escape');
    check('Escape means "stay": nothing is lost and the page did not change', !(await dialogOpen()) && (await hash()) === '#/grove/connections' && (await js<string>(`document.getElementById('conn-name').value`)) === 'Chat mock edited', await hash());
    await realClick('#tab-assistants');
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog on a tab switch');
    await realClick('[data-action="unsaved-stay"]');
    check('"Stay on this page" keeps the form and the tab', !(await dialogOpen()) && (await hash()) === '#/grove/connections' && (await js<string>(`document.getElementById('conn-name').value`)) === 'Chat mock edited');
    // Task 14 regression: closing the WINDOW with an unsaved Grove form used to close at once and lose the edit silently.
    {
      let seen: string[] | null = null;
      ctx.closeGuard.setAsk(async (_w, _n, forms) => { seen = forms; return 'keep-editing'; });
      win.close();
      const t0 = Date.now();
      while (seen === null && Date.now() - t0 < 6000) await new Promise((r) => setTimeout(r, 100));
      const got: string[] = seen ?? [];
      check('closing the window with an unsaved Grove form asks first and names the form; "Keep editing" keeps the window and the text',
        got.some((f) => f.includes('Chat mock')) && !win.isDestroyed() && (await js<string>(`document.getElementById('conn-name').value`)) === 'Chat mock edited', got);
    }
    await realClick('.sections button', 'Library');
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog on a section change');
    await realClick('[data-action="unsaved-discard"]');
    await must(`document.getElementById('workspace-heading')?.textContent === 'Library'`, 'the Library after discarding');
    check('"Discard" leaves, and the stored connection was not changed', store.connections.get(chatConn.id).name === 'Chat mock');
    await openGrove();
    await selectConnection('Chat mock');
    check('the form is back to the saved values', (await js<string>(`document.getElementById('conn-name').value`)) === 'Chat mock');
    await type('#conn-name', 'Chat mock renamed');
    await js(`document.querySelector('.academy-button').click()`);
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog before saving');
    await realClick('[data-action="unsaved-save"]');
    await must(`location.hash === '#/academy'`, 'the Academy after saving');
    check('"Save and leave" saved the edit and then left', store.connections.get(chatConn.id).name === 'Chat mock renamed', store.connections.get(chatConn.id).name);
    await openGrove();
    await realClick('[data-action="new-connection"]');
    await type('#conn-name', 'Half done');
    await js(`document.querySelector('.academy-button').click()`);
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog for an incomplete form');
    await realClick('[data-action="unsaved-save"]');
    await must(`document.querySelector('[data-unsaved-error]')`, 'the reason it could not be saved');
    check('a form that cannot be saved explains why and keeps the user on the page', (await text('[data-unsaved-error]')).includes('Half done') || (await text('[data-unsaved-error]')).includes('New connection'), await text('[data-unsaved-error]'));
    check('nothing was created from the incomplete form', !store.connections.list().some((c) => c.name === 'Half done') && (await hash()) === '#/grove/connections');
    await realClick('[data-action="unsaved-stay"]');
    await realClick('.sections button', 'Library');
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog again');
    await realClick('[data-action="unsaved-discard"]');
    await must(`document.getElementById('workspace-heading')?.textContent === 'Library'`, 'the Library after discarding');
    await js(`history.back()`);
    await sleep(400);
    check('the Back button does not bypass the check (no dirty form now, so it just goes back)', !(await dialogOpen()));
    await openGrove();
    await realClick('[data-action="new-connection"]');
    await type('#conn-name', 'Typed before Back');
    await js(`history.back()`);
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog after the Back button');
    check('the browser Back button is intercepted too', (await hash()) === '#/grove/connections', await hash());
    await realClick('[data-action="unsaved-discard"]');
    await sleep(300);

    // ---- 3. Knowledge: the embedding model is separate, and off by default ----
    await openGrove();
    await tab('knowledge');
    check('embedding starts off: nothing is sent', await js<boolean>(`!!document.querySelector('[data-testid="embedding-off"]')`));
    check('the sources list shows the approved parts and that nothing is indexed', (await js<number>(`document.querySelectorAll('.index-list > li').length`)) === 2 && (await js<boolean>(`[...document.querySelectorAll('.index-list > li')].every(li => li.dataset.indexState === 'not_indexed')`)));
    check('Index is disabled with the reason, while no embedding model is chosen', await js<boolean>(`[...document.querySelectorAll('[data-action="index"]')].every(b => b.disabled) && document.querySelector('.index-list [data-blocked]')?.textContent.includes('No embedding service is configured')`), await text('.index-list [data-blocked]'));
    const embedFetchesBefore = embed.seen.length;
    await setSelect('#emb-conn', store.connections.list().find((c) => c.name === 'Embed mock')!.id);
    await type('#emb-model', 'embed-m');
    await js(`document.getElementById('tab-chat').click()`);
    await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the dialog for unsaved embedding settings');
    check('unsaved embedding settings are guarded too', (await text('[data-testid="unsaved-dialog"]')).includes('Embedding settings'));
    await realClick('[data-action="unsaved-stay"]');
    await realClick('[data-action="save-embedding"]');
    await must(`document.querySelector('[data-testid="knowledge-panel"] [data-grove-notice]')`, 'the saved embedding notice');
    check('the embedding choice is stored separately from every chat model', store.knowledge.embeddingConfig().modelId === 'embed-m' && store.connections.get(chatConn.id).modelId === 'chat-m');
    check('saving the choice contacted nobody', embed.seen.length === embedFetchesBefore);
    await realClick('[data-action="test-embedding-config"]');
    await must(`document.querySelector('[data-testid="embedding-capability"]')?.dataset.capState === 'verified'`, 'the embedding capability for the chosen model', 20000);
    check('the Knowledge tab shows the embedding capability for exactly this model', (await text('[data-testid="embedding-capability"]')).includes('Embedding verified'), await text('[data-testid="embedding-capability"]'));
    await shot('knowledge-embedding');
    // NF-04 task 2: the connection form shows and prefills the Knowledge setting instead of keeping a second copy.
    await tab('connections');
    await selectConnection('Embed mock');
    await must(`document.getElementById('embed-test-model')?.value === 'embed-m'`, 'the embedding field prefilled from Knowledge');
    check('the form shows the Knowledge embedding model on its own connection, in the Embedding group, and is not dirty', await js<boolean>(`document.getElementById('embed-test-model').closest('fieldset').dataset.modelGroup === 'embedding' && document.querySelector('[data-embedding-link]').textContent.includes('“embed-m” on this connection') && !document.getElementById('conn-form-heading').textContent.includes('unsaved')`), await text('[data-embedding-link]'));
    check('the chat model field is not touched by the embedding setting', (await js<string>(`document.getElementById('conn-model').value`)) === store.connections.get(store.connections.list().find((c) => c.name === 'Embed mock')!.id).modelId);
    await selectConnection('Chat mock renamed');
    await must(`document.querySelector('[data-embedding-link]')?.textContent.includes('not this one')`, 'the other-connection message');
    check('another connection says Knowledge uses a different connection and its embedding field stays empty', (await js<string>(`document.getElementById('embed-test-model').value`)) === '' && (await text('[data-embedding-link]')).includes('“Embed mock”'), await text('[data-embedding-link]'));
    await realClick('[data-action="goto-knowledge"]');
    await must(`location.hash === '#/grove/knowledge'`, 'the Knowledge tab from the connection form');
    check('"Choose the embedding model for Knowledge" opens the Knowledge tab where the one saved setting lives', (await hash()) === '#/grove/knowledge' && store.knowledge.embeddingConfig().modelId === 'embed-m');

    // ---- 4. Index the manuscript only; the lore stays unsent ----
    await realClick('.index-list li[data-index-key$=":manuscript"] [data-action="index"]');
    await must(`document.querySelector('.index-list li[data-index-key$=":manuscript"]')?.dataset.indexState === 'ready'`, 'the manuscript index to be ready', 30000);
    const sent = embed.seen.filter((s) => s.url === '/v1/embeddings' && /lamplighters|harbour/i.test(s.body)).map((s) => s.body).join('\n');
    check('the manuscript text was sent to the (mock) embedding server', /lamplighters/i.test(sent));
    check('the lore was NOT sent (not indexed, so not sent)', !embed.seen.some((s) => /zebra/i.test(s.body)));
    check('the list shows the index details', (await text('.index-list li[data-index-key$=":manuscript"]')).includes('passages'), await text('.index-list li[data-index-key$=":manuscript"]'));
    await shot('knowledge-indexed');

    // ---- 5. Retrieval with a real citation, opening it, and the way back ----
    await type('#kn-query', 'when does the clock gate open for the lamplighters');
    await realClick('[data-action="search-sources"]');
    await must(`document.querySelector('[data-testid="retrieval-results"] .citation-list li')`, 'a retrieved passage', 20000);
    const first = await js<{ res: string; text: string }>(`(() => { const li = document.querySelector('.citation-list li'); return { res: li.dataset.resolution, text: li.textContent }; })()`);
    check('the passage cites its source with title, location and a short excerpt', first.res === 'resolved' && first.text.includes('Smoke Observatory') && first.text.includes('The Clock Gate') && first.text.includes('opens at dusk'), first.text.slice(0, 300));
    check('nothing from the unindexed lore is offered', !(await text('[data-testid="retrieval-results"]')).toLowerCase().includes('zebra'));
    await shot('knowledge-results');
    await realClick('[data-action="open-passage"]');
    await must(`location.hash === '#/writing/${proj.project.id}/manuscript'`, 'the Writing Hall at the cited document');
    await must(`document.querySelector('[data-testid="citation-landing"]')`, 'the citation note', 15000);
    check('opening the citation selects the cited scene', (await text('[data-testid="doc-title"]')) === 'The Clock Gate', await text('[data-testid="doc-title"]'));
    check('the cited paragraph is scrolled to and highlighted', await until(`document.querySelector('style[data-cited-style]')`, 4000));
    check('the way back is shown', await js<boolean>(`!!document.querySelector('[data-testid="return-bar"] [data-action="return-to-citations"]')`));
    await shot('citation-opened');
    await realClick('[data-action="return-to-citations"]');
    await must(`location.hash === '#/grove/knowledge' && document.querySelector('[data-testid="retrieval-results"] .citation-list li')`, 'the Knowledge results again');
    check('"Back" returns to the same results and the way back is gone', !(await js<boolean>(`!!document.querySelector('[data-testid="return-bar"]')`)));

    // ---- 6. Changed source: stale, left out of searches, honest ----
    store.documentService.save({ id: scene.id, expectedRevision: scene.revision, editorJson: docOf('The clock gate now opens at noon for the astronomers.') });
    await tab('assistants'); await tab('knowledge');
    await must(`document.querySelector('.index-list li[data-index-key$=":manuscript"]')?.dataset.indexState === 'stale'`, 'the manuscript index to read stale');
    check('an edited source is shown as stale, with an explanation and a reindex action', (await text('.index-list li[data-index-key$=":manuscript"]')).includes('Reindex (source changed)') && (await js<boolean>(`!!document.querySelector('[data-stale]')`)));
    await realClick('[data-action="search-sources"]');
    await must(`document.querySelector('[data-retrieval-summary]')?.textContent.includes('not searched') && !document.querySelector('.citation-list')?.textContent.includes('lamplighters')`, 'the search to leave out the changed scene', 20000);
    check('a stale passage is not offered, and the skipped source is listed', (await text('[data-testid="retrieval-results"]')).includes('left out'), await text('[data-testid="retrieval-results"]'));
    await realClick('.index-list li[data-index-key$=":manuscript"] [data-action="reindex"]');
    await must(`document.querySelector('.index-list li[data-index-key$=":manuscript"]')?.dataset.indexState === 'ready'`, 'the reindex', 30000);

    // ---- 7. Revocation takes effect at once ----
    const grant = store.assistants.get(helper.id).grants[0]!;
    store.assistants.revoke(grant.id);
    ctx.grove.knowledge?.reassess();
    await tab('assistants'); await tab('knowledge');
    check('after a revoke the source is no longer listed and retrieval has nothing to search', (await js<number>(`document.querySelectorAll('.index-list > li').length`)) === 0);
    await type('#kn-query', 'clock gate noon astronomers');
    await realClick('[data-action="search-sources"]');
    await must(`document.querySelector('[data-retrieval-summary]')`, 'the search summary');
    check('revoked content is not retrieved', (await js<number>(`document.querySelectorAll('.citation-list li').length`)) === 0 && (await text('[data-retrieval-summary]')).toLowerCase().includes('no approved sources'), await text('[data-retrieval-summary]'));

    // ---- 8. A source that must be confirmed for a more distant embedding service ----
    store.assistants.grant({ profileId: helper.id, kind: 'project', targetId: proj.project.id, parts: ['manuscript'] });
    await tab('assistants'); await tab('knowledge');
    const lan = store.connections.list().find((c) => c.name === 'LAN embed')!;
    await setSelect('#emb-conn', lan.id);
    await type('#emb-model', 'lan-model');
    await realClick('[data-action="save-embedding"]');
    await must(`document.querySelector('[data-needs-embedding-confirmation]')`, 'the embedding confirmation request');
    const before = embed.seen.length;
    check('moving the embedding service beyond this computer asks for confirmation and sends nothing', await js<boolean>(`[...document.querySelectorAll('[data-action="index"], [data-action="reindex"]')].every(b => b.disabled)`) && embed.seen.length === before);
    await realClick('[data-action="confirm-embedding-destination"]');
    await must(`document.querySelector('[data-action="confirm-embedding-no"]')`, 'the confirmation dialog');
    check('the dialog names the destination as "Local network"', (await text('dialog')).includes('Local network'), await text('dialog'));
    await shot('embedding-confirmation');
    await realClick('[data-action="confirm-embedding-no"]');
    check('"Not now" confirms nothing', store.assistants.get(helper.id).grants.find((g) => g.allowed)!.embeddingConfirmedDestination === 'loopback');

    // ---- 9. An imported EPUB: citation opens the reader at the cited section ----
    const embedConn = store.connections.list().find((c) => c.name === 'Embed mock')!;
    await setSelect('#emb-conn', embedConn.id);
    await type('#emb-model', 'embed-m');
    await realClick('[data-action="save-embedding"]');
    await must(`document.querySelector('[data-testid="knowledge-panel"] [data-grove-notice]')?.textContent.includes('Saved')`, 'the embedding choice saved again');
    store.assistants.grant({ profileId: helper.id, kind: 'libraryItem', targetId: book.id });
    await tab('assistants'); await tab('knowledge');
    await must(`document.querySelector('.index-list li[data-index-key^="libraryItem:"]')`, 'the imported book in the list');
    await realClick('.index-list li[data-index-key^="libraryItem:"] [data-action="index"]');
    await must(`document.querySelector('.index-list li[data-index-key^="libraryItem:"]')?.dataset.indexState === 'ready'`, 'the book to be indexed', 40000);
    await type('#kn-query', 'the crooked tree by the well called Marrow');
    await realClick('[data-action="search-sources"]');
    await must(`document.querySelector('[data-testid="retrieval-results"] .citation-list li')`, 'a passage from the book', 20000);
    const bookCite = await js<string>(`document.querySelector('.citation-list li')?.dataset.citation ?? ''`);
    const stored = store.knowledge.chunk(bookCite);
    check('the book citation carries the stored source id, revision and an EPUB element locator', !!stored && stored.locator.kind === 'epub' && stored.ref.kind === 'source', JSON.stringify(stored?.locator));
    await realClick('[data-action="open-passage"]');
    await must(`location.hash === '#/library/read/${book.id}' && document.querySelector('[data-testid="reader-stage"]')`, 'the reader at the cited book', 20000);
    const spine = stored && stored.locator.kind === 'epub' ? stored.locator.spineIndex : -1;
    check('the reader opened the cited section, not the start of the book', await until(`document.querySelector('[data-testid="reader-stage"]')?.dataset.section === '${spine}'`, 8000), await js(`document.querySelector('[data-testid="reader-stage"]')?.dataset.section`));
    check('the way back to the Knowledge results is shown in the reader', await js<boolean>(`!!document.querySelector('[data-testid="return-bar"]')`));
    await shot('citation-reader');
    await realClick('[data-action="return-to-citations"]');
    await must(`location.hash === '#/grove/knowledge'`, 'the Knowledge tab again');
  } finally {
    await chat.close(); await broken.close(); await embed.close();
  }
  return checks;
}
