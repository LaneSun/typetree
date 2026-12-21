import { describe, expect, it } from 'vitest';
import {
  DocStore,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  validateSelection,
  type CellSelection,
  type NodeId,
  type SemanticSelection,
} from '@typetree/core';
import {
  VIEW_KEY_TABLE_CONFIG,
  childIdsOf,
  mappingPairsOf,
  materializeJsonValue,
  type JsonTableConfig,
} from '../src/contracts.js';
import {
  TABLE_COMMENT_COL,
  TABLE_EXTRA_COL,
  TABLE_INDEX_COL,
  TABLE_MAP_KEY_COL,
  TABLE_TYPE_COL,
  TABLE_VALUE_COL,
  attachViewStateToStore,
  buildAddTableColumnTransaction,
  buildCommitTableSortTransaction,
  buildDeleteTableColumnTransaction,
  buildDiscreteRowDeleteTransaction,
  buildDuplicateTableRowsTransaction,
  buildGhostCellInsertTransaction,
  buildInsertTableRowTransaction,
  buildJsonDataTableMeta,
  buildPasteTsvTransaction,
  buildProjectedTableModel,
  buildRenameColumnTransaction,
  buildWriteBackSortOrderTransaction,
  createJsonNodeDescriber,
  createJsonViewStateStore,
  detectAnyTabularKind,
  detectColumnRenameConflicts,
  detectTabularKind,
  shouldRecommendTable,
} from '../src/lenses/index.js';
import { parseJsonc } from '../src/index.js';

const encoder = new TextEncoder();

function createStoreFromValue(value: unknown, initialNodes = 128): DocStore {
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

function parseReader(text: string): {
  readonly store: DocStore;
  readonly reader: DocStore['reader'];
  readonly rootId: NodeId;
} {
  const bytes = encoder.encode(text);
  const parsed = parseJsonc(bytes);
  const store = new DocStore({
    tape: parsed.tape,
    rootId: parsed.rootId,
    sourceBytes: bytes,
    keys: parsed.keys,
    initialTrivia: parsed.trivia,
  });
  return { store, reader: store.reader, rootId: store.reader.rootId };
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function valueIdForKey(
  reader: DocStore['reader'],
  mappingId: NodeId,
  key: string,
): NodeId {
  const pair = mappingPairsOf(reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing mapping key "${key}"`);
  return pair.valueId;
}

function nodeSelection(id: NodeId): SemanticSelection {
  return { type: 'nodes', anchorId: id, focusId: id, nodeIds: [id] };
}

describe('ProjectedTableModel', () => {
  it('unifies schema columns, promoted columns, extras, filter/sort and per-cell resolution', () => {
    const store = createStoreFromValue([
      { id: 3, name: 'alpha', extraA: 1, extraB: 'hidden' },
      { id: 1, name: 'beta' },
      { id: 2, name: 'delta', extraA: 2 },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const config: JsonTableConfig = {
      columnOrder: ['name', 'id'],
      hiddenColumns: ['ghost'],
      promotedColumns: ['extraA'],
      filter: { colKey: 'name', query: 'l' },
      sort: { colKey: 'id', dir: 'asc' },
    };
    const model = buildProjectedTableModel(reader, rootId, config, {
      schemaColumns: ['id', 'name', 'ghost'],
    });

    expect(model.kind).toBe('object-array');
    expect(model.isMap).toBe(false);
    expect(model.isHomogeneousMap).toBe(false);
    expect(model.frozenLeftCols).toBe(0);
    expect(model.schemaColumns).toEqual(['id', 'name', 'ghost']);
    expect(model.promotedColumns).toEqual(['extraA']);
    expect(model.columns.map((col) => col.key)).toEqual([
      'name',
      'id',
      'extraA',
      TABLE_EXTRA_COL,
    ]);
    expect(model.hasExtra).toBe(true);
    expect(model.hasMapKeyColumn).toBe(false);

    const rows = childIdsOf(reader, rootId);
    const alphaRow = must(rows[0], 'alpha row');
    const deltaRow = must(rows[2], 'delta row');
    expect(model.rowIds).toEqual([deltaRow, alphaRow]);
    expect(model.totalRows).toBe(2);

    expect(model.getCellNodeId(alphaRow, 'name')).toBeDefined();
    expect(model.getCellText(alphaRow, 'name')).toBe('alpha');
    expect(model.getCellHue(alphaRow, 'name')).toBe('amber');
    expect(model.getCellText(alphaRow, 'extraA')).toBe('1');
    expect(model.isGhostCell(alphaRow, 'ghost')).toBe(true);
    expect(model.getCellText(alphaRow, 'ghost')).toBe('—');
    expect(model.getCellText(alphaRow, TABLE_EXTRA_COL)).toBe('+1');
    expect(model.getExtraCount(alphaRow)).toBe(1);
    expect(model.extraCounts?.get(alphaRow)).toBe(1);
    expect(model.extraCounts?.get(deltaRow)).toBeUndefined();
    expect(model.getCellNodeId(alphaRow, TABLE_EXTRA_COL)).toBeUndefined();

    const idNode = valueIdForKey(reader, alphaRow, 'id');
    const diagnosticMap = new Map<NodeId, 'error' | 'warning'>([
      [idNode, 'warning'],
    ]);
    const modelWithDiagnostics = buildProjectedTableModel(
      reader,
      rootId,
      config,
      { schemaColumns: ['id', 'name', 'ghost'], diagnosticMap },
    );
    expect(modelWithDiagnostics.getCellDiagnostic(alphaRow, 'id')).toBe(
      'warning',
    );
    expect(modelWithDiagnostics.getCellDiagnostic(alphaRow, 'name')).toBe(
      undefined,
    );
    expect(
      modelWithDiagnostics.resolveCell(alphaRow, 'id'),
    ).toMatchObject({
      rowId: alphaRow,
      colKey: 'id',
      nodeId: idNode,
      text: '3',
      hue: 'green',
      isGhost: false,
      isExtra: false,
      diagnosticSeverity: 'warning',
    });
    expect(
      modelWithDiagnostics.resolveCell(alphaRow, 'ghost'),
    ).toMatchObject({
      text: '—',
      hue: 'neutral',
      isGhost: true,
      isExtra: false,
    });
    expect(
      modelWithDiagnostics.resolveCell(alphaRow, TABLE_EXTRA_COL),
    ).toMatchObject({
      text: '+1',
      isGhost: false,
      isExtra: true,
    });
  });

  it('pins the synthetic $key column for homogeneous maps and exposes key cell resolution', () => {
    const store = createStoreFromValue({
      alpha: { x: 1 },
      beta: { x: 2 },
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const viewState = createJsonViewStateStore();
    const model = buildProjectedTableModel(reader, rootId, viewState);

    expect(model.kind).toBe('homogeneous-map');
    expect(model.isMap).toBe(true);
    expect(model.isHomogeneousMap).toBe(true);
    expect(model.hasMapKeyColumn).toBe(true);
    expect(model.frozenLeftCols).toBe(1);
    expect(model.columns[0]).toMatchObject({
      key: TABLE_MAP_KEY_COL,
      title: 'Key',
      align: 'left',
      pinned: 'left',
    });
    expect(model.rowIds).toHaveLength(2);
    const firstRow = must(model.rowIds[0], 'first map row');
    const keyNodeId = must(
      model.getCellNodeId(firstRow, TABLE_MAP_KEY_COL),
      'key cell node',
    );
    expect(model.getCellText(firstRow, TABLE_MAP_KEY_COL)).toBe('alpha');
    expect(model.getCellHue(firstRow, TABLE_MAP_KEY_COL)).toBe('cyan');
    expect(model.isGhostCell(firstRow, TABLE_MAP_KEY_COL)).toBe(false);
    expect(model.getRowKeyText(firstRow)).toBe('alpha');
    expect(model.rowKeyIdMap.get(firstRow)).toBe(keyNodeId);

    const hiddenKey = buildProjectedTableModel(reader, rootId, {
      hiddenColumns: [TABLE_MAP_KEY_COL],
    });
    expect(hiddenKey.hasMapKeyColumn).toBe(false);
    expect(hiddenKey.frozenLeftCols).toBe(0);
    expect(hiddenKey.columns.some((col) => col.key === TABLE_MAP_KEY_COL)).toBe(
      false,
    );
  });

  it('supports explicit pinned columns and returns an empty model for invalid containers', () => {
    const store = createStoreFromValue([
      { a: 1, b: 2, c: 3 },
      { a: 4, b: 5, c: 6 },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const model = buildProjectedTableModel(reader, rootId, undefined, {
      schemaColumns: ['a', 'b', 'c'],
      pinnedColumns: ['a'],
    });
    expect(model.columns[0]).toMatchObject({ key: 'a', pinned: 'left' });
    expect(model.frozenLeftCols).toBe(1);

    const frozenTwo = buildProjectedTableModel(reader, rootId, undefined, {
      schemaColumns: ['a', 'b', 'c'],
      pinnedColumns: ['a', 'b'],
    });
    expect(frozenTwo.frozenLeftCols).toBe(2);

    const empty = buildProjectedTableModel(reader, 999999, undefined);
    expect(empty.kind).toBeNull();
    expect(empty.columns).toEqual([]);
    expect(empty.rowIds).toEqual([]);
    expect(empty.totalRows).toBe(0);
    expect(empty.frozenLeftCols).toBe(0);
    expect(empty.getCellText(1, 'a')).toBe('');
  });
});

describe('buildJsonDataTableMeta sticky metadata and diagnostics', () => {
  it('passes sticky header/footer, frozenLeftCols and getCellDiagnostic into DataTableMeta', () => {
    const store = createStoreFromValue({
      r1: { x: 1 },
      r2: { x: 2 },
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const firstRow = must(
      mappingPairsOf(reader, rootId)[0],
      'first pair',
    ).valueId;
    const xNode = valueIdForKey(reader, firstRow, 'x');
    const meta = buildJsonDataTableMeta(reader, rootId, {
      diagnosticMap: new Map<NodeId, 'error' | 'warning'>([
        [xNode, 'warning'],
      ]),
    });
    expect(meta.stickyHeader).toBe(true);
    expect(meta.stickyFooter).toBe(true);
    expect(meta.frozenLeftCols).toBe(1);
    expect(meta.columns[0]?.key).toBe(TABLE_MAP_KEY_COL);
    expect(meta.getCellDiagnostic?.(firstRow, 'x')).toBe('warning');
    expect(meta.getCellDiagnostic?.(firstRow, TABLE_MAP_KEY_COL)).toBe(
      undefined,
    );
  });
});

describe('block-lens stickyTitle and stickySummary', () => {
  it('emits ancestor sticky headers for expanded kv-grid, matrix-grid and data-table containers', () => {
    const store = createStoreFromValue({
      nested: { a: 1, b: 2 },
      matrix: [
        [1, 2],
        [3, 4],
      ],
      rows: [{ id: 1 }, { id: 2 }],
    });
    const reader = store.reader;
    const rootId = reader.rootId;
    const describe = createJsonNodeDescriber();

    const rootDesc = describe(reader, rootId);
    expect(rootDesc.container).toBe('kv-grid');
    expect(rootDesc.stickyTitle).toBe('$');
    expect(rootDesc.stickySummary).toBe('{3 keys}');

    const nestedId = valueIdForKey(reader, rootId, 'nested');
    const nestedDesc = describe(reader, nestedId);
    expect(nestedDesc.container).toBe('kv-grid');
    expect(nestedDesc.stickyTitle).toBe('nested');
    expect(nestedDesc.stickySummary).toBe('{2 keys}');

    const matrixId = valueIdForKey(reader, rootId, 'matrix');
    const matrixDesc = describe(reader, matrixId);
    expect(matrixDesc.container).toBe('matrix-grid');
    expect(matrixDesc.stickyTitle).toBe('matrix');
    expect(matrixDesc.stickySummary).toBe('2×2');

    const rowsId = valueIdForKey(reader, rootId, 'rows');
    const rowsDesc = describe(reader, rowsId);
    expect(rowsDesc.container).toBe('data-table');
    expect(rowsDesc.stickyTitle).toBe('rows');
    expect(rowsDesc.stickySummary).toBe('2×1');

    const arrayStore = createStoreFromValue([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    const arrayReader = arrayStore.reader;
    const innerId = must(childIdsOf(arrayReader, arrayReader.rootId)[0], 'inner');
    const innerDesc = createJsonNodeDescriber()(arrayReader, innerId);
    expect(innerDesc.container).toBe('matrix-grid');
    expect(innerDesc.stickyTitle).toBe('[0]');
    expect(innerDesc.stickySummary).toBe('[3]');
  });
});

describe('tabular ops selection tracking and atomic view effects', () => {
  it('rename keep-both generates unique suffixed keys and migrates table config via viewEffects', () => {
    const store = createStoreFromValue([
      { old: 1, new: 10 },
      { old: 2 },
      { old: 3, new: 30, extra: true },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);
    const viewState = createJsonViewStateStore();
    const dispose = attachViewStateToStore(store, viewState);
    viewState.updateTableConfig(rootId, () => ({
      columnOrder: ['old', 'new'],
      columnWidths: { old: 120, new: 90 },
      columnAggregations: { old: 'sum' },
      sort: { colKey: 'old', dir: 'desc' },
      filter: { colKey: 'old', query: '1' },
      promotedColumns: ['old'],
      hiddenColumns: ['old'],
    }));

    const firstRow = must(rows[0], 'row 0');
    const oldCellId = valueIdForKey(reader, firstRow, 'old');
    store.setSelection({
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: firstRow, colKey: 'old', cellNodeId: oldCellId },
      focus: { rowId: firstRow, colKey: 'old', cellNodeId: oldCellId },
    });

    expect(detectColumnRenameConflicts(reader, rootId, 'old', 'new')).toEqual([
      must(rows[0], 'row 0'),
      must(rows[2], 'row 2'),
    ]);
    const txn = buildRenameColumnTransaction(
      store,
      rootId,
      'old',
      'new',
      'keep-both',
      viewState,
    );
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected rename transaction');
    expect(txn.selectionBefore).toEqual(store.selection.peek());
    expect(txn.selectionAfter).not.toBeNull();
    expect(txn.viewEffects).toHaveLength(1);
    expect(txn.viewEffects?.[0]?.key).toBe(VIEW_KEY_TABLE_CONFIG);
    expect(txn.viewEffects?.[0]?.next).toEqual({
      columnOrder: ['new'],
      columnWidths: { new: 120 },
      columnAggregations: { new: 'sum' },
      sort: { colKey: 'new', dir: 'desc' },
      filter: { colKey: 'new', query: '1' },
      promotedColumns: ['new'],
      hiddenColumns: ['new'],
    });

    store.dispatch(txn);
    expect(mappingPairsOf(reader, must(rows[0], 'row 0')).map((p) => p.key)).toEqual([
      'new_2',
      'new',
    ]);
    expect(mappingPairsOf(reader, must(rows[1], 'row 1')).map((p) => p.key)).toEqual([
      'new',
    ]);
    expect(mappingPairsOf(reader, must(rows[2], 'row 2')).map((p) => p.key)).toEqual([
      'new_2',
      'new',
      'extra',
    ]);
    expect(validateSelection(reader, txn.selectionAfter ?? null)).toBe(true);
    const selAfter = txn.selectionAfter as CellSelection;
    expect(selAfter.anchor.colKey).toBe('new_2');
    expect(viewState.getTableConfig(rootId)).toMatchObject({
      columnWidths: { new: 120 },
      sort: { colKey: 'new', dir: 'desc' },
      filter: { colKey: 'new', query: '1' },
      promotedColumns: ['new'],
    });

    expect(store.history.undo(1)).toBe(true);
    expect(mappingPairsOf(reader, must(rows[0], 'row 0')).map((p) => p.key)).toEqual([
      'old',
      'new',
    ]);
    expect(viewState.getTableConfig(rootId)).toMatchObject({
      columnOrder: ['old', 'new'],
      columnWidths: { old: 120, new: 90 },
      columnAggregations: { old: 'sum' },
      sort: { colKey: 'old', dir: 'desc' },
      filter: { colKey: 'old', query: '1' },
      promotedColumns: ['old'],
      hiddenColumns: ['old'],
    });

    expect(store.history.redo(1)).toBe(true);
    expect(viewState.getTableConfig(rootId)?.columnWidths).toEqual({ new: 120 });
    dispose();
  });

  it('ghost cell insert updates CellSelection cellNodeId and stays valid', () => {
    const store = createStoreFromValue([{ a: 1 }, { a: 2 }]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const row0 = must(childIdsOf(reader, rootId)[0], 'row 0');
    const selection: CellSelection = {
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: row0, colKey: 'b' },
      focus: { rowId: row0, colKey: 'b' },
    };
    store.setSelection(selection);
    const txn = buildGhostCellInsertTransaction(store, row0, 'b', 42);
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected ghost insert transaction');
    expect(txn.selectionBefore).toEqual(selection);
    expect(txn.selectionAfter).not.toBeNull();
    store.dispatch(txn);
    expect(validateSelection(reader, txn.selectionAfter ?? null)).toBe(true);
    const after = txn.selectionAfter as CellSelection;
    expect(after.anchor.rowId).toBe(row0);
    expect(after.anchor.colKey).toBe('b');
    expect(after.anchor.cellNodeId).toBeDefined();
    expect(reader.exists(must(after.anchor.cellNodeId, 'cellNodeId'))).toBe(
      true,
    );
    expect(after.focus.cellNodeId).toBe(after.anchor.cellNodeId);
  });

  it('deleting rows focuses the adjacent surviving row or the table container', () => {
    const store = createStoreFromValue([
      { id: 0 },
      { id: 1 },
      { id: 2 },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);
    const r0 = must(rows[0], 'r0');
    const r1 = must(rows[1], 'r1');
    const r2 = must(rows[2], 'r2');
    store.setSelection({
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: r0, colKey: 'id' },
      focus: { rowId: r0, colKey: 'id' },
    });
    const deleteFirst = buildDiscreteRowDeleteTransaction(store, rootId, [r0]);
    expect(deleteFirst).not.toBeNull();
    if (deleteFirst === null) throw new Error('Expected delete transaction');
    expect(deleteFirst.selectionBefore).toEqual(store.selection.peek());
    store.dispatch(deleteFirst);
    expect(validateSelection(reader, deleteFirst.selectionAfter ?? null)).toBe(
      true,
    );
    const r1IdCell = valueIdForKey(reader, r1, 'id');
    expect(deleteFirst.selectionAfter).toEqual({
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: r1, colKey: 'id', cellNodeId: r1IdCell },
      focus: { rowId: r1, colKey: 'id', cellNodeId: r1IdCell },
    });

    const deleteRest = buildDiscreteRowDeleteTransaction(store, rootId, [
      r1,
      r2,
    ]);
    expect(deleteRest).not.toBeNull();
    if (deleteRest === null) throw new Error('Expected delete transaction');
    store.dispatch(deleteRest);
    expect(validateSelection(reader, deleteRest.selectionAfter ?? null)).toBe(
      true,
    );
    expect(deleteRest.selectionAfter).toEqual(nodeSelection(rootId));
  });

  it('insert row, write-back sort, paste and commit sort all carry valid selections', () => {
    const store = createStoreFromValue([
      { id: 2, name: 'b' },
      { id: 1, name: 'a' },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;

    const insert = buildInsertTableRowTransaction(store, rootId);
    expect(insert).not.toBeNull();
    if (insert === null) throw new Error('Expected insert transaction');
    expect(insert.tx.selectionBefore).toBeDefined();
    expect(insert.tx.selectionAfter).not.toBeNull();
    store.dispatch(insert.tx);
    expect(validateSelection(reader, insert.tx.selectionAfter ?? null)).toBe(
      true,
    );

    const rowsBefore = childIdsOf(reader, rootId);
    const sortedRows = [rowsBefore[1]!, rowsBefore[0]!, rowsBefore[2]!];
    const writeBack = buildWriteBackSortOrderTransaction(
      store,
      rootId,
      sortedRows,
    );
    expect(writeBack).not.toBeNull();
    if (writeBack === null) throw new Error('Expected write-back transaction');
    expect(writeBack.selectionBefore).toBeDefined();
    expect(writeBack.selectionAfter).toBeDefined();
    store.dispatch(writeBack);
    expect(childIdsOf(reader, rootId)).toEqual(sortedRows);

    const meta = buildJsonDataTableMeta(reader, rootId);
    const paste = buildPasteTsvTransaction(
      store,
      rootId,
      0,
      0,
      '99\tzed',
      meta,
    );
    expect(paste).not.toBeNull();
    if (paste === null) throw new Error('Expected paste transaction');
    expect(paste.selectionBefore).toBeDefined();
    expect(paste.selectionAfter).not.toBeNull();
    store.dispatch(paste);
    expect(validateSelection(reader, paste.selectionAfter ?? null)).toBe(true);
    expect(paste.selectionAfter?.type).toBe('cells');
    expect(materializeJsonValue(reader, sortedRows[0]!)).toEqual({
      id: 99,
      name: 'zed',
    });
  });

  it('commit sort with an active filter preserves filtered-out rows and clears sort via viewEffects', () => {
    const store = createStoreFromValue([
      { id: 1, group: 'keep' },
      { id: 2, group: 'skip' },
      { id: 3, group: 'keep' },
      { id: 4, group: 'skip' },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const viewState = createJsonViewStateStore();
    const dispose = attachViewStateToStore(store, viewState);
    viewState.updateTableConfig(rootId, () => ({
      filter: { colKey: 'group', query: 'keep' },
      sort: { colKey: 'id', dir: 'desc' },
    }));

    const txn = buildCommitTableSortTransaction(
      store,
      rootId,
      'id',
      'desc',
      viewState,
    );
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected commit sort transaction');
    expect(txn.selectionBefore).toBeDefined();
    expect(txn.selectionAfter).toBeDefined();
    expect(txn.viewEffects).toHaveLength(1);
    expect(txn.viewEffects?.[0]?.prev).toEqual({
      filter: { colKey: 'group', query: 'keep' },
      sort: { colKey: 'id', dir: 'desc' },
    });
    expect(txn.viewEffects?.[0]?.next).toEqual({
      filter: { colKey: 'group', query: 'keep' },
    });

    store.dispatch(txn);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { id: 3, group: 'keep' },
      { id: 2, group: 'skip' },
      { id: 1, group: 'keep' },
      { id: 4, group: 'skip' },
    ]);
    expect(viewState.getTableConfig(rootId)?.sort).toBeUndefined();
    expect(viewState.getTableConfig(rootId)?.filter).toEqual({
      colKey: 'group',
      query: 'keep',
    });

    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { id: 1, group: 'keep' },
      { id: 2, group: 'skip' },
      { id: 3, group: 'keep' },
      { id: 4, group: 'skip' },
    ]);
    expect(viewState.getTableConfig(rootId)?.sort).toEqual({
      colKey: 'id',
      dir: 'desc',
    });
    dispose();
  });

  it('duplicates rows atomically for arrays and homogeneous maps with valid selections', () => {
    const arrayStore = createStoreFromValue([
      { a: 1, b: 'x' },
      { a: 2, b: 'y' },
    ]);
    const arrayReader = arrayStore.reader;
    const arrayRoot = arrayReader.rootId;
    const arrayRows = childIdsOf(arrayReader, arrayRoot);
    const firstRow = must(arrayRows[0], 'row 0');
    const secondRow = must(arrayRows[1], 'row 1');
    arrayStore.setSelection(nodeSelection(firstRow));
    const dupArray = buildDuplicateTableRowsTransaction(
      arrayStore,
      arrayRoot,
      [firstRow, secondRow],
    );
    expect(dupArray).not.toBeNull();
    if (dupArray === null) throw new Error('Expected duplicate transaction');
    expect(dupArray.selectionBefore).toEqual(nodeSelection(firstRow));
    expect(dupArray.selectionAfter).not.toBeNull();
    arrayStore.dispatch(dupArray);
    expect(materializeJsonValue(arrayReader, arrayRoot)).toEqual([
      { a: 1, b: 'x' },
      { a: 2, b: 'y' },
      { a: 1, b: 'x' },
      { a: 2, b: 'y' },
    ]);
    expect(validateSelection(arrayReader, dupArray.selectionAfter ?? null)).toBe(
      true,
    );
    expect(arrayStore.history.undo(1)).toBe(true);
    expect(childIdsOf(arrayReader, arrayRoot)).toEqual([firstRow, secondRow]);

    const mapStore = createStoreFromValue({
      r1: { a: 1 },
      r2: { a: 2 },
    });
    const mapReader = mapStore.reader;
    const mapRoot = mapReader.rootId;
    const firstPair = must(mappingPairsOf(mapReader, mapRoot)[0], 'pair 0');
    const dupMap = buildDuplicateTableRowsTransaction(mapStore, mapRoot, [
      firstPair.valueId,
    ]);
    expect(dupMap).not.toBeNull();
    if (dupMap === null) throw new Error('Expected map duplicate transaction');
    mapStore.dispatch(dupMap);
    expect(mappingPairsOf(mapReader, mapRoot).map((pair) => pair.key)).toEqual([
      'r1',
      'r1_2',
      'r2',
    ]);
    expect(materializeJsonValue(mapReader, mapRoot)).toEqual({
      r1: { a: 1 },
      r1_2: { a: 1 },
      r2: { a: 2 },
    });
    expect(validateSelection(mapReader, dupMap.selectionAfter ?? null)).toBe(
      true,
    );
    expect(mapStore.history.undo(1)).toBe(true);
    expect(mappingPairsOf(mapReader, mapRoot).map((pair) => pair.key)).toEqual([
      'r1',
      'r2',
    ]);
  });

  it('adds and deletes table columns with config cleanup viewEffects and atomic undo/redo', () => {
    const store = createStoreFromValue([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);
    const row0 = must(rows[0], 'row 0');
    const viewState = createJsonViewStateStore();
    const dispose = attachViewStateToStore(store, viewState);
    viewState.updateTableConfig(rootId, () => ({
      hiddenColumns: ['c'],
      promotedColumns: ['c'],
      columnOrder: ['a', 'b'],
    }));

    const addTxn = buildAddTableColumnTransaction(
      store,
      rootId,
      'c',
      { defaultValue: 0, afterColumn: 'a', viewState },
    );
    expect(addTxn).not.toBeNull();
    if (addTxn === null) throw new Error('Expected add column transaction');
    expect(addTxn.selectionBefore).toBeDefined();
    expect(addTxn.selectionAfter).not.toBeNull();
    expect(addTxn.viewEffects).toHaveLength(1);
    store.dispatch(addTxn);
    expect(materializeJsonValue(reader, row0)).toEqual({ a: 1, c: 0, b: 2 });
    expect(viewState.getTableConfig(rootId)).toEqual({
      columnOrder: ['a', 'c', 'b'],
    });
    expect(validateSelection(reader, addTxn.selectionAfter ?? null)).toBe(true);
    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, row0)).toEqual({ a: 1, b: 2 });
    expect(viewState.getTableConfig(rootId)).toEqual({
      hiddenColumns: ['c'],
      promotedColumns: ['c'],
      columnOrder: ['a', 'b'],
    });

    viewState.updateTableConfig(rootId, () => ({
      columnOrder: ['a', 'b'],
      hiddenColumns: ['b'],
      promotedColumns: ['b'],
      columnWidths: { b: 88 },
      columnAggregations: { b: 'sum' },
      sort: { colKey: 'b', dir: 'desc' },
      filter: { colKey: 'b', query: '2' },
    }));
    store.setSelection({
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: row0, colKey: 'b' },
      focus: { rowId: row0, colKey: 'b' },
    });
    const deleteTxn = buildDeleteTableColumnTransaction(
      store,
      rootId,
      'b',
      viewState,
    );
    expect(deleteTxn).not.toBeNull();
    if (deleteTxn === null) throw new Error('Expected delete column transaction');
    expect(deleteTxn.selectionBefore).not.toBeNull();
    expect(deleteTxn.selectionAfter).not.toBeNull();
    expect(deleteTxn.viewEffects).toHaveLength(1);
    store.dispatch(deleteTxn);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { a: 1 },
      { a: 3 },
    ]);
    expect(validateSelection(reader, deleteTxn.selectionAfter ?? null)).toBe(
      true,
    );
    expect(deleteTxn.selectionAfter).toEqual(nodeSelection(rootId));
    expect(viewState.getTableConfig(rootId)).toEqual({
      columnOrder: ['a'],
      filter: { query: '2' },
    });
    expect(store.history.undo(1)).toBe(true);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    expect(viewState.getTableConfig(rootId)).toMatchObject({
      columnWidths: { b: 88 },
      columnAggregations: { b: 'sum' },
      sort: { colKey: 'b', dir: 'desc' },
      filter: { colKey: 'b', query: '2' },
    });
    dispose();
  });
});

describe('detectAnyTabularKind and non-typical projections', () => {
  it('detects all tabular kinds while keeping auto-recommend conservative', () => {
    const flat = createStoreFromValue({ host: 'localhost', port: 5432 });
    expect(detectAnyTabularKind(flat.reader, flat.reader.rootId)).toBe(
      'flat-object',
    );
    expect(detectTabularKind(flat.reader, flat.reader.rootId)).toBeNull();
    expect(shouldRecommendTable(flat.reader, flat.reader.rootId)).toBe(false);

    const primitive = createStoreFromValue([1, 2, 3]);
    expect(
      detectAnyTabularKind(primitive.reader, primitive.reader.rootId),
    ).toBe('primitive-array');
    expect(detectTabularKind(primitive.reader, primitive.reader.rootId)).toBeNull();
    expect(shouldRecommendTable(primitive.reader, primitive.reader.rootId)).toBe(
      false,
    );

    const matrix = createStoreFromValue([
      [1, 2],
      [3, 4],
    ]);
    expect(detectAnyTabularKind(matrix.reader, matrix.reader.rootId)).toBe(
      'matrix-2d-array',
    );
    expect(detectTabularKind(matrix.reader, matrix.reader.rootId)).toBeNull();
    expect(shouldRecommendTable(matrix.reader, matrix.reader.rootId)).toBe(
      false,
    );

    const objectArray = createStoreFromValue([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' },
    ]);
    expect(
      detectAnyTabularKind(objectArray.reader, objectArray.reader.rootId),
    ).toBe('object-array');
    expect(
      detectTabularKind(objectArray.reader, objectArray.reader.rootId),
    ).toBe('object-array');
    expect(
      shouldRecommendTable(objectArray.reader, objectArray.reader.rootId),
    ).toBe(true);

    const map = createStoreFromValue({
      r1: { x: 1, y: 2 },
      r2: { x: 3, y: 4 },
    });
    expect(detectAnyTabularKind(map.reader, map.reader.rootId)).toBe(
      'homogeneous-map',
    );
    expect(detectTabularKind(map.reader, map.reader.rootId)).toBe(
      'homogeneous-map',
    );
    expect(shouldRecommendTable(map.reader, map.reader.rootId)).toBe(true);
  });

  it('projects a flat object with Key/Type/Value/Comment and supports filter/sort', () => {
    const { reader, rootId } = parseReader(
      [
        '{',
        '  // database host',
        '  "host": "localhost", // local only',
        '  "port": 5432,',
        '  "debug": true',
        '}',
      ].join('\n'),
    );
    const pairs = mappingPairsOf(reader, rootId);
    const hostPair = must(pairs[0], 'host pair');
    const portPair = must(pairs[1], 'port pair');
    const debugPair = must(pairs[2], 'debug pair');
    const hostRow = hostPair.valueId;

    const model = buildProjectedTableModel(reader, rootId);
    expect(model.kind).toBe('flat-object');
    expect(model.isHomogeneousMap).toBe(false);
    expect(model.columns.map((col) => col.key)).toEqual([
      TABLE_MAP_KEY_COL,
      TABLE_TYPE_COL,
      TABLE_VALUE_COL,
      TABLE_COMMENT_COL,
    ]);
    expect(model.columns[0]).toMatchObject({
      key: TABLE_MAP_KEY_COL,
      title: 'Key',
      pinned: 'left',
      align: 'left',
    });
    expect(model.columns[1]).toMatchObject({
      key: TABLE_TYPE_COL,
      title: 'Type',
      align: 'left',
    });
    expect(model.columns[2]).toMatchObject({
      key: TABLE_VALUE_COL,
      title: 'Value',
      align: 'left',
    });
    expect(model.columns[3]).toMatchObject({
      key: TABLE_COMMENT_COL,
      title: 'Comment',
      align: 'left',
    });

    expect(model.getCellNodeId(hostRow, TABLE_MAP_KEY_COL)).toBe(hostPair.keyId);
    expect(model.getCellNodeId(hostRow, TABLE_TYPE_COL)).toBeUndefined();
    expect(model.getCellNodeId(hostRow, TABLE_VALUE_COL)).toBe(hostRow);
    expect(model.getCellNodeId(hostRow, TABLE_COMMENT_COL)).toBeUndefined();
    expect(model.getCellText(hostRow, TABLE_MAP_KEY_COL)).toBe('host');
    expect(model.getCellText(hostRow, TABLE_TYPE_COL)).toBe('string');
    expect(model.getCellText(hostRow, TABLE_VALUE_COL)).toBe('localhost');
    expect(model.getCellText(hostRow, TABLE_COMMENT_COL)).toBe(
      'database host\nlocal only',
    );
    expect(model.getCellHue(hostRow, TABLE_MAP_KEY_COL)).toBe('cyan');
    expect(model.getCellHue(hostRow, TABLE_TYPE_COL)).toBe('amber');
    expect(model.getCellHue(hostRow, TABLE_VALUE_COL)).toBe('amber');
    expect(model.getCellHue(hostRow, TABLE_COMMENT_COL)).toBe('neutral');

    expect(model.getCellText(portPair.valueId, TABLE_TYPE_COL)).toBe('number');
    expect(model.getCellText(debugPair.valueId, TABLE_TYPE_COL)).toBe(
      'boolean',
    );

    const sortedByKey = buildProjectedTableModel(reader, rootId, {
      sort: { colKey: TABLE_MAP_KEY_COL, dir: 'asc' },
    });
    expect(sortedByKey.rowIds).toEqual([
      debugPair.valueId,
      hostPair.valueId,
      portPair.valueId,
    ]);

    const sortedByValue = buildProjectedTableModel(reader, rootId, {
      sort: { colKey: TABLE_VALUE_COL, dir: 'asc' },
    });
    expect(sortedByValue.rowIds).toEqual([
      portPair.valueId,
      debugPair.valueId,
      hostPair.valueId,
    ]);

    const filterByKey = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: TABLE_MAP_KEY_COL, query: 'ho' },
    });
    expect(filterByKey.rowIds).toEqual([hostPair.valueId]);

    const filterByType = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: TABLE_TYPE_COL, query: 'number' },
    });
    expect(filterByType.rowIds).toEqual([portPair.valueId]);

    const filterByValue = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: TABLE_VALUE_COL, query: '5432' },
    });
    expect(filterByValue.rowIds).toEqual([portPair.valueId]);

    const filterByComment = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: TABLE_COMMENT_COL, query: 'database' },
    });
    expect(filterByComment.rowIds).toEqual([hostPair.valueId]);

    const hiddenComment = buildProjectedTableModel(reader, rootId, undefined, {
      showComments: false,
    });
    expect(hiddenComment.columns.map((col) => col.key)).toEqual([
      TABLE_MAP_KEY_COL,
      TABLE_TYPE_COL,
      TABLE_VALUE_COL,
    ]);

    const plain = createStoreFromValue({ host: 'localhost', port: 5432 });
    const plainModel = buildProjectedTableModel(plain.reader, plain.reader.rootId);
    expect(plainModel.columns.map((col) => col.key)).toEqual([
      TABLE_MAP_KEY_COL,
      TABLE_TYPE_COL,
      TABLE_VALUE_COL,
    ]);
  });

  it('projects a primitive array with #/Type/Value, numeric alignment, filter and sort', () => {
    const store = createStoreFromValue([10, 2, 30]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);
    const model = buildProjectedTableModel(reader, rootId);
    expect(model.kind).toBe('primitive-array');
    expect(model.isMap).toBe(false);
    expect(model.columns.map((col) => col.key)).toEqual([
      TABLE_INDEX_COL,
      TABLE_TYPE_COL,
      TABLE_VALUE_COL,
    ]);
    expect(model.columns[0]).toMatchObject({
      key: TABLE_INDEX_COL,
      title: '#',
      pinned: 'left',
      align: 'right',
    });
    expect(model.columns[1]).toMatchObject({
      key: TABLE_TYPE_COL,
      title: 'Type',
      align: 'left',
    });
    expect(model.columns[2]).toMatchObject({
      key: TABLE_VALUE_COL,
      title: 'Value',
      align: 'right',
    });
    expect(model.rowIndexMap.get(rows[2]!)).toBe(2);
    expect(model.getCellNodeId(rows[0]!, TABLE_INDEX_COL)).toBeUndefined();
    expect(model.getCellNodeId(rows[0]!, TABLE_TYPE_COL)).toBeUndefined();
    expect(model.getCellNodeId(rows[0]!, TABLE_VALUE_COL)).toBe(rows[0]);
    expect(model.getCellText(rows[0]!, TABLE_INDEX_COL)).toBe('0');
    expect(model.getCellText(rows[0]!, TABLE_TYPE_COL)).toBe('number');
    expect(model.getCellText(rows[0]!, TABLE_VALUE_COL)).toBe('10');
    expect(model.getCellHue(rows[0]!, TABLE_INDEX_COL)).toBe('neutral');
    expect(model.getCellHue(rows[0]!, TABLE_TYPE_COL)).toBe('green');
    expect(model.getCellHue(rows[0]!, TABLE_VALUE_COL)).toBe('green');

    const sortedByValue = buildProjectedTableModel(reader, rootId, {
      sort: { colKey: TABLE_VALUE_COL, dir: 'asc' },
    });
    expect(sortedByValue.rowIds).toEqual([rows[1], rows[0], rows[2]]);

    const sortedByIndex = buildProjectedTableModel(reader, rootId, {
      sort: { colKey: TABLE_INDEX_COL, dir: 'desc' },
    });
    expect(sortedByIndex.rowIds).toEqual([rows[2], rows[1], rows[0]]);

    const filteredByIndex = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: TABLE_INDEX_COL, query: '2' },
    });
    expect(filteredByIndex.rowIds).toEqual([rows[2]]);

    const filteredByValue = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: TABLE_VALUE_COL, query: '30' },
    });
    expect(filteredByValue.rowIds).toEqual([rows[2]]);

    const stringStore = createStoreFromValue(['b', 'a']);
    const stringModel = buildProjectedTableModel(
      stringStore.reader,
      stringStore.reader.rootId,
    );
    expect(
      stringModel.columns.find((col) => col.key === TABLE_VALUE_COL)?.align,
    ).toBe('left');
  });

  it('projects a 2D matrix with #/[0]/[1]/..., numeric alignment and ragged ghost cells', () => {
    const store = createStoreFromValue([
      [1, 2, 3],
      [4, 5],
      [6, 7, 8],
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);
    const model = buildProjectedTableModel(reader, rootId);
    expect(model.kind).toBe('matrix-2d-array');
    expect(model.rowIndexMap.get(rows[2]!)).toBe(2);
    expect(model.columns.map((col) => col.key)).toEqual([
      TABLE_INDEX_COL,
      '0',
      '1',
      '2',
    ]);
    expect(model.columns.map((col) => col.title)).toEqual([
      '#',
      '[0]',
      '[1]',
      '[2]',
    ]);
    expect(model.columns[0]).toMatchObject({
      pinned: 'left',
      align: 'right',
    });
    for (const col of model.columns.slice(1)) {
      expect(col.align).toBe('right');
    }

    expect(model.getCellNodeId(rows[0]!, '0')).toBe(
      reader.childAt(rows[0]!, 0),
    );
    expect(model.getCellNodeId(rows[1]!, '2')).toBeUndefined();
    expect(model.isGhostCell(rows[1]!, '2')).toBe(true);
    expect(model.getCellText(rows[1]!, '2')).toBe('—');
    expect(model.getCellText(rows[0]!, '1')).toBe('2');
    expect(model.getCellText(rows[2]!, TABLE_INDEX_COL)).toBe('2');

    const sortedByIndex = buildProjectedTableModel(reader, rootId, {
      sort: { colKey: TABLE_INDEX_COL, dir: 'desc' },
    });
    expect(sortedByIndex.rowIds).toEqual([rows[2], rows[1], rows[0]]);

    const filtered = buildProjectedTableModel(reader, rootId, {
      filter: { colKey: '1', query: '5' },
    });
    expect(filtered.rowIds).toEqual([rows[1]]);

    const mixedStore = createStoreFromValue([
      ['a', 1],
      ['b', 2],
    ]);
    const mixedModel = buildProjectedTableModel(
      mixedStore.reader,
      mixedStore.reader.rootId,
    );
    expect(
      mixedModel.columns.find((col) => col.key === '0')?.align,
    ).toBe('left');
    expect(
      mixedModel.columns.find((col) => col.key === '1')?.align,
    ).toBe('right');
  });

  it('flattens nested object paths on demand with depth and column caps', () => {
    const store = createStoreFromValue([
      { user: { name: 'Ada', meta: { score: 99 } } },
      { user: { name: 'Bob', meta: { score: 7 } } },
    ]);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIdsOf(reader, rootId);

    const defaultModel = buildProjectedTableModel(reader, rootId);
    expect(defaultModel.kind).toBe('object-array');
    expect(defaultModel.columns.map((col) => col.key)).toEqual(['user']);
    expect(defaultModel.getCellText(rows[0]!, 'user')).toBe('{2}');
    expect(defaultModel.columns.some((col) => col.key.includes('.'))).toBe(
      false,
    );

    const flatModel = buildProjectedTableModel(reader, rootId, undefined, {
      flattenNestedPaths: true,
    });
    expect(flatModel.columns.map((col) => col.key)).toEqual([
      'user.name',
      'user.meta.score',
    ]);
    const adaUser = valueIdForKey(reader, rows[0]!, 'user');
    const adaName = valueIdForKey(reader, adaUser, 'name');
    expect(flatModel.getCellNodeId(rows[0]!, 'user.name')).toBe(adaName);
    expect(flatModel.getCellText(rows[0]!, 'user.meta.score')).toBe('99');
    expect(flatModel.getCellHue(rows[0]!, 'user.meta.score')).toBe('green');

    const sorted = buildProjectedTableModel(reader, rootId, {
      flattenNestedPaths: true,
      sort: { colKey: 'user.meta.score', dir: 'asc' },
    });
    expect(sorted.rowIds).toEqual([rows[1], rows[0]]);

    const filtered = buildProjectedTableModel(reader, rootId, {
      flattenNestedPaths: true,
      filter: { colKey: 'user.meta.score', query: '99' },
    });
    expect(filtered.rowIds).toEqual([rows[0]]);

    const hidden = buildProjectedTableModel(reader, rootId, {
      flattenNestedPaths: true,
      hiddenColumns: ['user.name'],
      columnOrder: ['user.meta.score', 'user.name'],
    });
    expect(hidden.columns.map((col) => col.key)).toEqual([
      'user.meta.score',
    ]);

    const meta = buildJsonDataTableMeta(reader, rootId, {
      config: { flattenNestedPaths: true },
    });
    expect(meta.columns.map((col) => col.key)).toEqual([
      'user.name',
      'user.meta.score',
    ]);

    const deepStore = createStoreFromValue([
      { a: { b: { c: { d: 1 } } } },
    ]);
    const deepReader = deepStore.reader;
    const deepRow = must(
      childIdsOf(deepReader, deepReader.rootId)[0],
      'deep row',
    );
    const deepModel = buildProjectedTableModel(
      deepReader,
      deepReader.rootId,
      undefined,
      { flattenNestedPaths: true },
    );
    expect(deepModel.columns.map((col) => col.key)).toEqual(['a.b.c']);
    expect(deepModel.getCellText(deepRow, 'a.b.c')).toBe('{1}');

    const wide: Record<string, number> = {};
    for (let i = 0; i < 60; i++) wide[`k${i}`] = i;
    const wideStore = createStoreFromValue([{ nested: wide }], 1024);
    const wideModel = buildProjectedTableModel(
      wideStore.reader,
      wideStore.reader.rootId,
      undefined,
      { flattenNestedPaths: true },
    );
    expect(wideModel.columns).toHaveLength(48);
    expect(wideModel.columns[0]?.key).toBe('nested.k0');
    expect(wideModel.columns[47]?.key).toBe('nested.k47');
  });
});
