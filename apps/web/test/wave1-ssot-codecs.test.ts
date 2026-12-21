import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_OFFICIAL_INDEX_URL,
} from '@typetree/plugin-manager';
import { createThemeService } from '@typetree/ui-shell';
import {
  createJsonWorkbenchState,
  type JsonWorkbenchState,
} from '../src/json-workbench-state.js';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  WORKBENCH_SETTINGS_STORAGE_KEY,
} from '../src/workspace/settings.js';

vi.mock('@typetree/ui-shell', async () => {
  const controls = await import('@typetree/ui-shell/controls');
  const service = await import('../../../packages/ui-shell/src/service.js');
  return { ...controls, ...service };
});

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length(): number {
      return data.size;
    },
    clear(): void {
      data.clear();
    },
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
  } as unknown as Storage;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let memoryStorage: Storage;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;
const liveWorkbenches: JsonWorkbenchState[] = [];

beforeEach(() => {
  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );
  memoryStorage = createMemoryStorage();
  memoryStorage.setItem(
    WORKBENCH_SETTINGS_STORAGE_KEY,
    JSON.stringify({ ...DEFAULT_WORKBENCH_SETTINGS, locale: 'en-US' }),
  );
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    configurable: true,
    writable: true,
    enumerable: true,
  });
});

afterEach(() => {
  for (const wb of liveWorkbenches.splice(0)) {
    try {
      wb.dispose();
    } catch {
      // Keep teardown moving so the next test always starts cleanly.
    }
  }
  vi.useRealTimers();
  if (originalLocalStorageDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'localStorage');
  } else {
    Object.defineProperty(
      globalThis,
      'localStorage',
      originalLocalStorageDescriptor,
    );
  }
});

async function createWorkbench(): Promise<JsonWorkbenchState> {
  const theme = createThemeService('dark');
  const wb = createJsonWorkbenchState(theme);
  liveWorkbenches.push(wb);
  await wb.pluginManager.boot();
  return wb;
}

const SAMPLE_CSV = 'city,pop\nTokyo,1400\nParis,2100\n';

function dropSalesCsv(wb: JsonWorkbenchState): void {
  wb.openDroppedFiles([
    {
      name: 'sales.csv',
      text: SAMPLE_CSV,
      bytes: encoder.encode(SAMPLE_CSV),
    },
  ]);
}

describe('Wave 1 SSOT codecs end-to-end behavior', () => {
  it('starts from a clean default state without CSV extension or exporters', async () => {
    const wb = await createWorkbench();

    const extensions = wb.supportedExtensions();
    expect(extensions).toContain('.json');
    expect(extensions).toContain('.jsonc');
    expect(extensions).not.toContain('.csv');
    expect(extensions).not.toContain('.tsv');

    const exporterIds = wb.tableExporters().map((exporter) => exporter.id);
    expect(exporterIds).toEqual(
      expect.arrayContaining([
        'typetree.tableExporter.json',
        'typetree.tableExporter.ndjson',
        'typetree.tableExporter.markdown',
      ]),
    );
    expect(exporterIds).not.toContain('typetree.tableExporter.csv');
    expect(exporterIds).not.toContain('typetree.tableExporter.tsv');

    const official = wb.pluginManager.indexes
      .peek()
      .find((index) => index.url === BUILTIN_OFFICIAL_INDEX_URL);
    expect(official).toBeDefined();
    expect(
      official!.plugins.some(
        (plugin) => plugin.id === '@typetree/plugin-dev-fixtures',
      ),
    ).toBe(false);
  });

  it('recommends and routes to the CSV plugin when dropping .csv before installation', async () => {
    const wb = await createWorkbench();
    const toastCountBefore = wb.ui.internal.toasts.peek().length;

    dropSalesCsv(wb);

    expect(wb.hasOpenDocument()).toBe(false);
    expect(wb.recommendedPlugin()).toMatchObject({
      fileName: 'sales.csv',
      extension: '.csv',
      pluginId: '@typetree/plugin-csv',
    });
    expect(wb.extensionsHighlightPluginId()).toBe('@typetree/plugin-csv');
    expect(wb.extensionsRequestedTab()).toBe('discover');
    expect(wb.ui.sidebarOpen()).toBe(true);
    expect(wb.ui.activeActivityId()).toBe('extensions');

    const toasts = wb.ui.internal.toasts.peek();
    expect(toasts.length).toBeGreaterThan(toastCountBefore);
    const toast = toasts[toasts.length - 1]!;
    expect(toast.message).toContain('.csv');
    expect(toast.actionLabel).toBeTruthy();
    expect(typeof toast.onAction).toBe('function');
    expect(wb.ui.internal.modal.peek()).toBeNull();
  });

  it('installs the recommended plugin in one click and opens the CSV as a table', async () => {
    const wb = await createWorkbench();
    dropSalesCsv(wb);

    const ok = await wb.installRecommendedPlugin();

    expect(ok).toBe(true);
    expect(wb.recommendedPlugin()).toBeNull();
    expect(wb.hasOpenDocument()).toBe(true);
    expect(wb.fileName()).toBe('sales.csv');
    expect(wb.formatLabel()).toBe('CSV');
    expect(wb.viewMode()).toBe('table');

    const extensions = wb.supportedExtensions();
    expect(extensions).toContain('.csv');
    expect(extensions).toContain('.tsv');
    const exporterIds = wb.tableExporters().map((exporter) => exporter.id);
    expect(exporterIds).toContain('typetree.tableExporter.csv');
    expect(exporterIds).toContain('typetree.tableExporter.tsv');

    const store = wb.store.peek();
    expect(decoder.decode(store.reader.sourceBytes)).toBe(SAMPLE_CSV);

    const exported = wb.exportPatchedText();
    expect(exported).not.toMatch(/^[\[{]/);
    expect(exported).toContain('city,pop');
    expect(exported).toContain('Tokyo,1400');
    expect(exported).toContain('Paris,2100');
    expect(exported).not.toContain('"city"');
  });

  it('removes CSV extensions and exporters on uninstall and guards export from JSON fallback', async () => {
    const wb = await createWorkbench();
    dropSalesCsv(wb);
    expect(await wb.installRecommendedPlugin()).toBe(true);

    await wb.pluginManager.uninstall('@typetree/plugin-csv');

    const extensions = wb.supportedExtensions();
    expect(extensions).not.toContain('.csv');
    expect(extensions).not.toContain('.tsv');
    const exporterIds = wb.tableExporters().map((exporter) => exporter.id);
    expect(exporterIds).not.toContain('typetree.tableExporter.csv');
    expect(exporterIds).not.toContain('typetree.tableExporter.tsv');

    expect(() => wb.exportPatchedText()).toThrow(
      /unavailable; cannot save "sales\.csv" safely/,
    );
  });

  it('rejects an unknown extension with an amber warning toast and no recommendation', async () => {
    const wb = await createWorkbench();
    const text = 'just plain notes';

    wb.openDroppedFiles([
      { name: 'notes.xyz', text, bytes: encoder.encode(text) },
    ]);

    expect(wb.hasOpenDocument()).toBe(false);
    expect(wb.recommendedPlugin()).toBeNull();
    const toast = wb.ui.internal.toasts.peek().at(-1);
    expect(toast).toBeDefined();
    expect(toast!.hue).toBe('amber');
    expect(toast!.message).toContain('.xyz');
    expect(toast!.onAction).toBeUndefined();
  });

  it('drives the Extensions sidebar via openExtensionsSidebar without any PluginManagerModal state', async () => {
    const wb = await createWorkbench();

    expect('pluginManagerModalOpen' in wb).toBe(false);
    expect(
      (wb as unknown as Record<string, unknown>)['pluginManagerModalOpen'],
    ).toBeUndefined();

    const nonceBefore = wb.extensionsRequestedTabNonce();
    wb.openExtensionsSidebar('sources');

    expect(wb.extensionsRequestedTab()).toBe('sources');
    expect(wb.extensionsRequestedTabNonce()).toBe(nonceBefore + 1);
    expect(wb.ui.sidebarOpen()).toBe(true);
    expect(wb.ui.activeActivityId()).toBe('extensions');
  });
});
