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
      '@typetree/structural-workbench': resolve(import.meta.dirname, 'packages/structural-workbench/src/index.ts'),
      '@typetree/ui-shell/controls': resolve(import.meta.dirname, 'packages/ui-shell/src/controls.ts'),
      '@typetree/ui-shell': resolve(import.meta.dirname, 'packages/ui-shell/src/index.ts'),
      '@typetree/node-host': resolve(import.meta.dirname, 'packages/node-host/src/index.ts'),
      '@typetree/plugin-json': resolve(import.meta.dirname, 'packages/plugin-json/src/index.ts'),
      '@typetree/plugin-manager': resolve(import.meta.dirname, 'packages/plugin-manager/src/index.ts'),
      '@typetree/plugin-csv': resolve(import.meta.dirname, 'packages/plugin-csv/src/index.ts'),
      '@typetree/plugin-inspector-extras': resolve(import.meta.dirname, 'packages/plugin-inspector-extras/src/index.ts'),
      '@typetree/plugin-json-stats': resolve(import.meta.dirname, 'packages/plugin-json-stats/src/index.ts'),
      '@typetree/plugin-dev-fixtures': resolve(import.meta.dirname, 'packages/plugin-dev-fixtures/src/index.ts'),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.ts',
      'apps/desktop-electron/test/**/*.test.ts',
    ],
    environment: 'node',
  },
});
