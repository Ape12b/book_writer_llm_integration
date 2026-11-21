import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@nocturne/domain': src('./packages/domain/src/index.ts'),
      '@nocturne/storage': src('./packages/storage/src/index.ts')
    }
  },
  test: { include: ['packages/**/*.test.ts', 'tests/**/*.test.ts', 'apps/**/*.test.ts'] }
});