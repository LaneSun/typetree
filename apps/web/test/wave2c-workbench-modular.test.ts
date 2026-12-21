import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NONE_ID, type NodeId } from '@typetree/core';
import { mappingPairsOf, parseJsoncWithMeta } from '@typetree/plugin-json';
import {
  CodecFacet,
  type CodecPlugin,
} from '@typetree/plugin-sdk';
import {
  buildBreadcrumbSiblings,
  buildBreadcrumbTrail,
  buildDocumentOutline,
} from '@typetree/structural-workbench';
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

let memoryStorage: Storage;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;
const liveWorkbenches: JsonWorkbenchState[] = [];
const encoder = new TextEncoder();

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
      // Keep teardown moving.
    }
  }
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

function columnKeys(wb: JsonWorkbenchState): string[] {
  return (wb.activeTableInfo()?.columns ?? []).map((column) => column.key);
}

function findNodeByPath(wb: JsonWorkbenchState, path: string): NodeId {
  const reader = wb.store.peek().reader;
  if (path === '$') return reader.rootId;
  let current = reader.rootId;
  for (const token of path.replace(/^\$\.?/, '').split('.')) {
    const pair = mappingPairsOf(reader, current).find(
      (entry) => entry.key === token,
    );
    if (pair === undefined) throw new Error(`Missing key ${token}`);
    current = pair.valueId;
  }
  return current;
}

describe('Wave 2C: modular workbench projections and structure', () => {
  it('opens flat objects, 1D arrays, and 2D matrices in table view', async () => {
    const wb = await createWorkbench();

    wb.loadJsoncText('{"host":"localhost","port":5432}', 'flat.json');
    wb.setViewMode('table');
    expect(wb.viewMode()).toBe('table');
    expect(wb.activeTableId()).toBe(wb.store.peek().reader.rootId);
    expect(columnKeys(wb)).toEqual(['$key', '$type', '$value']);

    wb.loadJsoncText('[10,20,30]', 'array.json');
    wb.setViewMode('table');
    expect(wb.activeTableId()).toBe(wb.store.peek().reader.rootId);
    expect(columnKeys(wb)).toEqual(['$index', '$type', '$value']);

    wb.loadJsoncText('[[1,2],[3,4]]', 'matrix.json');
    wb.setViewMode('table');
    expect(wb.activeTableId()).toBe(wb.store.peek().reader.rootId);
    expect(columnKeys(wb)).toEqual(['$index', '0', '1']);
  });

  it('shows an amber notice and stays in tree view for empty or scalar roots', async () => {
    const wb = await createWorkbench();
    const beforeToasts = wb.ui.internal.toasts.peek().length;

    wb.loadJsoncText('{}', 'empty.json');
    wb.setViewMode('table');
    expect(wb.viewMode()).toBe('tree');
    expect(wb.activeTableId()).toBeNull();
    expect(wb.ui.internal.toasts.peek().length).toBeGreaterThan(beforeToasts);

    wb.loadJsoncText('42', 'scalar.json');
    wb.setViewMode('table');
    expect(wb.viewMode()).toBe('tree');
    expect(wb.activeTableId()).toBeNull();
  });

  it('toggles flattenNestedPaths and updates projected columns round-trip', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText(
      JSON.stringify([
        { user: { name: 'Ada', meta: { score: 10 } } },
        { user: { name: 'Linus', meta: { score: 20 } } },
      ]),
      'nested.json',
    );
    wb.setViewMode('table');
    const tableId = wb.store.peek().reader.rootId;

    expect(wb.activeTableInfo()?.supportsFlatten).toBe(true);
    expect(wb.activeTableInfo()?.flattenNestedPaths).toBe(false);
    expect(columnKeys(wb)).toEqual(['user']);

    wb.toggleTableFlattenNestedPaths(tableId);
    expect(wb.activeTableInfo()?.flattenNestedPaths).toBe(true);
    expect(wb.viewState.getTableConfig(tableId)?.flattenNestedPaths).toBe(true);
    expect(columnKeys(wb)).toEqual(['user.name', 'user.meta.score']);

    wb.toggleTableFlattenNestedPaths(tableId);
    expect(wb.activeTableInfo()?.flattenNestedPaths).toBe(false);
    expect(wb.viewState.getTableConfig(tableId)?.flattenNestedPaths).toBeUndefined();
    expect(columnKeys(wb)).toEqual(['user']);
  });

  it('delegates outline, breadcrumbs, and breadcrumb siblings to structural-workbench', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText('{"a":{"x":1,"y":2},"b":[10,20]}', 'crumb.json');
    const reader = wb.store.peek().reader;
    const rootId = reader.rootId;
    const aId = findNodeByPath(wb, '$.a');
    const xId = findNodeByPath(wb, '$.a.x');

    const outline = wb.documentOutline();
    expect(outline).toEqual(buildDocumentOutline(reader, 500));
    expect(outline.find((item) => item.label === 'x')?.path).toBe('$.a.x');
    expect(outline.find((item) => item.label === 'a')?.childCount).toBe(2);

    wb.selectNode(xId);
    const breadcrumbs = wb.breadcrumbs();
    const expectedTrail = buildBreadcrumbTrail(reader, xId);
    expect(breadcrumbs.map((segment) => segment.label)).toEqual(
      expectedTrail.map((segment) => segment.label),
    );
    expect(breadcrumbs.map((segment) => segment.label)).toEqual(['$', 'a', 'x']);
    expect(breadcrumbs[0]?.isDrillRoot).toBe(true);
    expect(breadcrumbs[0]?.childCount).toBe(2);
    expect(breadcrumbs[1]?.childCount).toBe(2);
    expect(breadcrumbs[2]?.childCount).toBeUndefined();

    const expectedSiblings = buildBreadcrumbSiblings(reader, aId);
    expect(wb.getBreadcrumbSiblings(String(aId))).toEqual(
      expectedSiblings.map((sibling) => ({
        id: sibling.id,
        label: sibling.label,
        active: sibling.active,
      })),
    );
    expect(wb.getBreadcrumbSiblings(String(aId)).map((entry) => entry.label)).toEqual([
      'a',
      'b',
    ]);
    expect(wb.getBreadcrumbSiblings(String(rootId))).toEqual([
      { id: String(rootId), label: '$', active: true },
    ]);
    expect(wb.getBreadcrumbSiblings(String(NONE_ID))).toEqual([]);

    wb.drillInto(aId, 'a');
    wb.selectNode(findNodeByPath(wb, '$.a.y'));
    const drilled = wb.breadcrumbs();
    expect(drilled.map((segment) => segment.label)).toEqual(['a', 'y']);
    expect(drilled[0]?.isDrillRoot).toBe(true);
  });

  it('keeps explorer.outline non-keepAlive so it unmounts when hidden', async () => {
    const wb = await createWorkbench();
    const outlineView = wb.ui.views().find((view) => view.id === 'explorer.outline');
    expect(outlineView).toBeDefined();
    expect(outlineView?.keepAlive).toBe(false);
    const editorsView = wb.ui.views().find((view) => view.id === 'explorer.editors');
    expect(editorsView?.keepAlive).toBe(true);
  });

  it('uses strict codec badges without hardcoded csv/tsv fallbacks', async () => {
    const wb = await createWorkbench();

    wb.loadJsoncText('{"a":1}', 'object.json');
    expect(wb.tabs()[0]?.formatBadge).toBe('{}');

    wb.loadJsoncText('[1,2,3]', 'array.json');
    expect(wb.tabs()[0]?.formatBadge).toBe('[]');

    wb.loadJsoncText('{"a":1}', 'report.csv');
    expect(wb.tabs()[0]?.formatBadge).toBe('{}');
    expect(wb.tabs()[0]?.formatBadge).not.toBe('CSV');

    wb.loadJsoncText('[1,2]', 'report.tsv');
    expect(wb.tabs()[0]?.formatBadge).toBe('[]');
    expect(wb.tabs()[0]?.formatBadge).not.toBe('TSV');

    // Register a custom codec and ensure its badgeLabel is used verbatim.
    const customCodec: CodecPlugin = {
      id: 'typetree.codec.custom-badge',
      name: 'Custom Badge',
      extensions: ['.custombadge'],
      mimeTypes: ['text/x-custom-badge'],
      badgeLabel: 'CB',
      resolveFileInfo: () => ({
        formatLabel: 'Custom',
        mimeType: 'text/x-custom-badge',
      }),
      detect: (_bytes, fileName) =>
        fileName?.toLowerCase().endsWith('.custombadge') ? 1 : 0,
      parse: (bytes) => parseJsoncWithMeta(bytes),
      printSubtree: () => new Uint8Array(),
    };
    const releaseCodec = wb.facets.register(CodecFacet, customCodec);
    try {
      wb.openDroppedFiles([
        {
          name: 'sample.custombadge',
          text: '{"a":1}',
          bytes: encoder.encode('{"a":1}'),
        },
      ]);
      expect(
        wb.tabs().find((tab) => tab.title === 'sample.custombadge')?.formatBadge,
      ).toBe('CB');
    } finally {
      releaseCodec();
    }
  });
});
