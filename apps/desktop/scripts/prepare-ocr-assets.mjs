// Copies only the pinned, offline OCR runtime into the renderer's public files.
// No network is used by this preparation step or by the resulting worker.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destination = join(desktop, 'src/ui/public/ocr');
const engine = dirname(require.resolve('tesseract.js/package.json'));
const core = dirname(require.resolve('tesseract.js-core/package.json'));
const english = dirname(require.resolve('@tesseract.js-data/eng/package.json'));
const enginePackage = JSON.parse(readFileSync(join(engine, 'package.json'), 'utf8'));
if (enginePackage.version !== '7.0.0') throw new Error('Review the pinned OCR worker bridge before changing Tesseract.js version.');
mkdirSync(destination, { recursive:true });

const files = [
  [join(engine, 'dist/worker.min.js'), 'tesseract-worker-7.0.0.min.js'],
  [join(engine, 'dist/worker.min.js.LICENSE.txt'), 'worker.min.js.LICENSE.txt'],
  // This upstream build embeds its WASM bytes, avoiding fetch(file://...) in packaged Electron.
  [join(core, 'tesseract-core-lstm.wasm.js'), 'tesseract-core-lstm.wasm.js'],
  [join(engine, 'LICENSE.md'), 'TESSERACT_LICENSE.txt'],
  [join(core, 'LICENSE'), 'TESSERACT_CORE_LICENSE.txt']
];
for (const [source, name] of files) copyFileSync(source, join(destination, name));
const trainedData = readFileSync(join(english, '4.0.0_best_int/eng.traineddata.gz'));
// Local script loading works for both HTTP previews and file:// packaged renderers.
// The small English LSTM model is decoded only after the user requests a worker.
const languageScript = `/* @tesseract.js-data/eng 1.0.0; package license MIT; upstream https://github.com/naptha/tessdata */\nself.__ppEnglishGzip = '${trainedData.toString('base64')}';\n`;
writeFileSync(join(destination, 'english-lstm.js'), languageScript);
const manifest = {
  engine:'tesseract.js', version:enginePackage.version, language:'eng', languagePackage:'@tesseract.js-data/eng@1.0.0',
  runtimeExternalNetwork:false, gpu:false, maxWorkers:1,
  files:[...files.map(([,name]) => name), 'english-lstm.js', 'pp-ocr-worker.js'].map(name => {
    const bytes = readFileSync(join(destination,name));
    return { name, bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex') };
  })
};
writeFileSync(join(destination, 'manifest.json'), JSON.stringify(manifest,null,2)+'\n');
console.log('Prepared offline English OCR assets (Tesseract.js 7.0.0, one CPU worker).');
