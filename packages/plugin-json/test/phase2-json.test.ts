import { describe, expect, it } from 'vitest';
import { Context } from '@typetree/kernel';
import {
  DocStore,
  FacetRegistry,
  FLAG_IS_KEY,
  I18nRegistry,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  validateSelection,
  type CellSelection,
  type DocReader,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
} from '@typetree/core';
import {
  DocStoreKey,
  FacetRegistryKey,
  I18nRegistryKey,
  SchemaFacet,
} from '@typetree/plugin-sdk';
import { LayoutArena } from '@typetree/layout-renderer';
import {
  VIEW_KEY_COLLAPSED as CONTRACT_VIEW_KEY_COLLAPSED,
  childIdsOf,
  computeJsonPath,
  mappingPairsOf,
  materializeJsonValue,
  readJsonNumberRaw,
  readJsonString,
  type JsonSearchMatch,
  type JsonTableConfig,
  type TableAggMode,
} from '../src/contracts.js';
import {
  NEXT_AGG_CYCLE,
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  VIEW_KEY_COLLAPSED as LENS_VIEW_KEY_COLLAPSED,
  buildInsertTableRowTransaction,
  buildJsonDataTableMeta,
  computeTableFooterSummary,
  createJsonNodeDescriber,
  createJsonViewStateStore,
  cycleTableAggMode,
  defaultColumnAggMode,
  detectTabularKind,
  exportTableToCsv,
  exportTableToJson,
  exportTableToMarkdown,
  exportTableToTsv,
} from '../src/lenses/index.js';
import {
  buildReplaceMatchesTransaction,
  dryRunJsTransform,
} from '../src/editing/index.js';
import { parseJsoncWithMeta } from '../src/codec/index.js';
import { createJsonPluginExtension } from '../src/index.js';

// ---------------------------------------------------------------------------
// Fixture helpers (TapeBuilder directly: fast, supports BigInt lexemes)
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function createStoreFromValue(value: unknown, initialNodes = 64): DocStore {
  const builder = new TapeBuilder(initialNodes);
  const keys = new KeyInternTable();
  let bytePos = 0;
  const pieces: string[] = [];

  const byteLength = (text: string): number => {
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) > 0x7f) return encoder.encode(text).length;
    }
    return text.length;
  };

  const emit = (text: string): { start: number; end: number } => {
    const start = bytePos;
    pieces.push(text);
    bytePos += byteLength(text);
    return { start, end: bytePos };
  };

  const build = (current: unknown): NodeId => {
    if (current === null || current === undefined) {
      const span = emit('null');
      return builder.addScalar(ScalarSubKind.Null, span.start, span.end);
    }
    if (typeof current === 'boolean') {
      const span = emit(current ? 'true' : 'false');
      return builder.addScalar(
        current ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
        span.start,
        span.end,
      );
    }
    if (typeof current === 'bigint') {
      const span = emit(current.toString());
      return builder.addScalar(ScalarSubKind.BigInt, span.start, span.end);
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) {
        const span = emit('null');
        return builder.addScalar(ScalarSubKind.Null, span.start, span.end);
      }
      const span = emit(Object.is(current, -0) ? '0' : String(current));
      return builder.addScalar(ScalarSubKind.Number, span.start, span.end);
    }
    if (typeof current === 'string') {
      const raw = JSON.stringify(current) ?? '""';
      const span = emit(raw);
      return builder.addScalar(ScalarSubKind.String, span.start, span.end);
    }
    if (Array.isArray(current)) {
      const start = bytePos;
      emit('[');
      const id = builder.addContainer(NodeKind.Sequence, start, start);
      for (let i = 0; i < current.length; i++) {
        if (i > 0) emit(',');
        builder.appendChild(id, build(current[i]));
      }
      const end = emit(']').end;
      builder.setSpan(id, start, end);
      return id;
    }
    if (typeof current === 'object') {
      const start = bytePos;
      emit('{');
      const id = builder.addContainer(NodeKind.Mapping, start, start);
      const entries = Object.entries(current as Record<string, unknown>);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) continue;
        const [key, val] = entry;
        if (i > 0) emit(',');
        const keyRaw = JSON.stringify(key) ?? '""';
        const keySpan = emit(keyRaw);
        const keyId = builder.addKey(
          keys.intern(key),
          keySpan.start,
          keySpan.end,
        );
        builder.appendChild(id, keyId);
        emit(':');
        builder.appendChild(id, build(val));
      }
      const end = emit('}').end;
      builder.setSpan(id, start, end);
      return id;
    }
    const span = emit('null');
    return builder.addScalar(ScalarSubKind.Null, span.start, span.end);
  };

  const rootId = build(value);
  const sourceBytes = encoder.encode(pieces.join(''));
  const finished = builder.finish(rootId);
  return new DocStore({
    tape: finished.tape,
    rootId: finished.rootId,
    sourceBytes,
    keys,
  });
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function valueIdForKey(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): NodeId {
  const pair = mappingPairsOf(reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) {
    throw new Error(`Missing mapping key "${key}"`);
  }
  return pair.valueId;
}

function nodeSelection(ids: readonly NodeId[]): NodeSelection {
  const first = must(ids[0], 'selection first node');
  const last = must(ids[ids.length - 1], 'selection last node');
  return {
    type: 'nodes',
    anchorId: first,
    focusId: last,
    nodeIds: ids.slice(),
  };
}

function makeMatch(
  reader: DocReader,
  nodeId: NodeId,
  matchKind: 'key' | 'value' | 'jsonpath' = 'value',
): JsonSearchMatch {
  return {
    nodeId,
    path: computeJsonPath(reader, nodeId),
    matchKind,
    preview: '',
  };
}

// ---------------------------------------------------------------------------
// 1. view-state
// ---------------------------------------------------------------------------

describe('view-state folding, clear & JSON Pointer persistence', () => {
  it('re-exports VIEW_KEY_COLLAPSED with identical identity', () => {
    expect(LENS_VIEW_KEY_COLLAPSED).toBe(CONTRACT_VIEW_KEY_COLLAPSED);
    expect(LENS_VIEW_KEY_COLLAPSED).toBe('json.collapsed');
  });

  it('tracks collapsed state with sparse pruning, no-op suppression and destructured toggling', () => {
    const store = createStoreFromValue({ a: 1 });
    const nodeId = store.reader.rootId;
    const view = createJsonViewStateStore();
    let notifications = 0;
    const dispose = view.subscribe(() => {
      notifications += 1;
    });

    expect(view.isCollapsed(nodeId)).toBe(false);
    expect(view.get(nodeId)).toBeUndefined();

    const startVersion = view.version;
    view.setCollapsed(nodeId, false);
    expect(view.version).toBe(startVersion);
    expect(notifications).toBe(0);
    expect(view.get(nodeId)).toBeUndefined();

    view.setCollapsed(nodeId, true);
    expect(view.isCollapsed(nodeId)).toBe(true);
    expect(view.get(nodeId)).toEqual({ collapsed: true });
    expect(notifications).toBe(1);
    expect(view.version).toBe(startVersion + 1);

    const collapsedVersion = view.version;
    view.setCollapsed(nodeId, true);
    expect(view.version).toBe(collapsedVersion);
    expect(notifications).toBe(1);

    view.setCollapsed(nodeId, false);
    expect(view.isCollapsed(nodeId)).toBe(false);
    expect(view.get(nodeId)).toBeUndefined();
    expect(notifications).toBe(2);
    expect(view.version).toBe(collapsedVersion + 1);

    // Prune only the collapsed flag while preserving other fields.
    view.setLensMode(nodeId, 'block');
    view.setCollapsed(nodeId, true);
    view.setCollapsed(nodeId, false);
    expect(view.get(nodeId)).toEqual({ lensMode: 'block' });

    // Destructured methods work without a `this` binding.
    const { isCollapsed, toggleCollapsed } = view;
    expect(isCollapsed(nodeId)).toBe(false);
    expect(toggleCollapsed(nodeId)).toBe(true);
    expect(isCollapsed(nodeId)).toBe(true);
    expect(toggleCollapsed(nodeId)).toBe(false);
    expect(isCollapsed(nodeId)).toBe(false);
    expect(view.get(nodeId)).toEqual({ lensMode: 'block' });
    dispose();
  });

  it('foldAll folds nested non-empty containers in a single notification and skips empties', () => {
    const store = createStoreFromValue({
      a: { b: { c: 1 }, empty: {} },
      arr: [1, [2, 3], [], { x: 1 }],
      emptyObj: {},
      emptyArr: [],
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const aId = valueIdForKey(reader, rootId, 'a');
    const bId = valueIdForKey(reader, aId, 'b');
    const nestedEmptyId = valueIdForKey(reader, aId, 'empty');
    const arrId = valueIdForKey(reader, rootId, 'arr');
    const emptyObjId = valueIdForKey(reader, rootId, 'emptyObj');
    const emptyArrId = valueIdForKey(reader, rootId, 'emptyArr');
    const arrKids = childIdsOf(reader, arrId);
    const innerArrId = must(arrKids[1], 'inner array');
    const objInArrId = must(arrKids[3], 'object in array');

    const view = createJsonViewStateStore();
    let notifications = 0;
    view.subscribe(() => {
      notifications += 1;
    });
    const v0 = view.version;
    view.foldAll(reader);
    expect(notifications).toBe(1);
    expect(view.version).toBe(v0 + 1);
    expect(view.isCollapsed(rootId)).toBe(false);
    expect(view.isCollapsed(aId)).toBe(true);
    expect(view.isCollapsed(bId)).toBe(true);
    expect(view.isCollapsed(arrId)).toBe(true);
    expect(view.isCollapsed(innerArrId)).toBe(true);
    expect(view.isCollapsed(objInArrId)).toBe(true);
    expect(view.isCollapsed(nestedEmptyId)).toBe(false);
    expect(view.isCollapsed(emptyObjId)).toBe(false);
    expect(view.isCollapsed(emptyArrId)).toBe(false);
    expect(view.get(nestedEmptyId)).toBeUndefined();
    expect(view.get(emptyObjId)).toBeUndefined();
    expect(view.get(emptyArrId)).toBeUndefined();

    const foldedVersion = view.version;
    view.foldAll(reader);
    expect(notifications).toBe(1);
    expect(view.version).toBe(foldedVersion);
  });

  it('foldAll with minDepth 0 folds the root too', () => {
    const store = createStoreFromValue({ a: { b: 1 }, arr: [1, 2] });
    const reader = store.reader;
    const rootId = reader.rootId;
    const view = createJsonViewStateStore();
    let notifications = 0;
    view.subscribe(() => {
      notifications += 1;
    });
    view.foldAll(reader, 0);
    expect(notifications).toBe(1);
    expect(view.isCollapsed(rootId)).toBe(true);
    expect(view.isCollapsed(valueIdForKey(reader, rootId, 'a'))).toBe(true);
    expect(view.isCollapsed(valueIdForKey(reader, rootId, 'arr'))).toBe(true);
  });

  it('unfoldAll clears collapsed, preserves other state, prunes empty entries with single notification', () => {
    const store = createStoreFromValue({ a: 1, b: 2, c: 3, d: 4 });
    const reader = store.reader;
    const rootId = reader.rootId;
    const aId = valueIdForKey(reader, rootId, 'a');
    const bId = valueIdForKey(reader, rootId, 'b');
    const cId = valueIdForKey(reader, rootId, 'c');
    const dId = valueIdForKey(reader, rootId, 'd');

    const view = createJsonViewStateStore();
    view.setLensMode(aId, 'block');
    view.setCollapsed(aId, true);
    view.setCollapsed(bId, true);
    view.setMatrixColumns(cId, 5);
    view.setCollapsed(cId, true);
    view.updateTableConfig(dId, () => ({
      showSummaryRow: true,
      columnAggregations: { a: 'sum' },
    }));
    view.setCollapsed(dId, true);

    let notifications = 0;
    view.subscribe(() => {
      notifications += 1;
    });
    const v0 = view.version;
    view.unfoldAll();
    expect(notifications).toBe(1);
    expect(view.version).toBe(v0 + 1);
    expect(view.isCollapsed(aId)).toBe(false);
    expect(view.isCollapsed(bId)).toBe(false);
    expect(view.isCollapsed(cId)).toBe(false);
    expect(view.isCollapsed(dId)).toBe(false);
    expect(view.get(aId)).toEqual({ lensMode: 'block' });
    expect(view.get(bId)).toBeUndefined();
    expect(view.get(cId)).toEqual({ matrixColumns: 5 });
    expect(view.get(dId)).toEqual({
      tableConfig: {
        columnAggregations: { a: 'sum' },
        showSummaryRow: true,
      },
    });

    const v1 = view.version;
    view.unfoldAll();
    expect(notifications).toBe(1);
    expect(view.version).toBe(v1);
  });

  it('clear empties the store with one notification and is silent when already empty', () => {
    const store = createStoreFromValue({ a: 1, b: 2 });
    const reader = store.reader;
    const rootId = reader.rootId;
    const aId = valueIdForKey(reader, rootId, 'a');
    const bId = valueIdForKey(reader, rootId, 'b');
    const view = createJsonViewStateStore();
    view.setCollapsed(aId, true);
    view.setLensMode(aId, 'block');
    view.setCollapsed(bId, true);

    let notifications = 0;
    view.subscribe(() => {
      notifications += 1;
    });
    const v0 = view.version;
    view.clear();
    expect(notifications).toBe(1);
    expect(view.version).toBe(v0 + 1);
    expect(view.get(aId)).toBeUndefined();
    expect(view.get(bId)).toBeUndefined();

    const v1 = view.version;
    view.clear();
    expect(notifications).toBe(1);
    expect(view.version).toBe(v1);
  });

  it('round-trips view state via RFC 6901 JSON Pointers across separately built DocStores', () => {
    const doc = {
      items: [{ name: 'zero' }, { name: 'one' }],
      'a/b~c': { nested: 1 },
      other: 2,
    };
    const storeA = createStoreFromValue(doc);
    const readerA = storeA.reader;
    const rootA = readerA.rootId;
    const itemsA = valueIdForKey(readerA, rootA, 'items');
    const item0A = must(childIdsOf(readerA, itemsA)[0], 'item 0 A');
    const escapedA = valueIdForKey(readerA, rootA, 'a/b~c');

    const viewA = createJsonViewStateStore();
    viewA.setCollapsed(rootA, true);
    viewA.setLensMode(rootA, 'table');
    viewA.setMatrixColumns(rootA, 4);
    viewA.updateTableConfig(rootA, () => ({
      columnAggregations: { score: 'avg', name: 'non-empty' },
      showSummaryRow: true,
    }));
    viewA.setCollapsed(item0A, true);
    viewA.setLensMode(escapedA, 'block');

    const snapshot = viewA.exportByPointer(readerA);
    expect(Object.keys(snapshot).sort()).toEqual(
      ['', '/a~1b~0c', '/items/0'].sort(),
    );
    expect(snapshot['']).toEqual({
      lensMode: 'table',
      matrixColumns: 4,
      collapsed: true,
      tableConfig: {
        columnAggregations: { score: 'avg', name: 'non-empty' },
        showSummaryRow: true,
      },
    });
    expect(snapshot['/items/0']).toEqual({ collapsed: true });
    expect(snapshot['/a~1b~0c']).toEqual({ lensMode: 'block' });

    // Different key order in store B changes node IDs; pointers still resolve.
    const storeB = createStoreFromValue({
      other: 2,
      'a/b~c': { nested: 1 },
      items: [{ name: 'zero' }, { name: 'one' }],
    });
    const readerB = storeB.reader;
    const rootB = readerB.rootId;
    const itemsB = valueIdForKey(readerB, rootB, 'items');
    const item0B = must(childIdsOf(readerB, itemsB)[0], 'item 0 B');
    const escapedB = valueIdForKey(readerB, rootB, 'a/b~c');

    const viewB = createJsonViewStateStore();
    let notifications = 0;
    viewB.subscribe(() => {
      notifications += 1;
    });
    const b0 = viewB.version;
    viewB.importByPointer(readerB, snapshot);
    expect(notifications).toBe(1);
    expect(viewB.version).toBe(b0 + 1);
    expect(viewB.get(rootB)).toEqual(snapshot['']);
    expect(viewB.isCollapsed(rootB)).toBe(true);
    expect(viewB.get(rootB)?.lensMode).toBe('table');
    expect(viewB.get(rootB)?.matrixColumns).toBe(4);
    expect(viewB.get(rootB)?.tableConfig?.columnAggregations).toEqual({
      score: 'avg',
      name: 'non-empty',
    });
    expect(viewB.get(rootB)?.tableConfig?.showSummaryRow).toBe(true);
    expect(viewB.get(item0B)).toEqual({ collapsed: true });
    expect(viewB.get(escapedB)).toEqual({ lensMode: 'block' });

    // Dead / missing / malformed pointers are ignored while the valid entry
    // still produces a single notification.
    const viewC = createJsonViewStateStore();
    let notificationsC = 0;
    viewC.subscribe(() => {
      notificationsC += 1;
    });
    viewC.importByPointer(readerB, {
      '/missing': { collapsed: true },
      'not-a-pointer': { collapsed: true },
      '/items/99': { collapsed: true },
      '/items/not-an-index': { collapsed: true },
      '/a~2b': { collapsed: true },
      '/items/0': { collapsed: true },
    });
    expect(notificationsC).toBe(1);
    expect(viewC.isCollapsed(item0B)).toBe(true);
    expect(Object.keys(viewC.exportByPointer(readerB))).toEqual(['/items/0']);
  });
});

// ---------------------------------------------------------------------------
// 2. block-lens P0 perf gates, folding & booleanPill
// ---------------------------------------------------------------------------

describe('block-lens P0 perf gates, folding & booleanPill', () => {
  it('exposes folding metadata and collapsed summaries for containers and tables', () => {
    // Non-empty mapping.
    const mappingStore = createStoreFromValue({ a: 1, b: 2, c: 3 });
    const mappingReader = mappingStore.reader;
    const mappingRoot = mappingReader.rootId;
    const mappingView = createJsonViewStateStore();
    mappingView.setCollapsed(mappingRoot, true);
    const mappingDesc = createJsonNodeDescriber({ viewState: mappingView })(
      mappingReader,
      mappingRoot,
    );
    expect(mappingDesc).toMatchObject({
      nodeId: mappingRoot,
      decor: 'fold-chevron',
      container: 'kv-grid',
      collapsible: true,
      collapsed: true,
      collapsedSummary: '{ 3 keys }',
      collapsedPreview: 'a, b, c',
    });
    const expandedMapping = createJsonNodeDescriber()(
      mappingReader,
      mappingRoot,
    );
    expect(expandedMapping.decor).toBe('hint-bar');
    expect(expandedMapping.collapsible).toBe(true);
    expect(expandedMapping.collapsed).toBeUndefined();

    // Non-empty sequence.
    const seqStore = createStoreFromValue([1, 2, 3, 4]);
    const seqReader = seqStore.reader;
    const seqRoot = seqReader.rootId;
    const seqView = createJsonViewStateStore();
    seqView.setCollapsed(seqRoot, true);
    expect(
      createJsonNodeDescriber({ viewState: seqView })(seqReader, seqRoot),
    ).toMatchObject({
      nodeId: seqRoot,
      decor: 'fold-chevron',
      container: 'matrix-grid',
      collapsible: true,
      collapsed: true,
      collapsedSummary: '[ 4 items ]',
      collapsedPreview: '1, 2, 3…',
    });

    // Collapsed object-array table.
    const arrTableStore = createStoreFromValue([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const arrTableReader = arrTableStore.reader;
    const arrTableRoot = arrTableReader.rootId;
    const arrTableView = createJsonViewStateStore();
    arrTableView.setCollapsed(arrTableRoot, true);
    expect(
      createJsonNodeDescriber({ viewState: arrTableView })(
        arrTableReader,
        arrTableRoot,
      ),
    ).toMatchObject({
      nodeId: arrTableRoot,
      decor: 'fold-chevron',
      container: 'data-table',
      collapsible: true,
      collapsed: true,
      collapsedSummary: '⊞ 2 rows · 2 cols',
      collapsedPreview: 'a, b',
    });

    // Collapsed homogeneous-map table (includes synthetic Key column).
    const mapTableStore = createStoreFromValue({
      r1: { a: 1 },
      r2: { a: 2 },
      r3: { a: 3 },
    });
    const mapTableReader = mapTableStore.reader;
    const mapTableRoot = mapTableReader.rootId;
    const mapTableView = createJsonViewStateStore();
    mapTableView.setCollapsed(mapTableRoot, true);
    expect(
      createJsonNodeDescriber({ viewState: mapTableView })(
        mapTableReader,
        mapTableRoot,
      ),
    ).toMatchObject({
      nodeId: mapTableRoot,
      decor: 'fold-chevron',
      container: 'data-table',
      collapsible: true,
      collapsed: true,
      collapsedSummary: '⊞ 3 rows · 2 cols',
      collapsedPreview: 'Key, a',
    });

    // Empty {} and [] are never collapsible.
    const emptyStore = createStoreFromValue({ e: {}, a: [] });
    const emptyReader = emptyStore.reader;
    const emptyRoot = emptyReader.rootId;
    const emptyObjId = valueIdForKey(emptyReader, emptyRoot, 'e');
    const emptyArrId = valueIdForKey(emptyReader, emptyRoot, 'a');
    const describe = createJsonNodeDescriber();
    const emptyObjDesc = describe(emptyReader, emptyObjId);
    expect(emptyObjDesc.collapsible).toBeUndefined();
    expect(emptyObjDesc.collapsed).toBeUndefined();
    const emptyArrDesc = describe(emptyReader, emptyArrId);
    expect(emptyArrDesc.collapsible).toBeUndefined();
    expect(emptyArrDesc.collapsed).toBeUndefined();

    const emptyView = createJsonViewStateStore();
    emptyView.setCollapsed(emptyObjId, true);
    emptyView.setCollapsed(emptyArrId, true);
    const describeWithEmptyView = createJsonNodeDescriber({
      viewState: emptyView,
    });
    expect(describeWithEmptyView(emptyReader, emptyObjId).collapsible).toBeUndefined();
    expect(describeWithEmptyView(emptyReader, emptyArrId).collapsible).toBeUndefined();
  });

  it('produces rich bounded collapsed previews for 2D matrices, jagged matrices, singular counts, tables, and multiline strings', () => {
    // 9x9 rectangular multiplication table.
    const grid9x9 = Array.from({ length: 9 }, (_, r) =>
      Array.from({ length: 9 }, (_, c) => (r + 1) * (c + 1)),
    );
    const matrixStore = createStoreFromValue(grid9x9);
    const matrixView = createJsonViewStateStore();
    matrixView.setCollapsed(matrixStore.reader.rootId, true);
    const matrixDesc = createJsonNodeDescriber({ viewState: matrixView })(
      matrixStore.reader,
      matrixStore.reader.rootId,
    );
    expect(matrixDesc).toMatchObject({
      decor: 'fold-chevron',
      container: 'matrix-grid',
      collapsed: true,
      collapsedSummary: '[ 9×9 ]',
      collapsedPreview: '1, 2, 3 … 81',
    });
    expect(matrixDesc.scalableRight).toBeUndefined();

    // Jagged 2D matrix.
    const jaggedStore = createStoreFromValue([
      [1, 2],
      [3, 4, 5],
    ]);
    const jaggedView = createJsonViewStateStore();
    jaggedView.setCollapsed(jaggedStore.reader.rootId, true);
    expect(
      createJsonNodeDescriber({ viewState: jaggedView })(
        jaggedStore.reader,
        jaggedStore.reader.rootId,
      ),
    ).toMatchObject({
      decor: 'fold-chevron',
      collapsedSummary: '[ 2×3 max ]',
      collapsedPreview: '1, 2 … 5',
    });

    // Array with empty child array is not treated as a non-empty 2D matrix.
    const emptySubStore = createStoreFromValue([[], [1]]);
    const emptySubView = createJsonViewStateStore();
    emptySubView.setCollapsed(emptySubStore.reader.rootId, true);
    expect(
      createJsonNodeDescriber({ viewState: emptySubView })(
        emptySubStore.reader,
        emptySubStore.reader.rootId,
      ),
    ).toMatchObject({
      decor: 'fold-chevron',
      collapsedSummary: '[ 2 items ]',
      collapsedPreview: '[], [1]',
    });

    // Singular key & singular item + scalar previews.
    const singularStore = createStoreFromValue({
      oneObj: { solo: 1 },
      oneArr: ['TypeTree'],
      bools: [true, false],
      words: ['TypeTree', 'vNext', 'oklch', 'extra'],
      multiline: ['first line\nsecond line', 'tab\there'],
    });
    const singularView = createJsonViewStateStore();
    const sReader = singularStore.reader;
    for (const k of ['oneObj', 'oneArr', 'bools', 'words', 'multiline']) {
      singularView.setCollapsed(valueIdForKey(sReader, sReader.rootId, k), true);
    }
    const describeSingular = createJsonNodeDescriber({ viewState: singularView });
    expect(
      describeSingular(sReader, valueIdForKey(sReader, sReader.rootId, 'oneObj')),
    ).toMatchObject({
      decor: 'fold-chevron',
      collapsedSummary: '{ 1 key }',
      collapsedPreview: 'solo',
    });
    expect(
      describeSingular(sReader, valueIdForKey(sReader, sReader.rootId, 'oneArr')),
    ).toMatchObject({
      decor: 'fold-chevron',
      collapsedSummary: '[ 1 item ]',
      collapsedPreview: '"TypeTree"',
    });
    expect(
      describeSingular(sReader, valueIdForKey(sReader, sReader.rootId, 'bools')),
    ).toMatchObject({
      decor: 'fold-chevron',
      collapsedSummary: '[ 2 items ]',
      collapsedPreview: 'true, false',
    });
    expect(
      describeSingular(sReader, valueIdForKey(sReader, sReader.rootId, 'words')),
    ).toMatchObject({
      decor: 'fold-chevron',
      collapsedSummary: '[ 4 items ]',
      collapsedPreview: '"TypeTree", "vNext", "oklch"…',
    });
    const multilineDesc = describeSingular(
      sReader,
      valueIdForKey(sReader, sReader.rootId, 'multiline'),
    );
    expect(multilineDesc.collapsedPreview).toBeDefined();
    expect(multilineDesc.collapsedPreview).not.toMatch(/[\r\n\t]/);
    expect([...(multilineDesc.collapsedPreview ?? '')].length).toBeLessThanOrEqual(40);

    // Table with 5 data columns + extra column excludes _extra and caps preview.
    const servicesStore = createStoreFromValue([
      { id: 'svc-0', service: 'gateway', status: 'healthy', latencyMs: 12, tier: 'edge' },
      { id: 'svc-1', service: 'auth', status: 'healthy', latencyMs: 24, tier: 'core', canary: true },
    ]);
    const servicesView = createJsonViewStateStore();
    servicesView.setCollapsed(servicesStore.reader.rootId, true);
    const servicesDesc = createJsonNodeDescriber({
      viewState: servicesView,
      schemaColumnsResolver: () => ['id', 'service', 'status', 'latencyMs', 'tier'],
    })(servicesStore.reader, servicesStore.reader.rootId);
    expect(servicesDesc).toMatchObject({
      decor: 'fold-chevron',
      container: 'data-table',
      collapsed: true,
      collapsedSummary: '⊞ 2 rows · 5 cols',
      collapsedPreview: 'id, service, status, latencyMs…',
    });

    // Very long object keys are single-line sanitized and capped to <= 40 chars with ellipsis.
    const longKeysStore = createStoreFromValue({
      superLongConfigurationPropertyNameOne: 1,
      anotherExtremelyLongPropertyKeyTwo: 2,
      thirdKey: 3,
      fourthKey: 4,
      fifthKey: 5,
    });
    const longKeysView = createJsonViewStateStore();
    longKeysView.setCollapsed(longKeysStore.reader.rootId, true);
    const longKeysDesc = createJsonNodeDescriber({ viewState: longKeysView })(
      longKeysStore.reader,
      longKeysStore.reader.rootId,
    );
    expect(longKeysDesc.collapsedSummary).toBe('{ 5 keys }');
    expect(longKeysDesc.collapsedPreview).toBeDefined();
    expect(longKeysDesc.collapsedPreview?.endsWith('…')).toBe(true);
    expect([...(longKeysDesc.collapsedPreview ?? '')].length).toBeLessThanOrEqual(40);
  });

  it('collapsed containers produce foldRect and short-circuit child layout in LayoutArena.compute', () => {
    const store = createStoreFromValue({ obj: { x: 1, y: 2 }, arr: [1, 2, 3] });
    const reader = store.reader;
    const rootId = reader.rootId;
    const objId = valueIdForKey(reader, rootId, 'obj');
    const xId = valueIdForKey(reader, objId, 'x');
    const yId = valueIdForKey(reader, objId, 'y');

    const view = createJsonViewStateStore();
    view.setCollapsed(objId, true);
    const arena = new LayoutArena();
    arena.compute(reader, createJsonNodeDescriber({ viewState: view }), {
      store,
    });

    expect(arena.getBox(objId)).toBeDefined();
    const objExtras = arena.getExtras(objId);
    expect(objExtras?.foldRect).toBeDefined();
    expect(objExtras?.isCollapsed).toBe(true);
    expect(arena.getChildren(objId)).toHaveLength(0);
    expect(arena.getBox(xId)).toBeUndefined();
    expect(arena.getBox(yId)).toBeUndefined();
    expect(arena.getExtras(rootId)?.foldRect).toBeDefined();
    expect(arena.getExtras(rootId)?.isCollapsed).toBeUndefined();

    // Collapsing the root short-circuits all child layout.
    view.setCollapsed(rootId, true);
    arena.compute(reader, createJsonNodeDescriber({ viewState: view }), {
      store,
    });
    expect(arena.getBox(rootId)).toBeDefined();
    expect(arena.getExtras(rootId)?.foldRect).toBeDefined();
    expect(arena.getExtras(rootId)?.isCollapsed).toBe(true);
    expect(arena.getBox(objId)).toBeUndefined();
  });

  it('marks boolean scalars with booleanPill unless a widgetResolver overrides them', () => {
    const store = createStoreFromValue({ t: true, f: false });
    const reader = store.reader;
    const rootId = reader.rootId;
    const tId = valueIdForKey(reader, rootId, 't');
    const fId = valueIdForKey(reader, rootId, 'f');

    const describe = createJsonNodeDescriber();
    expect(describe(reader, tId)).toMatchObject({
      text: 'true',
      booleanPill: true,
    });
    expect(describe(reader, fId)).toMatchObject({
      text: 'false',
      booleanPill: true,
    });

    const overridden = createJsonNodeDescriber({
      widgetResolver: (_reader, nodeId) => {
        if (nodeId === tId) return 'slot-true';
        if (nodeId === fId) return 'slot-false';
        return undefined;
      },
    });
    const tDesc = overridden(reader, tId);
    expect(tDesc.domSlotId).toBe('slot-true');
    expect(tDesc.booleanPill).toBeUndefined();
    const fDesc = overridden(reader, fId);
    expect(fDesc.domSlotId).toBe('slot-false');
    expect(fDesc.booleanPill).toBeUndefined();
  });

  it('P0 Perf Gate 1: widgetResolver is only called for non-key scalar nodes during full layout', () => {
    const store = createStoreFromValue({
      scalarN: 42,
      scalarS: 'hello',
      scalarB: true,
      nested: { innerNum: 7, innerStr: 'x', deep: { flag: false } },
      list: [1, 2, 'three', false],
      objTable: [
        { id: 1, name: 'a' },
        { id: 2, name: 'b' },
      ],
      mapTable: {
        r1: { id: 1, name: 'a' },
        r2: { id: 2, name: 'b' },
      },
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const scalarNId = valueIdForKey(reader, rootId, 'scalarN');
    const scalarSId = valueIdForKey(reader, rootId, 'scalarS');
    const scalarBId = valueIdForKey(reader, rootId, 'scalarB');
    const nestedId = valueIdForKey(reader, rootId, 'nested');
    const innerNumId = valueIdForKey(reader, nestedId, 'innerNum');
    const innerStrId = valueIdForKey(reader, nestedId, 'innerStr');
    const deepId = valueIdForKey(reader, nestedId, 'deep');
    const deepFlagId = valueIdForKey(reader, deepId, 'flag');
    const listId = valueIdForKey(reader, rootId, 'list');
    const listKids = childIdsOf(reader, listId);
    const objTableId = valueIdForKey(reader, rootId, 'objTable');
    const mapTableId = valueIdForKey(reader, rootId, 'mapTable');
    const expectedScalarCalls = [
      scalarNId,
      scalarSId,
      scalarBId,
      innerNumId,
      innerStrId,
      deepFlagId,
      ...listKids,
    ];

    const calls: NodeId[] = [];
    const describer = createJsonNodeDescriber({
      widgetResolver: (_reader, nodeId) => {
        calls.push(nodeId);
        return undefined;
      },
    });
    const arena = new LayoutArena();
    arena.compute(reader, describer, { store });

    expect(calls.length).toBeGreaterThan(0);
    for (const nodeId of calls) {
      // Never called for Mapping, Sequence or FLAG_IS_KEY nodes.
      expect(reader.kind(nodeId)).toBe(NodeKind.Scalar);
      expect((reader.flags(nodeId) & FLAG_IS_KEY) === 0).toBe(true);
    }
    for (const nodeId of expectedScalarCalls) {
      expect(calls).toContain(nodeId);
    }
    expect(calls).not.toContain(rootId);
    expect(calls).not.toContain(nestedId);
    expect(calls).not.toContain(listId);
    expect(calls).not.toContain(objTableId);
    expect(calls).not.toContain(mapTableId);
  });

  it('P0 Perf Gate 2: schemaColumnsResolver is called only on tabular nodes during full layout', () => {
    const store = createStoreFromValue({
      blockObj: { x: 1, y: 'a' },
      matrixArr: [1, 2, 3],
      objTable: [
        { id: 1, name: 'a' },
        { id: 2, name: 'b' },
      ],
      mapTable: {
        r1: { id: 1, name: 'a' },
        r2: { id: 2, name: 'b' },
      },
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const blockObjId = valueIdForKey(reader, rootId, 'blockObj');
    const matrixArrId = valueIdForKey(reader, rootId, 'matrixArr');
    const objTableId = valueIdForKey(reader, rootId, 'objTable');
    const mapTableId = valueIdForKey(reader, rootId, 'mapTable');

    const calls: NodeId[] = [];
    const describer = createJsonNodeDescriber({
      schemaColumnsResolver: (_reader, nodeId) => {
        calls.push(nodeId);
        return ['id', 'name'];
      },
    });
    const arena = new LayoutArena();
    arena.compute(reader, describer, { store });

    expect(calls).toHaveLength(2);
    expect(new Set(calls)).toEqual(new Set([objTableId, mapTableId]));
    for (const nodeId of calls) {
      expect([objTableId, mapTableId]).toContain(nodeId);
    }
    expect(calls).not.toContain(rootId);
    expect(calls).not.toContain(blockObjId);
    expect(calls).not.toContain(matrixArrId);
  });

  it('honors showTableSummaryRow and per-table config.showSummaryRow overrides', () => {
    const store = createStoreFromValue([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;

    const defaultDesc = createJsonNodeDescriber()(reader, rootId);
    expect(defaultDesc.container).toBe('data-table');
    expect(defaultDesc.tableMeta?.footerSummary).toBeUndefined();

    const withSummary = createJsonNodeDescriber({
      showTableSummaryRow: true,
    })(reader, rootId);
    expect(withSummary.tableMeta?.footerSummary?.a?.text).toBe('Σ 4');
    expect(withSummary.tableMeta?.footerSummary?.b?.text).toBe('Σ 6');
    expect(withSummary.tableMeta?.footerHeight).toBeUndefined();

    const view = createJsonViewStateStore();
    view.updateTableConfig(rootId, (prev) => ({
      ...prev,
      showSummaryRow: true,
    }));
    const configTrue = createJsonNodeDescriber({
      viewState: view,
      showTableSummaryRow: false,
    })(reader, rootId);
    expect(configTrue.tableMeta?.footerSummary?.a?.text).toBe('Σ 4');

    view.updateTableConfig(rootId, (prev) => ({
      ...prev,
      showSummaryRow: false,
    }));
    const configFalse = createJsonNodeDescriber({
      viewState: view,
      showTableSummaryRow: true,
    })(reader, rootId);
    expect(configFalse.tableMeta?.footerSummary).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 3. tabular-summary
// ---------------------------------------------------------------------------

describe('tabular-summary BigInt-safe aggregations', () => {
  it('defines NEXT_AGG_CYCLE and cycles numeric/non-numeric modes with invalid fallback', () => {
    expect(NEXT_AGG_CYCLE).toEqual([
      'none',
      'count',
      'non-empty',
      'sum',
      'avg',
      'min',
      'max',
    ]);

    let numericMode: TableAggMode | undefined = undefined;
    const numericSequence: TableAggMode[] = [];
    for (let i = 0; i < 8; i++) {
      numericMode = cycleTableAggMode(numericMode, true);
      numericSequence.push(numericMode);
    }
    expect(numericSequence).toEqual([
      'sum',
      'avg',
      'min',
      'max',
      'count',
      'non-empty',
      'none',
      'sum',
    ]);
    expect(cycleTableAggMode('none', true)).toBe('sum');

    let nonNumericMode: TableAggMode | undefined = undefined;
    const nonNumericSequence: TableAggMode[] = [];
    for (let i = 0; i < 4; i++) {
      nonNumericMode = cycleTableAggMode(nonNumericMode, false);
      nonNumericSequence.push(nonNumericMode);
    }
    expect(nonNumericSequence).toEqual([
      'non-empty',
      'count',
      'none',
      'non-empty',
    ]);
    expect(cycleTableAggMode('none', false)).toBe('non-empty');

    expect(cycleTableAggMode('bogus' as TableAggMode, true)).toBe('sum');
    expect(cycleTableAggMode('bogus' as TableAggMode, false)).toBe('non-empty');
    expect(cycleTableAggMode('avg', false)).toBe('non-empty');
  });

  it('chooses default column aggregations by key name and numeric ratio', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      _id: `id-${i}`,
      uuid: `u-${i}`,
      $key: `k-${i}`,
      mostly: i < 7 ? i + 1 : `s${i}`,
      below: i < 6 ? i + 1 : `s${i}`,
      text: `v${i}`,
      empty: i % 2 === 0 ? null : '',
    }));
    const store = createStoreFromValue(rows);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rowIds = childIdsOf(reader, rootId);

    expect(defaultColumnAggMode(reader, rowIds, '$key', true)).toBe('count');
    expect(defaultColumnAggMode(reader, rowIds, '$key', false)).toBe('count');
    expect(defaultColumnAggMode(reader, rowIds, 'id', false)).toBe('count');
    expect(defaultColumnAggMode(reader, rowIds, '_id', false)).toBe('count');
    expect(defaultColumnAggMode(reader, rowIds, 'uuid', false)).toBe('count');
    expect(defaultColumnAggMode(reader, rowIds, 'mostly', false)).toBe('sum');
    expect(defaultColumnAggMode(reader, rowIds, 'below', false)).toBe(
      'non-empty',
    );
    expect(defaultColumnAggMode(reader, rowIds, 'text', false)).toBe(
      'non-empty',
    );
    expect(defaultColumnAggMode(reader, rowIds, 'empty', false)).toBe(
      'non-empty',
    );
  });

  it('computes numeric, float, count, non-empty, none and non-numeric summaries', () => {
    const numericStore = createStoreFromValue([{ n: 1 }, { n: 2 }, { n: 3 }]);
    const nr = numericStore.reader;
    const nMeta = buildJsonDataTableMeta(nr, nr.rootId);
    const modeText = (mode: TableAggMode): string | undefined =>
      computeTableFooterSummary(nr, nMeta, {
        columnAggregations: { n: mode },
      }).n?.text;

    expect(modeText('sum')).toBe('Σ 6');
    expect(modeText('avg')).toBe('μ 2');
    expect(modeText('min')).toBe('↓ 1');
    expect(modeText('max')).toBe('↑ 3');
    expect(modeText('count')).toBe('3 rows');
    expect(modeText('non-empty')).toBe('3/3');
    expect(modeText('none')).toBe('—');
    expect(computeTableFooterSummary(nr, nMeta).n?.text).toBe('Σ 6');

    // Numeric aggregation on a non-numeric column yields an em dash.
    const stringStore = createStoreFromValue([{ s: 'a' }, { s: 'b' }]);
    const sr = stringStore.reader;
    const sMeta = buildJsonDataTableMeta(sr, sr.rootId);
    const stringFooter = computeTableFooterSummary(sr, sMeta, {
      columnAggregations: { s: 'sum' },
    });
    expect(stringFooter.s?.text).toBe('—');
    expect(stringFooter.s?.hue).toBe('neutral');

    // Float hygiene: 0.1 + 0.2 -> 0.3 (not 0.30000000000000004).
    const floatStore = createStoreFromValue([{ f: 0.1 }, { f: 0.2 }]);
    const fr = floatStore.reader;
    const fMeta = buildJsonDataTableMeta(fr, fr.rootId);
    expect(
      computeTableFooterSummary(fr, fMeta, {
        columnAggregations: { f: 'sum' },
      }).f?.text,
    ).toBe('Σ 0.3');
    expect(
      computeTableFooterSummary(fr, fMeta, {
        columnAggregations: { f: 'avg' },
      }).f?.text,
    ).toBe('μ 0.15');

    // Non-empty treats ghosts, null and "" as empty while 0/false are non-empty.
    const nonEmptyStore = createStoreFromValue([
      { a: 0, b: false, c: '', d: null, e: 'keep', g: 'only-here' },
      { a: 0, b: false, c: '', d: null, e: '' },
      { a: 0, b: false, c: '', d: null, e: 'yes' },
    ]);
    const er = nonEmptyStore.reader;
    const eRoot = er.rootId;
    const eMeta = buildJsonDataTableMeta(er, eRoot);
    const nonEmptyFooter = computeTableFooterSummary(er, eMeta, {
      columnAggregations: {
        a: 'non-empty',
        b: 'non-empty',
        c: 'non-empty',
        d: 'non-empty',
        e: 'non-empty',
        g: 'non-empty',
      },
    });
    expect(nonEmptyFooter.a?.text).toBe('3/3');
    expect(nonEmptyFooter.b?.text).toBe('3/3');
    expect(nonEmptyFooter.c?.text).toBe('0/3');
    expect(nonEmptyFooter.d?.text).toBe('0/3');
    expect(nonEmptyFooter.e?.text).toBe('2/3');
    expect(nonEmptyFooter.g?.text).toBe('1/3');
    const countFooter = computeTableFooterSummary(er, eMeta, {
      columnAggregations: { g: 'count' },
    });
    expect(countFooter.g?.text).toBe('3 rows');
    const noneFooter = computeTableFooterSummary(er, eMeta, {
      columnAggregations: { e: 'none' },
    });
    expect(noneFooter.e?.text).toBe('—');
  });

  it('computes exact BigInt sum, min, max and average without precision loss', () => {
    const store = createStoreFromValue([
      { n: 9007199254740993n },
      { n: 9007199254740995n },
      { n: 9007199254740997n },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const meta = buildJsonDataTableMeta(reader, rootId);
    const aggText = (mode: TableAggMode): string | undefined =>
      computeTableFooterSummary(reader, meta, {
        columnAggregations: { n: mode },
      }).n?.text;

    expect(aggText('sum')).toBe('Σ 27021597764222985');
    expect(aggText('min')).toBe('↓ 9007199254740993');
    expect(aggText('max')).toBe('↑ 9007199254740997');
    expect(aggText('avg')).toBe('μ 9007199254740995');
  });

  it('formats half-fractional and negative BigInt averages and promotes safe-int sum overflow', () => {
    const halfStore = createStoreFromValue([
      { n: 9007199254740993n },
      { n: 9007199254740994n },
    ]);
    const hr = halfStore.reader;
    const hMeta = buildJsonDataTableMeta(hr, hr.rootId);
    expect(
      computeTableFooterSummary(hr, hMeta, {
        columnAggregations: { n: 'avg' },
      }).n?.text,
    ).toBe('μ 9007199254740993.5');

    const negativeStore = createStoreFromValue([
      { n: -9007199254740993n },
      { n: -9007199254740994n },
    ]);
    const ngr = negativeStore.reader;
    const ngMeta = buildJsonDataTableMeta(ngr, ngr.rootId);
    expect(
      computeTableFooterSummary(ngr, ngMeta, {
        columnAggregations: { n: 'avg' },
      }).n?.text,
    ).toBe('μ -9007199254740993.5');

    const overflowStore = createStoreFromValue([
      { n: 5000000000000000 },
      { n: 5000000000000001 },
    ]);
    const or = overflowStore.reader;
    const oMeta = buildJsonDataTableMeta(or, or.rootId);
    expect(
      computeTableFooterSummary(or, oMeta, {
        columnAggregations: { n: 'sum' },
      }).n?.text,
    ).toBe('Σ 10000000000000001');
  });

  it('summarizes map $key columns and excludes the _extra column', () => {
    const store = createStoreFromValue({
      alpha: { v: 1, extra: 'x' },
      '': { v: 2 },
      beta: { v: 3, extra: 'y', more: 1 },
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const meta = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['v'],
    });
    expect(meta.columns.some((col) => col.key === TABLE_MAP_KEY_COL)).toBe(
      true,
    );
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(true);

    const footer = computeTableFooterSummary(reader, meta);
    expect(Object.keys(footer)).toEqual([TABLE_MAP_KEY_COL, 'v']);
    expect(footer[TABLE_MAP_KEY_COL]?.text).toBe('3 rows');
    expect(footer.v?.text).toBe('Σ 6');
    expect(footer[TABLE_EXTRA_COL]).toBeUndefined();

    const nonEmptyFooter = computeTableFooterSummary(reader, meta, {
      columnAggregations: { [TABLE_MAP_KEY_COL]: 'non-empty' },
    });
    expect(nonEmptyFooter[TABLE_MAP_KEY_COL]?.text).toBe('2/3');
  });
});

// ---------------------------------------------------------------------------
// 4. tabular-export
// ---------------------------------------------------------------------------

describe('tabular-export CSV / TSV / Markdown / JSON', () => {
  it('exports RFC 4180 CSV with exact BigInt digits, full strings, ghost cells and no _extra', () => {
    const store = createStoreFromValue([
      {
        id: 1,
        text: 'a,b',
        quoted: 'say "hi"',
        multi: 'line1\nline2',
        crlf: 'x\r\ny',
        big: 9007199254740993n,
        long: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD',
        extra: 'ignored',
      },
      {
        id: 2,
        text: 'plain',
        quoted: 'ok',
        multi: 'm',
        crlf: 'c',
        big: 9007199254740992n,
        long: 'tail',
      },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const meta = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: [
        'id',
        'text',
        'quoted',
        'multi',
        'crlf',
        'big',
        'long',
        'ghost',
      ],
    });
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(true);

    const expected = [
      'id,text,quoted,multi,crlf,big,long,ghost',
      '1,"a,b","say ""hi""","line1\nline2","x\r\ny",9007199254740993,abcdefghijklmnopqrstuvwxyz0123456789ABCD,',
      '2,plain,ok,m,c,9007199254740992,tail,',
    ].join('\n');
    expect(exportTableToCsv(reader, meta)).toBe(expected);
  });

  it('exports the map $key column with title Key in CSV', () => {
    const store = createStoreFromValue({ alpha: { v: 1 }, beta: { v: 2 } });
    const reader = store.reader;
    const meta = buildJsonDataTableMeta(reader, reader.rootId);
    expect(meta.columns[0]?.key).toBe(TABLE_MAP_KEY_COL);
    expect(meta.columns[0]?.title).toBe('Key');
    expect(exportTableToCsv(reader, meta)).toBe('Key,v\nalpha,1\nbeta,2');
  });

  it('exports sanitized TSV with header and excludes _extra', () => {
    const store = createStoreFromValue([
      {
        a: 'tab\there',
        b: 'line1\nline2',
        c: 'cr\rhere',
        d: 'crlf\r\nhere',
        e: 42,
        extra: 'x',
      },
      { a: 'ok', b: 'ok', c: 'ok', d: 'ok', e: 43 },
    ]);
    const reader = store.reader;
    const meta = buildJsonDataTableMeta(reader, reader.rootId, {
      schemaColumns: ['a', 'b', 'c', 'd', 'e'],
    });
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(true);
    expect(exportTableToTsv(reader, meta)).toBe(
      [
        'a\tb\tc\td\te',
        'tab here\tline1 line2\tcr here\tcrlf here\t42',
        'ok\tok\tok\tok\t43',
      ].join('\n'),
    );
  });

  it('exports GFM markdown with alignment, escaping and excludes _extra', () => {
    const store = createStoreFromValue([
      { name: 'a|b', value: 1, note: 'line1\nline2', extra: 'x' },
      { name: 'plain', value: 2, note: 'ok' },
    ]);
    const reader = store.reader;
    const meta = buildJsonDataTableMeta(reader, reader.rootId, {
      schemaColumns: ['name', 'value', 'note'],
    });
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(true);
    expect(exportTableToMarkdown(reader, meta)).toBe(
      [
        '| name | value | note |',
        '| --- | ---: | --- |',
        '| a\\|b | 1 | line1<br>line2 |',
        '| plain | 2 | ok |',
      ].join('\n'),
    );
  });

  it('exports pretty JSON respecting filter, sort, column order, ghost omission and map $key', () => {
    const store = createStoreFromValue([
      { name: 'two', value: 2, extra: 'x' },
      { name: 'three', value: 3 },
      { name: 'ten' },
      { name: 'one', value: 1 },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const config: JsonTableConfig = {
      columnOrder: ['value', 'name'],
      sort: { colKey: 'value', dir: 'desc' },
      filter: { colKey: 'name', query: 't' },
    };
    const meta = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['name', 'value'],
      config,
    });
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(true);
    expect(
      meta.columns.filter((col) => !col.isExtra).map((col) => col.key),
    ).toEqual(['value', 'name']);

    const expectedRows = [
      { value: 3, name: 'three' },
      { value: 2, name: 'two' },
      { name: 'ten' },
    ];
    const jsonText = exportTableToJson(reader, meta);
    expect(jsonText).toBe(JSON.stringify(expectedRows, null, 2));
    expect(JSON.parse(jsonText)).toEqual(expectedRows);

    const mapStore = createStoreFromValue({
      alpha: { v: 1 },
      beta: { v: 2 },
    });
    const mapReader = mapStore.reader;
    const mapMeta = buildJsonDataTableMeta(mapReader, mapReader.rootId);
    const mapExpected = [
      { $key: 'alpha', v: 1 },
      { $key: 'beta', v: 2 },
    ];
    expect(exportTableToJson(mapReader, mapMeta)).toBe(
      JSON.stringify(mapExpected, null, 2),
    );
  });
});

// ---------------------------------------------------------------------------
// 5. buildInsertTableRowTransaction
// ---------------------------------------------------------------------------

describe('buildInsertTableRowTransaction', () => {
  it('inserts object-array rows with inferred typed defaults, selectionAfter and atomic undo/redo', () => {
    const store = createStoreFromValue([
      { num: 10, flag: true, str: 'hi', arr: [1, 2], obj: { x: 1 } },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const before = materializeJsonValue(reader, rootId);

    const result = buildInsertTableRowTransaction(store, rootId);
    expect(result).not.toBeNull();
    if (result === null) throw new Error('Expected insert row transaction');
    expect(result.tx.label).toBe('Insert table row');
    expect(result.tx.origin).toBe('json.table.insertRow');

    store.dispatch(result.tx);
    const expectedAfter = [
      { num: 10, flag: true, str: 'hi', arr: [1, 2], obj: { x: 1 } },
      { num: 0, flag: false, str: '', arr: [], obj: {} },
    ];
    expect(materializeJsonValue(reader, rootId)).toEqual(expectedAfter);
    expect(materializeJsonValue(reader, result.newRowId)).toEqual({
      num: 0,
      flag: false,
      str: '',
      arr: [],
      obj: {},
    });
    expect(reader.exists(result.firstCellId)).toBe(true);
    expect(result.tx.selectionAfter).toEqual({
      type: 'nodes',
      anchorId: result.firstCellId,
      focusId: result.firstCellId,
      nodeIds: [result.firstCellId],
    });
    expect(validateSelection(reader, result.tx.selectionAfter ?? null)).toBe(
      true,
    );
    expect(store.selection.peek()).toEqual(result.tx.selectionAfter);
    expect(materializeJsonValue(reader, result.firstCellId)).toBe(0);

    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual(before);
    expect(store.history.redo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual(expectedAfter);
  });

  it('supports afterRowId, explicit columns and defaultRow overrides', () => {
    const store = createStoreFromValue([
      { a: 1, b: 'x' },
      { a: 2, b: 'y' },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);
    const row0 = must(rows[0], 'row 0');
    const before = materializeJsonValue(reader, rootId);

    const result = buildInsertTableRowTransaction(store, rootId, {
      afterRowId: row0,
      columns: ['b', 'a'],
      defaultRow: { a: 9, b: 'custom', extra: true },
    });
    expect(result).not.toBeNull();
    if (result === null) throw new Error('Expected insert row transaction');
    expect(result.tx.steps).toHaveLength(1);

    store.dispatch(result.tx);
    const expectedAfter = [
      { a: 1, b: 'x' },
      { b: 'custom', a: 9, extra: true },
      { a: 2, b: 'y' },
    ];
    expect(materializeJsonValue(reader, rootId)).toEqual(expectedAfter);
    expect(materializeJsonValue(reader, result.newRowId)).toEqual({
      b: 'custom',
      a: 9,
      extra: true,
    });
    expect(materializeJsonValue(reader, result.firstCellId)).toBe('custom');
    expect(validateSelection(reader, result.tx.selectionAfter ?? null)).toBe(
      true,
    );
    expect(store.selection.peek()).toEqual(result.tx.selectionAfter);

    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual(before);
    expect(store.history.redo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual(expectedAfter);

    // defaultRow without explicit columns uses the defaultRow keys directly.
    const defaultOnlyStore = createStoreFromValue([{ a: 1 }]);
    const defaultOnlyReader = defaultOnlyStore.reader;
    const defaultOnlyRoot = defaultOnlyReader.rootId;
    const defaultOnly = buildInsertTableRowTransaction(
      defaultOnlyStore,
      defaultOnlyRoot,
      { defaultRow: { z: 'only', n: 5 } },
    );
    expect(defaultOnly).not.toBeNull();
    if (defaultOnly === null) throw new Error('Expected default-only insert');
    defaultOnlyStore.dispatch(defaultOnly.tx);
    expect(materializeJsonValue(defaultOnlyReader, defaultOnlyRoot)).toEqual([
      { a: 1 },
      { z: 'only', n: 5 },
    ]);
  });

  it('inserts homogeneous-map rows with unique row_N keys, afterRowId and atomic undo/redo', () => {
    const store = createStoreFromValue({ row_2: { a: 1, b: 'x' } });
    const reader = store.reader;
    const rootId = reader.rootId;
    const before = materializeJsonValue(reader, rootId);

    const result = buildInsertTableRowTransaction(store, rootId);
    expect(result).not.toBeNull();
    if (result === null) throw new Error('Expected map insert transaction');

    store.dispatch(result.tx);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'row_2',
      'row_3',
    ]);
    expect(materializeJsonValue(reader, result.newRowId)).toEqual({
      a: 0,
      b: '',
    });
    expect(validateSelection(reader, result.tx.selectionAfter ?? null)).toBe(
      true,
    );
    expect(result.tx.selectionAfter).toEqual({
      type: 'nodes',
      anchorId: result.firstCellId,
      focusId: result.firstCellId,
      nodeIds: [result.firstCellId],
    });
    expect(store.selection.peek()).toEqual(result.tx.selectionAfter);
    expect(materializeJsonValue(reader, result.firstCellId)).toBe(0);

    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual(before);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'row_2',
    ]);
    expect(store.history.redo(1)).toBe(true);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'row_2',
      'row_3',
    ]);
  });

  it('deduplicates mapRowKey and inserts the key + Mapping pair after afterRowId', () => {
    const store = createStoreFromValue({
      first: { a: 1, b: 'x' },
      user: { a: 2, b: 'y' },
      second: { a: 3, b: 'z' },
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const pairs = mappingPairsOf(reader, rootId);
    const firstPair = must(pairs[0], 'first map pair');
    const before = materializeJsonValue(reader, rootId);

    const result = buildInsertTableRowTransaction(store, rootId, {
      afterRowId: firstPair.valueId,
      mapRowKey: 'user',
    });
    expect(result).not.toBeNull();
    if (result === null) throw new Error('Expected deduped map insert');
    expect(result.tx.steps).toHaveLength(1);

    store.dispatch(result.tx);
    const expectedKeyOrder = ['first', 'user_1', 'user', 'second'];
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual(
      expectedKeyOrder,
    );
    expect(materializeJsonValue(reader, result.newRowId)).toEqual({
      a: 0,
      b: '',
    });
    expect(validateSelection(reader, result.tx.selectionAfter ?? null)).toBe(
      true,
    );
    expect(result.tx.selectionAfter).toEqual({
      type: 'nodes',
      anchorId: result.firstCellId,
      focusId: result.firstCellId,
      nodeIds: [result.firstCellId],
    });
    expect(store.selection.peek()).toEqual(result.tx.selectionAfter);

    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual(before);
    expect(store.history.redo(1)).toBe(true);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual(
      expectedKeyOrder,
    );
  });

  it('returns null for invalid or scalar tableId', () => {
    const store = createStoreFromValue({ x: 1 });
    const reader = store.reader;
    const rootId = reader.rootId;
    const scalarId = valueIdForKey(reader, rootId, 'x');
    expect(buildInsertTableRowTransaction(store, NONE_ID)).toBeNull();
    expect(buildInsertTableRowTransaction(store, scalarId)).toBeNull();
    expect(buildInsertTableRowTransaction(store, store.allocId())).toBeNull();

    const scalarStore = createStoreFromValue(42);
    expect(
      buildInsertTableRowTransaction(scalarStore, scalarStore.reader.rootId),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6. buildReplaceMatchesTransaction
// ---------------------------------------------------------------------------

describe('buildReplaceMatchesTransaction', () => {
  it('builds single and Replace All transactions with labels, origin, history and atomic undo', () => {
    const singleStore = createStoreFromValue({ a: 'foo' });
    const sr = singleStore.reader;
    const singleRoot = sr.rootId;
    const singleVal = valueIdForKey(sr, singleRoot, 'a');
    const single = buildReplaceMatchesTransaction(
      singleStore,
      [makeMatch(sr, singleVal)],
      { query: 'foo', replacement: 'bar' },
    );
    expect(single.tx).not.toBeNull();
    expect(single.replacedCount).toBe(1);
    expect(single.skippedCount).toBe(0);
    expect(single.error).toBeUndefined();
    expect(single.tx?.label).toBe('Replace');
    expect(single.tx?.origin).toBe('json.replace');
    expect(single.tx?.addToHistory).toBe(true);
    singleStore.dispatch(must(single.tx, 'single replace tx'));
    expect(materializeJsonValue(sr, singleRoot)).toEqual({ a: 'bar' });
    expect(singleStore.history.undoCount).toBe(1);
    expect(singleStore.history.undo(1)).toBe(true);
    expect(materializeJsonValue(sr, singleRoot)).toEqual({ a: 'foo' });

    const allStore = createStoreFromValue({ a: 'foo', b: 'xfoo', c: 1 });
    const ar = allStore.reader;
    const allRoot = ar.rootId;
    const aVal = valueIdForKey(ar, allRoot, 'a');
    const bVal = valueIdForKey(ar, allRoot, 'b');
    const cVal = valueIdForKey(ar, allRoot, 'c');
    const before = materializeJsonValue(ar, allRoot);
    const all = buildReplaceMatchesTransaction(
      allStore,
      [makeMatch(ar, aVal), makeMatch(ar, bVal), makeMatch(ar, cVal)],
      { query: 'foo', replacement: 'bar' },
    );
    expect(all.tx).not.toBeNull();
    expect(all.replacedCount).toBe(2);
    expect(all.skippedCount).toBe(1);
    expect(all.tx?.label).toBe('Replace (2)');
    expect(all.tx?.origin).toBe('json.replace');
    expect(all.tx?.addToHistory).toBe(true);
    expect(allStore.history.undoCount).toBe(0);
    allStore.dispatch(must(all.tx, 'replace all tx'));
    expect(materializeJsonValue(ar, allRoot)).toEqual({
      a: 'bar',
      b: 'xbar',
      c: 1,
    });
    expect(allStore.history.undoCount).toBe(1);
    expect(allStore.history.undo(1)).toBe(true);
    expect(materializeJsonValue(ar, allRoot)).toEqual(before);
  });

  it('performs literal substring replace with case sensitivity and literal $ strings', () => {
    const sensitiveStore = createStoreFromValue({ s: 'foo Foo FOO' });
    const sr = sensitiveStore.reader;
    const sVal = valueIdForKey(sr, sr.rootId, 's');
    const sensitive = buildReplaceMatchesTransaction(
      sensitiveStore,
      [makeMatch(sr, sVal)],
      { query: 'foo', replacement: 'bar', caseSensitive: true },
    );
    sensitiveStore.dispatch(must(sensitive.tx, 'case-sensitive replace'));
    expect(materializeJsonValue(sr, sr.rootId)).toEqual({
      s: 'bar Foo FOO',
    });

    const insensitiveStore = createStoreFromValue({ s: 'foo Foo FOO' });
    const ir = insensitiveStore.reader;
    const iVal = valueIdForKey(ir, ir.rootId, 's');
    const insensitive = buildReplaceMatchesTransaction(
      insensitiveStore,
      [makeMatch(ir, iVal)],
      { query: 'foo', replacement: 'bar', caseSensitive: false },
    );
    insensitiveStore.dispatch(must(insensitive.tx, 'case-insensitive replace'));
    expect(materializeJsonValue(ir, ir.rootId)).toEqual({
      s: 'bar bar bar',
    });

    const literalStore = createStoreFromValue({ s: 'abc' });
    const lr = literalStore.reader;
    const lVal = valueIdForKey(lr, lr.rootId, 's');
    const literal = buildReplaceMatchesTransaction(
      literalStore,
      [makeMatch(lr, lVal)],
      { query: 'b', replacement: '$1-$&' },
    );
    literalStore.dispatch(must(literal.tx, 'literal replacement'));
    expect(materializeJsonValue(lr, lr.rootId)).toEqual({
      s: 'a$1-$&c',
    });
  });

  it('supports regex capture-group replacement and returns errors for invalid regex', () => {
    const store = createStoreFromValue({ s: 'user_42 user_7' });
    const r = store.reader;
    const sVal = valueIdForKey(r, r.rootId, 's');
    const result = buildReplaceMatchesTransaction(store, [makeMatch(r, sVal)], {
      query: 'user_(\\d+)',
      replacement: 'id-$1',
      regex: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.replacedCount).toBe(1);
    store.dispatch(must(result.tx, 'regex replace'));
    expect(materializeJsonValue(r, r.rootId)).toEqual({
      s: 'id-42 id-7',
    });

    const invalidStore = createStoreFromValue({ s: 'abc' });
    const ir = invalidStore.reader;
    const iVal = valueIdForKey(ir, ir.rootId, 's');
    const invalid = buildReplaceMatchesTransaction(
      invalidStore,
      [makeMatch(ir, iVal)],
      { query: '(', replacement: 'x', regex: true },
    );
    expect(invalid.tx).toBeNull();
    expect(typeof invalid.error).toBe('string');
    expect(invalid.error?.length ?? 0).toBeGreaterThan(0);
    expect(invalid.replacedCount).toBe(0);
    expect(invalid.skippedCount).toBe(0);
    expect(materializeJsonValue(ir, ir.rootId)).toEqual({ s: 'abc' });
  });

  it('preserves scalar types by default and falls back to strings for non-numeric replacements', () => {
    const numberStore = createStoreFromValue({ n: 42 });
    const nr = numberStore.reader;
    const nVal = valueIdForKey(nr, nr.rootId, 'n');
    const numRes = buildReplaceMatchesTransaction(
      numberStore,
      [makeMatch(nr, nVal)],
      { query: '42', replacement: '43' },
    );
    numberStore.dispatch(must(numRes.tx, 'number replace'));
    expect(nr.subKind(nVal)).toBe(ScalarSubKind.Number);
    expect(readJsonNumberRaw(nr, nVal)).toBe('43');

    const bigStore = createStoreFromValue({ b: 9007199254740993n });
    const br = bigStore.reader;
    const bVal = valueIdForKey(br, br.rootId, 'b');
    const bigRes = buildReplaceMatchesTransaction(
      bigStore,
      [makeMatch(br, bVal)],
      {
        query: '9007199254740993',
        replacement: '9007199254740995',
      },
    );
    bigStore.dispatch(must(bigRes.tx, 'bigint replace'));
    expect(br.subKind(bVal)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(br, bVal)).toBe('9007199254740995');

    const boolNullStore = createStoreFromValue({ flag: true, nil: null });
    const bnReader = boolNullStore.reader;
    const flagVal = valueIdForKey(bnReader, bnReader.rootId, 'flag');
    const nilVal = valueIdForKey(bnReader, bnReader.rootId, 'nil');
    const boolRes = buildReplaceMatchesTransaction(
      boolNullStore,
      [makeMatch(bnReader, flagVal)],
      { query: 'true', replacement: 'false' },
    );
    boolNullStore.dispatch(must(boolRes.tx, 'bool replace'));
    expect(bnReader.subKind(flagVal)).toBe(ScalarSubKind.BoolFalse);
    const nullRes = buildReplaceMatchesTransaction(
      boolNullStore,
      [makeMatch(bnReader, nilVal)],
      { query: 'null', replacement: 'true' },
    );
    boolNullStore.dispatch(must(nullRes.tx, 'null replace'));
    expect(bnReader.subKind(nilVal)).toBe(ScalarSubKind.BoolTrue);

    const fallbackStore = createStoreFromValue({ n: 42 });
    const fr = fallbackStore.reader;
    const fVal = valueIdForKey(fr, fr.rootId, 'n');
    const fallback = buildReplaceMatchesTransaction(
      fallbackStore,
      [makeMatch(fr, fVal)],
      { query: '42', replacement: '42px' },
    );
    fallbackStore.dispatch(must(fallback.tx, 'fallback replace'));
    expect(fr.subKind(fVal)).toBe(ScalarSubKind.String);
    expect(readJsonString(fr, fVal)).toBe('42px');
    expect(fr.rawText(fVal)).toBe('"42px"');
  });

  it('converts numbers to strings when preserveType is false', () => {
    const store = createStoreFromValue({ n: 42 });
    const r = store.reader;
    const nVal = valueIdForKey(r, r.rootId, 'n');
    const result = buildReplaceMatchesTransaction(store, [makeMatch(r, nVal)], {
      query: '42',
      replacement: '43',
      preserveType: false,
    });
    store.dispatch(must(result.tx, 'preserveType false replace'));
    expect(r.subKind(nVal)).toBe(ScalarSubKind.String);
    expect(readJsonString(r, nVal)).toBe('43');
    expect(r.rawText(nVal)).toBe('"43"');
  });

  it('respects keys/values/all scopes, deduplicates node IDs and skips containers/non-matches', () => {
    const makeDoc = () => {
      const store = createStoreFromValue({ oldkey: 'oldval', keep: 1 });
      const reader = store.reader;
      const rootId = reader.rootId;
      const pair = must(mappingPairsOf(reader, rootId)[0], 'oldkey pair');
      const matches = [
        makeMatch(reader, pair.keyId, 'key'),
        makeMatch(reader, pair.valueId, 'value'),
      ];
      return { store, reader, rootId, matches };
    };

    const keysDoc = makeDoc();
    const keysRes = buildReplaceMatchesTransaction(
      keysDoc.store,
      keysDoc.matches,
      { query: 'old', replacement: 'new', scope: 'keys' },
    );
    expect(keysRes.replacedCount).toBe(1);
    expect(keysRes.skippedCount).toBe(1);
    keysDoc.store.dispatch(must(keysRes.tx, 'scope keys'));
    expect(
      materializeJsonValue(keysDoc.reader, keysDoc.rootId),
    ).toEqual({ newkey: 'oldval', keep: 1 });

    const valuesDoc = makeDoc();
    const valuesRes = buildReplaceMatchesTransaction(
      valuesDoc.store,
      valuesDoc.matches,
      { query: 'old', replacement: 'new', scope: 'values' },
    );
    expect(valuesRes.replacedCount).toBe(1);
    expect(valuesRes.skippedCount).toBe(1);
    valuesDoc.store.dispatch(must(valuesRes.tx, 'scope values'));
    expect(
      materializeJsonValue(valuesDoc.reader, valuesDoc.rootId),
    ).toEqual({ oldkey: 'newval', keep: 1 });

    const allDoc = makeDoc();
    const allRes = buildReplaceMatchesTransaction(
      allDoc.store,
      allDoc.matches,
      { query: 'old', replacement: 'new', scope: 'all' },
    );
    expect(allRes.replacedCount).toBe(2);
    expect(allRes.skippedCount).toBe(0);
    allDoc.store.dispatch(must(allRes.tx, 'scope all'));
    expect(
      materializeJsonValue(allDoc.reader, allDoc.rootId),
    ).toEqual({ newkey: 'newval', keep: 1 });

    // Duplicate node IDs are processed once.
    const dupStore = createStoreFromValue({ oldkey: 'oldval' });
    const dr = dupStore.reader;
    const dRoot = dr.rootId;
    const dPair = must(mappingPairsOf(dr, dRoot)[0], 'dup pair');
    const dupMatch = makeMatch(dr, dPair.keyId, 'key');
    const dupRes = buildReplaceMatchesTransaction(
      dupStore,
      [dupMatch, dupMatch, dupMatch],
      { query: 'old', replacement: 'new' },
    );
    expect(dupRes.replacedCount).toBe(1);
    expect(dupRes.skippedCount).toBe(0);
    expect(dupRes.tx?.steps).toHaveLength(1);
    dupStore.dispatch(must(dupRes.tx, 'dup replace'));
    expect(materializeJsonValue(dr, dRoot)).toEqual({ newkey: 'oldval' });

    // Containers and non-matching scalars are skipped.
    const skipStore = createStoreFromValue({
      match: 'needle',
      miss: 'haystack',
      nested: { x: 'needle' },
    });
    const sr = skipStore.reader;
    const sRoot = sr.rootId;
    const matchVal = valueIdForKey(sr, sRoot, 'match');
    const missVal = valueIdForKey(sr, sRoot, 'miss');
    const nestedId = valueIdForKey(sr, sRoot, 'nested');
    const skipRes = buildReplaceMatchesTransaction(
      skipStore,
      [
        makeMatch(sr, sRoot),
        makeMatch(sr, matchVal),
        makeMatch(sr, missVal),
        makeMatch(sr, nestedId),
      ],
      { query: 'needle', replacement: 'found' },
    );
    expect(skipRes.replacedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(3);
    expect(skipRes.tx?.steps).toHaveLength(1);
    skipStore.dispatch(must(skipRes.tx, 'skip mixed replace'));
    expect(materializeJsonValue(sr, sRoot)).toEqual({
      match: 'found',
      miss: 'haystack',
      nested: { x: 'needle' },
    });
  });
});

// ---------------------------------------------------------------------------
// 7. dryRunJsTransform
// ---------------------------------------------------------------------------

describe('dryRunJsTransform', () => {
  it('previews valid expressions on node and CellSelection targets', () => {
    const nodeStore = createStoreFromValue({ a: 1, b: 2, c: 3 });
    const nr = nodeStore.reader;
    const nRoot = nr.rootId;
    const ids = [
      valueIdForKey(nr, nRoot, 'a'),
      valueIdForKey(nr, nRoot, 'b'),
      valueIdForKey(nr, nRoot, 'c'),
    ];
    const nodeResult = dryRunJsTransform(nr, nodeSelection(ids), 'v * 10');
    expect(nodeResult.ok).toBe(true);
    expect(nodeResult.totalTargets).toBe(3);
    expect(nodeResult.changedCount).toBe(3);
    expect(nodeResult.samples).toHaveLength(3);
    expect(nodeResult.compileError).toBeUndefined();
    expect(nodeResult.samples[0]).toMatchObject({
      nodeId: ids[0],
      path: '$.a',
      before: '1',
      after: '10',
      changed: true,
    });
    expect(nodeResult.samples.map((sample) => sample.before)).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(nodeResult.samples.map((sample) => sample.after)).toEqual([
      '10',
      '20',
      '30',
    ]);

    const cellStore = createStoreFromValue([
      { n: 1, m: 2 },
      { n: 3, m: 4 },
    ]);
    const cr = cellStore.reader;
    const cRoot = cr.rootId;
    const rows = childIdsOf(cr, cRoot);
    const cellSelection: CellSelection = {
      type: 'cells',
      containerId: cRoot,
      anchor: { rowId: must(rows[0], 'row 0'), colKey: 'n' },
      focus: { rowId: must(rows[1], 'row 1'), colKey: 'n' },
    };
    const cellResult = dryRunJsTransform(cr, cellSelection, 'v + 1');
    expect(cellResult.ok).toBe(true);
    expect(cellResult.totalTargets).toBe(2);
    expect(cellResult.changedCount).toBe(2);
    expect(cellResult.samples).toHaveLength(2);
    expect(cellResult.samples.map((sample) => sample.path)).toEqual([
      '$[0].n',
      '$[1].n',
    ]);
    expect(cellResult.samples.map((sample) => sample.after)).toEqual([
      '2',
      '4',
    ]);
  });

  it('reports zero changes for an identity expression', () => {
    const store = createStoreFromValue({ a: 1, b: 2 });
    const reader = store.reader;
    const rootId = reader.rootId;
    const ids = [
      valueIdForKey(reader, rootId, 'a'),
      valueIdForKey(reader, rootId, 'b'),
    ];
    const result = dryRunJsTransform(reader, nodeSelection(ids), 'v');
    expect(result.ok).toBe(true);
    expect(result.totalTargets).toBe(2);
    expect(result.changedCount).toBe(0);
    expect(result.samples).toHaveLength(2);
    for (const sample of result.samples) {
      expect(sample.changed).toBe(false);
      expect(sample.after).toBe(sample.before);
    }
  });

  it('truncates samples to maxSamples while reporting totalTargets', () => {
    const store = createStoreFromValue([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const ids = childIdsOf(reader, rootId);
    expect(ids).toHaveLength(10);

    const result = dryRunJsTransform(reader, nodeSelection(ids), 'v + 1', 3);
    expect(result.ok).toBe(true);
    expect(result.totalTargets).toBe(10);
    expect(result.samples).toHaveLength(3);
    expect(result.changedCount).toBe(3);
    expect(result.samples.map((sample) => sample.nodeId)).toEqual(
      ids.slice(0, 3),
    );
    expect(result.samples.map((sample) => sample.after)).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  it('keeps the original before preview for mutating expressions with zero store mutations', () => {
    const store = createStoreFromValue({ item: { x: 1, y: 2 } });
    const reader = store.reader;
    const rootId = reader.rootId;
    const itemId = valueIdForKey(reader, rootId, 'item');
    const revBefore = store.rev;
    const snapshotBefore = materializeJsonValue(reader, rootId);

    const result = dryRunJsTransform(
      reader,
      nodeSelection([itemId]),
      'v.x = 999; return v;',
    );
    expect(result.ok).toBe(true);
    expect(result.totalTargets).toBe(1);
    expect(result.changedCount).toBe(1);
    expect(result.samples).toHaveLength(1);
    const sample = must(result.samples[0], 'mutation sample');
    expect(sample.before).toBe('{"x":1,"y":2}');
    expect(sample.after).toBe('{"x":999,"y":2}');
    expect(sample.changed).toBe(true);

    expect(store.rev).toBe(revBefore);
    expect(materializeJsonValue(reader, rootId)).toEqual({
      item: { x: 1, y: 2 },
    });
    expect(materializeJsonValue(reader, rootId)).toEqual(snapshotBefore);
    expect(store.history.undoCount).toBe(0);
  });

  it('reports syntax and runtime errors without mutating the store', () => {
    const store = createStoreFromValue({ a: 1 });
    const reader = store.reader;
    const rootId = reader.rootId;
    const aId = valueIdForKey(reader, rootId, 'a');
    const selection: SemanticSelection = nodeSelection([aId]);
    const revBefore = store.rev;
    const snapshotBefore = materializeJsonValue(reader, rootId);

    const syntax = dryRunJsTransform(reader, selection, 'v *');
    expect(syntax.ok).toBe(false);
    expect(typeof syntax.compileError).toBe('string');
    expect((syntax.compileError ?? '').length).toBeGreaterThan(0);
    expect(syntax.samples).toEqual([]);
    expect(syntax.totalTargets).toBe(1);
    expect(syntax.changedCount).toBe(0);

    const runtime = dryRunJsTransform(reader, selection, 'v.missing.deep');
    expect(runtime.ok).toBe(false);
    expect(runtime.compileError).toBeUndefined();
    expect(runtime.samples).toHaveLength(1);
    const sample = must(runtime.samples[0], 'runtime sample');
    expect(typeof sample.error).toBe('string');
    expect((sample.error ?? '').length).toBeGreaterThan(0);
    expect(sample.changed).toBe(false);
    expect(sample.before).toBe('1');
    expect(sample.after).toBe('');
    expect(runtime.totalTargets).toBe(1);
    expect(runtime.changedCount).toBe(0);

    expect(store.rev).toBe(revBefore);
    expect(materializeJsonValue(reader, rootId)).toEqual(snapshotBefore);
    expect(store.history.undoCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 8. 5,000-row performance benchmark
// ---------------------------------------------------------------------------

describe('5,000-row performance benchmark', () => {
  it('stays under 150 ms and lazily computes extras and exact footer totals', () => {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5000; i++) {
      const row: Record<string, unknown> = {
        id: i,
        score: i,
        name: i % 1000 === 0 ? null : `row-${i}`,
        active: i % 2 === 0,
        price: i % 10,
        tag: i % 10 === 0 ? '' : `tag-${i}`,
      };
      if (i === 1234) {
        row.extraA = 'a';
        row.extraB = 'b';
      }
      if (i === 4321) {
        row.extraC = 'c';
      }
      rows.push(row);
    }
    const store = createStoreFromValue(rows, 70000);
    const reader = store.reader;
    const rootId = reader.rootId;

    const started = performance.now();
    const kind = detectTabularKind(reader, rootId);
    const meta = buildJsonDataTableMeta(reader, rootId, {
      includeSummaryRow: true,
    });
    const visibleRows = meta.rowIds.slice(0, 50);
    for (const rowId of visibleRows) {
      for (const col of meta.columns) {
        meta.getCellText?.(rowId, col.key);
      }
      meta.getExtraCount?.(rowId);
    }
    const elapsedMs = performance.now() - started;
    const footer = computeTableFooterSummary(reader, meta);

    expect(kind).toBe('object-array');
    expect(elapsedMs).toBeLessThan(150);
    expect(meta.totalRows).toBe(5000);
    expect(meta.rowIds).toHaveLength(5000);
    expect(meta.extraCounts).toBeUndefined();
    expect(meta.columns.some((col) => col.key === TABLE_EXTRA_COL)).toBe(false);

    const row0 = must(meta.rowIds[0], 'row 0');
    const row1234 = must(meta.rowIds[1234], 'row 1234');
    const row4321 = must(meta.rowIds[4321], 'row 4321');
    expect(meta.getExtraCount?.(row0)).toBe(0);
    expect(meta.getExtraCount?.(row1234)).toBe(2);
    expect(meta.getExtraCount?.(row4321)).toBe(1);
    expect(meta.getCellText?.(row0, 'id')).toBe('0');
    expect(meta.getCellText?.(row0, 'name')).toBe('null');
    expect(meta.getCellText?.(row0, 'active')).toBe('true');
    expect(meta.getCellText?.(row0, 'tag')).toBe('');

    expect(meta.footerSummary).toBeDefined();
    expect(meta.footerHeight).toBeUndefined();
    expect(meta.footerSummary?.['id']?.text).toBe('5000 rows');
    expect(meta.footerSummary?.['score']?.text).toBe('Σ 12497500');
    expect(meta.footerSummary?.['name']?.text).toBe('4995/5000');
    expect(meta.footerSummary?.['active']?.text).toBe('5000/5000');
    expect(meta.footerSummary?.['price']?.text).toBe('Σ 22500');
    expect(meta.footerSummary?.['tag']?.text).toBe('4500/5000');

    expect(footer['id']?.text).toBe('5000 rows');
    expect(footer['score']?.text).toBe('Σ 12497500');
    expect(footer['name']?.text).toBe('4995/5000');
    expect(footer['active']?.text).toBe('5000/5000');
    expect(footer['price']?.text).toBe('Σ 22500');
    expect(footer['tag']?.text).toBe('4500/5000');
  });
});

// ---------------------------------------------------------------------------
// 9. Semantic DataTable cell hues + null default schema
// ---------------------------------------------------------------------------

describe('semantic DataTable cell hues', () => {
  it('maps scalar, container, ghost, extra and homogeneous-map key cells', () => {
    const store = createStoreFromValue([
      {
        num: 1,
        big: 9007199254740993n,
        str: 'alpha',
        truth: true,
        falsity: false,
        nul: null,
        obj: { a: 1 },
        arr: [1, 2],
      },
      {
        num: 2,
        big: 2n,
        str: 'beta',
        truth: false,
        falsity: true,
        nul: null,
        obj: { b: 2 },
        arr: [3],
      },
    ]);
    const reader = store.reader;
    const meta = buildJsonDataTableMeta(reader, reader.rootId);
    const row0 = must(meta.rowIds[0], 'row 0');

    expect(meta.getCellHue(row0, 'num')).toBe('green');
    expect(meta.getCellHue(row0, 'big')).toBe('green');
    expect(meta.getCellHue(row0, 'str')).toBe('amber');
    expect(meta.getCellHue(row0, 'truth')).toBe('blue');
    expect(meta.getCellHue(row0, 'falsity')).toBe('blue');
    expect(meta.getCellHue(row0, 'nul')).toBe('neutral');
    expect(meta.getCellHue(row0, 'obj')).toBe('cyan');
    expect(meta.getCellHue(row0, 'arr')).toBe('purple');
    expect(meta.getCellHue(row0, 'ghost')).toBe('neutral');
    expect(meta.getCellHue(row0, TABLE_EXTRA_COL)).toBe('neutral');

    const mapStore = createStoreFromValue({
      alpha: { x: 1, y: 2 },
      beta: { x: 3, y: 4 },
    });
    const mapReader = mapStore.reader;
    const mapMeta = buildJsonDataTableMeta(mapReader, mapReader.rootId);
    const mapRow = must(mapMeta.rowIds[0], 'map row');
    expect(mapMeta.getCellHue(mapRow, TABLE_MAP_KEY_COL)).toBe('cyan');
    expect(mapMeta.getCellHue(mapRow, 'x')).toBe('green');
  });

  it('maps Error nodes to red', () => {
    const parsed = parseJsoncWithMeta(
      encoder.encode('[{ "a": 1, "b": 2 }, { "a": 3, "b": tru }]'),
    );
    expect(parsed.meta.errorNodeIds.length).toBeGreaterThanOrEqual(1);
    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    );
    const meta = buildJsonDataTableMeta(store.reader, store.reader.rootId);
    const row1 = must(meta.rowIds[1], 'row 1');
    expect(meta.getCellHue(row1, 'b')).toBe('red');
  });

  it('defaults the schema provider to null when no getActiveSchema is supplied', () => {
    const parsed = parseJsoncWithMeta(
      encoder.encode(
        '{"$schema":"typetree://schemas/services-workbench.schema.json","name":""}',
      ),
    );
    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    );
    const rootCtx = new Context('app');
    const facets = new FacetRegistry();
    rootCtx.provideService(FacetRegistryKey, facets);
    rootCtx.provideService(I18nRegistryKey, new I18nRegistry('en-US'));
    rootCtx.provideService(DocStoreKey, store);

    const mounted = createJsonPluginExtension().mount(rootCtx);
    try {
      const provider = facets.first(SchemaFacet);
      expect(provider).toBeDefined();
      expect(provider?.validate(store.reader)).toEqual([]);
      expect(provider?.fieldsFor?.(store.reader, store.reader.rootId)).toEqual(
        [],
      );
    } finally {
      mounted.dispose();
    }
  });
});
