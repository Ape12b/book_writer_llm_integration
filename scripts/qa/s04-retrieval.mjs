// QA session 4: held-out retrieval through the REAL app (IPC knowledge:retrieve) over the three real-format QA documents
// (DOCX, EPUB, PDF) that are NOT part of the calibration corpus (tests/live/corpus.ts). Reports scores; changes nothing.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { writeFileSync } from 'node:fs';
import { launch, sleep, repo } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1000);
const Q = [
  // [id, kind, question, expected substring in the top passage (answerable only)]
  ['A1', 'answerable', 'What does it cost to get permission to build a fish trap across the stream?', 'six marks'],
  ['A2', 'answerable', 'How many years must a young person train before becoming independent?', 'seven years under one master'],
  ['A3', 'answerable', 'When do disputes between members get heard?', 'first Thursday'],
  ['A4', 'answerable', 'What should I keep near the smokehouse door in case of fire?', 'wet sand'],
  ['A5', 'answerable', 'How long should the dried seaweed soak and simmer for the soup?', 'kelp'],
  ['A6', 'answerable', 'How long until the pickled stems are ready to eat?', 'three weeks'],
  ['A7', 'answerable', 'What temperature and time for the cheese and greens pie?', 'forty minutes'],
  ['A8', 'answerable', 'How many specimens of the orange crust did the surveyors find?', 'nine thalli'],
  ['A9', 'answerable', 'On which dates did the field team work?', 'second to the ninth of May'],
  ['A10', 'answerable', 'Why did the team decline to collect samples of the rare patch?', 'risk it'],
  ['A11', 'answerable', 'What do members hang on their nets when a master dies?', 'undyed linen'],
  ['A12', 'answerable', 'How is the barley loaf traditionally divided at the table?', 'never cut'],
  ['A13', 'answerable', 'How much does a spear licence cost?', 'nine marks'],
  ['A14', 'answerable', 'What magnification of lens did the researchers use?', 'ten times'],
  ['U1', 'near-miss', 'How much does it cost to become an apprentice eel-keeper?'],
  ['U2', 'near-miss', 'What is the penalty for fishing without a spear licence?'],
  ['U3', 'near-miss', 'Who is the current treasurer of the Guild?'],
  ['U4', 'near-miss', 'What wine pairs well with the sorrel tart?'],
  ['U5', 'near-miss', 'How long should mackerel be smoked over the fire?'],
  ['U6', 'near-miss', 'What was the elevation of the third transect?'],
  ['U7', 'near-miss', 'What are the Latin names of the species on the quarry wall?'],
  ['U8', 'near-miss', 'What is the recipe for plum jam?'],
  ['X1', 'unrelated', 'What is the boiling point of tungsten in kelvin?'],
  ['X2', 'unrelated', 'Who won the football World Cup in 1998?'],
  ['X3', 'unrelated', 'How do I reset a forgotten Windows password?'],
  ['X4', 'unrelated', 'What is the capital city of Australia?'],
];
const profile = await app.eval(`window.nocturne.invoke('assistant:list').then(r => r.ok ? r.data.find(a => a.profile.name === 'Library helper').profile.id : JSON.stringify(r))`);
const results = [];
for (const [id, kind, q, expect] of Q) {
  const r = await app.eval(`window.nocturne.invoke('knowledge:retrieve', { profileId: ${JSON.stringify(profile)}, query: ${JSON.stringify(q)}, topK: 5 })`);
  if (!r.ok) { results.push({ id, kind, q, error: r.error }); continue; }
  const d = r.data;
  const ps = d.passages ?? [];
  results.push({ id, kind, q, expect, phase: d.phase, scores: ps.map((p) => +p.score.toFixed(3)), top: ps[0] ? { title: ps[0].citation?.title ?? ps[0].title, text: (ps[0].text ?? ps[0].excerpt ?? '').slice(0, 90) } : null, hit1: expect ? (ps[0]?.text ?? ps[0]?.excerpt ?? '').includes(expect) : null, hit3: expect ? ps.slice(0, 3).some((p) => (p.text ?? p.excerpt ?? '').includes(expect)) : null, keys: id === 'A1' ? Object.keys(d).concat(ps[0] ? Object.keys(ps[0]) : []) : undefined });
}
await app.quit();
writeFileSync(join(repo, 'docs', 'qa-heldout-retrieval.json'), JSON.stringify({ when: new Date().toISOString(), threshold: 0.58, results }, null, 1));
for (const r of results) console.log(r.id, r.kind, r.error ? 'ERROR ' + JSON.stringify(r.error) : `top=${r.scores?.[0]} hit1=${r.hit1} hit3=${r.hit3} | ${r.top?.title} | ${r.top?.text}`);
console.log(JSON.stringify(results[0].keys));
