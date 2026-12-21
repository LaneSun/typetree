import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildJsonDataTableMeta, mappingPairsOf } from '@typetree/plugin-json';
import {
  createThemeService,
  type ResolvedMenuEntry,
  type ResolvedMenuItem,
} from '@typetree/ui-shell';
import {
  createJsonWorkbenchState,
  type JsonWorkbenchState,
} from '../src/json-workbench-state.js';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  WORKBENCH_SETTINGS_STORAGE_KEY,
  loadWorkbenchSettings,
  saveWorkbenchSettings,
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
      // keep teardown moving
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
  memoryStorage.setItem(
    WORKBENCH_SETTINGS_STORAGE_KEY,
    JSON.stringify({ ...DEFAULT_WORKBENCH_SETTINGS, locale: 'en-US' }),
  );
  const wb = createJsonWorkbenchState(createThemeService('dark'));
  liveWorkbenches.push(wb);
  await wb.pluginManager.boot();
  return wb;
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

function findPair(
  wb: JsonWorkbenchState,
  mappingId: number,
  key: string,
) {
  const pair = mappingPairsOf(wb.store.peek().reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing key ${key}`);
  return pair;
}

describe('Wave 6D-2 table column drag-reorder persistence', () => {
  it('reorders object-array columns and preserves hidden column order', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText(
      JSON.stringify([{ a: 1, b: 2, c: 3, d: 4 }]),
      'cols.json',
    );
    const tableId = wb.store.peek().reader.rootId;
    wb.toggleTableColumnHidden(tableId, 'c');
    wb.toggleTableColumnHidden(tableId, 'd');
    expect(wb.viewState.getTableConfig(tableId)?.hiddenColumns).toEqual([
      'c',
      'd',
    ]);

    wb.reorderTableColumn(tableId, 'b', 0);
    expect(wb.viewState.getTableConfig(tableId)?.columnOrder).toEqual([
      'b',
      'a',
      'c',
      'd',
    ]);

    const visibleMeta = buildJsonDataTableMeta(
      wb.store.peek().reader,
      tableId,
      { viewState: wb.viewState },
    );
    expect(
      visibleMeta.columns
        .filter((column) => !column.isExtra && column.key !== '_extra')
        .map((column) => column.key),
    ).toEqual(['b', 'a']);

    wb.toggleTableColumnHidden(tableId, 'c');
    const withCMeta = buildJsonDataTableMeta(
      wb.store.peek().reader,
      tableId,
      { viewState: wb.viewState },
    );
    expect(
      withCMeta.columns
        .filter((column) => !column.isExtra && column.key !== '_extra')
        .map((column) => column.key),
    ).toEqual(['b', 'a', 'c']);

    wb.toggleTableColumnHidden(tableId, 'd');
    const allVisibleMeta = buildJsonDataTableMeta(
      wb.store.peek().reader,
      tableId,
      { viewState: wb.viewState },
    );
    expect(
      allVisibleMeta.columns
        .filter((column) => !column.isExtra && column.key !== '_extra')
        .map((column) => column.key),
    ).toEqual(['b', 'a', 'c', 'd']);
  });

  it('locks $key in homogeneous-map tables and allows data column reorder', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText(
      '{"row1":{"x":1,"y":2},"row2":{"x":3,"y":4}}',
      'map-cols.json',
    );
    const reader = wb.store.peek().reader;
    const tableId = reader.rootId;
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: wb.viewState,
    });
    expect(
      meta.columns
        .filter((column) => !column.isExtra && column.key !== '_extra')
        .map((column) => column.key),
    ).toEqual(['$key', 'x', 'y']);
    expect(meta.columns[0]?.pinned).toBe('left');

    // Refuses moving $key itself.
    wb.reorderTableColumn(tableId, '$key', 1);
    expect(wb.viewState.getTableConfig(tableId)?.columnOrder).toBeUndefined();

    // Refuses moving a data column into the pinned $key slot.
    wb.reorderTableColumn(tableId, 'x', 0);
    expect(wb.viewState.getTableConfig(tableId)?.columnOrder).toBeUndefined();

    // Allows reordering data columns after $key.
    wb.reorderTableColumn(tableId, 'y', 1);
    expect(wb.viewState.getTableConfig(tableId)?.columnOrder).toEqual([
      '$key',
      'y',
      'x',
    ]);

    // Further attempts to move data back into index 0 stay refused.
    wb.reorderTableColumn(tableId, 'y', 0);
    wb.reorderTableColumn(tableId, '$key', 2);
    expect(wb.viewState.getTableConfig(tableId)?.columnOrder).toEqual([
      '$key',
      'y',
      'x',
    ]);
  });

  it('moveTableColumn refuses swapping data columns into $key and preserves hidden columns', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText(
      '{"row1":{"x":1,"y":2},"row2":{"x":3,"y":4}}',
      'map-move.json',
    );
    const mapTableId = wb.store.peek().reader.rootId;
    wb.moveTableColumn(mapTableId, 'x', -1);
    expect(
      wb.viewState.getTableConfig(mapTableId)?.columnOrder,
    ).toBeUndefined();

    wb.moveTableColumn(mapTableId, 'x', 1);
    expect(wb.viewState.getTableConfig(mapTableId)?.columnOrder).toEqual([
      '$key',
      'y',
      'x',
    ]);

    wb.loadJsoncText(
      JSON.stringify([{ a: 1, b: 2, c: 3, d: 4 }]),
      'array-move.json',
    );
    const arrayTableId = wb.store.peek().reader.rootId;
    wb.toggleTableColumnHidden(arrayTableId, 'd');
    wb.moveTableColumn(arrayTableId, 'b', -1);
    expect(wb.viewState.getTableConfig(arrayTableId)?.columnOrder).toEqual([
      'b',
      'a',
      'c',
      'd',
    ]);
  });
});

describe('Wave 6D-2 JSONC comments state integration', () => {
  it('adds, edits, removes leading/trailing/dangling comments with undo/redo and unified KV stats', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText(
      '{\n  "setting": {\n    "nested": 1\n  }\n}',
      'comments.jsonc',
    );
    const reader = wb.store.peek().reader;
    const root = reader.rootId;
    const settingPair = findPair(wb, root, 'setting');
    const settingId = settingPair.valueId;
    const keyId = settingPair.keyId;

    wb.selectNode(keyId);
    expect(wb.selectedNodeStats()?.comments?.hasLeading).toBe(false);

    expect(wb.setNodeComment(settingId, 'leading', 'property lead')).toBe(
      true,
    );
    expect(wb.setNodeComment(settingId, 'trailing', 'property trail')).toBe(
      true,
    );
    expect(wb.setNodeComment(settingId, 'dangling', 'property inner')).toBe(
      true,
    );
    expect(reader.triviaOf(keyId)?.leading).toBe('// property lead');
    expect(reader.triviaOf(settingId)?.trailing).toBe('// property trail');
    expect(reader.triviaOf(settingId)?.dangling).toBe('// property inner');

    syncSelectedStatsBySelecting(wb, keyId);
    const fromKey = wb.selectedNodeStats()?.comments;
    syncSelectedStatsBySelecting(wb, settingId);
    const fromValue = wb.selectedNodeStats()?.comments;
    for (const comments of [fromKey, fromValue]) {
      expect(comments).toMatchObject({
        leadingTargetId: keyId,
        trailingTargetId: settingId,
        danglingTargetId: settingId,
        leadingText: 'property lead',
        trailingText: 'property trail',
        danglingText: 'property inner',
        hasLeading: true,
        hasTrailing: true,
        hasDangling: true,
        isContainer: true,
      });
    }

    // Edit each slot.
    expect(wb.setNodeComment(settingId, 'leading', 'lead edited')).toBe(true);
    expect(wb.setNodeComment(settingId, 'trailing', 'trail edited')).toBe(
      true,
    );
    expect(wb.setNodeComment(settingId, 'dangling', 'inner edited')).toBe(
      true,
    );
    expect(reader.triviaOf(keyId)?.leading).toBe('// lead edited');
    expect(reader.triviaOf(settingId)?.trailing).toBe('// trail edited');
    expect(reader.triviaOf(settingId)?.dangling).toBe('// inner edited');

    // Remove each slot and verify undo/redo for each.
    for (const [slot, targetId, expectedRaw] of [
      ['leading', keyId, '// lead edited'],
      ['trailing', settingId, '// trail edited'],
      ['dangling', settingId, '// inner edited'],
    ] as const) {
      expect(wb.setNodeComment(settingId, slot, '')).toBe(true);
      expect(reader.triviaOf(targetId)?.[slot]).toBeUndefined();
      expect(wb.store.peek().history.undo()).toBe(true);
      expect(reader.triviaOf(targetId)?.[slot]).toBe(expectedRaw);
      expect(wb.store.peek().history.redo()).toBe(true);
      expect(reader.triviaOf(targetId)?.[slot]).toBeUndefined();
      expect(wb.store.peek().history.undo()).toBe(true);
      expect(reader.triviaOf(targetId)?.[slot]).toBe(expectedRaw);
    }

    // Add undo/redo on a fresh document root.
    wb.loadJsoncText('{"a":1}', 'add-undo.jsonc');
    const freshRoot = wb.store.peek().reader.rootId;
    const freshReader = wb.store.peek().reader;
    expect(wb.setNodeComment(freshRoot, 'leading', 'hello')).toBe(true);
    expect(freshReader.triviaOf(freshRoot)?.leading).toBe('// hello');
    expect(wb.store.peek().history.undo()).toBe(true);
    expect(freshReader.triviaOf(freshRoot)).toBeUndefined();
    expect(wb.store.peek().history.redo()).toBe(true);
    expect(freshReader.triviaOf(freshRoot)?.leading).toBe('// hello');

    // Unified KV stats for a scalar property as well.
    const freshPair = findPair(wb, freshRoot, 'a');
    wb.setNodeComment(freshPair.valueId, 'trailing', 'inline note');
    wb.selectNode(freshPair.keyId);
    expect(wb.selectedNodeStats()?.comments?.trailingText).toBe(
      'inline note',
    );
    wb.selectNode(freshPair.valueId);
    expect(wb.selectedNodeStats()?.comments?.trailingText).toBe(
      'inline note',
    );
  });

  it('adds the first comment to a .json file and triggers a JSONC toast', async () => {
    const wb = await createWorkbench();
    wb.loadJsoncText('{"a":1}', 'plain.json');
    const aId = findPair(wb, wb.store.peek().reader.rootId, 'a').valueId;
    expect(wb.setNodeComment(aId, 'leading', 'first comment')).toBe(true);
    const toasts = wb.ui.internal.toasts.peek();
    expect(
      toasts.some(
        (toast) => toast.message === 'Comment added (JSONC syntax)',
      ),
    ).toBe(true);

    // .jsonc files do not show the JSONC upgrade hint.
    const toastCountBefore = wb.ui.internal.toasts.peek().length;
    wb.loadJsoncText('{"b":2}', 'already.jsonc');
    const bId = findPair(wb, wb.store.peek().reader.rootId, 'b').valueId;
    expect(wb.setNodeComment(bId, 'leading', 'quiet comment')).toBe(true);
    expect(wb.ui.internal.toasts.peek().length).toBe(toastCountBefore);
  });

  it('syncs root leading, trailing and dangling comments from Raw edits and supports undo', async () => {
    const wb = await createWorkbench();
    const initial = [
      '// old head',
      '{',
      '  "a": 1,',
      '  // old inner',
      '}',
      '// old foot',
      '',
    ].join('\n');
    wb.loadJsoncText(initial, 'raw-root-comments.jsonc');
    const rootId = wb.store.peek().reader.rootId;
    expect(wb.store.peek().reader.triviaOf(rootId)).toEqual({
      leading: '// old head',
      trailing: '// old foot',
      dangling: '// old inner',
    });

    const next = [
      '// new head',
      '{',
      '  "a": 1,',
      '  // new inner',
      '}',
      '// new foot',
      '',
    ].join('\n');
    expect(wb.applyRawSourceText(next)).toBe(true);
    expect(wb.store.peek().reader.triviaOf(rootId)).toEqual({
      leading: '// new head',
      trailing: '// new foot',
      dangling: '// new inner',
    });
    const exported = wb.exportPatchedText();
    expect(exported).toContain('// new head');
    expect(exported).toContain('// new inner');
    expect(exported).toContain('// new foot');

    expect(wb.store.peek().history.undo()).toBe(true);
    expect(wb.store.peek().reader.triviaOf(rootId)).toEqual({
      leading: '// old head',
      trailing: '// old foot',
      dangling: '// old inner',
    });

    expect(wb.store.peek().history.redo()).toBe(true);
    expect(wb.store.peek().reader.triviaOf(rootId)).toEqual({
      leading: '// new head',
      trailing: '// new foot',
      dangling: '// new inner',
    });
  });

  it('persists showComments, toggles cleanly and tracks live comments', async () => {
    expect(DEFAULT_WORKBENCH_SETTINGS.showComments).toBe(true);

    saveWorkbenchSettings({
      ...DEFAULT_WORKBENCH_SETTINGS,
      showComments: false,
    });
    expect(loadWorkbenchSettings().showComments).toBe(false);
    saveWorkbenchSettings({
      ...DEFAULT_WORKBENCH_SETTINGS,
      showComments: true,
    });
    expect(loadWorkbenchSettings().showComments).toBe(true);

    // Legacy persisted payloads without showComments default to true.
    const legacy = { ...DEFAULT_WORKBENCH_SETTINGS } as Record<string, unknown>;
    delete legacy.showComments;
    memoryStorage.setItem(
      WORKBENCH_SETTINGS_STORAGE_KEY,
      JSON.stringify(legacy),
    );
    expect(loadWorkbenchSettings().showComments).toBe(true);

    const wb = await createWorkbench();
    expect(wb.settings().showComments).toBe(true);
    wb.toggleShowComments();
    expect(wb.settings().showComments).toBe(false);
    expect(loadWorkbenchSettings().showComments).toBe(false);
    wb.toggleShowComments();
    expect(wb.settings().showComments).toBe(true);
    expect(loadWorkbenchSettings().showComments).toBe(true);

    wb.loadJsoncText('{"a":1}', 'flag.jsonc');
    const aId = findPair(wb, wb.store.peek().reader.rootId, 'a').valueId;
    expect(wb.hasComments()).toBe(false);
    expect(wb.setNodeComment(aId, 'leading', 'live comment')).toBe(true);
    expect(wb.hasComments()).toBe(true);
    expect(wb.setNodeComment(aId, 'leading', '')).toBe(true);
    expect(wb.hasComments()).toBe(false);
  });

  it('resolves comment-first context actions and regular node comment actions', async () => {
    const wb = await createWorkbench();
    const source = [
      '{',
      '  // lead a',
      '  "a": 1, // trail a',
      '  "b": 2',
      '}',
    ].join('\n');
    wb.loadJsoncText(source, 'menu.jsonc');
    const reader = wb.store.peek().reader;
    const pairA = findPair(wb, reader.rootId, 'a');
    const pairB = findPair(wb, reader.rootId, 'b');

    const opened: Array<{ readonly nodeId: number; readonly slot: string }> =
      [];
    const disposeOpener = wb.registerCommentEditorOpener((nodeId, slot) => {
      opened.push({ nodeId, slot });
    });

    // Comment-target context menu: comment actions first, then separator + normal actions.
    const commentMenu = wb.resolveEditorContextMenu(
      pairA.keyId,
      undefined,
      {
        ownerNodeId: pairA.keyId,
        placement: 'leading',
        isTruncated: true,
      },
    );
    const commentItems = flattenResolvedItems(commentMenu.entries);
    expect(commentItems[0]?.id).toBe('editor.ctx.comment.edit');
    expect(commentItems[0]?.label).toBe('Edit Comment');
    expect(commentItems[1]?.id).toBe('editor.ctx.comment.toggleExpanded');
    expect(commentItems[1]?.label).toBe('Expand / Collapse Comment');
    expect(commentItems[2]?.id).toBe('editor.ctx.comment.remove');
    expect(commentItems[2]?.label).toBe('Remove Comment');
    expect(commentMenu.entries[3]?.kind).toBe('separator');
    const firstNonCommentIndex = commentItems.findIndex(
      (item) => !item.id.startsWith('editor.ctx.comment.'),
    );
    expect(firstNonCommentIndex).toBeGreaterThan(2);

    commentItems[0]!.run?.(commentMenu.context);
    expect(opened).toEqual([{ nodeId: pairA.keyId, slot: 'leading' }]);

    commentItems[1]!.run?.(commentMenu.context);
    expect(wb.viewState.isCommentExpanded?.(pairA.keyId, 'leading')).toBe(
      true,
    );

    commentItems[2]!.run?.(commentMenu.context);
    expect(reader.triviaOf(pairA.keyId)?.leading).toBeUndefined();

    // Non-truncated comment menu omits Expand / Collapse Comment.
    wb.loadJsoncText(source, 'menu-not-truncated.jsonc');
    const reader2 = wb.store.peek().reader;
    const pairA2 = findPair(wb, reader2.rootId, 'a');
    const compactCommentMenu = wb.resolveEditorContextMenu(
      pairA2.keyId,
      undefined,
      {
        ownerNodeId: pairA2.keyId,
        placement: 'leading',
        isTruncated: false,
      },
    );
    const compactIds = flattenResolvedItems(compactCommentMenu.entries).map(
      (item) => item.id,
    );
    expect(compactIds).toContain('editor.ctx.comment.edit');
    expect(compactIds).toContain('editor.ctx.comment.remove');
    expect(compactIds).not.toContain('editor.ctx.comment.toggleExpanded');

    // Regular node context menu places comment actions after primary node actions.
    wb.loadJsoncText(source, 'menu-regular.jsonc');
    const reader3 = wb.store.peek().reader;
    const pairA3 = findPair(wb, reader3.rootId, 'a');
    const pairB3 = findPair(wb, reader3.rootId, 'b');
    const nodeMenu = wb.resolveEditorContextMenu(pairA3.valueId);
    const nodeItems = flattenResolvedItems(nodeMenu.entries);
    expect(nodeItems[0]?.id.startsWith('editor.ctx.comment.')).toBe(false);
    const addEdit = nodeItems.find(
      (item) => item.id === 'editor.ctx.comment.edit',
    );
    const addInline = nodeItems.find(
      (item) => item.id === 'editor.ctx.comment.editInline',
    );
    expect(addEdit?.label).toBe('Add / Edit Comment');
    expect(addEdit?.shortcut).toBe('Ctrl+/');
    expect(addInline?.label).toBe('Add / Edit Inline Comment');
    expect(addInline?.shortcut).toBe('Ctrl+Shift+/');
    expect(
      nodeItems.some((item) => item.id === 'editor.ctx.comment.remove'),
    ).toBe(true);

    // Mid-property direct comment editing/removal modifies valueId directly without creating duplicate keyId comments.
    wb.loadJsoncText('{\n  "a": /* mid */ 1\n}', 'mid-prop.jsonc');
    const midReader = wb.store.peek().reader;
    const midPair = findPair(wb, midReader.rootId, 'a');
    expect(midReader.triviaOf(midPair.valueId)?.leading).toBe('/* mid */');
    expect(
      wb.setNodeComment(midPair.valueId, 'leading', 'mid edited', {
        direct: true,
      }),
    ).toBe(true);
    expect(midReader.triviaOf(midPair.valueId)?.leading).toBe('/* mid edited */');
    expect(midReader.triviaOf(midPair.keyId)?.leading).toBeUndefined();
    const midCommentMenu = wb.resolveEditorContextMenu(
      midPair.valueId,
      undefined,
      {
        ownerNodeId: midPair.valueId,
        placement: 'leading',
        isTruncated: false,
      },
    );
    const midRemove = flattenResolvedItems(midCommentMenu.entries).find(
      (item) => item.id === 'editor.ctx.comment.remove',
    );
    midRemove!.run?.(midCommentMenu.context);
    expect(midReader.triviaOf(midPair.valueId)?.leading).toBeUndefined();

    wb.loadJsoncText(source, 'menu-regular-actions.jsonc');
    const reader4 = wb.store.peek().reader;
    const pairA4 = findPair(wb, reader4.rootId, 'a');
    const pairB4 = findPair(wb, reader4.rootId, 'b');
    const nodeMenu2 = wb.resolveEditorContextMenu(pairA4.valueId);
    const nodeItems2 = flattenResolvedItems(nodeMenu2.entries);
    const addEdit2 = nodeItems2.find(
      (item) => item.id === 'editor.ctx.comment.edit',
    );
    const addInline2 = nodeItems2.find(
      (item) => item.id === 'editor.ctx.comment.editInline',
    );
    opened.length = 0;
    addInline2!.run?.(nodeMenu2.context);
    expect(opened[opened.length - 1]?.slot).toBe('trailing');
    addEdit2!.run?.(nodeMenu2.context);
    expect(opened[opened.length - 1]?.slot).toBe('leading');

    // Node without comments omits Remove Comment but keeps add/edit actions.
    const plainNodeMenu = wb.resolveEditorContextMenu(pairB4.valueId);
    const plainItems = flattenResolvedItems(plainNodeMenu.entries);
    expect(
      plainItems.some((item) => item.id === 'editor.ctx.comment.edit'),
    ).toBe(true);
    expect(
      plainItems.some((item) => item.id === 'editor.ctx.comment.editInline'),
    ).toBe(true);
    expect(
      plainItems.some((item) => item.id === 'editor.ctx.comment.remove'),
    ).toBe(false);

    // Table header context menu stays clean (no node-comment entries).
    wb.loadJsoncText('[{"a":1,"b":2}]', 'table-hdr.json');
    const hdrTableId = wb.store.peek().reader.rootId;
    const hdrMenu = wb.resolveEditorContextMenu(hdrTableId, {
      tableId: hdrTableId,
      colKey: 'a',
      isTableHeader: true,
    });
    expect(
      flattenResolvedItems(hdrMenu.entries).some((item) =>
        item.id.startsWith('editor.ctx.comment.'),
      ),
    ).toBe(false);

    // Registered workbench keymap commands reach the opener.
    wb.loadJsoncText(source, 'keymap-check.jsonc');
    const pairB5 = findPair(wb, wb.store.peek().reader.rootId, 'b');
    wb.selectNode(pairB5.valueId);
    opened.length = 0;
    expect(
      wb.keymapDispatcher.dispatch({ key: '/', ctrlKey: true }).matched,
    ).toBe(true);
    expect(opened[opened.length - 1]).toMatchObject({
      nodeId: pairB5.valueId,
      slot: 'leading',
    });
    expect(
      wb.keymapDispatcher.dispatch({
        key: '/',
        ctrlKey: true,
        shiftKey: true,
      }).matched,
    ).toBe(true);
    expect(opened[opened.length - 1]).toMatchObject({
      nodeId: pairB5.valueId,
      slot: 'trailing',
    });

    disposeOpener();
  });
});

/**
 * Forces a selection change so the selected-node stats computed signal is
 * observed with fresh dependencies for the given node id.
 */
function syncSelectedStatsBySelecting(
  wb: JsonWorkbenchState,
  nodeId: number,
): void {
  wb.selectNode(nodeId);
  // Touch the signal so computed liveness is evaluated in this tick.
  void wb.selectedNodeStats();
}
