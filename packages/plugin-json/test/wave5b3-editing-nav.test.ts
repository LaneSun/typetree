import { describe, expect, it } from 'vitest';
import {
  DocStore,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  validateSelection,
  type CellCoord,
  type CellSelection,
  type DocReader,
  type NodeId,
  type NodeSelection,
  type SemanticSelection,
} from '@typetree/core';
import { Context } from '@typetree/kernel';
import {
  JSON_I18N_EN,
  JSON_I18N_ZH,
  JSON_KEYMAP_BINDINGS,
  buildClipboardPayload,
  buildDeleteSelectionTransaction,
  buildDuplicateSelectionTransaction,
  buildMoveSiblingTransaction,
  buildPasteTransaction,
  buildReplaceMatchesTransaction,
  createJsonCommands,
  navigateSelection,
  navigateWithFoldAction,
  projectSelectionForViewMode,
  selectAllProgressive,
  selectAllSiblings,
  type JsonCommandDeps,
} from '../src/editing/index.js';
import {
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  createJsonViewStateStore,
} from '../src/lenses/index.js';
import {
  JsonViewStateKey,
  childIdsOf,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
} from '../src/contracts.js';
import { parseKeyChord } from '@typetree/plugin-sdk';

const encoder = new TextEncoder();

function createStoreFromJson(value: unknown): DocStore {
  const builder = new TapeBuilder(128);
  const keys = new KeyInternTable();
  let bytePos = 0;
  const pieces: string[] = [];

  const emit = (text: string): { start: number; end: number } => {
    const start = bytePos;
    pieces.push(text);
    bytePos += encoder.encode(text).length;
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
      const span = emit(String(current));
      return builder.addScalar(ScalarSubKind.Number, span.start, span.end);
    }
    if (typeof current === 'string') {
      const span = emit(JSON.stringify(current));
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
        const [key, val] = entries[i]!;
        if (i > 0) emit(',');
        const keySpan = emit(JSON.stringify(key));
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
  return DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );
}

function jsonOf(store: DocStore): unknown {
  return materializeJsonValue(store.reader, store.reader.rootId);
}

function nodeSel(id: NodeId): NodeSelection {
  return { type: 'nodes', anchorId: id, focusId: id, nodeIds: [id] };
}

function slotSel(parentId: NodeId, index: number): SemanticSelection {
  return { type: 'slot', parentId, index };
}

function findPair(reader: DocReader, mappingId: NodeId, key: string) {
  const pair = mappingPairsOf(reader, mappingId).find((p) => p.key === key);
  if (pair === undefined) throw new Error(`Missing mapping pair "${key}"`);
  return pair;
}

function cellCoord(reader: DocReader, rowId: NodeId, colKey: string): CellCoord {
  const pair = mappingPairsOf(reader, rowId).find((p) => p.key === colKey);
  return pair !== undefined
    ? { rowId, colKey, cellNodeId: pair.valueId }
    : { rowId, colKey };
}

function cellSel(
  reader: DocReader,
  containerId: NodeId,
  startRowId: NodeId,
  startCol: string,
  endRowId: NodeId,
  endCol: string,
): CellSelection {
  return {
    type: 'cells',
    containerId,
    anchor: cellCoord(reader, startRowId, startCol),
    focus: cellCoord(reader, endRowId, endCol),
  };
}

describe('wave5b3 — projected-table navigation', () => {
  it('navigates sorted and filtered object arrays and homogeneous maps in visible order', () => {
    const store = createStoreFromJson([
      { id: 'a', score: 3 },
      { id: 'b', score: 1 },
      { id: 'c', score: 2 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const viewState = createJsonViewStateStore();
    viewState.updateTableConfig(root, () => ({
      sort: { colKey: 'score', dir: 'asc' },
    }));

    const sorted = [rows[1]!, rows[2]!, rows[0]!];
    const start = cellSel(r, root, sorted[0]!, 'id', sorted[0]!, 'id');
    const down = navigateSelection(r, start, 'down', {
      viewState,
    }) as CellSelection;
    expect(down.type).toBe('cells');
    expect(down.focus.rowId).toBe(sorted[1]!);
    const downAgain = navigateSelection(r, down, 'down', {
      viewState,
    }) as CellSelection;
    expect(downAgain.focus.rowId).toBe(sorted[2]!);

    const filterState = createJsonViewStateStore();
    const filterStore = createStoreFromJson([
      { name: 'cat' },
      { name: 'dog' },
      { name: 'cow' },
    ]);
    const fr = filterStore.reader;
    const froot = fr.rootId;
    const frows = childIdsOf(fr, froot);
    filterState.updateTableConfig(froot, () => ({
      filter: { query: 'o' },
    }));
    const fstart = cellSel(fr, froot, frows[1]!, 'name', frows[1]!, 'name');
    const fdown = navigateSelection(fr, fstart, 'down', {
      viewState: filterState,
    }) as CellSelection;
    expect(fdown.focus.rowId).toBe(frows[2]!);

    const mapStore = createStoreFromJson({
      alpha: { v: 3, x: 'a' },
      beta: { v: 1, x: 'b' },
      gamma: { v: 2, x: 'c' },
    });
    const mr = mapStore.reader;
    const mroot = mr.rootId;
    const mapViewState = createJsonViewStateStore();
    mapViewState.updateTableConfig(mroot, () => ({
      sort: { colKey: 'v', dir: 'asc' },
      hiddenColumns: ['x'],
    }));
    const mapPairs = mappingPairsOf(mr, mroot);
    const mapRows = mapPairs.map((p) => p.valueId);
    const sortedMapRows = [mapRows[1]!, mapRows[2]!, mapRows[0]!];

    const keyCoord: CellCoord = {
      rowId: sortedMapRows[0]!,
      colKey: TABLE_MAP_KEY_COL,
      cellNodeId: mapPairs[1]!.keyId,
    };
    const mapStart: CellSelection = {
      type: 'cells',
      containerId: mroot,
      anchor: keyCoord,
      focus: keyCoord,
    };
    const right1 = navigateSelection(mr, mapStart, 'right', {
      viewState: mapViewState,
    }) as CellSelection;
    expect(right1.focus.colKey).toBe('v');
    const right2 = navigateSelection(mr, right1, 'right', {
      viewState: mapViewState,
    }) as CellSelection;
    expect(right2.focus.colKey).toBe(TABLE_EXTRA_COL);
    expect(right2.focus.cellNodeId).toBeUndefined();
    const rightClamp = navigateSelection(mr, right2, 'right', {
      viewState: mapViewState,
    }) as CellSelection;
    expect(rightClamp.focus.colKey).toBe(TABLE_EXTRA_COL);

    const mapDown = navigateSelection(mr, mapStart, 'down', {
      viewState: mapViewState,
    }) as CellSelection;
    expect(mapDown.focus.rowId).toBe(sortedMapRows[1]!);
    expect(mapDown.focus.cellNodeId).toBe(mapPairs[2]!.keyId);
  });

  it('navigateWithFoldAction unfolds, folds, and enters empty containers and DataTables', () => {
    const store = createStoreFromJson({ a: { b: 1 }, empty: {}, arr: [] });
    const r = store.reader;
    const root = r.rootId;
    const aPair = findPair(r, root, 'a');
    const emptyVal = findPair(r, root, 'empty').valueId;
    const arrVal = findPair(r, root, 'arr').valueId;
    const viewState = createJsonViewStateStore();
    const opts = {
      viewState,
      isCollapsed: (id: NodeId) => viewState.isCollapsed(id),
    };

    viewState.setCollapsed(aPair.valueId, true);
    const unfold = navigateWithFoldAction(
      r,
      nodeSel(aPair.valueId),
      'right',
      opts,
    );
    expect(unfold.unfoldNodeId).toBe(aPair.valueId);
    expect(unfold.selection).toEqual(nodeSel(aPair.valueId));

    viewState.setCollapsed(aPair.valueId, false);
    const fold = navigateWithFoldAction(
      r,
      nodeSel(aPair.valueId),
      'left',
      opts,
    );
    expect(fold.foldNodeId).toBe(aPair.valueId);
    viewState.setCollapsed(aPair.valueId, true);
    const leftAfterFold = navigateWithFoldAction(
      r,
      nodeSel(aPair.valueId),
      'left',
      opts,
    );
    expect(leftAfterFold.foldNodeId).toBeUndefined();
    expect(leftAfterFold.selection).toEqual(nodeSel(aPair.keyId));

    const enterEmpty = navigateWithFoldAction(
      r,
      nodeSel(emptyVal),
      'right',
      opts,
    );
    expect(enterEmpty.selection).toEqual(slotSel(emptyVal, 0));
    const enterEmptyArr = navigateWithFoldAction(
      r,
      nodeSel(arrVal),
      'right',
      opts,
    );
    expect(enterEmptyArr.selection).toEqual(slotSel(arrVal, 0));

    const collapsedStore = createStoreFromJson({ nested: { inner: 1 } });
    const cr = collapsedStore.reader;
    const cRoot = cr.rootId;
    const nestedVal = findPair(cr, cRoot, 'nested').valueId;
    const collapsedView = createJsonViewStateStore();
    collapsedView.setCollapsed(nestedVal, true);
    const blocked = navigateSelection(cr, nodeSel(nestedVal), 'right', {
      viewState: collapsedView,
      isCollapsed: (id) => collapsedView.isCollapsed(id),
    });
    expect(blocked).toEqual(nodeSel(nestedVal));

    const tableStore = createStoreFromJson([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const tr = tableStore.reader;
    const tRoot = tr.rootId;
    const tRows = childIdsOf(tr, tRoot);
    const tableViewState = createJsonViewStateStore();
    const tableEnter = navigateWithFoldAction(tr, nodeSel(tRoot), 'right', {
      viewState: tableViewState,
      isCollapsed: (id) => tableViewState.isCollapsed(id),
      isDataTable: () => true,
    });
    expect(tableEnter.selection?.type).toBe('cells');
    if (tableEnter.selection?.type === 'cells') {
      expect(tableEnter.selection.containerId).toBe(tRoot);
      expect(tableEnter.selection.focus.rowId).toBe(tRows[0]!);
      expect(tableEnter.selection.focus.colKey).toBe('a');
      expect(tableEnter.selection.focus.cellNodeId).toBe(
        cellCoord(tr, tRows[0]!, 'a').cellNodeId,
      );
    }
  });

  it('supports pageUp/pageDown on arrays, mappings, matrices, and DataTables with extend', () => {
    const arrStore = createStoreFromJson(
      Array.from({ length: 50 }, (_, i) => i),
    );
    const ar = arrStore.reader;
    const aKids = childIdsOf(ar, ar.rootId);
    const aSel = nodeSel(aKids[25]!);
    expect(
      navigateSelection(ar, aSel, 'pageUp', { pageSize: 10 }),
    ).toEqual(nodeSel(aKids[15]!));
    expect(
      navigateSelection(ar, aSel, 'pageDown', { pageSize: 10 }),
    ).toEqual(nodeSel(aKids[35]!));
    const aExt = navigateSelection(
      ar,
      nodeSel(aKids[5]!),
      'pageDown',
      { pageSize: 10, extend: true },
    ) as NodeSelection;
    expect(aExt.focusId).toBe(aKids[15]!);
    expect(aExt.nodeIds).toEqual(aKids.slice(5, 16));

    const entries = Array.from({ length: 50 }, (_, i) => [String(i), i]);
    const objStore = createStoreFromJson(Object.fromEntries(entries));
    const or = objStore.reader;
    const pairs = mappingPairsOf(or, or.rootId);
    const keySel = nodeSel(pairs[25]!.keyId);
    expect(
      navigateSelection(or, keySel, 'pageUp', { pageSize: 10 }),
    ).toEqual(nodeSel(pairs[15]!.keyId));
    expect(
      navigateSelection(or, keySel, 'pageDown', { pageSize: 10 }),
    ).toEqual(nodeSel(pairs[35]!.keyId));

    const matrixStore = createStoreFromJson(
      Array.from({ length: 40 }, (_, i) => i),
    );
    const mr = matrixStore.reader;
    const mKids = childIdsOf(mr, mr.rootId);
    expect(
      navigateSelection(mr, nodeSel(mKids[0]!), 'pageDown', {
        columnsOf: () => 4,
        pageSize: 2,
      }),
    ).toEqual(nodeSel(mKids[8]!));
    expect(
      navigateSelection(mr, nodeSel(mKids[39]!), 'pageUp', {
        columnsOf: () => 4,
        pageSize: 2,
      }),
    ).toEqual(nodeSel(mKids[31]!));

    const tableStore = createStoreFromJson(
      Array.from({ length: 30 }, (_, i) => ({ id: i })),
    );
    const tr = tableStore.reader;
    const tRoot = tr.rootId;
    const tRows = childIdsOf(tr, tRoot);
    const start = cellSel(tr, tRoot, tRows[10]!, 'id', tRows[10]!, 'id');
    const up = navigateSelection(tr, start, 'pageUp', {
      pageSize: 5,
    }) as CellSelection;
    expect(up.focus.rowId).toBe(tRows[5]!);
    const down = navigateSelection(tr, start, 'pageDown', {
      pageSize: 5,
    }) as CellSelection;
    expect(down.focus.rowId).toBe(tRows[15]!);
    const ext = navigateSelection(tr, start, 'pageDown', {
      pageSize: 5,
      extend: true,
    }) as CellSelection;
    expect(ext.anchor).toEqual(start.anchor);
    expect(ext.focus.rowId).toBe(tRows[15]!);
  });

  it('selectAllProgressive walks cell → row → table → container → siblings → root', () => {
    const store = createStoreFromJson({
      tbl: [
        { a: 1, b: 2 },
        { a: 3, b: 4 },
        { a: 5, b: 6 },
      ],
      other: 9,
    });
    const r = store.reader;
    const root = r.rootId;
    const tblVal = findPair(r, root, 'tbl').valueId;
    const rows = childIdsOf(r, tblVal);

    const cell = cellSel(
      r,
      tblVal,
      rows[0]!,
      'a',
      rows[0]!,
      'a',
    );
    const row = selectAllProgressive(r, cell) as CellSelection;
    expect(row.type).toBe('cells');
    expect(row.anchor.colKey).toBe('a');
    expect(row.focus.colKey).toBe('b');
    expect(row.anchor.rowId).toBe(rows[0]!);

    const table = selectAllProgressive(r, row) as CellSelection;
    expect(table.type).toBe('cells');
    expect(table.anchor.rowId).toBe(rows[0]!);
    expect(table.anchor.colKey).toBe('a');
    expect(table.focus.rowId).toBe(rows[2]!);
    expect(table.focus.colKey).toBe('b');

    const container = selectAllProgressive(r, table);
    expect(container).toEqual(nodeSel(tblVal));

    const siblings = selectAllProgressive(r, container) as NodeSelection;
    expect(siblings.type).toBe('nodes');
    expect(siblings.nodeIds).toEqual([
      findPair(r, root, 'tbl').valueId,
      findPair(r, root, 'other').valueId,
    ]);

    const parent = selectAllProgressive(r, siblings);
    expect(parent).toEqual(nodeSel(root));
    expect(selectAllProgressive(r, parent)).toEqual(nodeSel(root));
  });

  it('selectAllSiblings honors projected columns and rows', () => {
    const store = createStoreFromJson([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const viewState = createJsonViewStateStore();
    viewState.updateTableConfig(root, () => ({
      sort: { colKey: 'a', dir: 'desc' },
    }));
    const sel = cellSel(r, root, rows[0]!, 'a', rows[1]!, 'a');
    const expanded = selectAllSiblings(r, sel, { viewState }) as CellSelection;
    expect(expanded.type).toBe('cells');
    expect(expanded.anchor.rowId).toBe(rows[1]!);
    expect(expanded.focus.rowId).toBe(rows[0]!);
    expect(expanded.anchor.colKey).toBe('a');
    expect(expanded.focus.colKey).toBe('b');
  });

  it('projectSelectionForViewMode projects between tree and table selections', () => {
    const store = createStoreFromJson([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const aVal = findPair(r, rows[1]!, 'a').valueId;

    const projected = projectSelectionForViewMode(
      r,
      undefined,
      nodeSel(aVal),
      'table',
    ) as CellSelection;
    expect(projected.type).toBe('cells');
    expect(projected.containerId).toBe(root);
    expect(projected.focus.rowId).toBe(rows[1]!);
    expect(projected.focus.colKey).toBe('a');
    expect(projected.focus.cellNodeId).toBe(aVal);

    const fromRow = projectSelectionForViewMode(
      r,
      undefined,
      nodeSel(rows[0]!),
      'table',
    ) as CellSelection;
    expect(fromRow.focus.rowId).toBe(rows[0]!);
    expect(fromRow.focus.colKey).toBe('a');
    expect(fromRow.focus.cellNodeId).toBe(
      findPair(r, rows[0]!, 'a').valueId,
    );

    const fromContainer = projectSelectionForViewMode(
      r,
      undefined,
      nodeSel(root),
      'table',
    ) as CellSelection;
    expect(fromContainer.focus.rowId).toBe(rows[0]!);
    expect(fromContainer.focus.colKey).toBe('a');

    const mapStore = createStoreFromJson({
      alpha: { v: 1 },
      beta: { v: 2 },
    });
    const mr = mapStore.reader;
    const mroot = mr.rootId;
    const alphaPair = findPair(mr, mroot, 'alpha');
    const mappedKey = projectSelectionForViewMode(
      mr,
      undefined,
      nodeSel(alphaPair.keyId),
      'table',
    ) as CellSelection;
    expect(mappedKey.type).toBe('cells');
    expect(mappedKey.focus.rowId).toBe(alphaPair.valueId);
    expect(mappedKey.focus.colKey).toBe(TABLE_MAP_KEY_COL);
    expect(mappedKey.focus.cellNodeId).toBe(alphaPair.keyId);

    const cell = cellSel(r, root, rows[1]!, 'a', rows[1]!, 'a');
    const raw = projectSelectionForViewMode(r, undefined, cell, 'raw');
    expect(raw).toEqual(nodeSel(aVal));

    const viewState = createJsonViewStateStore();
    viewState.setLensMode(root, 'block');
    const block = projectSelectionForViewMode(r, viewState, cell, 'tree');
    expect(block).toEqual(nodeSel(aVal));

    viewState.setLensMode(root, 'table');
    const kept = projectSelectionForViewMode(r, viewState, cell, 'tree');
    expect(kept?.type).toBe('cells');

    const persistent = projectSelectionForViewMode(
      r,
      undefined,
      cell,
      'tree',
    );
    expect(persistent?.type).toBe('cells');
  });

  it('buildMoveSiblingTransaction moves object pairs, arrays, table rows, and map rows', () => {
    // Object pairs
    const objStore = createStoreFromJson({ a: 1, b: 2, c: 3 });
    const or = objStore.reader;
    const oRoot = or.rootId;
    const bKey = findPair(or, oRoot, 'b').keyId;
    const objSel = nodeSel(bKey);
    objStore.setSelection(objSel);
    const objTx = buildMoveSiblingTransaction(objStore, objSel, 'up');
    expect(objTx).not.toBeNull();
    expect(objTx!.steps[0]).toMatchObject({
      type: 'MoveChildren',
      parentId: oRoot,
      fromIndex: 2,
      count: 2,
      toIndex: 0,
    });
    objStore.dispatch(objTx!);
    expect(jsonOf(objStore)).toEqual({ b: 2, a: 1, c: 3 });
    expect(objStore.history.undoCount).toBe(1);
    expect(objStore.history.undo()).toBe(true);
    expect(jsonOf(objStore)).toEqual({ a: 1, b: 2, c: 3 });
    expect(objStore.selection.peek()).toEqual(objSel);
    expect(
      buildMoveSiblingTransaction(
        objStore,
        nodeSel(findPair(or, oRoot, 'a').keyId),
        'up',
      ),
    ).toBeNull();
    expect(
      buildMoveSiblingTransaction(
        objStore,
        nodeSel(findPair(or, oRoot, 'c').valueId),
        'down',
      ),
    ).toBeNull();

    // Array elements
    const arrStore = createStoreFromJson([1, 2, 3]);
    const ar = arrStore.reader;
    const aRoot = ar.rootId;
    const kids = childIdsOf(ar, aRoot);
    const arrSel = nodeSel(kids[1]!);
    arrStore.setSelection(arrSel);
    const arrTx = buildMoveSiblingTransaction(arrStore, arrSel, 'down');
    expect(arrTx).not.toBeNull();
    arrStore.dispatch(arrTx!);
    expect(jsonOf(arrStore)).toEqual([1, 3, 2]);

    // DataTable array rows
    const tableStore = createStoreFromJson([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
    const tr = tableStore.reader;
    const tRoot = tr.rootId;
    const tRows = childIdsOf(tr, tRoot);
    const tSel = cellSel(tr, tRoot, tRows[0]!, 'id', tRows[0]!, 'id');
    tableStore.setSelection(tSel);
    const rowTx = buildMoveSiblingTransaction(tableStore, tSel, 'down');
    expect(rowTx).not.toBeNull();
    tableStore.dispatch(rowTx!);
    expect(jsonOf(tableStore)).toEqual([
      { id: 2 },
      { id: 1 },
      { id: 3 },
    ]);
    expect(validateSelection(tableStore.reader, tableStore.selection.peek())).toBe(
      true,
    );

    // Homogeneous map rows
    const mapStore = createStoreFromJson({
      r1: { v: 1 },
      r2: { v: 2 },
      r3: { v: 3 },
    });
    const mr = mapStore.reader;
    const mRoot = mr.rootId;
    const r1Val = findPair(mr, mRoot, 'r1').valueId;
    const mSel = cellSel(mr, mRoot, r1Val, 'v', r1Val, 'v');
    mapStore.setSelection(mSel);
    const mapTx = buildMoveSiblingTransaction(mapStore, mSel, 'down');
    expect(mapTx).not.toBeNull();
    mapStore.dispatch(mapTx!);
    expect(mappingPairsOf(mapStore.reader, mRoot).map((p) => p.key)).toEqual([
      'r2',
      'r1',
      'r3',
    ]);

    // Sorted table refuses reorder
    const sortedStore = createStoreFromJson([
      { id: 1 },
      { id: 2 },
    ]);
    const sr = sortedStore.reader;
    const sRoot = sr.rootId;
    const sRows = childIdsOf(sr, sRoot);
    const sortViewState = createJsonViewStateStore();
    sortViewState.updateTableConfig(sRoot, () => ({
      sort: { colKey: 'id', dir: 'asc' },
    }));
    const sSel = cellSel(sr, sRoot, sRows[0]!, 'id', sRows[0]!, 'id');
    expect(
      buildMoveSiblingTransaction(sortedStore, sSel, 'down', sortViewState),
    ).toBeNull();
  });
});

describe('wave5b3 — cell edit, clipboard, and replace semantics', () => {
  it('keeps CellSelection valid on delete and focuses surviving row when deleting $key', () => {
    const store = createStoreFromJson([
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const sel = cellSel(r, root, rows[0]!, 'a', rows[0]!, 'a');
    store.setSelection(sel);
    const tx = buildDeleteSelectionTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([{ b: 2 }, { a: 3, b: 4 }]);
    const after = store.selection.peek();
    expect(after?.type).toBe('cells');
    if (after?.type === 'cells') {
      expect(after.containerId).toBe(root);
      expect(after.focus.rowId).toBe(rows[0]!);
      expect(after.focus.colKey).toBe('a');
      expect(after.focus.cellNodeId).toBeUndefined();
    }
    expect(validateSelection(store.reader, after)).toBe(true);

    const mapStore = createStoreFromJson({
      x: { v: 1 },
      y: { v: 2 },
      z: { v: 3 },
    });
    const mr = mapStore.reader;
    const mRoot = mr.rootId;
    const yVal = findPair(mr, mRoot, 'y').valueId;
    const keySel: CellSelection = {
      type: 'cells',
      containerId: mRoot,
      anchor: {
        rowId: yVal,
        colKey: TABLE_MAP_KEY_COL,
        cellNodeId: findPair(mr, mRoot, 'y').keyId,
      },
      focus: {
        rowId: yVal,
        colKey: TABLE_MAP_KEY_COL,
        cellNodeId: findPair(mr, mRoot, 'y').keyId,
      },
    };
    mapStore.setSelection(keySel);
    const mapTx = buildDeleteSelectionTransaction(mapStore, keySel);
    expect(mapTx).not.toBeNull();
    mapStore.dispatch(mapTx!);
    expect(mappingPairsOf(mapStore.reader, mRoot).map((p) => p.key)).toEqual([
      'x',
      'z',
    ]);
    const mapAfter = mapStore.selection.peek();
    expect(mapAfter?.type).toBe('cells');
    if (mapAfter?.type === 'cells') {
      expect(mapAfter.focus.colKey).toBe(TABLE_MAP_KEY_COL);
      expect(mapAfter.focus.rowId).toBe(findPair(mr, mRoot, 'z').valueId);
    }
    expect(validateSelection(mapStore.reader, mapAfter)).toBe(true);

    const singleMapStore = createStoreFromJson({ only: { v: 1 } });
    const smr = singleMapStore.reader;
    const smRoot = smr.rootId;
    const onlyVal = findPair(smr, smRoot, 'only').valueId;
    const onlyKey = findPair(smr, smRoot, 'only').keyId;
    const onlySel: CellSelection = {
      type: 'cells',
      containerId: smRoot,
      anchor: { rowId: onlyVal, colKey: TABLE_MAP_KEY_COL, cellNodeId: onlyKey },
      focus: { rowId: onlyVal, colKey: TABLE_MAP_KEY_COL, cellNodeId: onlyKey },
    };
    singleMapStore.setSelection(onlySel);
    const singleTx = buildDeleteSelectionTransaction(
      singleMapStore,
      onlySel,
    );
    expect(singleTx).not.toBeNull();
    singleMapStore.dispatch(singleTx!);
    expect(singleMapStore.selection.peek()).toEqual(nodeSel(smRoot));
  });

  it('duplicates table rows from a CellSelection with Ctrl+D semantics', () => {
    const store = createStoreFromJson([
      { id: 1 },
      { id: 2 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const sel = cellSel(r, root, rows[0]!, 'id', rows[0]!, 'id');
    store.setSelection(sel);
    const tx = buildDuplicateSelectionTransaction(store, sel);
    expect(tx).not.toBeNull();
    store.dispatch(tx!);
    expect(jsonOf(store)).toEqual([{ id: 1 }, { id: 1 }, { id: 2 }]);
    const after = store.selection.peek();
    expect(after?.type).toBe('cells');
    expect(validateSelection(store.reader, after)).toBe(true);
    expect(store.history.undoCount).toBe(1);
    expect(store.history.undo()).toBe(true);
    expect(jsonOf(store)).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('pastes into ghost cells and supports single-column multi-row and RFC-4180 CSV with BigInt', () => {
    const ghostStore = createStoreFromJson([
      { a: 1, b: 2 },
      { a: 3 },
    ]);
    const gr = ghostStore.reader;
    const gRoot = gr.rootId;
    const gRows = childIdsOf(gr, gRoot);
    const ghostSel: CellSelection = {
      type: 'cells',
      containerId: gRoot,
      anchor: { rowId: gRows[1]!, colKey: 'b' },
      focus: { rowId: gRows[1]!, colKey: 'b' },
    };
    ghostStore.setSelection(ghostSel);
    const ghostTx = buildPasteTransaction(ghostStore, ghostSel, '99');
    expect(ghostTx).not.toBeNull();
    ghostStore.dispatch(ghostTx!);
    expect(jsonOf(ghostStore)).toEqual([
      { a: 1, b: 2 },
      { a: 3, b: 99 },
    ]);
    const ghostAfter = ghostStore.selection.peek();
    expect(ghostAfter?.type).toBe('cells');
    if (ghostAfter?.type === 'cells') {
      expect(ghostAfter.focus.colKey).toBe('b');
      expect(ghostAfter.focus.cellNodeId).toBeDefined();
    }
    expect(validateSelection(ghostStore.reader, ghostAfter)).toBe(true);

    const multiStore = createStoreFromJson([{ v: 0 }, { v: 0 }, { v: 0 }]);
    const mr = multiStore.reader;
    const mRoot = mr.rootId;
    const mRows = childIdsOf(mr, mRoot);
    const mSel = cellSel(mr, mRoot, mRows[0]!, 'v', mRows[0]!, 'v');
    multiStore.setSelection(mSel);
    const multiTx = buildPasteTransaction(multiStore, mSel, '10\n20\n30');
    expect(multiTx).not.toBeNull();
    multiStore.dispatch(multiTx!);
    expect(jsonOf(multiStore)).toEqual([{ v: 10 }, { v: 20 }, { v: 30 }]);
    const multiAfter = multiStore.selection.peek();
    expect(multiAfter?.type).toBe('cells');
    if (multiAfter?.type === 'cells') {
      expect(multiAfter.anchor.rowId).toBe(mRows[0]!);
      expect(multiAfter.focus.rowId).toBe(mRows[2]!);
    }
    expect(validateSelection(multiStore.reader, multiAfter)).toBe(true);

    const csvStore = createStoreFromJson([
      { name: 'x', n: 1 },
      { name: 'y', n: 2 },
    ]);
    const cr = csvStore.reader;
    const cRoot = cr.rootId;
    const cRows = childIdsOf(cr, cRoot);
    const cSel = cellSel(cr, cRoot, cRows[0]!, 'name', cRows[1]!, 'n');
    csvStore.setSelection(cSel);
    const csvText = 'a,1\n"b,2",9007199254740993123456';
    const csvTx = buildPasteTransaction(csvStore, cSel, csvText);
    expect(csvTx).not.toBeNull();
    csvStore.dispatch(csvTx!);
    expect(readJsonString(cr, findPair(cr, cRows[0]!, 'name').valueId)).toBe('a');
    expect(readJsonNumberRaw(cr, findPair(cr, cRows[0]!, 'n').valueId)).toBe(
      '1',
    );
    expect(readJsonString(cr, findPair(cr, cRows[1]!, 'name').valueId)).toBe(
      'b,2',
    );
    const bigVal = findPair(cr, cRows[1]!, 'n').valueId;
    expect(cr.subKind(bigVal)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(cr, bigVal)).toBe('9007199254740993123456');
    expect(validateSelection(cr, csvStore.selection.peek())).toBe(true);

    const quotedStore = createStoreFromJson([{ name: 'x', n: 1 }]);
    const qr = quotedStore.reader;
    const qRoot = qr.rootId;
    const qRows = childIdsOf(qr, qRoot);
    const qSel = cellSel(qr, qRoot, qRows[0]!, 'name', qRows[0]!, 'n');
    const quotedTx = buildPasteTransaction(
      quotedStore,
      qSel,
      '"123",9007199254740993123456',
    );
    expect(quotedTx).not.toBeNull();
    quotedStore.dispatch(quotedTx!);
    const quotedName = findPair(qr, qRows[0]!, 'name').valueId;
    expect(qr.subKind(quotedName)).toBe(ScalarSubKind.String);
    expect(readJsonString(qr, quotedName)).toBe('123');
    const quotedN = findPair(qr, qRows[0]!, 'n').valueId;
    expect(qr.subKind(quotedN)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(qr, quotedN)).toBe('9007199254740993123456');
  });

  it('copies sorted table cells in visible order and pastes IR cells in sorted row order', () => {
    const store = createStoreFromJson([
      { name: 'c', v: 3 },
      { name: 'a', v: 1 },
      { name: 'b', v: 2 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    const viewState = createJsonViewStateStore();
    viewState.updateTableConfig(root, () => ({
      sort: { colKey: 'name', dir: 'asc' },
    }));
    const sel = cellSel(r, root, rows[1]!, 'name', rows[0]!, 'v');
    const payload = buildClipboardPayload(r, sel, viewState);
    expect(payload).not.toBeNull();
    expect(payload!.tsv).toBe('a\t1\nb\t2\nc\t3');

    const target = createStoreFromJson([
      { name: 'x', v: 0 },
      { name: 'y', v: 0 },
      { name: 'z', v: 0 },
    ]);
    const tr = target.reader;
    const tRoot = tr.rootId;
    const tRows = childIdsOf(tr, tRoot);
    const tSel = cellSel(tr, tRoot, tRows[0]!, 'name', tRows[2]!, 'v');
    target.setSelection(tSel);
    const pasteTx = buildPasteTransaction(
      target,
      tSel,
      'row-a\t10\nrow-b\t20\nrow-c\t30',
      viewState,
    );
    expect(pasteTx).not.toBeNull();
    target.dispatch(pasteTx!);
    expect(jsonOf(target)).toEqual([
      { name: 'row-a', v: 10 },
      { name: 'row-b', v: 20 },
      { name: 'row-c', v: 30 },
    ]);
  });

  it('uses ScalarCodec in replace with quotes/BigInt and skips invalid key replacements', () => {
    const store = createStoreFromJson({ n: 41 });
    const r = store.reader;
    const nVal = findPair(r, r.rootId, 'n').valueId;
    const quoted = buildReplaceMatchesTransaction(
      store,
      [{ nodeId: nVal, path: '$.n', matchKind: 'value', preview: '41' }],
      { query: '41', replacement: '"123"' },
    );
    expect(quoted.tx).not.toBeNull();
    store.dispatch(quoted.tx!);
    expect(r.subKind(nVal)).toBe(ScalarSubKind.String);
    expect(readJsonString(r, nVal)).toBe('123');

    const bigStore = createStoreFromJson({ n: 1 });
    const br = bigStore.reader;
    const bVal = findPair(br, br.rootId, 'n').valueId;
    const big = buildReplaceMatchesTransaction(
      bigStore,
      [{ nodeId: bVal, path: '$.n', matchKind: 'value', preview: '1' }],
      { query: '1', replacement: '9007199254740993123456' },
    );
    expect(big.tx).not.toBeNull();
    bigStore.dispatch(big.tx!);
    expect(br.subKind(bVal)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(br, bVal)).toBe('9007199254740993123456');

    const keyStore = createStoreFromJson({ oldkey: 1, keep: 2 });
    const kr = keyStore.reader;
    const keyId = findPair(kr, kr.rootId, 'oldkey').keyId;
    const match = {
      nodeId: keyId,
      path: '$.oldkey',
      matchKind: 'key' as const,
      preview: 'oldkey',
    };
    const emptyRes = buildReplaceMatchesTransaction(keyStore, [match], {
      query: 'oldkey',
      replacement: '',
      scope: 'keys',
    });
    expect(emptyRes.tx).toBeNull();
    expect(emptyRes.skippedCount).toBe(1);
    const newlineRes = buildReplaceMatchesTransaction(keyStore, [match], {
      query: 'oldkey',
      replacement: 'bad\nkey',
      scope: 'keys',
    });
    expect(newlineRes.tx).toBeNull();
    expect(newlineRes.skippedCount).toBe(1);
  });
});

describe('wave5b3 — keymap reconciliation', () => {
  it('registers i18n labels, new commands, and bindings cleanly', async () => {
    expect(JSON_I18N_ZH['json.cmd.navPageUp']).toBe('向上翻页');
    expect(JSON_I18N_ZH['json.cmd.navPageDown']).toBe('向下翻页');
    expect(JSON_I18N_ZH['json.cmd.moveUp']).toBe('上移项');
    expect(JSON_I18N_ZH['json.cmd.moveDown']).toBe('下移项');
    expect(JSON_I18N_EN['json.cmd.navPageUp']).toBe('Page Up');
    expect(JSON_I18N_EN['json.cmd.navPageDown']).toBe('Page Down');
    expect(JSON_I18N_EN['json.cmd.moveUp']).toBe('Move Item Up');
    expect(JSON_I18N_EN['json.cmd.moveDown']).toBe('Move Item Down');

    const commands = createJsonCommands();
    const byId = new Map(commands.map((c) => [c.id, c] as const));
    for (const id of [
      'json.nav.pageUp',
      'json.nav.pageDown',
      'json.nav.extendPageUp',
      'json.nav.extendPageDown',
      'json.edit.moveUp',
      'json.edit.moveDown',
    ]) {
      expect(byId.has(id)).toBe(true);
    }
    for (const binding of JSON_KEYMAP_BINDINGS) {
      expect(byId.has(binding.commandId)).toBe(true);
    }
    expect(
      JSON_KEYMAP_BINDINGS.some(
        (b) => b.key === 'PageUp' && b.commandId === 'json.nav.pageUp',
      ),
    ).toBe(true);
    expect(
      JSON_KEYMAP_BINDINGS.some(
        (b) => b.key === 'PageDown' && b.commandId === 'json.nav.pageDown',
      ),
    ).toBe(true);
    expect(
      JSON_KEYMAP_BINDINGS.some(
        (b) =>
          b.key === 'Shift+PageUp' &&
          b.commandId === 'json.nav.extendPageUp',
      ),
    ).toBe(true);
    expect(
      JSON_KEYMAP_BINDINGS.some(
        (b) =>
          b.key === 'Shift+PageDown' &&
          b.commandId === 'json.nav.extendPageDown',
      ),
    ).toBe(true);
    expect(
      JSON_KEYMAP_BINDINGS.some(
        (b) => b.key === 'e' && b.commandId === 'json.edit.extract',
      ),
    ).toBe(true);
    const moveUpBinding = JSON_KEYMAP_BINDINGS.find(
      (b) => b.commandId === 'json.edit.moveUp',
    );
    const moveDownBinding = JSON_KEYMAP_BINDINGS.find(
      (b) => b.commandId === 'json.edit.moveDown',
    );
    expect(moveUpBinding).toBeDefined();
    expect(moveDownBinding).toBeDefined();
    expect(parseKeyChord(moveUpBinding!.key)).toMatchObject({
      key: 'ArrowUp',
      alt: true,
    });
    expect(parseKeyChord(moveDownBinding!.key)).toMatchObject({
      key: 'ArrowDown',
      alt: true,
    });

    const ctx = new Context('wave5b3-keymap');
    const viewState = createJsonViewStateStore();
    ctx.provideService(JsonViewStateKey, viewState);
    const arrStore = createStoreFromJson(
      Array.from({ length: 30 }, (_, i) => i),
    );
    const arrRoot = arrStore.reader.rootId;
    const arrKids = childIdsOf(arrStore.reader, arrRoot);
    arrStore.setSelection(nodeSel(arrKids[0]!));
    expect(
      await byId.get('json.nav.pageDown')!.execute({
        ctx,
        store: arrStore,
      }),
    ).toBe(true);
    expect((arrStore.selection.peek() as NodeSelection).focusId).toBe(
      arrKids[20]!,
    );
    expect(
      await byId.get('json.nav.pageUp')!.execute({
        ctx,
        store: arrStore,
      }),
    ).toBe(true);
    expect((arrStore.selection.peek() as NodeSelection).focusId).toBe(
      arrKids[0]!,
    );

    const objStore = createStoreFromJson({ a: 1, b: 2 });
    const or = objStore.reader;
    const oRoot = or.rootId;
    const bKey = findPair(or, oRoot, 'b').keyId;
    objStore.setSelection(nodeSel(bKey));
    expect(
      await byId.get('json.edit.moveUp')!.execute({
        ctx,
        store: objStore,
      }),
    ).toBe(true);
    expect(jsonOf(objStore)).toEqual({ b: 2, a: 1 });
    expect(
      await byId.get('json.edit.moveDown')!.execute({
        ctx,
        store: objStore,
      }),
    ).toBe(true);
    expect(jsonOf(objStore)).toEqual({ a: 1, b: 2 });
  });

  it('passes viewState through selectAll, delete, clear, duplicate, copy, and paste commands', async () => {
    const captured: Array<{ text: string; mime?: string }> = [];
    const deps: JsonCommandDeps = {
      onCopyText: (text, mime) => {
        captured.push({ text, mime });
      },
    };
    const ctx = new Context('wave5b3-keymap-viewstate');
    const viewState = createJsonViewStateStore();
    ctx.provideService(JsonViewStateKey, viewState);
    const store = createStoreFromJson([
      { name: 'b', v: 2 },
      { name: 'a', v: 1 },
    ]);
    const r = store.reader;
    const root = r.rootId;
    const rows = childIdsOf(r, root);
    viewState.updateTableConfig(root, () => ({
      sort: { colKey: 'name', dir: 'asc' },
    }));
    const byId = new Map(
      createJsonCommands(deps).map((c) => [c.id, c] as const),
    );
    const sel = cellSel(r, root, rows[0]!, 'name', rows[1]!, 'v');
    store.setSelection(sel);
    expect(
      await byId.get('json.clipboard.copy')!.execute({
        ctx,
        store,
        args: { plain: true },
      }),
    ).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.text).toContain('"a"');
    expect(captured[0]!.text.indexOf('"a"')).toBeLessThan(
      captured[0]!.text.indexOf('"b"'),
    );

    const pasteSel = cellSel(r, root, rows[1]!, 'v', rows[1]!, 'v');
    store.setSelection(pasteSel);
    expect(
      await byId.get('json.clipboard.paste')!.execute({
        ctx,
        store,
        args: '99',
      }),
    ).toBe(true);
    expect(readJsonNumberRaw(r, findPair(r, rows[1]!, 'v').valueId)).toBe(
      '99',
    );
  });
});
