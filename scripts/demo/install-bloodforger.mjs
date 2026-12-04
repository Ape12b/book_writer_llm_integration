import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const dataDir = option('--data-dir');
if (!dataDir) throw new Error('Usage: node scripts/demo/install-bloodforger.mjs --data-dir <closed app data folder> [--allow-create] [--select] [--report <file>]');
const sourcePath = resolve(option('--source') ?? join(root, 'scripts/demo/voyage-of-the-bloodforger.json'));
const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
const outputDir = join(root, '.preview-tools/bloodforger-installer'); mkdirSync(outputDir, { recursive: true });
const output = join(outputDir, 'install.mjs');
const build = await rolldown({
  input: join(root, 'scripts/demo/bloodforger-runner.ts'), platform: 'node', external: [/^node:/],
  resolve: { alias: { '@nocturne/domain': join(root, 'packages/domain/src/index.ts'), '@nocturne/storage': join(root, 'packages/storage/src/index.ts') } }
});
try { await build.write({ file: output, format: 'esm' }); } finally { await build.close(); }
const { installBloodforger } = await import(pathToFileURL(output).href);
const report = await installBloodforger({ dataDir, source, allowCreate: args.includes('--allow-create'), select: args.includes('--select') });
const reportPath = option('--report');
if (reportPath) {
  const path = resolve(reportPath); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
