import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@typetree/kernel': resolve(import.meta.dirname, 'packages/kernel/src/index.ts'),
      '@typetree/core': resolve(import.meta.dirname, 'packages/core/src/index.ts'),
      '@typetree/worker-engine': resolve(import.meta.dirname, 'packages/worker-engine/src/index.ts'),
      '@typetree/plugin-sdk': resolve(import.meta.dirname, 'packages/plugin-sdk/src/index.ts'),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.ts',
    ],
    environment: 'node',
  },
});
