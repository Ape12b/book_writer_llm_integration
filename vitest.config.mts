import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@nocturne/ai/providers': src('./packages/ai/src/providers/registry.ts'),
      '@nocturne/domain': src('./packages/domain/src/index.ts'),
      '@nocturne/storage': src('./packages/storage/src/index.ts'),
      '@nocturne/documents': src('./packages/documents/src/index.ts'),
      '@nocturne/ai': src('./packages/ai/src/index.ts')
    }
  },
  test: { globalSetup: ['./tests/support/build-find-worker.ts'], include: ['packages/**/*.test.ts', 'tests/**/*.test.ts', 'apps/**/*.test.ts'] }
});