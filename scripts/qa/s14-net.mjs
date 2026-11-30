// QA session 14: local-only network checks. Main-process sockets/DNS via scripts/qa/nethook.cjs; renderer requests via CDP Network.
// A) fresh profile, no providers: browse every section, import nothing, open the Grove; B) the configured profile: idle start-up,
// then one live question with sources.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync, rmSync } from 'node:fs';
import { launch, sleep, readJsonl } from './lib.mjs';
const log = (...a) => console.log(...a);
const summarize = (file) => { const m = {}; for (const e of readJsonl(file)) if (e.kind !== 'hook-installed') { const k = `${e.kind} ${e.host}:${e.port ?? ''}`; m[k] = (m[k] ?? 0) + 1; } return m; };
const ext = (app) => app.requests.map((r) => r.url).filter((u) => !/^(file|data|blob|devtools|chrome-extension):/.test(u));
{
  const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-net-')); const nl = join(dataDir, 'net.jsonl');
  const app = await launch({ dataDir, netlog: nl, port: 9351 });
  await app.waitFor(`!!document.querySelector('.stage')`); await sleep(3000);
  for (const s of ['Library', 'Grove', 'Writing Hall']) { await app.clickText(s, 'nav[aria-label="Sections"] button'); await sleep(1200); if (await app.eval(`!!document.querySelector('dialog[open] #new-project-title')`)) { await app.click('#new-project-title'); await app.paste('Net check'); await app.key('Enter'); await sleep(1500); await app.click('.ProseMirror'); await app.type('Offline words.'); await sleep(1500); } }
  for (const t of ['Assistants', 'Knowledge', 'Chat']) { await app.clickText('Grove', 'nav[aria-label="Sections"] button'); await sleep(500); await app.clickText(t, '[role=tab]'); await sleep(800); }
  await app.clickText('Academy'); await sleep(2000);
  log('A no providers: main sockets/DNS', JSON.stringify(summarize(nl)), '| renderer non-local requests', JSON.stringify(ext(app)), '| errors', JSON.stringify(app.consoleErrors));
  await app.quit(); rmSync(dataDir, { recursive: true, force: true });
}
{
  const dataDir = join(tmpdir(), 'nqa-main'); const nl = join(dataDir, 'net-s14.jsonl'); rmSync(nl, { force: true });
  const app = await launch({ dataDir, netlog: nl, port: 9352 });
  await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1000);
  for (const s of ['Library', 'Grove', 'Writing Hall', 'Library']) { await app.clickText(s, 'nav[aria-label="Sections"] button'); await sleep(1500); }
  await sleep(5000);
  log('B configured, idle 10 s of browsing (no button pressed): main sockets/DNS', JSON.stringify(summarize(nl)), '| renderer', JSON.stringify(ext(app)));
  await app.eval(`(()=>{ if(!document.querySelector('[data-testid=assistant-input]')) [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Assistant').click(); })()`);
  await app.waitFor(`!!document.querySelector('[data-testid=assistant-input]')`);
  await app.click('textarea[data-testid=assistant-input]'); await app.paste('What happens to a member who pays dues late?'); await app.key('Enter', { ctrl: true });
  await app.waitFor(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m && ['complete','incomplete','failed','no_sources'].includes(m.dataset.status); })()`, 90000, 'answer');
  log('B answer:', await app.eval(`[...document.querySelectorAll('.msg-assistant')].pop().querySelector('.safe-text')?.innerText`));
  log('B after one question: main sockets/DNS', JSON.stringify(summarize(nl)), '| renderer', JSON.stringify(ext(app)));
  await app.quit();
}
