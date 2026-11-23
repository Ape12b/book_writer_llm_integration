import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Workspace packages are bundled via aliases (they are not listed as npm dependencies,
// so electron-vite does not externalize them).
const alias = {
  '@nocturne/domain': resolve(__dirname, '../../packages/domain/src/index.ts'),
  '@nocturne/storage': resolve(__dirname, '../../packages/storage/src/index.ts'),
  '@nocturne/documents': resolve(__dirname, '../../packages/documents/src/index.ts')
};

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      // Three entries: the app, the EPUB search worker thread and the PDF worker thread (each loaded by file name from its runner).
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts'), 'epub-find-worker': resolve(__dirname, '../../packages/documents/src/epub/find-worker.ts'), 'pdf-worker': resolve(__dirname, '../../packages/documents/src/pdf/pdf-worker.ts') },
        output: { entryFileNames: '[name].js' }
      }
    }
  },
  preload: { resolve: { alias } },
  renderer: {
    root: resolve(__dirname, 'src/ui'),
    resolve: { alias },
    plugins: [react()],
    server: { fs: { allow: [resolve(__dirname, '../..')] } },
    build: { rollupOptions: { input: resolve(__dirname, 'src/ui/index.html') } }
  }
});