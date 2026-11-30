// QA session s20-hand (task 20, brief item 1): the HAND-COUNTED project in the real Electron app. Seeds a throw-away data directory under %TEMP%\nqa20,
// opens the Astronomy Tower, scrapes the Words and Lore tables, writes the scrape and runs the independent verifier (tests/integration/qa-verify-tower.test.ts).
// Requires `npm run build`. Never touches the user's data (NOCTURNE_DATA_DIR is the seeded temp folder).
import { launch } from './lib.mjs';
import { seed, verify, save, check, finish, wordRows, loreRows, projectTotal, openTower, waitReady, state, text, sleep } from './s20-lib.mjs';

const { dir, manifest } = seed('hand', 'hand');
console.log('seeded', dir);
const app = await launch({ dataDir: dir, port: 9371 });
let code = 1;
try {
  await openTower(app, 'The Tide Table');
  await app.waitFor(`!!document.querySelector('[data-testid="words-table"]')`, 60000, 'words table');
  console.log('words state on open:', await state(app, 'words'));
  if ((await state(app, 'words')) !== 'fresh') { await app.click('[data-action="refresh-analytics"]'); }
  await waitReady(app, 'words');
  const words = await wordRows(app);
  const total = await projectTotal(app);
  await app.shot('s20-hand-words');
  await app.clickText('Lore usage', '[role="tab"]');
  await app.waitFor(`!!document.querySelector('[data-testid="lore-table"]')`, 60000, 'lore table');
  console.log('lore state on open:', await state(app, 'lore'));
  if ((await state(app, 'lore')) !== 'fresh') { await app.click('[data-action="refresh-analytics"]'); }
  await waitReady(app, 'lore');
  const lore = await loreRows(app);
  await app.shot('s20-hand-lore');
  const scrape = { projectId: manifest.projectId, words, projectTotal: total, lore, hand: manifest.hand };
  save('s20-hand-scrape.json', scrape);
  console.log('Words rows:', JSON.stringify(words.map((r) => [r.title, r.own, r.total])));
  console.log('Project total shown:', total, '| hand-counted:', manifest.hand.projectWords);
  console.log('Lore rows:', JSON.stringify(lore.map((r) => [r.title, r.explicit, r.alias, r.name, r.total, r.scenes, r.chapters])));
  check('words rows present', words.length === manifest.hand.order.length, words.length);
  check('project total equals hand count', total === manifest.hand.projectWords, total);
  const v = verify(dir, 's20-hand-scrape.json');
  check('independent recomputation + hand count match the Tower', v.ok, v.line);
  console.log(v.line);
  void text; void sleep;
} finally {
  code = finish('s20-hand-results.json');
  await app.quit();
}
process.exit(code ? 1 : 0);
