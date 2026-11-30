// QA session 14b: OS-level view. Polls Get-NetTCPConnection / Get-NetUDPEndpoint for ALL electron.exe processes of this checkout
// while a fresh profile (no providers) is used, so Chromium's own network service is covered too (the JS hook does not see it).
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync, rmSync } from 'node:fs'; import { execFileSync } from 'node:child_process';
import { launch, sleep } from './lib.mjs';
const ps = `$ids = (Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*book_writer_llm_integration*' }).Id; Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess -and $_.RemoteAddress -notin @('0.0.0.0','::','127.0.0.1','::1') } | ForEach-Object { "tcp $($_.RemoteAddress):$($_.RemotePort) $($_.State)" }; Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess -and $_.LocalAddress -notin @('127.0.0.1','::1') } | ForEach-Object { "udp local $($_.LocalAddress):$($_.LocalPort)" }`;
const poll = () => execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
const seen = new Set();
const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-net-'));
const app = await launch({ dataDir, port: 9353 });
await app.waitFor(`!!document.querySelector('.stage')`);
const t0 = Date.now();
let i = 0;
while (Date.now() - t0 < 25000) {
  for (const l of poll()) seen.add(l);
  const s = ['Library', 'Writing Hall', 'Grove', 'Academy'][i++ % 4];
  if (s === 'Academy') await app.clickText('Academy'); else await app.clickText(s, 'nav[aria-label="Sections"] button');
  if (await app.eval(`!!document.querySelector('dialog[open]')`)) await app.key('Escape');
  await sleep(1500);
}
console.log('non-loopback endpoints seen across', i, 'navigations in 25 s:', JSON.stringify([...seen]));
await app.quit(); rmSync(dataDir, { recursive: true, force: true });
