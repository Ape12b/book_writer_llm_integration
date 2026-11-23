/**
 * Vitest global setup: bundles the real EPUB search worker and the real PDF worker once, so tests run exactly the code the app ships (the worker
 * imports workspace packages that plain Node cannot load from TypeScript sources).
 */
import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const TEST_WORKER_DIR = join(root, 'node_modules/.cache/nocturne-test');
export const TEST_WORKER_FILE = join(TEST_WORKER_DIR, 'epub-find-worker.cjs');
export const TEST_PDF_WORKER_FILE = join(TEST_WORKER_DIR, 'pdf-worker.cjs');

export default async function setup(): Promise<void> {
  const src = (p: string) => join(root, p);
  const worker = (entry: string, file: string, emptyOutDir: boolean) => build({
    configFile: false,
    logLevel: 'warn',
    root,
    resolve: {
      alias: {
        '@nocturne/domain': src('packages/domain/src/index.ts'),
        '@nocturne/storage': src('packages/storage/src/index.ts'),
        '@nocturne/documents': src('packages/documents/src/index.ts')
      }
    },
    build: {
      ssr: src(entry),
      outDir: TEST_WORKER_DIR,
      emptyOutDir,
      minify: false,
      target: 'node24',
      rollupOptions: { output: { format: 'cjs', entryFileNames: file } }
    }
  });
  await worker('packages/documents/src/epub/find-worker.ts', 'epub-find-worker.cjs', true);
  // pdfjs-dist stays external (loaded from node_modules at run time, as in the app).
  await worker('packages/documents/src/pdf/pdf-worker.ts', 'pdf-worker.cjs', false);
}