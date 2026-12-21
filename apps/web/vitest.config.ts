import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

export default defineConfig({
  root: repoRoot,
  resolve: {
    alias: {
      '@typetree/kernel': resolve(repoRoot, 'packages/kernel/src/index.ts'),
      '@typetree/core': resolve(repoRoot, 'packages/core/src/index.ts'),
      '@typetree/worker-engine/worker': resolve(
        repoRoot,
        'packages/worker-engine/src/worker-main.ts',
      ),
      '@typetree/worker-engine': resolve(
        repoRoot,
        'packages/worker-engine/src/index.ts',
      ),
      '@typetree/plugin-sdk': resolve(
        repoRoot,
        'packages/plugin-sdk/src/index.ts',
      ),
      '@typetree/layout-renderer': resolve(
        repoRoot,
        'packages/layout-renderer/src/index.ts',
      ),
      '@typetree/structural-workbench': resolve(
        repoRoot,
        'packages/structural-workbench/src/index.ts',
      ),
      '@typetree/ui-shell/controls': resolve(
        repoRoot,
        'packages/ui-shell/src/controls.ts',
      ),
      '@typetree/ui-shell': resolve(
        repoRoot,
        'packages/ui-shell/src/index.ts',
      ),
      '@typetree/node-host/ipc-protocol': resolve(
        repoRoot,
        'packages/node-host/src/ipc-protocol.ts',
      ),
      '@typetree/node-host': resolve(repoRoot, 'packages/node-host/src/index.ts'),
      '@typetree/plugin-json': resolve(
        repoRoot,
        'packages/plugin-json/src/index.ts',
      ),
      '@typetree/plugin-manager': resolve(
        repoRoot,
        'packages/plugin-manager/src/index.ts',
      ),
      '@typetree/plugin-csv': resolve(
        repoRoot,
        'packages/plugin-csv/src/index.ts',
      ),
      '@typetree/plugin-inspector-extras': resolve(
        repoRoot,
        'packages/plugin-inspector-extras/src/index.ts',
      ),
      '@typetree/plugin-json-stats': resolve(
        repoRoot,
        'packages/plugin-json-stats/src/index.ts',
      ),
      '@typetree/plugin-dev-fixtures': resolve(
        repoRoot,
        'packages/plugin-dev-fixtures/src/index.ts',
      ),
    },
  },
  test: {
    include: ['apps/web/test/**/*.test.ts'],
    environment: 'node',
  },
});
