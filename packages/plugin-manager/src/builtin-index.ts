import { TYPETREE_BRIDGE_VERSION } from './bridge.js';
import type { PluginIndexDocument } from './schema.js';

export const BUILTIN_OFFICIAL_INDEX_URL = 'builtin://official' as const;
export const BUILTIN_DEV_INDEX_URL = 'builtin://dev' as const;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

export const OFFICIAL_BUILTIN_INDEX: PluginIndexDocument = deepFreeze<PluginIndexDocument>({
  schemaVersion: 1,
  name: 'TypeTree Official Plugin Registry',
  url: BUILTIN_OFFICIAL_INDEX_URL,
  updatedAt: '2026-01-01T00:00:00.000Z',
  plugins: [
    {
      id: '@typetree/plugin-csv',
      name: 'CSV / TSV DataTable Codec',
      version: TYPETREE_BRIDGE_VERSION,
      description:
        'Import, inspect, and export CSV / TSV tabular data in TypeTree.',
      entry: 'builtin://@typetree/plugin-csv',
      tags: ['codec', 'csv', 'tsv', 'table'],
      contributes: {
        codecs: ['csv', 'tsv'],
        commands: ['csv.importCsv', 'csv.exportCsv', 'csv.exportTsv'],
        statusItems: ['csv.delimiter'],
        fileExtensions: ['.csv', '.tsv'],
      },
      builtin: true,
      featured: true,
      source: {
        kind: 'index',
        indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
        pluginId: '@typetree/plugin-csv',
        version: TYPETREE_BRIDGE_VERSION,
      },
    },
    {
      id: '@typetree/plugin-inspector-extras',
      name: 'Smart Value Inspector & Decoders',
      version: TYPETREE_BRIDGE_VERSION,
      description:
        'Additional smart value inspection panels and decoding transforms for JWT, Base64, Unix timestamps, and colors.',
      entry: 'builtin://@typetree/plugin-inspector-extras',
      tags: ['inspector', 'jwt', 'base64', 'timestamp', 'color'],
      contributes: {
        panels: ['inspector-extras'],
        transforms: ['base64-decode', 'base64-encode', 'unix-to-iso'],
      },
      builtin: true,
      featured: true,
      source: {
        kind: 'index',
        indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
        pluginId: '@typetree/plugin-inspector-extras',
        version: TYPETREE_BRIDGE_VERSION,
      },
    },
    {
      id: '@typetree/plugin-json-stats',
      name: 'Document Topology & Stats Analyzer',
      version: TYPETREE_BRIDGE_VERSION,
      description:
        'Analyze document topology with summary statistics and audit panels.',
      entry: 'builtin://@typetree/plugin-json-stats',
      tags: ['analytics', 'stats', 'audit'],
      contributes: {
        panels: ['json-stats'],
        statusItems: ['json-stats.summary'],
      },
      builtin: true,
      featured: true,
      source: {
        kind: 'index',
        indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
        pluginId: '@typetree/plugin-json-stats',
        version: TYPETREE_BRIDGE_VERSION,
      },
    },
  ],
});

export const DEV_BUILTIN_INDEX: PluginIndexDocument = deepFreeze<PluginIndexDocument>({
  schemaVersion: 1,
  name: 'TypeTree Development Plugin Index',
  url: BUILTIN_DEV_INDEX_URL,
  updatedAt: '2026-01-01T00:00:00.000Z',
  plugins: [
    {
      id: '@typetree/plugin-dev-fixtures',
      name: 'Dev Fixtures & Stress Benchmarks',
      version: TYPETREE_BRIDGE_VERSION,
      description:
        'Optional sample datasets, 5k/20k stress benchmarks, and frame-timing HUD for development and QA',
      entry: 'builtin://@typetree/plugin-dev-fixtures',
      tags: ['developer', 'samples', 'benchmark', 'qa'],
      contributes: {
        commands: [
          'dev.openSample.services',
          'dev.openSample.packageJson',
          'dev.openSample.tsconfig',
          'dev.openSample.csv',
          'dev.benchmark.stress5k',
          'dev.toggleFrameHud',
        ],
        panels: ['dev-fixtures.panel'],
        statusItems: ['dev-fixtures.frameHud'],
        schemas: ['typetree://schemas/services-workbench.schema.json'],
      },
      builtin: true,
      featured: false,
      source: {
        kind: 'index',
        indexUrl: BUILTIN_DEV_INDEX_URL,
        pluginId: '@typetree/plugin-dev-fixtures',
        version: TYPETREE_BRIDGE_VERSION,
      },
    },
  ],
});
