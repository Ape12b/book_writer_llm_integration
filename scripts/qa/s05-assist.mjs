// QA session 5: real reader assistant against live LM Studio (gemma-4-e4b + nomic) through the real UI.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { writeFileSync } from 'node:fs';
import { launch, sleep, repo } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1000);
await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(1000);
await app.eval(`(()=>{ if(!document.querySelector('[data-testid=assistant-input]')) [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Assistant').click(); })()`);
await app.waitFor(`!!document.querySelector('[data-testid=assistant-input]')`);
const out = [];
async function ask(q, { stopAfterMs = 0 } = {}) {
  await app.click('textarea[data-testid=assistant-input]'); await app.key('a', { ctrl: true }); await app.paste(q);
  const t0 = Date.now();
  await app.key('Enter', { ctrl: true });
  const samples = []; let stopped = false;
  for (let i = 0; i < 400; i++) {
    await sleep(150);
    const s = await app.eval(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m ? { len: m.innerText.length, status: m.dataset.status } : null; })()`);
    if (s) samples.push([Date.now() - t0, s.len, s.status]);
    if (stopAfterMs && !stopped && Date.now() - t0 > stopAfterMs && s && s.len > 0) { await app.clickText('Stop'); stopped = true; }
    if (s && ['complete', 'incomplete', 'cancelled', 'failed', 'no_sources', 'discarded'].includes(s.status) && Date.now() - t0 > 1200) break;
  }
  const final = await app.eval(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m ? { text: m.querySelector('.safe-text')?.innerText ?? m.innerText.slice(0,400), status: m.dataset.status, cites: [...m.querySelectorAll('.assistant-cites li')].map(c => c.innerText.slice(0, 160).replace(/\\n+/g,' ')) } : null; })()`);
  const firstText = samples.find((s) => s[1] > 40)?.[0] ?? null;
  const r = { q, ms: Date.now() - t0, firstTextMs: firstText, distinctLens: new Set(samples.map((s) => s[1])).size, final };
  out.push(r); await app.shot('s05-q' + out.length); return r;
}
await ask('How much does a spear licence cost, and how long does it last?');
await ask('How much does it cost to become an apprentice eel-keeper?');
await ask('What is the boiling point of tungsten in kelvin?');
await ask('Summarize all the licences the guild issues, with their costs.', { stopAfterMs: 2500 });
await app.quit();
writeFileSync(join(repo, 'docs', 'qa-live-reader-assistant.json'), JSON.stringify({ when: new Date().toISOString(), out }, null, 1));
for (const r of out) console.log('\nQ:', r.q, '\n ms', r.ms, 'firstText', r.firstTextMs, 'distinct lens', r.distinctLens, '\n status', r.final?.status, '\n', r.final?.text, '\n cites', JSON.stringify(r.final?.cites));

