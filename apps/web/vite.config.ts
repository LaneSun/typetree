import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [svelte(), tailwindcss()],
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
        find: /^@typetree\/worker-engine$/,
        replacement: resolve(repoRoot, 'packages/worker-engine/src/index.ts'),
      },
      {
        find: /^@typetree\/plugin-sdk$/,
        replacement: resolve(repoRoot, 'packages/plugin-sdk/src/index.ts'),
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
