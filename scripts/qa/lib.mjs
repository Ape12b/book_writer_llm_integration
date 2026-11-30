// QA driver (Task 14): launches the REAL production-mode Electron app (no smoke flags) and drives its renderer through the
// Chromium DevTools protocol with trusted input events and real screenshots. Not part of the shipped app.
// Limits: input is injected at the renderer (Input.dispatch*), not by the OS; native dialogs need the OS-level helper in dialogs.mjs.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
export const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const desktop = join(repo, 'apps', 'desktop');
export const electronPath = require('electron');
export const shotDir = join(desktop, 'out', 'qa-shots');
mkdirSync(shotDir, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// exe: path of a PACKAGED Nocturne.exe (Task 15 packaged-live runs); profile: folder that replaces USERPROFILE/APPDATA/LOCALAPPDATA for the process.
export async function launch({ dataDir, port = 9333, scale, netlog, extraArgs = [], env = {}, exe, profile }) {
  const args = [];
  if (netlog) args.push('--require', join(repo, 'scripts', 'qa', 'nethook.cjs'));
  if (!exe) args.push('.');
  args.push(`--remote-debugging-port=${port}`, '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows');
  if (scale) args.push(`--force-device-scale-factor=${scale}`);
  args.push(...extraArgs);
  const cleanEnv = { ...process.env, ...(dataDir ? { NOCTURNE_DATA_DIR: dataDir } : {}), ...(profile ? { USERPROFILE: profile, APPDATA: join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: join(profile, 'AppData', 'Local') } : {}), ...env };
  if (profile) for (const k of ['APPDATA', 'LOCALAPPDATA']) mkdirSync(cleanEnv[k], { recursive: true });
  if (!dataDir) delete cleanEnv.NOCTURNE_DATA_DIR;
  for (const k of ['NOCTURNE_SMOKE', 'NOCTURNE_SMOKE_PHASE', 'ELECTRON_RENDERER_URL']) delete cleanEnv[k];
  if (netlog) cleanEnv.NOCTURNE_NETLOG = netlog;
  const child = spawn(exe ?? electronPath, args, { cwd: exe ? dirname(exe) : desktop, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  let exited = false;
  child.on('exit', () => { exited = true; });
  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(250);
    if (exited) throw new Error('electron exited early:\n' + out);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('file://'));
    } catch { /* not up yet */ }
  }
  if (!target) throw new Error('no page target:\n' + out);
  const app = new App(child, target.webSocketDebuggerUrl, port, () => out);
  await app.connect();
  return app;
}

export class App {
  constructor(child, wsUrl, port, getOut) {
    this.child = child; this.wsUrl = wsUrl; this.port = port; this.getOut = getOut;
    this.id = 0; this.pending = new Map(); this.requests = []; this.consoleErrors = []; this.events = [];
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = () => rej(new Error('ws error')); });
    this.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id); this.pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      } else if (msg.method === 'Network.requestWillBeSent') this.requests.push({ url: msg.params.request.url, type: msg.params.type });
      else if (msg.method === 'Runtime.exceptionThrown') this.consoleErrors.push('exception: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
      else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') this.consoleErrors.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
    };
    await this.send('Runtime.enable'); await this.send('Network.enable'); await this.send('Page.enable');
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text) + '\n' + expr.slice(0, 200));
    return r.result.value;
  }
  async waitFor(expr, timeout = 15000, what = expr) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { try { const v = await this.eval(expr); if (v) return v; } catch { /* retry */ } await sleep(100); }
    throw new Error('timeout waiting for: ' + what);
  }
  rect(sel) { return this.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`); }
  async mouse(type, x, y, extra = {}) { await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra }); }
  async moveTo(x, y) { await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); }
  async clickAt(x, y) { await this.moveTo(x, y); await this.mouse('mousePressed', x, y); await this.mouse('mouseReleased', x, y); }
  async click(sel) {
    await this.waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, 15000, 'element ' + sel);
    await this.eval(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({block:'center',inline:'center'})`);
    const r = await this.rect(sel);
    if (!r || r.w === 0) throw new Error('element has no box: ' + sel);
    await this.clickAt(r.x + r.w / 2, r.y + r.h / 2);
  }
  async clickText(text, scope = 'button') {
    const sel = await this.eval(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(scope)})]; const i = els.findIndex(e => e.textContent.trim().startsWith(${JSON.stringify(text)}) && e.getBoundingClientRect().width > 0); if (i < 0) return null; els[i].setAttribute('data-qa-click', '1'); return '[data-qa-click="1"]'; })()`);
    if (!sel) throw new Error('no ' + scope + ' with text ' + text);
    await this.click(sel);
    await this.eval(`document.querySelector('[data-qa-click]')?.removeAttribute('data-qa-click')`);
  }
  async key(key, { ctrl = false, shift = false, alt = false } = {}) {
    const codes = { Enter: 13, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Delete: 46, Home: 36, End: 35, ' ': 32, F11: 122, PageDown: 34, PageUp: 33 };
    const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
    const vk = codes[key] ?? key.toUpperCase().charCodeAt(0);
    const text = key.length === 1 && !ctrl ? key : key === 'Enter' ? '\r' : undefined;
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: vk, modifiers, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: vk, modifiers });
  }
  async type(text) { for (const ch of text) { await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } }
  async paste(text) { await this.send('Input.insertText', { text }); }
  active() { return this.eval(`(() => { const a = document.activeElement; if (!a) return null; const d = (e) => e ? (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40) : ''; return { tag: a.tagName, id: a.id, cls: String(a.className).slice(0, 40), dest: a.dataset?.destination ?? null, label: d(a) }; })()`); }
  async shot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const f = join(shotDir, name.endsWith('.png') ? name : name + '.png');
    writeFileSync(f, Buffer.from(data, 'base64'));
    return f;
  }
  // The Electron Browser domain has no window methods, so window geometry goes through Win32 (scripts/qa/win32.ps1) by process id.
  dialog(titleLike, path, mode) { return dialog(this.child.pid, titleLike, path, mode); }
  win32(action, ...a) { return win32(this.child.pid, action, ...a); }
  async setViewport(w, h) { return this.win32('size', w, h); }
  async windowBounds() { return JSON.parse(await this.win32('bounds')); }  ui() { return this.eval(`(() => { const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }; const q = (s) => [...document.querySelectorAll(s)].filter(vis); return JSON.stringify({ hash: location.hash, h: q('h1,h2').map(e => e.textContent.trim().slice(0,40)), buttons: q('button').map(e => (e.getAttribute('aria-label') || e.textContent.trim()).slice(0,36) + (e.disabled ? '(disabled)' : '')), inputs: q('input,textarea,select').map(e => e.tagName[0] + ':' + (e.getAttribute('aria-label') || e.placeholder || e.id || e.name || e.type)) }); })()`); }
  async quit() {
    try { this.win32('close'); } catch { /* already closing */ }
    await Promise.race([new Promise((r) => this.child.once('exit', r)), sleep(8000)]);
    if (this.child.exitCode === null) this.child.kill();
    await sleep(500);
  }
  kill() { this.child.kill(); }
}

import { execFileSync } from 'node:child_process';
export function win32(pid, action, ...a) { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repo, 'scripts', 'qa', 'win32.ps1'), String(pid), action, ...a.map(String)], { encoding: 'utf8' }).trim(); }

export function dialog(pid, titleLike, path = '', mode = 'fill') { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repo, 'scripts', 'qa', 'dialog.ps1'), String(pid), titleLike, path, mode], { encoding: 'utf8' }).trim(); }

export function readJsonl(file) { return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; }






