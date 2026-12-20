import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@typetree/kernel': resolve(import.meta.dirname, 'packages/kernel/src/index.ts'),
      '@typetree/core': resolve(import.meta.dirname, 'packages/core/src/index.ts'),
      '@typetree/worker-engine': resolve(import.meta.dirname, 'packages/worker-engine/src/index.ts'),
      '@typetree/plugin-sdk': resolve(import.meta.dirname, 'packages/plugin-sdk/src/index.ts'),
      '@typetree/layout-renderer': resolve(import.meta.dirname, 'packages/layout-renderer/src/index.ts'),
      '@typetree/ui-shell': resolve(import.meta.dirname, 'packages/ui-shell/src/index.ts'),
      '@typetree/node-host': resolve(import.meta.dirname, 'packages/node-host/src/index.ts'),
      '@typetree/plugin-json': resolve(import.meta.dirname, 'packages/plugin-json/src/index.ts'),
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
