import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

function readRootPackageVersion(): string {
  try {
    const raw = readFileSync(resolve(repoRoot, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { readonly version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fall back to the release default if package.json cannot be read.
  }
  return '2.0.0-alpha.1';
}

const rootPackageVersion = readRootPackageVersion();

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  define: {
    __TYPETREE_VERSION__: JSON.stringify(rootPackageVersion),
  },
  plugins: [svelte()],
  worker: { format: 'es' },
  resolve: {
    alias: [
      {
        find: '@typetree/layout-renderer/tokens.css',
        replacement: resolve(repoRoot, 'packages/layout-renderer/src/theme/tokens.css'),
      },
      {
        find: '@typetree/ui-shell/tokens.css',
        replacement: resolve(repoRoot, 'packages/ui-shell/src/tokens/tokens.css'),
      },
      {
        find: '@typetree/ui-shell/controls',
        replacement: resolve(repoRoot, 'packages/ui-shell/src/controls.ts'),
      },
      {
        find: /^@typetree\/ui-shell$/,
        replacement: resolve(repoRoot, 'packages/ui-shell/src/index.ts'),
      },
      {
        find: /^@typetree\/layout-renderer$/,
        replacement: resolve(repoRoot, 'packages/layout-renderer/src/index.ts'),
      },
      {
        find: /^@typetree\/core$/,
        replacement: resolve(repoRoot, 'packages/core/src/index.ts'),
      },
      {
        find: /^@typetree\/kernel$/,
        replacement: resolve(repoRoot, 'packages/kernel/src/index.ts'),
      },
      {
        find: /^@typetree\/worker-engine\/worker$/,
        replacement: resolve(repoRoot, 'packages/worker-engine/src/worker-main.ts'),
      },
      {
        find: /^@typetree\/worker-engine$/,
        replacement: resolve(repoRoot, 'packages/worker-engine/src/index.ts'),
      },
      {
        find: '@typetree/node-host/ipc-protocol',
        replacement: resolve(repoRoot, 'packages/node-host/src/ipc-protocol.ts'),
      },
      {
        find: /^@typetree\/plugin-sdk$/,
        replacement: resolve(repoRoot, 'packages/plugin-sdk/src/index.ts'),
      },
      {
        find: /^@typetree\/structural-workbench$/,
        replacement: resolve(
          repoRoot,
          'packages/structural-workbench/src/index.ts',
        ),
      },
      {
        find: /^@typetree\/plugin-json$/,
        replacement: resolve(repoRoot, 'packages/plugin-json/src/index.ts'),
      },
      {
        find: /^@typetree\/plugin-manager$/,
        replacement: resolve(repoRoot, 'packages/plugin-manager/src/index.ts'),
      },
      {
        find: /^@typetree\/plugin-csv$/,
        replacement: resolve(repoRoot, 'packages/plugin-csv/src/index.ts'),
      },
      {
        find: /^@typetree\/plugin-inspector-extras$/,
        replacement: resolve(repoRoot, 'packages/plugin-inspector-extras/src/index.ts'),
      },
      {
        find: /^@typetree\/plugin-json-stats$/,
        replacement: resolve(repoRoot, 'packages/plugin-json-stats/src/index.ts'),
      },
      {
        find: /^@typetree\/plugin-dev-fixtures$/,
        replacement: resolve(repoRoot, 'packages/plugin-dev-fixtures/src/index.ts'),
      },
    ],
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
