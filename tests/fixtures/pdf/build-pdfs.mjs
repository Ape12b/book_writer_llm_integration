// Regenerates the original PDF fixtures in this directory: `node tests/fixtures/pdf/build-pdfs.mjs`
// (Node 24 strips the TypeScript types of the generator itself). The output is deterministic, so a changed checksum in
// manifest.json means the generator changed. See README.md for what each file contains and the license note.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPdf } from '../../../packages/documents/src/fixtures.ts';
import { garbagePdf, lanternAlmanacMixed, lanternAlmanacScanned, lanternAlmanacText, truncatedPdf } from '../../../packages/documents/src/pdf/fixtures.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const files = {
  'lantern-almanac-text.pdf': lanternAlmanacText(),
  'lantern-almanac-scanned.pdf': lanternAlmanacScanned(),
  'lantern-almanac-mixed.pdf': lanternAlmanacMixed(),
  'truncated.pdf': truncatedPdf(),
  'not-a-pdf.pdf': garbagePdf(),
  'encrypted-marker.pdf': buildPdf({ title: 'Locked', pages: 1, encrypted: true })
};
const manifest = {};
for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(dir, name), bytes);
  manifest[name] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
