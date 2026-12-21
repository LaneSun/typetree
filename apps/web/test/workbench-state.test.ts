import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import { readJsonKey } from '@typetree/plugin-json';
import {
  BUILTIN_DEV_INDEX_URL,
  BUILTIN_OFFICIAL_INDEX_URL,
} from '@typetree/plugin-manager';
import { CommandFacet, ensureWorkbenchExtensionHost } from '@typetree/plugin-sdk';
import {
  createThemeService,
  isIconName,
  type ResolvedMenuEntry,
  type ResolvedMenuItem,
} from '@typetree/ui-shell';
import {
  computeLineColForOffset,
  createJsonWorkbenchState,
  type JsonWorkbenchState,
} from '../src/json-workbench-state.js';
import {
  getDefaultWorkbenchLayout,
  loadWorkbenchLayout,
  saveWorkbenchLayout,
  WORKBENCH_LAYOUT_STORAGE_KEY,
  type PersistedWorkbenchLayout,
} from '../src/workspace/layout-store.js';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  WORKBENCH_SETTINGS_STORAGE_KEY,
} from '../src/workspace/settings.js';

vi.mock('@typetree/ui-shell', async () => {
  const controls = await import('@typetree/ui-shell/controls');
  const service = await import('../../../packages/ui-shell/src/service.js');
  return { ...controls, ...service };
});

// ---------------------------------------------------------------------------
// Test environment helpers (Node environment, deterministic localStorage)
// ---------------------------------------------------------------------------

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  const storage = {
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
  };
  return storage as unknown as Storage;
}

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

async function createWorkbench(
  locale: 'en-US' | 'zh-CN' = 'en-US',
): Promise<JsonWorkbenchState> {
  memoryStorage.setItem(
    WORKBENCH_SETTINGS_STORAGE_KEY,
    JSON.stringify({ ...DEFAULT_WORKBENCH_SETTINGS, locale }),
  );
  const theme = createThemeService('dark');
  const wb = createJsonWorkbenchState(theme);
  liveWorkbenches.push(wb);
  // The workbench kicks off boot() in its constructor. Awaiting a boot here
  // keeps plugin installs deterministic (no racing persisted-state reloads).
  await wb.pluginManager.boot();
  return wb;
}

async function installBuiltinPlugin(
  wb: JsonWorkbenchState,
  pluginId: string,
): Promise<void> {
  const indexUrl =
    pluginId === '@typetree/plugin-dev-fixtures'
      ? BUILTIN_DEV_INDEX_URL
      : BUILTIN_OFFICIAL_INDEX_URL;
  const record = await wb.pluginManager.install({
    kind: 'index',
    indexUrl,
    pluginId,
  });
  expect(record.status).toBe('active');
}

/**
 * Mirrors the plugin SDK reveal path (host.revealView -> workbench + ui shell)
 * using the real WorkbenchExtensionHost installed on the kernel context.
 */
function revealView(wb: JsonWorkbenchState, viewId: string): void {
  ensureWorkbenchExtensionHost(wb.kernelCtx).revealView(viewId);
}

function resolvedItems(
  entries: readonly ResolvedMenuEntry[],
): readonly ResolvedMenuItem[] {
  return entries.filter(
    (entry): entry is ResolvedMenuItem => entry.kind === 'item',
  );
}

function flattenResolvedItems(
  entries: readonly ResolvedMenuEntry[],
): readonly ResolvedMenuItem[] {
  const result: ResolvedMenuItem[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'item') continue;
    result.push(entry);
    if (entry.submenu !== undefined) {
      result.push(...flattenResolvedItems(entry.submenu));
    }
  }
  return result;
}

function findResolvedItem(
  entries: readonly ResolvedMenuEntry[],
  id: string,
): ResolvedMenuItem | undefined {
  return flattenResolvedItems(entries).find((entry) => entry.id === id);
}

interface IndexedNode {
  readonly path: string;
  readonly valueId: NodeId;
  readonly keyId?: NodeId;
  readonly parentPath: string | null;
}

function indexJsonDocument(reader: DocReader): Map<string, IndexedNode> {
  const nodes = new Map<string, IndexedNode>();

  const visit = (
    valueId: NodeId,
    path: string,
    keyId: NodeId | undefined,
    parentPath: string | null,
  ): void => {
    nodes.set(path, {
      path,
      valueId,
      ...(keyId !== undefined ? { keyId } : {}),
      parentPath,
    });
    const kind = reader.kind(valueId);
    if (kind === NodeKind.Mapping) {
      let keyNode = reader.firstChild(valueId);
      while (keyNode !== NONE_ID) {
        if ((reader.flags(keyNode) & FLAG_IS_KEY) === 0) {
          keyNode = reader.nextSibling(keyNode);
          continue;
        }
        const valueNode = reader.nextSibling(keyNode);
        if (valueNode === NONE_ID) break;
        const keyName = readJsonKey(reader, keyNode);
        const childPath = path.length === 0 ? keyName : `${path}.${keyName}`;
        visit(valueNode, childPath, keyNode, path);
        keyNode = reader.nextSibling(valueNode);
      }
    } else if (kind === NodeKind.Sequence) {
      let childId = reader.firstChild(valueId);
      let index = 0;
      while (childId !== NONE_ID) {
        visit(childId, `${path}[${index}]`, undefined, path);
        childId = reader.nextSibling(childId);
        index += 1;
      }
    }
  };

  visit(reader.rootId, '', undefined, null);
  return nodes;
}

const CONTEXT_JSON = {
  services: [
    { id: 1, name: 'api', active: true, extraNote: 'debug' },
    { id: 2, name: 'db', active: false },
  ],
  scores: [1, 2, 3, 4, 5, 6],
  title: 'hello',
  enabled: true,
  count: 42,
};
const CONTEXT_JSON_TEXT = JSON.stringify(CONTEXT_JSON, null, 2);

// ---------------------------------------------------------------------------
// 1. ExtensionHost bridge & showcase plugin lifecycle
// ---------------------------------------------------------------------------

describe('ExtensionHost bridge and showcase plugin lifecycle', () => {
  it('registers all built-in view containers and views immediately on wb.ui', async () => {
    const wb = await createWorkbench();
    const containerIds = wb.ui.viewContainers().map((entry) => entry.id);
    expect(containerIds).toEqual(
      expect.arrayContaining(['explorer', 'extensions', 'inspector', 'bottom']),
    );
    expect(containerIds).toHaveLength(4);
    expect(containerIds).not.toContain('history');

    const viewIds = wb.ui.views().map((entry) => entry.id);
    expect(viewIds).toEqual(
      expect.arrayContaining([
        'explorer.editors',
        'explorer.outline',
        'explorer.recent',
        'explorer.history',
        'extensions.list',
        'inspector.node',
        'bottom.problems',
        'bottom.output',
      ]),
    );
    expect(viewIds).toHaveLength(8);
    expect(viewIds).not.toContain('explorer.samples');
  });

  it('keeps @typetree/plugin-dev-fixtures out of the official builtin index', async () => {
    const wb = await createWorkbench();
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

  it('installs, reveals, updates, disables and uninstalls @typetree/plugin-json-stats', async () => {
    const wb = await createWorkbench();
    await installBuiltinPlugin(wb, '@typetree/plugin-json-stats');

    const analytics = wb.ui
      .viewContainers()
      .find((entry) => entry.id === 'analytics');
    expect(analytics).toBeDefined();
    expect(analytics?.order).toBe(30);
    expect(analytics?.location).toBe('sidebar');

    const overview = wb.ui
      .views()
      .find((entry) => entry.id === 'json-stats.overview');
    expect(overview).toBeDefined();
    expect(overview?.containerId).toBe('analytics');

    const viewMenuBefore = wb.ui.menuRegistry.resolve('menubar/view');
    const pluginMenuItem = findResolvedItem(
      viewMenuBefore,
      'json-stats.view.analytics',
    );
    expect(pluginMenuItem).toBeDefined();
    expect(pluginMenuItem?.label).toBe('JSON Analytics');

    // Hidden cleanly on zero-tab StartSurface so stale 1n · d0 does not leak.
    expect(
      wb.ui.internal
        .statusItems()
        .find((item) => item.id === 'json-stats.summary'),
    ).toBeUndefined();

    // Opening a document registers the status item; editing updates it dynamically.
    wb.loadJsoncText('{"a": 1}', 'initial.json');
    const statusBefore = wb.ui.internal
      .statusItems()
      .find((item) => item.id === 'json-stats.summary');
    expect(statusBefore).toBeDefined();
    expect(statusBefore?.text).toMatch(/^\d+n · d\d+$/);
    const summaryBefore = statusBefore?.text;

    wb.loadJsoncText('{"x": 1, "nested": {"deep": [1, 2, 3]}}', 'stats.json');
    const statusAfter = wb.ui.internal
      .statusItems()
      .find((item) => item.id === 'json-stats.summary');
    expect(statusAfter).toBeDefined();
    expect(statusAfter?.text).toMatch(/^\d+n · d\d+$/);
    expect(statusAfter?.text).not.toBe(summaryBefore);

    // Reveal path activates the sidebar container, opens the sidebar, and
    // clears any collapsed pane state for the view.
    wb.ui.setSidebarOpen(false);
    wb.ui.setActiveActivityId('explorer');
    wb.setPaneCollapsed('json-stats.overview', true);
    expect(wb.collapsedPanes()['json-stats.overview']).toBe(true);
    revealView(wb, 'json-stats.overview');
    expect(wb.ui.activeActivityId()).toBe('analytics');
    expect(wb.ui.sidebarOpen()).toBe(true);
    expect(wb.collapsedPanes()['json-stats.overview']).toBe(false);

    await wb.pluginManager.disable('@typetree/plugin-json-stats');
    expect(
      wb.ui.viewContainers().some((entry) => entry.id === 'analytics'),
    ).toBe(false);
    expect(
      wb.ui.views().some((entry) => entry.id === 'json-stats.overview'),
    ).toBe(false);
    expect(
      findResolvedItem(
        wb.ui.menuRegistry.resolve('menubar/view'),
        'json-stats.view.analytics',
      ),
    ).toBeUndefined();
    expect(
      wb.ui.internal
        .statusItems()
        .some((item) => item.id === 'json-stats.summary'),
    ).toBe(false);

    await wb.pluginManager.uninstall('@typetree/plugin-json-stats');
    expect(
      wb.pluginManager
        .plugins()
        .some((entry) => entry.id === '@typetree/plugin-json-stats'),
    ).toBe(false);
    expect(
      wb.ui.viewContainers().some((entry) => entry.id === 'analytics'),
    ).toBe(false);
    expect(
      wb.ui.views().some((entry) => entry.id === 'json-stats.overview'),
    ).toBe(false);
    expect(
      wb.ui.internal
        .statusItems()
        .some((item) => item.id === 'json-stats.summary'),
    ).toBe(false);
  });

  it('installs, contributes and removes @typetree/plugin-inspector-extras', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText(CONTEXT_JSON_TEXT);
    const index = indexJsonDocument(wb.store.peek().reader);
    const titleNode = index.get('title');
    expect(titleNode).toBeDefined();

    await installBuiltinPlugin(wb, '@typetree/plugin-inspector-extras');

    const toolsView = wb.ui
      .views()
      .find((entry) => entry.id === 'inspector-extras.tools');
    expect(toolsView).toBeDefined();
    expect(toolsView?.containerId).toBe('inspector');
    expect(toolsView?.keepAlive).toBe(true);
    const inspectorViewIds = wb.ui
      .views()
      .filter((entry) => entry.containerId === 'inspector')
      .map((entry) => entry.id);
    expect(inspectorViewIds).toEqual(
      expect.arrayContaining(['inspector.node', 'inspector-extras.tools']),
    );

    const withPlugin = wb.resolveEditorContextMenu(titleNode!.valueId);
    const transformEntries = flattenResolvedItems(withPlugin.entries).filter(
      (entry) => entry.group === '5_plugin_transform',
    );
    expect(transformEntries.length).toBeGreaterThan(0);
    expect(transformEntries.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        'inspector-extras.transform.uppercase',
        'inspector-extras.transform.lowercase',
        'inspector-extras.transform.trim',
        'inspector-extras.copyNodeJson',
      ]),
    );

    await wb.pluginManager.disable('@typetree/plugin-inspector-extras');
    expect(
      wb.ui.views().some((entry) => entry.id === 'inspector-extras.tools'),
    ).toBe(false);
    const afterDisable = wb.resolveEditorContextMenu(titleNode!.valueId);
    expect(
      flattenResolvedItems(afterDisable.entries).some(
        (entry) => entry.group === '5_plugin_transform',
      ),
    ).toBe(false);

    await wb.pluginManager.uninstall('@typetree/plugin-inspector-extras');
    expect(
      wb.ui.views().some((entry) => entry.id === 'inspector-extras.tools'),
    ).toBe(false);
    const afterUninstall = wb.resolveEditorContextMenu(titleNode!.valueId);
    expect(
      flattenResolvedItems(afterUninstall.entries).some((entry) =>
        entry.id.startsWith('inspector-extras.'),
      ),
    ).toBe(false);
    expect(
      wb.pluginManager
        .plugins()
        .some((entry) => entry.id === '@typetree/plugin-inspector-extras'),
    ).toBe(false);
  });

  it('installs, contributes and removes @typetree/plugin-csv menus', async () => {
    const wb = await createWorkbench();
    await installBuiltinPlugin(wb, '@typetree/plugin-csv');

    const fileMenu = wb.ui.menuRegistry.resolve('menubar/file');
    const fileIds = flattenResolvedItems(fileMenu).map((entry) => entry.id);
    expect(fileIds).toEqual(
      expect.arrayContaining(['csv.menu.file.import', 'csv.menu.file.export']),
    );

    // CSV/TSV table export lives in TableToolbar, not in the table toolbar menu.
    const tableMenu = wb.ui.menuRegistry.resolve('table/toolbar');
    const tableIds = flattenResolvedItems(tableMenu).map((entry) => entry.id);
    expect(tableIds).not.toContain('csv.menu.table.exportCsv');

    await wb.pluginManager.uninstall('@typetree/plugin-csv');
    const afterUninstallFileIds = flattenResolvedItems(
      wb.ui.menuRegistry.resolve('menubar/file'),
    ).map((entry) => entry.id);
    expect(afterUninstallFileIds).not.toContain('csv.menu.file.import');
    expect(afterUninstallFileIds).not.toContain('csv.menu.file.export');
    expect(
      afterUninstallFileIds.some((id) => id.startsWith('csv.menu.')),
    ).toBe(false);
    expect(
      flattenResolvedItems(wb.ui.menuRegistry.resolve('table/toolbar')).some(
        (entry) => entry.id.startsWith('csv.menu.'),
      ),
    ).toBe(false);
    expect(
      wb.pluginManager
        .plugins()
        .some((entry) => entry.id === '@typetree/plugin-csv'),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. Context-aware canvas context menu filtering
// ---------------------------------------------------------------------------

describe('Context-aware canvas context menu filtering', () => {
  async function setupContextWorkbench() {
    const wb = await createWorkbench();
    // Omit the explicit filename so the default services-workbench schema stays
    // bound; its explicit `services` columns make `extraNote` an `_extra` prop.
    wb.loadJsoncText(CONTEXT_JSON_TEXT);
    const reader = wb.store.peek().reader;
    const nodes = indexJsonDocument(reader);
    const services = nodes.get('services');
    const scores = nodes.get('scores');
    const title = nodes.get('title');
    const enabled = nodes.get('enabled');
    const firstRow = nodes.get('services[0]');
    expect(services).toBeDefined();
    expect(scores).toBeDefined();
    expect(title).toBeDefined();
    expect(enabled).toBeDefined();
    expect(firstRow).toBeDefined();
    return {
      wb,
      nodes,
      services: services!,
      scores: scores!,
      title: title!,
      enabled: enabled!,
      firstRow: firstRow!,
    };
  }

  it('filters string scalar context menu items and validates all icons', async () => {
    const { wb, title } = await setupContextWorkbench();
    const { entries, context } = wb.resolveEditorContextMenu(title.valueId);
    expect(context.isString).toBe(true);
    expect(context.isKey).toBe(false);
    const items = flattenResolvedItems(entries);
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const requiredId of [
      'editor.ctx.editValue',
      'editor.ctx.editMultiline',
      'editor.ctx.convertType',
      'editor.ctx.copyValue',
      'editor.ctx.copyPath',
      'editor.ctx.copyJsonPath',
      'editor.ctx.copyJsonPointer',
      'editor.ctx.deleteNode',
    ]) {
      expect(byId.has(requiredId)).toBe(true);
    }
    expect(byId.get('editor.ctx.deleteNode')?.danger).toBe(true);

    const convertType = byId.get('editor.ctx.convertType');
    expect(convertType).toBeDefined();
    expect(convertType?.submenu).toBeDefined();
    const stringOption = convertType?.submenu
      ? findResolvedItem(convertType.submenu, 'editor.ctx.convertType.string')
      : undefined;
    expect(stringOption?.label).toBe('String');
    expect(stringOption?.checked).toBe(true);

    for (const forbiddenId of [
      'editor.ctx.toggleBoolean',
      'editor.ctx.renameKey',
      'editor.ctx.restructureMatrixRows',
      'editor.ctx.matrixIncCols',
      'editor.ctx.matrixDecCols',
      'editor.ctx.tableSortAsc',
      'editor.ctx.tableHideCol',
      'editor.ctx.tableDeleteRow',
    ]) {
      expect(byId.has(forbiddenId)).toBe(false);
    }
    expect(items.some((item) => item.group === '3_table')).toBe(false);

    for (const item of items) {
      expect(typeof item.icon).toBe('string');
      expect(isIconName(item.icon ?? '')).toBe(true);
    }
  });

  it('filters boolean scalar items and toggles the value through the menu run handler', async () => {
    const { wb, enabled } = await setupContextWorkbench();
    const { entries, context } = wb.resolveEditorContextMenu(enabled.valueId);
    expect(context.isBoolean).toBe(true);
    const items = flattenResolvedItems(entries);
    const toggle = items.find(
      (item) => item.id === 'editor.ctx.toggleBoolean',
    );
    expect(toggle).toBeDefined();
    expect(items.some((item) => item.id === 'editor.ctx.editMultiline')).toBe(
      false,
    );

    const before = wb.store.peek().reader.rawText(enabled.valueId);
    expect(before).toBe('true');
    toggle!.run?.(context);
    const after = wb.store.peek().reader.rawText(enabled.valueId);
    expect(after).toBe('false');
  });

  it('filters object key (FLAG_IS_KEY) context menu items', async () => {
    const { wb, title } = await setupContextWorkbench();
    expect(title.keyId).toBeDefined();
    const { entries, context } = wb.resolveEditorContextMenu(title.keyId!);
    expect(context.isKey).toBe(true);
    const items = flattenResolvedItems(entries);
    const ids = new Set(items.map((item) => item.id));
    expect(ids.has('editor.ctx.renameKey')).toBe(true);
    expect(ids.has('editor.ctx.editValue')).toBe(false);
    expect(ids.has('editor.ctx.toggleBoolean')).toBe(false);
    expect(ids.has('editor.ctx.convertType')).toBe(false);
  });

  it('never offers matrix restructure items on DataTables, headers or cells; sorts table cells correctly', async () => {
    const { wb, services, firstRow, nodes } = await setupContextWorkbench();
    expect(wb.store.peek().reader.exists(services.valueId)).toBe(true);

    const forbiddenMatrixIds = [
      'editor.ctx.restructureMatrixRows',
      'editor.ctx.matrixIncCols',
      'editor.ctx.matrixDecCols',
    ];

    const dataTable = wb.resolveEditorContextMenu(services.valueId);
    expect(dataTable.context.isDataTable).toBe(true);
    const dataTableIds = new Set(
      flattenResolvedItems(dataTable.entries).map((item) => item.id),
    );
    for (const id of forbiddenMatrixIds) {
      expect(dataTableIds.has(id)).toBe(false);
    }

    const header = wb.resolveEditorContextMenu(services.valueId, {
      tableId: services.valueId,
      colKey: 'name',
      isTableHeader: true,
    });
    expect(header.context.isTableHeader).toBe(true);
    const headerItems = flattenResolvedItems(header.entries);
    const headerIds = new Set(headerItems.map((item) => item.id));
    for (const id of forbiddenMatrixIds) {
      expect(headerIds.has(id)).toBe(false);
    }
    for (const id of [
      'editor.ctx.tableSortAsc',
      'editor.ctx.tableSortDesc',
      'editor.ctx.tableHideCol',
      'editor.ctx.tableAddRow',
    ]) {
      expect(headerIds.has(id)).toBe(true);
    }
    expect(headerIds.has('editor.ctx.tableDeleteRow')).toBe(false);
    expect(headerIds.has('editor.ctx.deleteNode')).toBe(false);

    const cellNode = nodes.get('services[0].name');
    expect(cellNode).toBeDefined();
    const cellContext = {
      tableId: services.valueId,
      rowId: firstRow.valueId,
      colKey: 'name',
      isTableCell: true,
    };
    const cell = wb.resolveEditorContextMenu(cellNode!.valueId, cellContext);
    expect(cell.context.isTableCell).toBe(true);
    const cellItems = flattenResolvedItems(cell.entries);
    const cellIds = new Set(cellItems.map((item) => item.id));
    for (const id of forbiddenMatrixIds) {
      expect(cellIds.has(id)).toBe(false);
    }
    const deleteRow = cellItems.find(
      (item) => item.id === 'editor.ctx.tableDeleteRow',
    );
    expect(deleteRow).toBeDefined();
    expect(deleteRow?.danger).toBe(true);
    expect(cellIds.has('editor.ctx.tableClearSort')).toBe(false);
    expect(cellIds.has('editor.ctx.tableCommitSort')).toBe(false);

    const sortAsc = cellItems.find(
      (item) => item.id === 'editor.ctx.tableSortAsc',
    );
    expect(sortAsc).toBeDefined();
    sortAsc!.run?.(cell.context);

    const sorted = wb.resolveEditorContextMenu(cellNode!.valueId, cellContext);
    const sortedIds = new Set(
      flattenResolvedItems(sorted.entries).map((item) => item.id),
    );
    expect(sortedIds.has('editor.ctx.tableClearSort')).toBe(true);
    expect(sortedIds.has('editor.ctx.tableCommitSort')).toBe(true);
  });

  it('offers matrix restructure with exact label and Alt shortcuts on plain arrays', async () => {
    const { wb, scores } = await setupContextWorkbench();
    const { entries, context } = wb.resolveEditorContextMenu(scores.valueId);
    expect(context.isArray).toBe(true);
    expect(context.isDataTable).toBe(false);
    expect(context.canRestructureMatrix).toBe(true);
    const items = flattenResolvedItems(entries);
    const restructure = items.find(
      (item) => item.id === 'editor.ctx.restructureMatrixRows',
    );
    expect(restructure).toBeDefined();
    expect(restructure?.label).toBe('Restructure Matrix Rows (×3)');
    expect(restructure?.label).not.toBe('Restruct');
    const inc = items.find((item) => item.id === 'editor.ctx.matrixIncCols');
    const dec = items.find((item) => item.id === 'editor.ctx.matrixDecCols');
    expect(inc?.shortcut).toBe('Alt+Right');
    expect(dec?.shortcut).toBe('Alt+Left');
  });

  it('exposes _extra properties and removes them after promotion', async () => {
    const wb = await createWorkbench();
    await installBuiltinPlugin(wb, '@typetree/plugin-dev-fixtures');
    wb.loadJsoncText(CONTEXT_JSON_TEXT, 'services-workbench.jsonc');
    const nodes = indexJsonDocument(wb.store.peek().reader);
    const services = nodes.get('services');
    const firstRow = nodes.get('services[0]');
    expect(services).toBeDefined();
    expect(firstRow).toBeDefined();

    const extrasBefore = wb.getExtraRowProperties(
      services!.valueId,
      firstRow!.valueId,
    );
    const extraNote = extrasBefore.find((entry) => entry.key === 'extraNote');
    expect(extraNote).toBeDefined();
    expect(extraNote?.rawValue).toBe('"debug"');

    wb.promoteExtraProperty(services!.valueId, 'extraNote');
    const extrasAfter = wb.getExtraRowProperties(
      services!.valueId,
      firstRow!.valueId,
    );
    expect(extrasAfter.some((entry) => entry.key === 'extraNote')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Commander deduplication, audit strings & Title-Case categories
// ---------------------------------------------------------------------------

describe('Commander palette quality', () => {
  it('deduplicates labels, normalizes categories/shortcuts and removes audit artifacts', async () => {
    const wb = await createWorkbench('en-US');
    expect(wb.locale.peek()).toBe('en-US');

    const items = wb.getCommanderItems();
    expect(items.length).toBeGreaterThan(0);

    const jsTransformItems = items.filter(
      (item) => item.label === 'JS Transform',
    );
    expect(jsTransformItems).toHaveLength(1);

    const labels = items.map((item) => item.label.trim().toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);

    const rawLowerCategories = new Set([
      'json',
      'search',
      'matrix',
      'workspace',
      'schema',
    ]);
    for (const item of items) {
      if (item.category !== undefined) {
        expect(rawLowerCategories.has(item.category)).toBe(false);
        expect(item.category).toMatch(/^[A-Z][A-Za-z0-9 &-]*$/);
      }
    }

    expect(items.some((item) => item.label === 'JSONPath Filter…')).toBe(true);
    for (const item of items) {
      expect(item.label).not.toContain('latencyMs');
      expect(item.label).not.toContain('Restruct ');
      if (item.shortcut !== undefined) {
        expect(item.shortcut).not.toMatch(/[→←↑↓]/);
        expect(item.shortcut).not.toContain('Delete');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Bottom panel, output log, diff modal, menubar icons, diagnostics,
//    tabs and layout persistence
// ---------------------------------------------------------------------------

describe('Workbench dock, modals, menus, diagnostics, tabs and layout', () => {
  it('manages the bottom panel and reveals output/problems views', async () => {
    const wb = await createWorkbench('en-US');
    expect(wb.ui.bottomPanelOpen()).toBe(false);
    expect(wb.ui.activeBottomViewId()).toBe('bottom.problems');

    wb.ui.toggleBottomPanel();
    expect(wb.ui.bottomPanelOpen()).toBe(true);
    wb.ui.toggleBottomPanel();
    expect(wb.ui.bottomPanelOpen()).toBe(false);

    revealView(wb, 'bottom.output');
    expect(wb.ui.bottomPanelOpen()).toBe(true);
    expect(wb.ui.activeBottomViewId()).toBe('bottom.output');

    revealView(wb, 'bottom.problems');
    expect(wb.ui.bottomPanelOpen()).toBe(true);
    expect(wb.ui.activeBottomViewId()).toBe('bottom.problems');
  });

  it('captures output log entries for documents, plugins and manual appends', async () => {
    const wb = await createWorkbench('en-US');
    const initialEntries = wb.outputLog();
    expect(initialEntries).toHaveLength(0);

    const documentCountBefore = initialEntries.filter(
      (entry) => entry.source === 'document',
    ).length;
    wb.loadJsoncText('{"next": true}', 'next.json');
    const afterDocumentLoad = wb.outputLog();
    expect(
      afterDocumentLoad.filter((entry) => entry.source === 'document').length,
    ).toBe(documentCountBefore + 1);
    expect(
      afterDocumentLoad.some(
        (entry) =>
          entry.source === 'document' && entry.message.includes('next.json'),
      ),
    ).toBe(true);

    const pluginMessages = (): string[] =>
      wb
        .outputLog()
        .filter((entry) => entry.source === 'plugins')
        .map((entry) => entry.message);

    await installBuiltinPlugin(wb, '@typetree/plugin-json-stats');
    expect(
      pluginMessages().some(
        (message) =>
          message.includes('@typetree/plugin-json-stats') &&
          message.includes('active'),
      ),
    ).toBe(true);

    await wb.pluginManager.disable('@typetree/plugin-json-stats');
    expect(
      pluginMessages().some(
        (message) =>
          message.includes('@typetree/plugin-json-stats') &&
          message.includes('disabled'),
      ),
    ).toBe(true);

    await wb.pluginManager.uninstall('@typetree/plugin-json-stats');
    expect(
      pluginMessages().some(
        (message) =>
          message.includes('@typetree/plugin-json-stats') &&
          message.includes('uninstalled'),
      ),
    ).toBe(true);

    wb.appendOutputLog('manual', 'warn', 'hello-output');
    expect(
      wb
        .outputLog()
        .some(
          (entry) =>
            entry.source === 'manual' &&
            entry.level === 'warn' &&
            entry.message === 'hello-output',
        ),
    ).toBe(true);

    wb.clearOutputLog();
    expect(wb.outputLog()).toEqual([]);
  });

  it('opens and closes the Dirty-Span diff modal through ModalHost state', async () => {
    const wb = await createWorkbench('en-US');
    expect(wb.hasOpenDocument()).toBe(false);
    expect(wb.diffModalOpen()).toBe(false);
    expect(wb.ui.internal.modal()).toBeNull();

    // With no open document there is no diff to review.
    wb.openDiffModal();
    expect(wb.diffModalOpen()).toBe(false);
    expect(wb.ui.internal.modal()).toBeNull();

    wb.newDocument();
    wb.openDiffModal();
    expect(wb.diffModalOpen()).toBe(true);
    expect(wb.ui.internal.modal()?.kind).toBe('diff');
    expect(wb.ui.internal.modal()?.id).toBe('dirty-span-diff');

    wb.closeDiffModal();
    expect(wb.diffModalOpen()).toBe(false);
    expect(wb.ui.internal.modal()).toBeNull();
  });

  it('resolves every built-in menubar item with valid icons including the theme toggle', async () => {
    const wb = await createWorkbench('en-US');
    for (const location of [
      'menubar/file',
      'menubar/edit',
      'menubar/view',
      'menubar/transform',
      'menubar/help',
    ] as const) {
      const entries = wb.ui.menuRegistry.resolve(location);
      const items = resolvedItems(entries);
      expect(items.length).toBeGreaterThan(0);
      for (const item of flattenResolvedItems(entries)) {
        expect(typeof item.icon).toBe('string');
        expect(isIconName(item.icon ?? '')).toBe(true);
      }
    }

    const viewEntries = wb.ui.menuRegistry.resolve('menubar/view');
    expect(
      flattenResolvedItems(viewEntries).some(
        (item) => item.id === 'menu.view.theme',
      ),
    ).toBe(true);
  });

  it('computes exact 1-based line and column for ASCII and multi-byte UTF-8 offsets', () => {
    const ascii = new TextEncoder().encode('abc\ndef\nghi');
    expect(computeLineColForOffset(ascii, 0)).toEqual({ line: 1, column: 1 });
    expect(computeLineColForOffset(ascii, 1)).toEqual({ line: 1, column: 2 });
    expect(computeLineColForOffset(ascii, 3)).toEqual({ line: 1, column: 4 });
    expect(computeLineColForOffset(ascii, 4)).toEqual({ line: 2, column: 1 });
    expect(computeLineColForOffset(ascii, 6)).toEqual({ line: 2, column: 3 });
    expect(computeLineColForOffset(ascii, 11)).toEqual({ line: 3, column: 4 });

    // 'a' (1) + 'é' (2) + '😀' (4) + '\n' (1) + 'b' (1) = 9 bytes
    const utf8 = new TextEncoder().encode('aé😀\nb');
    expect(utf8.length).toBe(9);
    expect(computeLineColForOffset(utf8, 1)).toEqual({ line: 1, column: 2 });
    expect(computeLineColForOffset(utf8, 3)).toEqual({ line: 1, column: 3 });
    expect(computeLineColForOffset(utf8, 4)).toEqual({ line: 1, column: 4 });
    expect(computeLineColForOffset(utf8, 7)).toEqual({ line: 1, column: 4 });
    expect(computeLineColForOffset(utf8, 8)).toEqual({ line: 2, column: 1 });
    expect(computeLineColForOffset(utf8, 9)).toEqual({ line: 2, column: 2 });
  });

  it('keeps active tab state valid across duplicateTab, closeOtherTabs and closeAllTabs', async () => {
    const wb = await createWorkbench('en-US');
    const hasValidActiveTab = (): boolean => {
      const tabs = wb.tabs();
      return tabs.some((tab) => tab.id === wb.activeTabId());
    };

    expect(wb.tabs()).toHaveLength(0);
    expect(wb.hasOpenDocument()).toBe(false);

    wb.newDocument();
    wb.newTab();
    wb.newTab();
    expect(wb.tabs()).toHaveLength(3);
    expect(hasValidActiveTab()).toBe(true);

    const originalTab = wb.tabs()[0]!;
    wb.duplicateTab(originalTab.id);
    expect(wb.tabs()).toHaveLength(4);
    expect(hasValidActiveTab()).toBe(true);
    const activeAfterDuplicate = wb.activeTabId();
    expect(activeAfterDuplicate).not.toBe(originalTab.id);
    expect(wb.tabs().some((tab) => tab.id === activeAfterDuplicate)).toBe(true);

    wb.closeOtherTabs(activeAfterDuplicate);
    expect(wb.tabs()).toHaveLength(1);
    expect(wb.tabs()[0]?.id).toBe(activeAfterDuplicate);
    expect(wb.activeTabId()).toBe(activeAfterDuplicate);

    wb.newTab();
    expect(wb.tabs()).toHaveLength(2);
    wb.closeAllTabs();
    expect(wb.tabs()).toHaveLength(0);
    expect(wb.hasOpenDocument()).toBe(false);
  });

  it('round-trips, clamps, sanitizes and safely parses persisted workbench layouts', () => {
    const validLayout: PersistedWorkbenchLayout = {
      activeActivityId: 'analytics',
      sidebarOpen: false,
      sidebarWidth: 333,
      inspectorOpen: false,
      inspectorWidth: 301,
      bottomPanelOpen: true,
      bottomPanelHeight: 250,
      activeBottomViewId: 'bottom.output',
      collapsedPanes: {
        'json-stats.overview': true,
        'explorer.editors': false,
      },
      hiddenViews: {
        'explorer.outline': true,
      },
      paneWeights: {
        'explorer.editors': 1.25,
      },
      activeSecondaryContainerId: 'inspector',
      splitPaneRatio: 0.45,
    };

    saveWorkbenchLayout(validLayout);
    expect(loadWorkbenchLayout()).toEqual(validLayout);

    // Legacy activity/bottom-view ids migrate to the clean Explorer/bottom.* ids.
    const legacyBase = {
      sidebarOpen: true,
      sidebarWidth: 220,
      inspectorOpen: true,
      inspectorWidth: 264,
      bottomPanelOpen: false,
      bottomPanelHeight: 180,
      collapsedPanes: {},
    };
    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        ...legacyBase,
        activeActivityId: 'history',
        activeBottomViewId: 'problems',
      }),
    );
    const migratedLegacy = loadWorkbenchLayout();
    expect(migratedLegacy.activeActivityId).toBe('explorer');
    expect(migratedLegacy.activeBottomViewId).toBe('bottom.problems');

    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        ...legacyBase,
        activeActivityId: 'history',
        activeBottomViewId: 'output',
      }),
    );
    const migratedOutput = loadWorkbenchLayout();
    expect(migratedOutput.activeActivityId).toBe('explorer');
    expect(migratedOutput.activeBottomViewId).toBe('bottom.output');

    saveWorkbenchLayout({
      ...validLayout,
      sidebarWidth: 9999,
      inspectorWidth: 5,
      bottomPanelHeight: 9999,
    });
    let clamped = loadWorkbenchLayout();
    expect(clamped.sidebarWidth).toBe(420);
    expect(clamped.inspectorWidth).toBe(200);
    expect(clamped.bottomPanelHeight).toBe(600);

    saveWorkbenchLayout({
      ...validLayout,
      sidebarWidth: -100,
      inspectorWidth: 9999,
      bottomPanelHeight: -50,
    });
    clamped = loadWorkbenchLayout();
    expect(clamped.sidebarWidth).toBe(160);
    expect(clamped.inspectorWidth).toBe(440);
    expect(clamped.bottomPanelHeight).toBe(100);

    // Raw malicious collapsedPanes payload is parsed defensively.
    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      '{"activeActivityId":"explorer","sidebarOpen":true,"sidebarWidth":220,"inspectorOpen":true,"inspectorWidth":264,"bottomPanelOpen":false,"bottomPanelHeight":180,"activeBottomViewId":"problems","collapsedPanes":{"__proto__":true,"constructor":true,"prototype":true,"safe":true}}',
    );
    const parsed = loadWorkbenchLayout();
    expect(parsed.collapsedPanes).toEqual({ safe: true });
    expect(
      Object.prototype.hasOwnProperty.call(parsed.collapsedPanes, '__proto__'),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(parsed.collapsedPanes, 'constructor'),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(parsed.collapsedPanes, 'prototype'),
    ).toBe(false);
    expect(parsed.collapsedPanes.safe).toBe(true);
    expect(Object.getPrototypeOf(parsed.collapsedPanes)).toBe(Object.prototype);

    // Saving also strips dangerous keys from collapsedPanes.
    const panes: Record<string, boolean> = { safe: true };
    Object.defineProperty(panes, '__proto__', {
      value: true,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(panes, 'constructor', {
      value: true,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(panes, 'prototype', {
      value: true,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    saveWorkbenchLayout({ ...validLayout, collapsedPanes: panes });
    const rawSaved = memoryStorage.getItem(WORKBENCH_LAYOUT_STORAGE_KEY);
    expect(rawSaved).not.toBeNull();
    expect(rawSaved).not.toContain('__proto__');
    expect(rawSaved).not.toContain('constructor');
    expect(rawSaved).not.toContain('prototype');
    expect(loadWorkbenchLayout().collapsedPanes).toEqual({ safe: true });

    // Corrupt JSON falls back safely to defaults.
    memoryStorage.setItem(WORKBENCH_LAYOUT_STORAGE_KEY, '{not valid json');
    expect(loadWorkbenchLayout()).toEqual(getDefaultWorkbenchLayout());
    memoryStorage.setItem(WORKBENCH_LAYOUT_STORAGE_KEY, '[]');
    expect(loadWorkbenchLayout()).toEqual(getDefaultWorkbenchLayout());
  });
});

// ---------------------------------------------------------------------------
// 5. Clean zero-tab startup, lifecycle, theme sync, replace and column rename
// ---------------------------------------------------------------------------

describe('Clean workbench startup, lifecycle, theme sync, replace and column rename', () => {
  it('starts with zero tabs and guards dirty tab closes through pendingCloseConfirm', async () => {
    const wb = await createWorkbench('en-US');
    expect(wb.hasOpenDocument()).toBe(false);
    expect(wb.tabs()).toHaveLength(0);
    expect(wb.documentOutline()).toHaveLength(0);
    expect(wb.recentFiles()).toHaveLength(0);

    wb.newDocument();
    expect(wb.hasOpenDocument()).toBe(true);
    expect(wb.tabs()).toHaveLength(1);
    expect(wb.fileName()).toBe('untitled.json');
    expect(wb.formatLabel()).toBe('JSON');

    const configText =
      '{"service":{"host":"localhost","port":8080},"tags":["a","b"]}';
    const configBytes = new TextEncoder().encode(configText);
    wb.openDroppedFiles([
      { name: 'config.json', text: configText, bytes: configBytes },
    ]);

    const outline = wb.documentOutline();
    const serviceOutline = outline.find((item) => item.label === 'service');
    expect(serviceOutline).toBeDefined();
    expect(serviceOutline?.kind).toBe('object');
    expect(serviceOutline?.childCount).toBe(2);
    const tagsOutline = outline.find((item) => item.label === 'tags');
    expect(tagsOutline).toBeDefined();
    expect(tagsOutline?.kind).toBe('array');
    expect(tagsOutline?.childCount).toBe(2);

    const recorded = wb
      .recentFiles()
      .find((entry) => entry.fileName === 'config.json');
    expect(recorded).toBeDefined();
    wb.closeAllTabs();
    expect(wb.hasOpenDocument()).toBe(false);
    expect(await wb.openRecentFile(recorded!.id)).toBe(true);
    expect(wb.hasOpenDocument()).toBe(true);
    expect(wb.fileName()).toBe('config.json');

    wb.removeRecentFile(recorded!.id);
    expect(
      wb.recentFiles().some((entry) => entry.id === recorded!.id),
    ).toBe(false);
    expect(wb.recentFiles()).toHaveLength(0);

    wb.openDroppedFiles([
      { name: 'config.json', text: configText, bytes: configBytes },
    ]);
    expect(
      wb.recentFiles().some((entry) => entry.fileName === 'config.json'),
    ).toBe(true);
    wb.clearRecentFiles();
    expect(wb.recentFiles()).toHaveLength(0);

    const nodes = indexJsonDocument(wb.store.peek().reader);
    const host = nodes.get('service.host');
    expect(host).toBeDefined();
    expect(wb.editScalar(host!.valueId, '127.0.0.1')).toBeNull();
    expect(wb.dirty()).toBe(true);

    const activeTabId = wb.activeTabId();
    expect(wb.tabs().some((tab) => tab.id === activeTabId)).toBe(true);
    wb.requestCloseTab(activeTabId);
    expect(wb.tabs().length).toBeGreaterThan(0);
    const pending = wb.pendingCloseConfirm();
    expect(pending).not.toBeNull();
    expect(pending?.tabIds).toContain(activeTabId);
    expect(pending?.titles).toContain('config.json');

    wb.cancelCloseConfirm();
    expect(wb.pendingCloseConfirm()).toBeNull();
    expect(wb.tabs().some((tab) => tab.id === activeTabId)).toBe(true);

    wb.requestCloseTab(activeTabId);
    expect(wb.pendingCloseConfirm()).not.toBeNull();
    wb.confirmCloseDiscard();
    expect(wb.pendingCloseConfirm()).toBeNull();
    expect(wb.tabs().some((tab) => tab.id === activeTabId)).toBe(false);
  });

  it('manages @typetree/plugin-dev-fixtures lifecycle, dynamic schema and frame HUD', async () => {
    const wb = await createWorkbench('en-US');
    const schemaUri = 'typetree://schemas/services-workbench.schema.json';
    const containerIds = (): string[] =>
      wb.ui.viewContainers().map((entry) => entry.id);
    const viewIds = (): string[] => wb.ui.views().map((entry) => entry.id);
    const hasFrameHud = (): boolean =>
      wb.ui.internal
        .statusItems()
        .some((item) => item.id === 'dev-fixtures.frameHud');

    expect(
      wb.schemaCatalog().some((entry) => entry.uri === schemaUri),
    ).toBe(false);
    expect(containerIds()).not.toContain('dev-fixtures');
    expect(viewIds()).not.toContain('dev-fixtures.panel');

    await installBuiltinPlugin(wb, '@typetree/plugin-dev-fixtures');
    expect(containerIds()).toContain('dev-fixtures');
    expect(viewIds()).toContain('dev-fixtures.panel');
    expect(
      wb.schemaCatalog().some((entry) => entry.uri === schemaUri),
    ).toBe(true);

    const command = wb.facets
      .query(CommandFacet, NodeKind.Mapping)
      .find((entry) => entry.id === 'dev.toggleFrameHud');
    expect(command).toBeDefined();

    await command!.execute({ ctx: wb.kernelCtx });
    expect(hasFrameHud()).toBe(true);
    await command!.execute({ ctx: wb.kernelCtx });
    expect(hasFrameHud()).toBe(false);

    // Turn the HUD back on so disable is proven to tear down a live status item.
    await command!.execute({ ctx: wb.kernelCtx });
    expect(hasFrameHud()).toBe(true);

    await wb.pluginManager.disable('@typetree/plugin-dev-fixtures');
    expect(containerIds()).not.toContain('dev-fixtures');
    expect(viewIds()).not.toContain('dev-fixtures.panel');
    expect(
      wb.schemaCatalog().some((entry) => entry.uri === schemaUri),
    ).toBe(false);
    expect(hasFrameHud()).toBe(false);

    await wb.pluginManager.enable('@typetree/plugin-dev-fixtures');
    expect(containerIds()).toContain('dev-fixtures');
    expect(viewIds()).toContain('dev-fixtures.panel');
    expect(
      wb.schemaCatalog().some((entry) => entry.uri === schemaUri),
    ).toBe(true);

    await wb.pluginManager.uninstall('@typetree/plugin-dev-fixtures');
    expect(containerIds()).not.toContain('dev-fixtures');
    expect(viewIds()).not.toContain('dev-fixtures.panel');
    expect(
      wb.schemaCatalog().some((entry) => entry.uri === schemaUri),
    ).toBe(false);
    expect(hasFrameHud()).toBe(false);
  });

  it('keeps theme.mode and settings.themeMode synchronized through toggleTheme and theme.toggleMode', async () => {
    const wb = await createWorkbench('en-US');
    expect(wb.theme.mode()).toBe('dark');
    expect(wb.settings().themeMode).toBe('dark');

    wb.toggleTheme();
    expect(wb.theme.mode()).toBe('light');
    expect(wb.settings().themeMode).toBe('light');

    wb.toggleTheme();
    expect(wb.theme.mode()).toBe('dark');
    expect(wb.settings().themeMode).toBe('dark');

    wb.theme.toggleMode();
    expect(wb.theme.mode()).toBe('light');
    expect(wb.settings().themeMode).toBe('light');
  });

  it('switches an already-open Find bar into Replace mode via openReplace', async () => {
    const wb = await createWorkbench('en-US');
    wb.loadJsoncText('{"text":"hello"}', 'find.json');
    wb.openSearch('text');
    expect(wb.searchOpen()).toBe(true);
    expect(wb.replaceOpen()).toBe(false);

    wb.openReplace();
    expect(wb.searchOpen()).toBe(true);
    expect(wb.replaceOpen()).toBe(true);
  });

  it('resolves Rename Column context menu entries for table headers and cells without crashing', async () => {
    const wb = await createWorkbench('en-US');
    wb.loadJsoncText(CONTEXT_JSON_TEXT);
    const nodes = indexJsonDocument(wb.store.peek().reader);
    const services = nodes.get('services');
    const firstRow = nodes.get('services[0]');
    const cell = nodes.get('services[0].name');
    expect(services).toBeDefined();
    expect(firstRow).toBeDefined();
    expect(cell).toBeDefined();

    const header = wb.resolveEditorContextMenu(services!.valueId, {
      tableId: services!.valueId,
      colKey: 'name',
      isTableHeader: true,
    });
    const headerRename = flattenResolvedItems(header.entries).find(
      (item) => item.id === 'editor.ctx.tableRenameCol',
    );
    expect(headerRename).toBeDefined();
    expect(headerRename?.label).toContain('name');
    expect(() => headerRename!.run?.(header.context)).not.toThrow();
    expect(wb.renameColumnModalState()).toEqual({
      tableId: services!.valueId,
      oldKey: 'name',
    });
    wb.closeRenameColumnModal();
    expect(wb.renameColumnModalState()).toBeNull();

    const cellMenu = wb.resolveEditorContextMenu(cell!.valueId, {
      tableId: services!.valueId,
      rowId: firstRow!.valueId,
      colKey: 'name',
      isTableCell: true,
    });
    const cellRename = flattenResolvedItems(cellMenu.entries).find(
      (item) => item.id === 'editor.ctx.tableRenameCol',
    );
    expect(cellRename).toBeDefined();
    expect(cellRename?.label).toContain('name');
    expect(() => cellRename!.run?.(cellMenu.context)).not.toThrow();
    expect(wb.renameColumnModalState()).toEqual({
      tableId: services!.valueId,
      oldKey: 'name',
    });
    wb.closeRenameColumnModal();
    expect(wb.renameColumnModalState()).toBeNull();

    const extraHeader = wb.resolveEditorContextMenu(services!.valueId, {
      tableId: services!.valueId,
      colKey: '_extra',
      isTableHeader: true,
    });
    expect(
      flattenResolvedItems(extraHeader.entries).some(
        (item) => item.id === 'editor.ctx.tableRenameCol',
      ),
    ).toBe(false);

    const extraCell = wb.resolveEditorContextMenu(cell!.valueId, {
      tableId: services!.valueId,
      rowId: firstRow!.valueId,
      colKey: '_extra',
      isTableCell: true,
    });
    expect(
      flattenResolvedItems(extraCell.entries).some(
        (item) => item.id === 'editor.ctx.tableRenameCol',
      ),
    ).toBe(false);
  });
});
