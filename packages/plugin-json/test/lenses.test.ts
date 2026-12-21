import { describe, expect, it } from 'vitest';
import { parseTree, type Node as JsoncNode } from 'jsonc-parser';
import {
  DocStore,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  Prec,
  ScalarSubKind,
  TapeBuilder,
  validateSelection,
  type CellSelection,
  type DocReader,
  type NodeId,
  type SemanticSelection,
  type Transaction,
} from '@typetree/core';
import {
  LayoutArena,
  type DataTableMeta,
  type PrimitiveDescriptor,
} from '@typetree/layout-renderer';
import {
  MAX_AUTO_TABLE_COLS,
  VIEW_KEY_LENS_MODE,
  VIEW_KEY_MATRIX_COLS,
  VIEW_KEY_TABLE_CONFIG,
  isJsonBigIntLexeme,
  mappingPairsOf,
  materializeJsonValue,
  readJsonNumberRaw,
  readJsonString,
} from '../src/contracts.js';
import {
  ALL_JSON_LENSES,
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  TableDrillStack,
  VIEW_KEY_COLLAPSED,
  attachViewStateToStore,
  buildDiscreteRowDeleteTransaction,
  buildGhostCellInsertTransaction,
  buildJsonDataTableMeta,
  buildMatrixScaleTransaction,
  buildMatrixStepColumnsTransaction,
  buildPasteTsvTransaction,
  buildRenameColumnTransaction,
  buildWriteBackSortOrderTransaction,
  computeAutoMatrixColumns,
  computeJaccardOverlap,
  createJsonNodeDescriber,
  createJsonViewStateStore,
  detectColumnRenameConflicts,
  detectNumericMatrix,
  detectTabularKind,
  getExtraRowEntries,
  hideTableColumn,
  jsonBlockLens,
  jsonMatrixLens,
  jsonRawLens,
  jsonTableLens,
  parseTsvGrid,
  promoteExtraColumn,
  projectByteOffsetToNode,
  projectNodeToByteSpan,
  projectRawOffsetToSelection,
  projectSelectionToRawRange,
  reorderTableColumns,
  serializeTableSelectionToTsv,
  shouldRecommendTable,
} from '../src/lenses/index.js';

// ---------------------------------------------------------------------------
// Test store builder (standalone: does not import the codec)
// ---------------------------------------------------------------------------

function buildUtf16ToUtf8Map(text: string): Uint32Array {
  const map = new Uint32Array(text.length + 1);
  let bytePos = 0;
  let i = 0;
  while (i < text.length) {
    map[i] = bytePos;
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytePos += 1;
      i += 1;
    } else if (code < 0x800) {
      bytePos += 2;
      i += 1;
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < text.length
    ) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        map[i + 1] = bytePos;
        bytePos += 4;
        i += 2;
      } else {
        bytePos += 3;
        i += 1;
      }
    } else {
      bytePos += 3;
      i += 1;
    }
  }
  map[text.length] = bytePos;
  return map;
}

function buildJsonStoreFromText(jsonText: string): DocStore {
  const sourceBytes = new TextEncoder().encode(jsonText);
  const utf16ToUtf8 = buildUtf16ToUtf8Map(jsonText);
  const toByte = (utf16Offset: number): number => {
    const clamped = Math.max(0, Math.min(jsonText.length, utf16Offset));
    return utf16ToUtf8[clamped] ?? sourceBytes.length;
  };

  const tree = parseTree(jsonText, undefined, {
    disallowComments: true,
    allowTrailingComma: false,
  });
  if (tree === undefined) {
    throw new Error('parseTree failed to produce a root node');
  }

  const builder = new TapeBuilder(64);
  const keys = new KeyInternTable();

  const byteSpan = (node: JsoncNode): [number, number] => [
    toByte(node.offset),
    toByte(node.offset + node.length),
  ];

  const buildNode = (node: JsoncNode): NodeId => {
    const [spanStart, spanEnd] = byteSpan(node);
    switch (node.type) {
      case 'object': {
        const objId = builder.addContainer(
          NodeKind.Mapping,
          spanStart,
          spanEnd,
        );
        const seenKeys = new Set<string>();
        for (const property of node.children ?? []) {
          if (property.type !== 'property') {
            throw new Error('Expected property child in JSON object');
          }
          const keyNode = property.children?.[0];
          const valueNode = property.children?.[1];
          if (keyNode === undefined || valueNode === undefined) {
            throw new Error('Malformed JSON property node');
          }
          const rawKey = jsonText.slice(
            keyNode.offset,
            keyNode.offset + keyNode.length,
          );
          const decodedKey: unknown = JSON.parse(rawKey);
          const key = typeof decodedKey === 'string' ? decodedKey : rawKey;
          const [keyStart, keyEnd] = byteSpan(keyNode);
          const isDup = seenKeys.has(key);
          seenKeys.add(key);
          const keyId = builder.addKey(
            keys.intern(key),
            keyStart,
            keyEnd,
            isDup ? FLAG_HAS_DUP_KEY : 0,
          );
          const valueId = buildNode(valueNode);
          builder.appendChild(objId, keyId);
          builder.appendChild(objId, valueId);
        }
        return objId;
      }
      case 'array': {
        const arrId = builder.addContainer(
          NodeKind.Sequence,
          spanStart,
          spanEnd,
        );
        for (const child of node.children ?? []) {
          builder.appendChild(arrId, buildNode(child));
        }
        return arrId;
      }
      case 'string':
        return builder.addScalar(
          ScalarSubKind.String,
          spanStart,
          spanEnd,
        );
      case 'number': {
        const raw = jsonText.slice(node.offset, node.offset + node.length);
        const subKind = isJsonBigIntLexeme(raw)
          ? ScalarSubKind.BigInt
          : ScalarSubKind.Number;
        return builder.addScalar(subKind, spanStart, spanEnd);
      }
      case 'boolean': {
        const raw = jsonText.slice(node.offset, node.offset + node.length);
        return builder.addScalar(
          raw === 'true'
            ? ScalarSubKind.BoolTrue
            : ScalarSubKind.BoolFalse,
          spanStart,
          spanEnd,
        );
      }
      case 'null':
        return builder.addScalar(ScalarSubKind.Null, spanStart, spanEnd);
      default:
        throw new Error(`Unsupported JSON tree node type: ${node.type}`);
    }
  };

  const rootId = buildNode(tree);
  const finished = builder.finish(rootId);
  return new DocStore({
    tape: finished.tape,
    rootId: finished.rootId,
    sourceBytes,
    keys,
  });
}

interface ErrorStoreResult {
  readonly store: DocStore;
  readonly errorNodeId: NodeId;
  readonly rootId: NodeId;
}

function buildJsonStoreWithError(): ErrorStoreResult {
  const jsonText = '{"ok":true,"broken":INVALID}';
  const sourceBytes = new TextEncoder().encode(jsonText);
  const builder = new TapeBuilder(32);
  const keys = new KeyInternTable();
  const rootId = builder.addContainer(
    NodeKind.Mapping,
    0,
    sourceBytes.length,
  );

  const okKeyStart = jsonText.indexOf('"ok"');
  const okKeyId = builder.addKey(
    keys.intern('ok'),
    okKeyStart,
    okKeyStart + 4,
  );
  const trueStart = jsonText.indexOf('true');
  const trueId = builder.addScalar(
    ScalarSubKind.BoolTrue,
    trueStart,
    trueStart + 4,
  );

  const brokenKeyStart = jsonText.indexOf('"broken"');
  const brokenKeyId = builder.addKey(
    keys.intern('broken'),
    brokenKeyStart,
    brokenKeyStart + 8,
  );
  const invalidStart = jsonText.indexOf('INVALID');
  const errorNodeId = builder.allocNode(
    NodeKind.Error,
    0,
    FLAG_HAS_ERROR,
    0,
    invalidStart,
    invalidStart + 7,
  );

  builder.appendChild(rootId, okKeyId);
  builder.appendChild(rootId, trueId);
  builder.appendChild(rootId, brokenKeyId);
  builder.appendChild(rootId, errorNodeId);

  const finished = builder.finish(rootId);
  const store = new DocStore({
    tape: finished.tape,
    rootId: finished.rootId,
    sourceBytes,
    keys,
  });
  return { store, errorNodeId, rootId };
}

// ---------------------------------------------------------------------------
// Small general helpers
// ---------------------------------------------------------------------------

function must<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function childIds(reader: DocReader, parentId: NodeId): NodeId[] {
  const ids: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) ids.push(child);
  return ids;
}

function findAllNodeIds(
  reader: DocReader,
  nodeId: NodeId,
  out: NodeId[] = [],
): NodeId[] {
  out.push(nodeId);
  for (const child of reader.childrenOf(nodeId)) {
    findAllNodeIds(reader, child, out);
  }
  return out;
}

function valueIdForKey(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): NodeId {
  const pair = must(
    mappingPairsOf(reader, mappingId).find((entry) => entry.key === key),
    `value for key ${key}`,
  );
  return pair.valueId;
}

function keyIdForKey(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): NodeId {
  const pair = must(
    mappingPairsOf(reader, mappingId).find((entry) => entry.key === key),
    `key ${key}`,
  );
  return pair.keyId;
}

function readRowPairs(
  reader: DocReader,
  rowId: NodeId,
): Array<[string, unknown]> {
  return mappingPairsOf(reader, rowId).map((pair) => [
    pair.key,
    materializeJsonValue(reader, pair.valueId),
  ]);
}

interface RenderCtxLike {
  readonly reader: DocReader;
  readonly store: DocStore;
  readonly nodeId: NodeId;
  readonly selection: SemanticSelection | null;
}

interface LensLike<TView> {
  readonly render?: (ctx: RenderCtxLike) => TView;
}

function invokeRender<TView>(
  lens: LensLike<TView>,
  reader: DocReader,
  store: DocStore,
  nodeId: NodeId,
): TView {
  if (lens.render === undefined) {
    throw new Error('Lens missing render()');
  }
  return lens.render({ reader, store, nodeId, selection: null });
}

function matchCtx(reader: DocReader, nodeId: NodeId) {
  return {
    reader,
    nodeId,
    kind: reader.kind(nodeId),
    traits: reader.traits(nodeId),
  };
}

// ---------------------------------------------------------------------------
// 1. View state store & store attachment
// ---------------------------------------------------------------------------

describe('JSON view state store & attachment', () => {
  it('supports lens mode, matrix columns clamping/clearing, table config, versioning and pruning', () => {
    const viewState = createJsonViewStateStore();
    const node: NodeId = 1;
    const other: NodeId = 2;

    expect(viewState.version).toBe(0);
    expect(viewState.get(node)).toBeUndefined();

    viewState.setLensMode(node, 'table');
    expect(viewState.version).toBe(1);
    expect(viewState.get(node)).toEqual({ lensMode: 'table' });

    // No-op suppression.
    viewState.setLensMode(node, 'table');
    expect(viewState.version).toBe(1);

    viewState.setLensMode(node, 'raw');
    expect(viewState.version).toBe(2);
    expect(viewState.get(node)?.lensMode).toBe('raw');

    viewState.setMatrixColumns(node, 3.9);
    expect(viewState.getMatrixColumns(node)).toBe(3);
    expect(viewState.get(node)).toEqual({
      lensMode: 'raw',
      matrixColumns: 3,
    });
    const afterSet = viewState.version;
    expect(afterSet).toBe(3);

    viewState.setMatrixColumns(node, 0);
    expect(viewState.getMatrixColumns(node)).toBe(1);
    expect(viewState.version).toBe(afterSet + 1);

    // Clamp no-op.
    const atOneVersion = viewState.version;
    viewState.setMatrixColumns(node, -8);
    expect(viewState.getMatrixColumns(node)).toBe(1);
    expect(viewState.version).toBe(atOneVersion);

    // Non-finite clears the override.
    viewState.setMatrixColumns(node, Number.NaN);
    expect(viewState.getMatrixColumns(node)).toBeUndefined();
    expect(viewState.version).toBe(atOneVersion + 1);
    expect(viewState.get(node)).toEqual({ lensMode: 'raw' });

    // Clearing the only field prunes the node entry entirely.
    viewState.setLensMode(other, 'block');
    expect(viewState.get(other)).toEqual({ lensMode: 'block' });
    viewState.setMatrixColumns(other, 4);
    expect(viewState.get(other)).toEqual({
      lensMode: 'block',
      matrixColumns: 4,
    });
    viewState.setMatrixColumns(other, undefined);
    expect(viewState.get(other)).toEqual({ lensMode: 'block' });

    const beforeEmptyTableConfig = viewState.version;
    viewState.updateTableConfig(other, () => ({}));
    expect(viewState.version).toBe(beforeEmptyTableConfig);
    expect(viewState.get(other)).toEqual({ lensMode: 'block' });

    viewState.updateTableConfig(other, (prev) => ({
      ...prev,
      maxPreviewRows: 10,
    }));
    expect(viewState.getTableConfig(other)).toEqual({ maxPreviewRows: 10 });
    expect(viewState.version).toBe(beforeEmptyTableConfig + 1);

    // Deep-ish equal config is a no-op.
    viewState.updateTableConfig(other, () => ({ maxPreviewRows: 10 }));
    expect(viewState.version).toBe(beforeEmptyTableConfig + 1);

    // Updater returning prev is a no-op.
    viewState.updateTableConfig(other, (prev) => prev);
    expect(viewState.version).toBe(beforeEmptyTableConfig + 1);

    // Clearing table config prunes the entry.
    viewState.updateTableConfig(other, () => ({}));
    expect(viewState.getTableConfig(other)).toBeUndefined();
    expect(viewState.get(other)).toEqual({ lensMode: 'block' });
    expect(viewState.version).toBe(beforeEmptyTableConfig + 2);
  });

  it('clears matrix columns override for a node without lens mode and prunes state', () => {
    const viewState = createJsonViewStateStore();
    const node: NodeId = 42;
    viewState.setMatrixColumns(node, 5);
    expect(viewState.get(node)).toEqual({ matrixColumns: 5 });
    viewState.setMatrixColumns(node, undefined);
    expect(viewState.get(node)).toBeUndefined();
  });

  it('notifies subscribers and supports unsubscribe', () => {
    const viewState = createJsonViewStateStore();
    let calls = 0;
    const dispose = viewState.subscribe(() => {
      calls += 1;
    });
    viewState.setLensMode(1, 'table');
    expect(calls).toBe(1);
    viewState.setLensMode(1, 'table');
    expect(calls).toBe(1);
    viewState.setLensMode(1, 'block');
    expect(calls).toBe(2);
    dispose();
    viewState.setLensMode(1, 'raw');
    expect(calls).toBe(2);
    dispose();
  });

  it('applies all supported view effects and ignores unknown or invalid keys', () => {
    const viewState = createJsonViewStateStore();
    const node: NodeId = 7;

    viewState.applyViewEffect(node, VIEW_KEY_LENS_MODE, 'matrix');
    expect(viewState.get(node)?.lensMode).toBe('matrix');
    const afterLensSet = viewState.version;

    viewState.applyViewEffect(node, VIEW_KEY_LENS_MODE, 'matrix');
    expect(viewState.version).toBe(afterLensSet);

    viewState.applyViewEffect(node, VIEW_KEY_LENS_MODE, 'not-a-mode');
    expect(viewState.version).toBe(afterLensSet);
    expect(viewState.get(node)?.lensMode).toBe('matrix');

    viewState.applyViewEffect(node, VIEW_KEY_LENS_MODE, undefined);
    expect(viewState.get(node)?.lensMode).toBeUndefined();
    const afterLensClear = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_LENS_MODE, undefined);
    expect(viewState.version).toBe(afterLensClear);
    expect(viewState.get(node)).toBeUndefined();

    viewState.applyViewEffect(node, VIEW_KEY_MATRIX_COLS, 4.8);
    expect(viewState.getMatrixColumns(node)).toBe(4);
    viewState.applyViewEffect(node, VIEW_KEY_MATRIX_COLS, 0);
    expect(viewState.getMatrixColumns(node)).toBe(1);
    const afterMatrixSet = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_MATRIX_COLS, Number.POSITIVE_INFINITY);
    expect(viewState.version).toBe(afterMatrixSet);
    viewState.applyViewEffect(node, VIEW_KEY_MATRIX_COLS, '3');
    expect(viewState.version).toBe(afterMatrixSet);
    viewState.applyViewEffect(node, VIEW_KEY_MATRIX_COLS, undefined);
    expect(viewState.get(node)).toBeUndefined();
    const afterMatrixClear = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_MATRIX_COLS, undefined);
    expect(viewState.version).toBe(afterMatrixClear);

    viewState.applyViewEffect(node, VIEW_KEY_TABLE_CONFIG, {
      sort: { colKey: 'id', dir: 'desc' },
      maxPreviewRows: 5,
    });
    expect(viewState.getTableConfig(node)).toEqual({
      sort: { colKey: 'id', dir: 'desc' },
      maxPreviewRows: 5,
    });
    const afterTableConfig = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_TABLE_CONFIG, 'invalid');
    expect(viewState.version).toBe(afterTableConfig);
    viewState.applyViewEffect(node, VIEW_KEY_TABLE_CONFIG, undefined);
    expect(viewState.getTableConfig(node)).toBeUndefined();
    expect(viewState.get(node)).toBeUndefined();
    const afterTableClear = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_TABLE_CONFIG, undefined);
    expect(viewState.version).toBe(afterTableClear);

    viewState.applyViewEffect(node, VIEW_KEY_COLLAPSED, true);
    expect(viewState.get(node)?.collapsed).toBe(true);
    const afterCollapsed = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_COLLAPSED, true);
    expect(viewState.version).toBe(afterCollapsed);
    viewState.applyViewEffect(node, VIEW_KEY_COLLAPSED, 'yes');
    expect(viewState.version).toBe(afterCollapsed);
    viewState.applyViewEffect(node, VIEW_KEY_COLLAPSED, false);
    expect(viewState.get(node)?.collapsed).toBe(false);
    viewState.applyViewEffect(node, VIEW_KEY_COLLAPSED, undefined);
    expect(viewState.get(node)).toBeUndefined();
    const afterCollapsedClear = viewState.version;
    viewState.applyViewEffect(node, VIEW_KEY_COLLAPSED, undefined);
    expect(viewState.version).toBe(afterCollapsedClear);

    const versionBeforeUnknown = viewState.version;
    viewState.applyViewEffect(node, 'json.unknownKey', 123);
    expect(viewState.version).toBe(versionBeforeUnknown);
    expect(viewState.get(node)).toBeUndefined();
  });

  it('replays viewEffects from dispatch, undo, redo and stops after dispose', () => {
    const store = buildJsonStoreFromText('[1,2,3]');
    const rootId = store.reader.rootId;
    const viewState = createJsonViewStateStore();
    const dispose = attachViewStateToStore(store, viewState);

    const transaction: Transaction = {
      steps: [],
      viewEffects: [
        {
          nodeId: rootId,
          key: VIEW_KEY_LENS_MODE,
          prev: undefined,
          next: 'matrix',
        },
      ],
      label: 'Set matrix lens mode',
    };

    store.dispatch(transaction);
    expect(viewState.get(rootId)?.lensMode).toBe('matrix');
    expect(store.getViewState(rootId, VIEW_KEY_LENS_MODE)).toBe('matrix');

    expect(store.history.undo(1)).toBe(true);
    expect(viewState.get(rootId)).toBeUndefined();
    expect(store.getViewState(rootId, VIEW_KEY_LENS_MODE)).toBeUndefined();

    expect(store.history.redo(1)).toBe(true);
    expect(viewState.get(rootId)?.lensMode).toBe('matrix');

    dispose();

    store.dispatch({
      steps: [],
      viewEffects: [
        {
          nodeId: rootId,
          key: VIEW_KEY_LENS_MODE,
          prev: 'matrix',
          next: 'table',
        },
      ],
      label: 'After dispose',
    });
    expect(store.getViewState(rootId, VIEW_KEY_LENS_MODE)).toBe('table');
    expect(viewState.get(rootId)?.lensMode).toBe('matrix');
  });
});

// ---------------------------------------------------------------------------
// 2. Matrix scaler
// ---------------------------------------------------------------------------

describe('JSON matrix scaler', () => {
  it('detects uniform and jagged numeric matrices and rejects non-matrices', () => {
    const uniform = buildJsonStoreFromText('[[1,2],[3,4]]');
    expect(
      detectNumericMatrix(uniform.reader, uniform.reader.rootId),
    ).toEqual({ is2DMatrix: true, maxRowCols: 2 });

    const jagged = buildJsonStoreFromText('[[1,2],[3,4,5]]');
    expect(detectNumericMatrix(jagged.reader, jagged.reader.rootId)).toEqual({
      is2DMatrix: true,
      maxRowCols: 3,
    });

    const oneDim = buildJsonStoreFromText('[1,2,3]');
    expect(detectNumericMatrix(oneDim.reader, oneDim.reader.rootId)).toEqual({
      is2DMatrix: false,
      maxRowCols: 0,
    });

    const nonNumeric = buildJsonStoreFromText('[[1,"a"],[3,4]]');
    expect(
      detectNumericMatrix(nonNumeric.reader, nonNumeric.reader.rootId),
    ).toEqual({ is2DMatrix: false, maxRowCols: 0 });

    const emptyInner = buildJsonStoreFromText('[[],[]]');
    expect(
      detectNumericMatrix(emptyInner.reader, emptyInner.reader.rootId),
    ).toEqual({ is2DMatrix: false, maxRowCols: 0 });

    const mixedOuter = buildJsonStoreFromText('[[1,2],3]');
    expect(
      detectNumericMatrix(mixedOuter.reader, mixedOuter.reader.rootId),
    ).toEqual({ is2DMatrix: false, maxRowCols: 0 });
  });

  it('computes automatic matrix columns across shapes', () => {
    const matrix2d = buildJsonStoreFromText('[[1,2],[3,4,5]]');
    expect(
      computeAutoMatrixColumns(matrix2d.reader, matrix2d.reader.rootId),
    ).toBe(1);
    const firstInner = must(
      childIds(matrix2d.reader, matrix2d.reader.rootId)[0],
      'first matrix row',
    );
    expect(computeAutoMatrixColumns(matrix2d.reader, firstInner)).toBe(3);

    const smallNumbers = buildJsonStoreFromText('[1,2,3]');
    expect(
      computeAutoMatrixColumns(smallNumbers.reader, smallNumbers.reader.rootId),
    ).toBe(3);

    const manyNumbers = buildJsonStoreFromText(
      '[1,2,3,4,5,6,7,8,9,10]',
    );
    expect(
      computeAutoMatrixColumns(manyNumbers.reader, manyNumbers.reader.rootId),
    ).toBe(8);

    const compactMixed = buildJsonStoreFromText('[true,false,null,1]');
    expect(
      computeAutoMatrixColumns(compactMixed.reader, compactMixed.reader.rootId),
    ).toBe(4);

    const shortStrings = buildJsonStoreFromText('["a","b","c","d","e"]');
    expect(
      computeAutoMatrixColumns(shortStrings.reader, shortStrings.reader.rootId),
    ).toBe(4);

    const longStrings = buildJsonStoreFromText(
      '["a","this string is much longer than sixteen chars","c"]',
    );
    expect(
      computeAutoMatrixColumns(longStrings.reader, longStrings.reader.rootId),
    ).toBe(1);

    const multilineStrings = buildJsonStoreFromText(
      '["a","line1\\nline2"]',
    );
    expect(
      computeAutoMatrixColumns(
        multilineStrings.reader,
        multilineStrings.reader.rootId,
      ),
    ).toBe(1);

    const objectArray = buildJsonStoreFromText('[{"a":1},{"a":2}]');
    expect(
      computeAutoMatrixColumns(objectArray.reader, objectArray.reader.rootId),
    ).toBe(1);
  });

  it('scales multiple arrays in one transaction with clamping, single-step undo and redo', () => {
    const store = buildJsonStoreFromText('[[1,2],[3,4],[5,6]]');
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIds(reader, rootId);
    const row0 = must(rows[0], 'row 0');
    const row1 = must(rows[1], 'row 1');
    const row2 = must(rows[2], 'row 2');

    const viewState = createJsonViewStateStore();
    viewState.setMatrixColumns(rootId, 2);
    viewState.setMatrixColumns(row0, 2);
    viewState.setMatrixColumns(row1, 3);
    const dispose = attachViewStateToStore(store, viewState);

    const txn = buildMatrixScaleTransaction(
      store,
      viewState,
      [rootId, rootId, row0, row1, row2, NONE_ID, 99999],
      0,
    );
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected matrix scale transaction');
    expect(txn.steps).toEqual([]);
    expect(txn.viewEffects?.length).toBe(4);
    for (const effect of txn.viewEffects ?? []) {
      expect(effect.key).toBe(VIEW_KEY_MATRIX_COLS);
      expect(effect.next).toBe(1);
    }

    store.dispatch(txn);
    expect(viewState.getMatrixColumns(rootId)).toBe(1);
    expect(viewState.getMatrixColumns(row0)).toBe(1);
    expect(viewState.getMatrixColumns(row1)).toBe(1);
    expect(viewState.getMatrixColumns(row2)).toBe(1);

    expect(store.history.undo(1)).toBe(true);
    expect(viewState.getMatrixColumns(rootId)).toBe(2);
    expect(viewState.getMatrixColumns(row0)).toBe(2);
    expect(viewState.getMatrixColumns(row1)).toBe(3);
    expect(viewState.getMatrixColumns(row2)).toBeUndefined();

    expect(store.history.redo(1)).toBe(true);
    expect(viewState.getMatrixColumns(rootId)).toBe(1);
    expect(viewState.getMatrixColumns(row0)).toBe(1);
    expect(viewState.getMatrixColumns(row1)).toBe(1);
    expect(viewState.getMatrixColumns(row2)).toBe(1);

    // Already at target => null.
    expect(
      buildMatrixScaleTransaction(store, viewState, [rootId, row0], 1),
    ).toBeNull();

    dispose();
  });

  it('builds +1/-1 matrix step transactions, clamps at 1 and returns null for no-ops', () => {
    const store = buildJsonStoreFromText('[1,2,3]');
    const rootId = store.reader.rootId;
    const viewState = createJsonViewStateStore();
    const dispose = attachViewStateToStore(store, viewState);

    const plus = buildMatrixStepColumnsTransaction(
      store,
      viewState,
      [rootId],
      1,
    );
    expect(plus).not.toBeNull();
    if (plus === null) throw new Error('Expected +1 transaction');
    expect(plus.viewEffects?.[0]?.prev).toBeUndefined();
    expect(plus.viewEffects?.[0]?.next).toBe(4);
    store.dispatch(plus);
    expect(viewState.getMatrixColumns(rootId)).toBe(4);

    const minus = buildMatrixStepColumnsTransaction(
      store,
      viewState,
      [rootId],
      -1,
    );
    expect(minus).not.toBeNull();
    if (minus === null) throw new Error('Expected -1 transaction');
    expect(minus.viewEffects?.[0]?.prev).toBe(4);
    expect(minus.viewEffects?.[0]?.next).toBe(3);
    store.dispatch(minus);
    expect(viewState.getMatrixColumns(rootId)).toBe(3);

    viewState.setMatrixColumns(rootId, 1);
    expect(
      buildMatrixStepColumnsTransaction(store, viewState, [rootId], -1),
    ).toBeNull();

    expect(
      buildMatrixStepColumnsTransaction(store, viewState, [NONE_ID], 1),
    ).toBeNull();

    const singleItem = buildJsonStoreFromText('[1]');
    const singleVs = createJsonViewStateStore();
    expect(
      buildMatrixStepColumnsTransaction(
        singleItem,
        singleVs,
        [singleItem.reader.rootId],
        -1,
      ),
    ).toBeNull();

    dispose();
  });
});

// ---------------------------------------------------------------------------
// 3. Tabular detection & metadata
// ---------------------------------------------------------------------------

describe('JSON tabular lens & metadata', () => {
  it('computes Jaccard overlap', () => {
    const a = new Set(['a', 'b']);
    const same = new Set(['a', 'b']);
    const partial = new Set(['b', 'c']);
    const disjoint = new Set(['x', 'y']);
    const empty = new Set<string>();

    expect(computeJaccardOverlap(a, same)).toBe(1);
    expect(computeJaccardOverlap(a, partial)).toBeCloseTo(1 / 3, 10);
    expect(computeJaccardOverlap(a, disjoint)).toBe(0);
    expect(computeJaccardOverlap(empty, a)).toBe(0);
    expect(computeJaccardOverlap(a, empty)).toBe(0);
  });

  it('detects object-array and homogeneous-map tabular shapes with thresholds', () => {
    const goodArray = buildJsonStoreFromText(
      '[{"id":1,"name":"a"},{"id":2,"name":"b"},{"id":3,"name":"c"}]',
    );
    expect(detectTabularKind(goodArray.reader, goodArray.reader.rootId)).toBe(
      'object-array',
    );
    expect(shouldRecommendTable(goodArray.reader, goodArray.reader.rootId)).toBe(
      true,
    );

    // Exactly 70% objects (7 of 10) passes.
    const seventyPercent = buildJsonStoreFromText(
      '[{"a":1},{"a":2},{"a":3},{"a":4},{"a":5},{"a":6},{"a":7},1,2,3]',
    );
    expect(
      detectTabularKind(seventyPercent.reader, seventyPercent.reader.rootId),
    ).toBe('object-array');

    // 60% objects fails.
    const sixtyPercent = buildJsonStoreFromText(
      '[{"a":1},{"a":2},{"a":3},1,2]',
    );
    expect(
      detectTabularKind(sixtyPercent.reader, sixtyPercent.reader.rootId),
    ).toBeNull();

    // Less than 2 items fails.
    const single = buildJsonStoreFromText('[{"a":1}]');
    expect(detectTabularKind(single.reader, single.reader.rootId)).toBeNull();
    const oneObjectOneScalar = buildJsonStoreFromText('[{"a":1},2]');
    expect(
      detectTabularKind(oneObjectOneScalar.reader, oneObjectOneScalar.reader.rootId),
    ).toBeNull();

    // Below 0.5 Jaccard overlap fails.
    const disjoint = buildJsonStoreFromText(
      '[{"a":1,"b":2},{"c":3,"d":4}]',
    );
    expect(
      detectTabularKind(disjoint.reader, disjoint.reader.rootId),
    ).toBeNull();

    // Exactly 0.5 Jaccard overlap passes.
    const half = buildJsonStoreFromText(
      '[{"a":1,"b":2,"c":3,"d":4},{"a":5,"b":6}]',
    );
    expect(detectTabularKind(half.reader, half.reader.rootId)).toBe(
      'object-array',
    );
    expect(shouldRecommendTable(half.reader, half.reader.rootId)).toBe(true);

    const goodMap = buildJsonStoreFromText(
      '{"r1":{"id":1,"name":"a"},"r2":{"id":2,"name":"b"}}',
    );
    expect(detectTabularKind(goodMap.reader, goodMap.reader.rootId)).toBe(
      'homogeneous-map',
    );
    expect(shouldRecommendTable(goodMap.reader, goodMap.reader.rootId)).toBe(
      true,
    );

    const configObject = buildJsonStoreFromText(
      '{"server":{"host":"localhost","port":8080},"debug":true,"logLevel":"info"}',
    );
    expect(
      detectTabularKind(configObject.reader, configObject.reader.rootId),
    ).toBeNull();
    expect(
      shouldRecommendTable(configObject.reader, configObject.reader.rootId),
    ).toBe(false);

    const dissimilarMap = buildJsonStoreFromText(
      '{"a":{"x":1},"b":{"y":2}}',
    );
    expect(
      detectTabularKind(dissimilarMap.reader, dissimilarMap.reader.rootId),
    ).toBeNull();
  });

  it('caps auto columns at 32, tracks extra entries, promotes, hides and reorders columns', () => {
    const makeRow = (base: number): Record<string, number> => {
      const row: Record<string, number> = {};
      for (let i = 0; i < 40; i++) row[`k${i}`] = base + i;
      return row;
    };
    const store = buildJsonStoreFromText(
      JSON.stringify([makeRow(0), makeRow(100), makeRow(200)]),
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const viewState = createJsonViewStateStore();

    expect(MAX_AUTO_TABLE_COLS).toBe(32);

    const meta = buildJsonDataTableMeta(reader, rootId, { viewState });
    const dataCols = meta.columns.filter(
      (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
    );
    expect(dataCols.length).toBe(32);
    expect(dataCols[0]?.key).toBe('k0');
    expect(dataCols[31]?.key).toBe('k31');
    expect(meta.columns.length).toBe(33);
    const extraCol = must(meta.columns[meta.columns.length - 1], 'extra col');
    expect(extraCol.key).toBe(TABLE_EXTRA_COL);
    expect(extraCol.isExtra).toBe(true);
    expect(meta.rowIds.length).toBe(3);
    const row0Id = must(meta.rowIds[0], 'row 0');
    expect(meta.extraCounts?.get(row0Id)).toBe(8);
    expect(meta.getCellText?.(row0Id, TABLE_EXTRA_COL)).toBe('+8');

    const visibleKeys0 = new Set(dataCols.map((col) => col.key));
    const hiddenPairs = getExtraRowEntries(reader, row0Id, visibleKeys0);
    expect(hiddenPairs.length).toBe(8);
    expect(hiddenPairs.map((pair) => pair.key)).toEqual([
      'k32',
      'k33',
      'k34',
      'k35',
      'k36',
      'k37',
      'k38',
      'k39',
    ]);

    // Promote key #36 (k35) beyond the 32-column cap.
    promoteExtraColumn(viewState, rootId, 'k35');
    const metaPromoted = buildJsonDataTableMeta(reader, rootId, { viewState });
    const dataColsPromoted = metaPromoted.columns.filter(
      (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
    );
    expect(dataColsPromoted.length).toBe(33);
    expect(dataColsPromoted.some((col) => col.key === 'k35')).toBe(true);
    expect(metaPromoted.extraCounts?.get(row0Id)).toBe(7);
    expect(metaPromoted.getCellText?.(row0Id, TABLE_EXTRA_COL)).toBe('+7');

    // Hide an originally visible column.
    hideTableColumn(viewState, rootId, 'k3');
    const metaHidden = buildJsonDataTableMeta(reader, rootId, { viewState });
    const dataColsHidden = metaHidden.columns.filter(
      (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
    );
    expect(dataColsHidden.some((col) => col.key === 'k3')).toBe(false);
    expect(dataColsHidden.length).toBe(32);
    expect(metaHidden.extraCounts?.get(row0Id)).toBe(8);
    for (const rowId of metaHidden.rowIds) {
      expect(metaHidden.isGhostCell?.(rowId, 'k3')).toBe(false);
    }
    const visibleKeysHidden = new Set(dataColsHidden.map((col) => col.key));
    const hiddenPairsAfterHide = getExtraRowEntries(
      reader,
      row0Id,
      visibleKeysHidden,
    );
    expect(hiddenPairsAfterHide.length).toBe(8);
    expect(hiddenPairsAfterHide.map((pair) => pair.key)).toContain('k3');
    expect(hiddenPairsAfterHide.map((pair) => pair.key)).not.toContain('k35');

    // Re-promoting unhides k3.
    promoteExtraColumn(viewState, rootId, 'k3');
    const metaUnhidden = buildJsonDataTableMeta(reader, rootId, {
      viewState,
    });
    const dataColsUnhidden = metaUnhidden.columns.filter(
      (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
    );
    expect(dataColsUnhidden.some((col) => col.key === 'k3')).toBe(true);
    expect(dataColsUnhidden.length).toBe(33);
    expect(metaUnhidden.extraCounts?.get(row0Id)).toBe(7);
    const visibleKeysUnhidden = new Set(dataColsUnhidden.map((col) => col.key));
    expect(
      getExtraRowEntries(reader, row0Id, visibleKeysUnhidden).some(
        (pair) => pair.key === 'k3',
      ),
    ).toBe(false);

    // Reordering visible columns.
    reorderTableColumns(viewState, rootId, ['k2', 'k0', 'k1', 'k35']);
    const metaReordered = buildJsonDataTableMeta(reader, rootId, {
      viewState,
    });
    const reorderedDataCols = metaReordered.columns.filter(
      (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
    );
    expect(reorderedDataCols.slice(0, 4).map((col) => col.key)).toEqual([
      'k2',
      'k0',
      'k1',
      'k35',
    ]);
  });

  it('pins the synthetic $key column for homogeneous maps', () => {
    const store = buildJsonStoreFromText(
      '{"alpha":{"id":1,"name":"A"},"beta":{"id":2,"name":"B"}}',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const pairs = mappingPairsOf(reader, rootId);
    const meta = buildJsonDataTableMeta(reader, rootId);
    const keyCol = must(meta.columns[0], 'key column');
    expect(keyCol.key).toBe(TABLE_MAP_KEY_COL);
    expect(keyCol.title).toBe('Key');
    expect(keyCol.align).toBe('left');
    expect(meta.rowIds).toEqual(pairs.map((pair) => pair.valueId));

    for (let i = 0; i < pairs.length; i++) {
      const pair = must(pairs[i], `pair ${i}`);
      const rowId = must(meta.rowIds[i], `row ${i}`);
      expect(meta.getCellNodeId?.(rowId, TABLE_MAP_KEY_COL)).toBe(pair.keyId);
      expect(meta.getCellText?.(rowId, TABLE_MAP_KEY_COL)).toBe(pair.key);
      expect(meta.isGhostCell?.(rowId, TABLE_MAP_KEY_COL)).toBe(false);
    }

    const viewState = createJsonViewStateStore();
    reorderTableColumns(viewState, rootId, ['name', 'id']);
    const reordered = buildJsonDataTableMeta(reader, rootId, { viewState });
    expect(reordered.columns.map((col) => col.key)).toEqual([
      TABLE_MAP_KEY_COL,
      'name',
      'id',
    ]);
  });

  it('sorts numbers (including BigInt), locale strings and booleans without mutating the reader', () => {
    const numericStore = buildJsonStoreFromText(
      '[{"v":9007199254740993},{"v":9007199254740992},{"v":2},{"v":10}]',
    );
    const numericReader = numericStore.reader;
    const numericRoot = numericReader.rootId;
    const numericBefore = childIds(numericReader, numericRoot);

    const numericVs = createJsonViewStateStore();
    numericVs.updateTableConfig(numericRoot, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'asc' },
    }));
    const asc = buildJsonDataTableMeta(numericReader, numericRoot, {
      viewState: numericVs,
    });
    expect(
      asc.rowIds.map((rowId) => asc.getCellText?.(rowId, 'v')),
    ).toEqual(['2', '10', '9007199254740992', '9007199254740993']);
    for (const rowId of asc.rowIds) {
      const cellId = must(asc.getCellNodeId?.(rowId, 'v'), 'numeric cell');
      expect(numericReader.exists(cellId)).toBe(true);
    }
    expect(childIds(numericReader, numericRoot)).toEqual(numericBefore);

    numericVs.updateTableConfig(numericRoot, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'desc' },
    }));
    const desc = buildJsonDataTableMeta(numericReader, numericRoot, {
      viewState: numericVs,
    });
    expect(
      desc.rowIds.map((rowId) => desc.getCellText?.(rowId, 'v')),
    ).toEqual(['9007199254740993', '9007199254740992', '10', '2']);
    expect(childIds(numericReader, numericRoot)).toEqual(numericBefore);

    const stringStore = buildJsonStoreFromText(
      '[{"v":"item10"},{"v":"item2"},{"v":"item1"}]',
    );
    const stringRoot = stringStore.reader.rootId;
    const stringBefore = childIds(stringStore.reader, stringRoot);
    const stringVs = createJsonViewStateStore();
    stringVs.updateTableConfig(stringRoot, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'asc' },
    }));
    const stringMeta = buildJsonDataTableMeta(stringStore.reader, stringRoot, {
      viewState: stringVs,
    });
    expect(
      stringMeta.rowIds.map((rowId) => stringMeta.getCellText?.(rowId, 'v')),
    ).toEqual(['item1', 'item2', 'item10']);
    expect(childIds(stringStore.reader, stringRoot)).toEqual(stringBefore);

    const boolStore = buildJsonStoreFromText(
      '[{"v":true},{"v":false},{"v":true}]',
    );
    const boolRoot = boolStore.reader.rootId;
    const boolVs = createJsonViewStateStore();
    boolVs.updateTableConfig(boolRoot, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'asc' },
    }));
    const boolAsc = buildJsonDataTableMeta(boolStore.reader, boolRoot, {
      viewState: boolVs,
    });
    expect(
      boolAsc.rowIds.map((rowId) => boolAsc.getCellText?.(rowId, 'v')),
    ).toEqual(['false', 'true', 'true']);

    boolVs.updateTableConfig(boolRoot, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'desc' },
    }));
    const boolDesc = buildJsonDataTableMeta(boolStore.reader, boolRoot, {
      viewState: boolVs,
    });
    expect(
      boolDesc.rowIds.map((rowId) => boolDesc.getCellText?.(rowId, 'v')),
    ).toEqual(['true', 'true', 'false']);
  });

  it('always sorts null and ghost cells last in both ascending and descending order', () => {
    const store = buildJsonStoreFromText(
      '[{"v":1},{"v":null},{"v":3},{"other":"ghost"}]',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const originalChildren = childIds(reader, rootId);
    const rows = originalChildren;

    const viewState = createJsonViewStateStore();
    viewState.updateTableConfig(rootId, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'asc' },
    }));
    const asc = buildJsonDataTableMeta(reader, rootId, { viewState });
    expect(asc.rowIds).toEqual([rows[0], rows[2], rows[1], rows[3]]);
    expect(asc.getCellText?.(must(rows[1], 'row 1'), 'v')).toBe('null');
    expect(asc.getCellText?.(must(rows[3], 'row 3'), 'v')).toBe('—');
    expect(asc.isGhostCell?.(must(rows[3], 'row 3'), 'v')).toBe(true);

    viewState.updateTableConfig(rootId, (prev) => ({
      ...prev,
      sort: { colKey: 'v', dir: 'desc' },
    }));
    const desc = buildJsonDataTableMeta(reader, rootId, { viewState });
    expect(desc.rowIds).toEqual([rows[2], rows[0], rows[1], rows[3]]);
    expect(childIds(reader, rootId)).toEqual(originalChildren);
  });

  it('filters by global query, per-column filter and custom matcher without mutating', () => {
    const store = buildJsonStoreFromText(
      '[{"name":"Alice","city":"Paris"},{"name":"Bob","city":"Berlin"},{"name":"Alicia","city":"London"}]',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIds(reader, rootId);
    const alice = must(rows[0], 'alice');
    const bob = must(rows[1], 'bob');
    const alicia = must(rows[2], 'alicia');

    const viewState = createJsonViewStateStore();
    viewState.updateTableConfig(rootId, (prev) => ({
      ...prev,
      filter: { query: 'berlin' },
    }));
    const globalMeta = buildJsonDataTableMeta(reader, rootId, { viewState });
    expect(globalMeta.rowIds).toEqual([bob]);
    expect(globalMeta.totalRows).toBe(1);

    viewState.updateTableConfig(rootId, (prev) => ({
      ...prev,
      filter: { colKey: 'city', query: 'par' },
    }));
    const columnMeta = buildJsonDataTableMeta(reader, rootId, { viewState });
    expect(columnMeta.rowIds).toEqual([alice]);
    expect(columnMeta.totalRows).toBe(1);

    viewState.updateTableConfig(rootId, (prev) => ({
      ...prev,
      filter: { colKey: 'city', query: 'alice' },
    }));
    const noMatchMeta = buildJsonDataTableMeta(reader, rootId, { viewState });
    expect(noMatchMeta.rowIds).toEqual([]);
    expect(noMatchMeta.totalRows).toBe(0);

    const customMeta = buildJsonDataTableMeta(reader, rootId, {
      filterMatcher: (rowId) => rowId === bob || rowId === alicia,
    });
    expect(customMeta.rowIds).toEqual([bob, alicia]);
    expect(customMeta.totalRows).toBe(2);
    expect(childIds(reader, rootId)).toEqual([alice, bob, alicia]);
  });

  it('renders ghost cells and compact nested previews', () => {
    const longString = 'x'.repeat(40);
    const text = JSON.stringify([
      { a: 1, obj: { x: 1, y: 2, z: 3 }, arr: [1, 2, 3, 4], long: longString, multi: 'line1\nline2' },
      { a: 2 },
    ]);
    const store = buildJsonStoreFromText(text);
    const reader = store.reader;
    const rootId = reader.rootId;
    const rows = childIds(reader, rootId);
    const row0 = must(rows[0], 'row 0');
    const row1 = must(rows[1], 'row 1');
    const meta: DataTableMeta = buildJsonDataTableMeta(reader, rootId);

    expect(meta.getCellText?.(row0, 'obj')).toBe('{3}');
    expect(meta.getCellText?.(row0, 'arr')).toBe('[4]');
    expect(meta.getCellText?.(row0, 'long')).toBe(`${'x'.repeat(31)}…`);
    expect(meta.getCellText?.(row0, 'multi')).toBe('line1↵line2');

    expect(meta.isGhostCell?.(row1, 'obj')).toBe(true);
    expect(meta.getCellText?.(row1, 'obj')).toBe('—');
    expect(meta.getCellNodeId?.(row1, 'obj')).toBeUndefined();
    expect(meta.isGhostCell?.(row0, 'obj')).toBe(false);
    expect(meta.getCellText?.(row0, 'a')).toBe('1');
  });

  it('tracks drill stack navigation, deduplication, jumpTo and reset', () => {
    const stack = new TableDrillStack(1, '$');
    expect(stack.breadcrumbs).toEqual([{ nodeId: 1, label: '$' }]);
    expect(stack.activeRootId).toBe(1);
    expect(stack.depth).toBe(1);
    expect(stack.canPop).toBe(false);
    expect(stack.pop()).toBeUndefined();

    stack.push(2, 'row 2');
    expect(stack.depth).toBe(2);
    expect(stack.activeRootId).toBe(2);
    expect(stack.canPop).toBe(true);

    // Dedup same active node id.
    stack.push(2, 'row 2 again');
    expect(stack.depth).toBe(2);
    expect(stack.activeRootId).toBe(2);

    stack.push(3, 'row 3');
    expect(stack.breadcrumbs.map((entry) => entry.nodeId)).toEqual([1, 2, 3]);

    // jumpTo no-op to current last index, invalid indexes rejected.
    expect(stack.jumpTo(2)).toBe(false);
    expect(stack.jumpTo(-1)).toBe(false);
    expect(stack.jumpTo(5)).toBe(false);
    expect(stack.jumpTo(1.5)).toBe(false);
    expect(stack.depth).toBe(3);

    expect(stack.jumpTo(1)).toBe(true);
    expect(stack.breadcrumbs.map((entry) => entry.nodeId)).toEqual([1, 2]);
    expect(stack.activeRootId).toBe(2);

    stack.push(4, 'row 4');
    const popped = stack.pop();
    expect(popped).toEqual({ nodeId: 4, label: 'row 4' });
    expect(stack.activeRootId).toBe(2);
    expect(stack.pop()).toEqual({ nodeId: 2, label: 'row 2' });
    expect(stack.depth).toBe(1);
    expect(stack.pop()).toBeUndefined();

    stack.reset(99, 'new-root');
    expect(stack.breadcrumbs).toEqual([{ nodeId: 99, label: 'new-root' }]);
    expect(stack.activeRootId).toBe(99);
    expect(stack.depth).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 4. Tabular atomic operations
// ---------------------------------------------------------------------------

describe('JSON tabular atomic operations', () => {
  it('inserts ghost cells into an object-array row with atomic undo and redo', () => {
    const store = buildJsonStoreFromText('[{"a":1},{"a":2}]');
    const reader = store.reader;
    const rootId = reader.rootId;
    const row0 = must(childIds(reader, rootId)[0], 'row 0');

    const before = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['a', 'b'],
    });
    expect(before.isGhostCell?.(row0, 'b')).toBe(true);
    expect(before.getCellText?.(row0, 'b')).toBe('—');

    expect(buildGhostCellInsertTransaction(store, row0, 'a', 5)).toBeNull();

    const txn = buildGhostCellInsertTransaction(store, row0, 'b', 42);
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected ghost insert transaction');
    expect(txn.steps.length).toBe(1);
    store.dispatch(txn);

    expect(readRowPairs(reader, row0)).toEqual([
      ['a', 1],
      ['b', 42],
    ]);
    const after = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['a', 'b'],
    });
    expect(after.isGhostCell?.(row0, 'b')).toBe(false);
    expect(after.getCellText?.(row0, 'b')).toBe('42');

    expect(store.history.undo(1)).toBe(true);
    expect(readRowPairs(reader, row0)).toEqual([['a', 1]]);
    const undone = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['a', 'b'],
    });
    expect(undone.isGhostCell?.(row0, 'b')).toBe(true);
    expect(undone.getCellText?.(row0, 'b')).toBe('—');

    expect(store.history.redo(1)).toBe(true);
    expect(readRowPairs(reader, row0)).toEqual([
      ['a', 1],
      ['b', 42],
    ]);
    expect(
      buildJsonDataTableMeta(reader, rootId, {
        schemaColumns: ['a', 'b'],
      }).isGhostCell?.(row0, 'b'),
    ).toBe(false);
  });

  it('inserts ghost cells into a homogeneous-map value object with atomic undo and redo', () => {
    const store = buildJsonStoreFromText(
      '{"r1":{"a":1},"r2":{"a":2}}',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const row1 = must(mappingPairsOf(reader, rootId)[0], 'first pair').valueId;

    const before = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['a', 'b'],
    });
    expect(before.isGhostCell?.(row1, 'b')).toBe(true);

    expect(buildGhostCellInsertTransaction(store, row1, 'a', 9)).toBeNull();
    const txn = buildGhostCellInsertTransaction(store, row1, 'b', 'hi');
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected ghost insert transaction');
    store.dispatch(txn);

    expect(readRowPairs(reader, row1)).toEqual([
      ['a', 1],
      ['b', 'hi'],
    ]);
    const after = buildJsonDataTableMeta(reader, rootId, {
      schemaColumns: ['a', 'b'],
    });
    expect(after.isGhostCell?.(row1, 'b')).toBe(false);
    expect(after.getCellText?.(row1, 'b')).toBe('hi');

    expect(store.history.undo(1)).toBe(true);
    expect(readRowPairs(reader, row1)).toEqual([['a', 1]]);
    expect(
      buildJsonDataTableMeta(reader, rootId, {
        schemaColumns: ['a', 'b'],
      }).isGhostCell?.(row1, 'b'),
    ).toBe(true);

    expect(store.history.redo(1)).toBe(true);
    expect(readRowPairs(reader, row1)).toEqual([
      ['a', 1],
      ['b', 'hi'],
    ]);
    expect(
      buildJsonDataTableMeta(reader, rootId, {
        schemaColumns: ['a', 'b'],
      }).isGhostCell?.(row1, 'b'),
    ).toBe(false);
  });

  it('deletes non-contiguous rows from an object-array and restores exact ids on undo', () => {
    const store = buildJsonStoreFromText(
      '[{"id":0},{"id":1},{"id":2},{"id":3},{"id":4}]',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const original = childIds(reader, rootId);
    expect(original.length).toBe(5);

    // Select non-contiguous rows in DESCENDING sorted display order.
    const sortedMeta = buildJsonDataTableMeta(reader, rootId, {
      config: { sort: { colKey: 'id', dir: 'desc' } },
    });
    expect(sortedMeta.rowIds).toEqual([
      original[4],
      original[3],
      original[2],
      original[1],
      original[0],
    ]);

    const txn = buildDiscreteRowDeleteTransaction(store, rootId, [
      must(sortedMeta.rowIds[0], 'sorted row 0 (id=4)'),
      must(sortedMeta.rowIds[2], 'sorted row 2 (id=2)'),
      must(sortedMeta.rowIds[4], 'sorted row 4 (id=0)'),
    ]);
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected delete transaction');
    store.dispatch(txn);

    expect(childIds(reader, rootId)).toEqual([
      must(original[1], 'row 1'),
      must(original[3], 'row 3'),
    ]);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { id: 1 },
      { id: 3 },
    ]);

    expect(store.history.undo(1)).toBe(true);
    expect(childIds(reader, rootId)).toEqual(original);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { id: 0 },
      { id: 1 },
      { id: 2 },
      { id: 3 },
      { id: 4 },
    ]);
  });

  it('deletes homogeneous-map pairs (key+value) atomically and restores exact ids on undo', () => {
    const store = buildJsonStoreFromText(
      '{"r0":{"id":0},"r1":{"id":1},"r2":{"id":2},"r3":{"id":3},"r4":{"id":4}}',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const originalChildren = childIds(reader, rootId);
    expect(originalChildren.length).toBe(10);
    const pairs = mappingPairsOf(reader, rootId);
    const targetIds = [
      must(pairs[0], 'pair 0').valueId,
      must(pairs[2], 'pair 2').valueId,
      must(pairs[4], 'pair 4').valueId,
    ];

    const txn = buildDiscreteRowDeleteTransaction(store, rootId, targetIds);
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected map delete transaction');
    expect(txn.steps.length).toBe(3);
    for (const step of txn.steps) {
      expect(step.type).toBe('SpliceChildren');
      if (step.type === 'SpliceChildren') {
        expect(step.deleteCount).toBe(2);
      }
    }
    store.dispatch(txn);

    expect(childIds(reader, rootId)).toEqual([
      must(originalChildren[2], 'key 1'),
      must(originalChildren[3], 'value 1'),
      must(originalChildren[6], 'key 3'),
      must(originalChildren[7], 'value 3'),
    ]);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'r1',
      'r3',
    ]);

    expect(store.history.undo(1)).toBe(true);
    expect(childIds(reader, rootId)).toEqual(originalChildren);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'r0',
      'r1',
      'r2',
      'r3',
      'r4',
    ]);
    expect(materializeJsonValue(reader, rootId)).toEqual({
      r0: { id: 0 },
      r1: { id: 1 },
      r2: { id: 2 },
      r3: { id: 3 },
      r4: { id: 4 },
    });
  });

  it('writes back sort order for object-arrays with undo and redo', () => {
    const store = buildJsonStoreFromText(
      '[{"id":0},{"id":1},{"id":2}]',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const original = childIds(reader, rootId);
    const r0 = must(original[0], 'row 0');
    const r1 = must(original[1], 'row 1');
    const r2 = must(original[2], 'row 2');

    const txn = buildWriteBackSortOrderTransaction(store, rootId, [
      r2,
      r0,
      r1,
    ]);
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected write-back transaction');
    store.dispatch(txn);

    expect(childIds(reader, rootId)).toEqual([r2, r0, r1]);
    expect(materializeJsonValue(reader, rootId)).toEqual([
      { id: 2 },
      { id: 0 },
      { id: 1 },
    ]);

    expect(store.history.undo(1)).toBe(true);
    expect(childIds(reader, rootId)).toEqual(original);

    expect(store.history.redo(1)).toBe(true);
    expect(childIds(reader, rootId)).toEqual([r2, r0, r1]);
    expect(
      buildWriteBackSortOrderTransaction(store, rootId, [r2, r0, r1]),
    ).toBeNull();
  });

  it('writes back sort order for homogeneous maps with undo and redo', () => {
    const store = buildJsonStoreFromText(
      '{"r0":{"id":0},"r1":{"id":1},"r2":{"id":2}}',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const originalChildren = childIds(reader, rootId);
    const pairs = mappingPairsOf(reader, rootId);
    const p0 = must(pairs[0], 'pair 0');
    const p1 = must(pairs[1], 'pair 1');
    const p2 = must(pairs[2], 'pair 2');

    const txn = buildWriteBackSortOrderTransaction(store, rootId, [
      p2.valueId,
      p0.valueId,
      p1.valueId,
    ]);
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected map write-back transaction');
    store.dispatch(txn);

    expect(childIds(reader, rootId)).toEqual([
      p2.keyId,
      p2.valueId,
      p0.keyId,
      p0.valueId,
      p1.keyId,
      p1.valueId,
    ]);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'r2',
      'r0',
      'r1',
    ]);

    expect(store.history.undo(1)).toBe(true);
    expect(childIds(reader, rootId)).toEqual(originalChildren);
    expect(mappingPairsOf(reader, rootId).map((pair) => pair.key)).toEqual([
      'r0',
      'r1',
      'r2',
    ]);
  });

  it('renames columns with skip, overwrite and keep-both strategies and exact undo', () => {
    const sourceText =
      '[{"old":1,"new":10},{"old":2},{"old":3,"new":30,"extra":true}]';
    const originalRows: ReadonlyArray<Array<[string, unknown]>> = [
      [
        ['old', 1],
        ['new', 10],
      ],
      [['old', 2]],
      [
        ['old', 3],
        ['new', 30],
        ['extra', true],
      ],
    ];

    const expectedByStrategy: Record<
      'skip' | 'overwrite' | 'keep-both',
      ReadonlyArray<Array<[string, unknown]>>
    > = {
      skip: [
        [
          ['old', 1],
          ['new', 10],
        ],
        [['new', 2]],
        [
          ['old', 3],
          ['new', 30],
          ['extra', true],
        ],
      ],
      overwrite: [
        [['new', 1]],
        [['new', 2]],
        [
          ['new', 3],
          ['extra', true],
        ],
      ],
      'keep-both': [
        [
          ['new_2', 1],
          ['new', 10],
        ],
        [['new', 2]],
        [
          ['new_2', 3],
          ['new', 30],
          ['extra', true],
        ],
      ],
    };

    const strategies = ['skip', 'overwrite', 'keep-both'] as const;
    for (const strategy of strategies) {
      const store = buildJsonStoreFromText(sourceText);
      const reader = store.reader;
      const rootId = reader.rootId;
      const rows = childIds(reader, rootId);
      const originalChildren = rows.slice();

      const conflicts = detectColumnRenameConflicts(
        reader,
        rootId,
        'old',
        'new',
      );
      expect(conflicts).toEqual([rows[0], rows[2]]);
      expect(
        detectColumnRenameConflicts(reader, rootId, 'old', 'old'),
      ).toEqual([]);

      const txn = buildRenameColumnTransaction(
        store,
        rootId,
        'old',
        'new',
        strategy,
      );
      expect(txn).not.toBeNull();
      if (txn === null) throw new Error(`Expected ${strategy} transaction`);
      store.dispatch(txn);

      const expected = expectedByStrategy[strategy];
      for (let i = 0; i < rows.length; i++) {
        expect(readRowPairs(reader, must(rows[i], `row ${i}`))).toEqual(
          must(expected[i], `expected row ${i}`),
        );
      }

      expect(store.history.undo(1)).toBe(true);
      expect(childIds(reader, rootId)).toEqual(originalChildren);
      for (let i = 0; i < rows.length; i++) {
        expect(readRowPairs(reader, must(rows[i], `row ${i}`))).toEqual(
          must(originalRows[i], `original row ${i}`),
        );
      }
    }
  });

  it('serializes selection rectangles and whole tables to TSV', () => {
    const store = buildJsonStoreFromText(
      '[{"a":1,"b":"x"},{"a":2,"b":"y"}]',
    );
    const reader = store.reader;
    const rootId = reader.rootId;
    const meta = buildJsonDataTableMeta(reader, rootId);
    const row0 = must(meta.rowIds[0], 'row 0');
    const row1 = must(meta.rowIds[1], 'row 1');

    expect(serializeTableSelectionToTsv(reader, rootId, null, meta)).toBe(
      '1\tx\n2\ty',
    );

    const columnSelection: CellSelection = {
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: row0, colKey: 'b' },
      focus: { rowId: row1, colKey: 'b' },
    };
    expect(
      serializeTableSelectionToTsv(reader, rootId, columnSelection, meta),
    ).toBe('x\ny');

    const reversedRect: CellSelection = {
      type: 'cells',
      containerId: rootId,
      anchor: { rowId: row1, colKey: 'b' },
      focus: { rowId: row0, colKey: 'a' },
    };
    expect(
      serializeTableSelectionToTsv(reader, rootId, reversedRect, meta),
    ).toBe('1\tx\n2\ty');

    const wrongContainer: CellSelection = {
      type: 'cells',
      containerId: 99999,
      anchor: { rowId: row0, colKey: 'a' },
      focus: { rowId: row1, colKey: 'b' },
    };
    expect(
      serializeTableSelectionToTsv(reader, rootId, wrongContainer, meta),
    ).toBe('');

    const quotingStore = buildJsonStoreFromText(
      JSON.stringify([
        { a: 'tab\there', b: 'quote "q"', c: 'line1\nline2' },
      ]),
    );
    const quotingMeta = buildJsonDataTableMeta(
      quotingStore.reader,
      quotingStore.reader.rootId,
    );
    const tsv = serializeTableSelectionToTsv(
      quotingStore.reader,
      quotingStore.reader.rootId,
      null,
      quotingMeta,
    );
    expect(tsv).toBe(
      `"tab\there"\t"quote ""q"""\t"line1\nline2"`,
    );
    expect(parseTsvGrid(tsv)).toEqual([
      ['tab\there', 'quote "q"', 'line1\nline2'],
    ]);
  });

  it('parses RFC 4180-style TSV including quotes, embedded newlines, trailing newlines and blank rows', () => {
    expect(parseTsvGrid('a\tb\nc\td')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parseTsvGrid('a\tb\n')).toEqual([['a', 'b']]);
    expect(parseTsvGrid('a\tb\r\n')).toEqual([['a', 'b']]);
    expect(parseTsvGrid('')).toEqual([]);
    expect(parseTsvGrid('\n')).toEqual([['']]);
    expect(parseTsvGrid('a\n\nb')).toEqual([['a'], [''], ['b']]);
    expect(parseTsvGrid('a\t"hello\tworld"\t"say ""hi"""')).toEqual([
      ['a', 'hello\tworld', 'say "hi"'],
    ]);
    expect(parseTsvGrid('a\t"line1\nline2"\tb\nc\td')).toEqual([
      ['a', 'line1\nline2', 'b'],
      ['c', 'd'],
    ]);
  });

  it('pastes scalars with auto-parsing, ghost-cell inserts, nested replacement and row appends', () => {
    // Existing scalars + auto-parsed types.
    const scalarStore = buildJsonStoreFromText(
      '[{"a":1,"b":"x","c":false,"d":1,"e":1,"f":1},{"a":2,"b":"y","c":true,"d":2,"e":2,"f":2}]',
    );
    const scalarReader = scalarStore.reader;
    const scalarRoot = scalarReader.rootId;
    const scalarMeta = buildJsonDataTableMeta(scalarReader, scalarRoot);
    const scalarRow0 = must(scalarMeta.rowIds[0], 'scalar row 0');

    const scalarTxn = buildPasteTsvTransaction(
      scalarStore,
      scalarRoot,
      0,
      0,
      '42\t9007199254740993\ttrue\tnull\thello',
      scalarMeta,
    );
    expect(scalarTxn).not.toBeNull();
    if (scalarTxn === null) throw new Error('Expected scalar paste txn');
    scalarStore.dispatch(scalarTxn);

    const aId = valueIdForKey(scalarReader, scalarRow0, 'a');
    expect(scalarReader.subKind(aId)).toBe(ScalarSubKind.Number);
    expect(readJsonNumberRaw(scalarReader, aId)).toBe('42');
    const bId = valueIdForKey(scalarReader, scalarRow0, 'b');
    expect(scalarReader.subKind(bId)).toBe(ScalarSubKind.BigInt);
    expect(readJsonNumberRaw(scalarReader, bId)).toBe('9007199254740993');
    expect(
      scalarReader.subKind(valueIdForKey(scalarReader, scalarRow0, 'c')),
    ).toBe(ScalarSubKind.BoolTrue);
    expect(
      scalarReader.subKind(valueIdForKey(scalarReader, scalarRow0, 'd')),
    ).toBe(ScalarSubKind.Null);
    expect(
      readJsonString(
        scalarReader,
        valueIdForKey(scalarReader, scalarRow0, 'e'),
      ),
    ).toBe('hello');
    expect(
      readJsonNumberRaw(
        scalarReader,
        valueIdForKey(scalarReader, scalarRow0, 'f'),
      ),
    ).toBe('1');

    expect(scalarStore.history.undo(1)).toBe(true);
    expect(readRowPairs(scalarReader, scalarRow0)).toEqual([
      ['a', 1],
      ['b', 'x'],
      ['c', false],
      ['d', 1],
      ['e', 1],
      ['f', 1],
    ]);

    // Multiple ghost cells in one row.
    const ghostStore = buildJsonStoreFromText(
      '[{"a":1},{"a":2,"c":9,"d":10}]',
    );
    const ghostReader = ghostStore.reader;
    const ghostRoot = ghostReader.rootId;
    const ghostMeta = buildJsonDataTableMeta(ghostReader, ghostRoot);
    const ghostRow0 = must(ghostMeta.rowIds[0], 'ghost row 0');
    const cIndex = ghostMeta.columns.findIndex((col) => col.key === 'c');
    expect(cIndex).toBeGreaterThan(0);
    expect(ghostMeta.isGhostCell?.(ghostRow0, 'c')).toBe(true);
    expect(ghostMeta.isGhostCell?.(ghostRow0, 'd')).toBe(true);

    const ghostTxn = buildPasteTsvTransaction(
      ghostStore,
      ghostRoot,
      0,
      cIndex,
      '7\t8',
      ghostMeta,
    );
    expect(ghostTxn).not.toBeNull();
    if (ghostTxn === null) throw new Error('Expected ghost paste txn');
    expect(ghostTxn.steps.length).toBe(1);
    const ghostStep = must(ghostTxn.steps[0], 'ghost step');
    expect(ghostStep.type).toBe('SpliceChildren');
    if (ghostStep.type === 'SpliceChildren') {
      expect(ghostStep.insert.length).toBe(4);
    }
    ghostStore.dispatch(ghostTxn);
    expect(readRowPairs(ghostReader, ghostRow0)).toEqual([
      ['a', 1],
      ['c', 7],
      ['d', 8],
    ]);
    const ghostMetaAfter = buildJsonDataTableMeta(ghostReader, ghostRoot);
    expect(ghostMetaAfter.isGhostCell?.(ghostRow0, 'c')).toBe(false);
    expect(ghostMetaAfter.getCellText?.(ghostRow0, 'c')).toBe('7');
    expect(ghostMetaAfter.getCellText?.(ghostRow0, 'd')).toBe('8');

    expect(ghostStore.history.undo(1)).toBe(true);
    expect(readRowPairs(ghostReader, ghostRow0)).toEqual([['a', 1]]);
    const ghostMetaUndone = buildJsonDataTableMeta(ghostReader, ghostRoot);
    expect(ghostMetaUndone.isGhostCell?.(ghostRow0, 'c')).toBe(true);
    expect(ghostMetaUndone.isGhostCell?.(ghostRow0, 'd')).toBe(true);

    // Replace nested containers with scalars.
    const nestedStore = buildJsonStoreFromText(
      '[{"a":{"x":1,"y":2},"b":[1,2,3]},{"a":2,"b":3}]',
    );
    const nestedReader = nestedStore.reader;
    const nestedRoot = nestedReader.rootId;
    const nestedMeta = buildJsonDataTableMeta(nestedReader, nestedRoot);
    const nestedRow0 = must(nestedMeta.rowIds[0], 'nested row 0');
    const colA = nestedMeta.columns.findIndex((col) => col.key === 'a');
    const colB = nestedMeta.columns.findIndex((col) => col.key === 'b');

    const nestedTxnA = buildPasteTsvTransaction(
      nestedStore,
      nestedRoot,
      0,
      colA,
      '99',
      nestedMeta,
    );
    expect(nestedTxnA).not.toBeNull();
    if (nestedTxnA === null) throw new Error('Expected nested replace txn');
    nestedStore.dispatch(nestedTxnA);
    const replacedA = valueIdForKey(nestedReader, nestedRow0, 'a');
    expect(nestedReader.kind(replacedA)).toBe(NodeKind.Scalar);
    expect(nestedReader.subKind(replacedA)).toBe(ScalarSubKind.Number);
    expect(readJsonNumberRaw(nestedReader, replacedA)).toBe('99');
    expect(materializeJsonValue(nestedReader, nestedRow0)).toEqual({
      a: 99,
      b: [1, 2, 3],
    });
    expect(nestedStore.history.undo(1)).toBe(true);
    const restoredA = valueIdForKey(nestedReader, nestedRow0, 'a');
    expect(nestedReader.kind(restoredA)).toBe(NodeKind.Mapping);
    expect(materializeJsonValue(nestedReader, restoredA)).toEqual({
      x: 1,
      y: 2,
    });

    const nestedTxnB = buildPasteTsvTransaction(
      nestedStore,
      nestedRoot,
      0,
      colB,
      'text',
      nestedMeta,
    );
    expect(nestedTxnB).not.toBeNull();
    if (nestedTxnB === null) throw new Error('Expected nested array replace txn');
    nestedStore.dispatch(nestedTxnB);
    const replacedB = valueIdForKey(nestedReader, nestedRow0, 'b');
    expect(nestedReader.kind(replacedB)).toBe(NodeKind.Scalar);
    expect(readJsonString(nestedReader, replacedB)).toBe('text');
    expect(nestedStore.history.undo(1)).toBe(true);
    const restoredB = valueIdForKey(nestedReader, nestedRow0, 'b');
    expect(nestedReader.kind(restoredB)).toBe(NodeKind.Sequence);
    expect(materializeJsonValue(nestedReader, restoredB)).toEqual([1, 2, 3]);

    // Append rows beyond the bottom for object-arrays.
    const appendStore = buildJsonStoreFromText(
      '[{"a":1,"b":"x"},{"a":2,"b":"y"}]',
    );
    const appendReader = appendStore.reader;
    const appendRoot = appendReader.rootId;
    const appendMeta = buildJsonDataTableMeta(appendReader, appendRoot);
    const appendRow1 = must(appendMeta.rowIds[1], 'append row 1');
    const appendTxn = buildPasteTsvTransaction(
      appendStore,
      appendRoot,
      1,
      0,
      '3\tz\n4\tw',
      appendMeta,
    );
    expect(appendTxn).not.toBeNull();
    if (appendTxn === null) throw new Error('Expected array append txn');
    appendStore.dispatch(appendTxn);

    expect(childIds(appendReader, appendRoot).length).toBe(3);
    expect(readRowPairs(appendReader, appendRow1)).toEqual([
      ['a', 3],
      ['b', 'z'],
    ]);
    const appendedRow = must(
      childIds(appendReader, appendRoot)[2],
      'appended row',
    );
    expect(readRowPairs(appendReader, appendedRow)).toEqual([
      ['a', 4],
      ['b', 'w'],
    ]);
    expect(appendStore.history.undo(1)).toBe(true);
    expect(childIds(appendReader, appendRoot).length).toBe(2);
    expect(readRowPairs(appendReader, appendRow1)).toEqual([
      ['a', 2],
      ['b', 'y'],
    ]);

    // Append rows beyond the bottom for homogeneous maps.
    const mapStore = buildJsonStoreFromText(
      '{"r1":{"a":1,"b":"x"},"r2":{"a":2,"b":"y"}}',
    );
    const mapReader = mapStore.reader;
    const mapRoot = mapReader.rootId;
    const mapMeta = buildJsonDataTableMeta(mapReader, mapRoot);
    const mapTxn = buildPasteTsvTransaction(
      mapStore,
      mapRoot,
      2,
      0,
      'r3\t3\tz\nr4\t4\tw',
      mapMeta,
    );
    expect(mapTxn).not.toBeNull();
    if (mapTxn === null) throw new Error('Expected map append txn');
    mapStore.dispatch(mapTxn);

    const mapPairsAfter = mappingPairsOf(mapReader, mapRoot);
    expect(mapPairsAfter.map((pair) => pair.key)).toEqual([
      'r1',
      'r2',
      'r3',
      'r4',
    ]);
    expect(readRowPairs(mapReader, must(mapPairsAfter[2], 'r3').valueId)).toEqual([
      ['a', 3],
      ['b', 'z'],
    ]);
    expect(readRowPairs(mapReader, must(mapPairsAfter[3], 'r4').valueId)).toEqual([
      ['a', 4],
      ['b', 'w'],
    ]);
    expect(mapStore.history.undo(1)).toBe(true);
    expect(mappingPairsOf(mapReader, mapRoot).map((pair) => pair.key)).toEqual([
      'r1',
      'r2',
    ]);
  });

  it('round-trips a full TSV export through paste with single-step undo', () => {
    const sourceText =
      '[{"a":1,"b":"hello"},{"a":2,"b":"world"}]';
    const sourceStore = buildJsonStoreFromText(sourceText);
    const sourceMeta = buildJsonDataTableMeta(
      sourceStore.reader,
      sourceStore.reader.rootId,
    );
    const tsv = serializeTableSelectionToTsv(
      sourceStore.reader,
      sourceStore.reader.rootId,
      null,
      sourceMeta,
    );
    expect(tsv).toBe('1\thello\n2\tworld');

    const targetStore = buildJsonStoreFromText(
      '[{"a":0,"b":"x"},{"a":0,"b":"y"}]',
    );
    const targetRoot = targetStore.reader.rootId;
    const targetMeta = buildJsonDataTableMeta(targetStore.reader, targetRoot);
    const before = materializeJsonValue(targetStore.reader, targetRoot);

    const txn = buildPasteTsvTransaction(
      targetStore,
      targetRoot,
      0,
      0,
      tsv,
      targetMeta,
    );
    expect(txn).not.toBeNull();
    if (txn === null) throw new Error('Expected round-trip paste txn');
    targetStore.dispatch(txn);

    expect(materializeJsonValue(targetStore.reader, targetRoot)).toEqual(
      materializeJsonValue(sourceStore.reader, sourceStore.reader.rootId),
    );
    expect(materializeJsonValue(targetStore.reader, targetRoot)).toEqual([
      { a: 1, b: 'hello' },
      { a: 2, b: 'world' },
    ]);

    expect(targetStore.history.undo(1)).toBe(true);
    expect(materializeJsonValue(targetStore.reader, targetRoot)).toEqual(
      before,
    );
  });
});

// ---------------------------------------------------------------------------
// 5. Block lens & LensPlugins
// ---------------------------------------------------------------------------

describe('JSON block lens & LensPlugins', () => {
  const richJson =
    '{"n":null,"t":true,"f":false,"num":42,"big":9007199254740993,"str":"hello","multi":"line1\\nline2","obj":{"x":1},"arr":[1,2,3],"emptyObj":{},"emptyArr":[],"dup":1,"dup":2}';

  it('describes scalars, keys, duplicate keys and errors with exact fields', () => {
    const store = buildJsonStoreFromText(richJson);
    const reader = store.reader;
    const rootId = reader.rootId;
    const describe = createJsonNodeDescriber();

    const nullId = valueIdForKey(reader, rootId, 'n');
    expect(describe(reader, nullId)).toMatchObject({
      nodeId: nullId,
      surface: 'fill',
      decor: 'none',
      hue: 'neutral',
      text: 'null',
      mono: true,
      editable: true,
    });

    const trueId = valueIdForKey(reader, rootId, 't');
    expect(describe(reader, trueId)).toMatchObject({
      surface: 'fill',
      decor: 'none',
      hue: 'blue',
      text: 'true',
      mono: true,
      editable: true,
    });

    const falseId = valueIdForKey(reader, rootId, 'f');
    expect(describe(reader, falseId)).toMatchObject({
      surface: 'fill',
      decor: 'none',
      hue: 'blue',
      text: 'false',
      mono: true,
      editable: true,
    });

    const numId = valueIdForKey(reader, rootId, 'num');
    expect(describe(reader, numId)).toMatchObject({
      surface: 'bg',
      decor: 'none',
      hue: 'green',
      align: 'right',
      text: '42',
      mono: true,
      editable: true,
    });

    const bigId = valueIdForKey(reader, rootId, 'big');
    expect(reader.subKind(bigId)).toBe(ScalarSubKind.BigInt);
    expect(describe(reader, bigId)).toMatchObject({
      surface: 'bg',
      decor: 'none',
      hue: 'green',
      align: 'right',
      text: '9007199254740993',
      mono: true,
      editable: true,
    });

    const strId = valueIdForKey(reader, rootId, 'str');
    expect(describe(reader, strId)).toMatchObject({
      surface: 'bg',
      decor: 'quotes',
      hue: 'amber',
      text: 'hello',
      multiline: false,
      mono: true,
      editable: true,
    });

    const multiId = valueIdForKey(reader, rootId, 'multi');
    expect(describe(reader, multiId)).toMatchObject({
      surface: 'bg',
      decor: 'quotes',
      hue: 'amber',
      text: 'line1\nline2',
      multiline: true,
      mono: true,
      editable: true,
    });

    const nKeyId = keyIdForKey(reader, rootId, 'n');
    expect(describe(reader, nKeyId)).toMatchObject({
      nodeId: nKeyId,
      surface: 'fill',
      decor: 'arrow',
      hue: 'cyan',
      text: 'n',
      mono: true,
      stickyHeader: true,
      showArrow: true,
      editable: true,
    });

    const dupPairs = mappingPairsOf(reader, rootId).filter(
      (pair) => pair.key === 'dup',
    );
    expect(dupPairs.length).toBe(2);
    const firstDup = must(dupPairs[0], 'first dup');
    const secondDup = must(dupPairs[1], 'second dup');
    expect(reader.flags(firstDup.keyId) & FLAG_HAS_DUP_KEY).toBe(0);
    expect(reader.flags(secondDup.keyId) & FLAG_HAS_DUP_KEY).not.toBe(0);
    expect(reader.flags(secondDup.keyId) & FLAG_IS_KEY).not.toBe(0);
    expect(describe(reader, secondDup.keyId)).toMatchObject({
      surface: 'fill',
      decor: 'arrow',
      hue: 'cyan',
      text: 'dup',
      stickyHeader: true,
      showArrow: true,
      editable: true,
      badgeText: 'DUP',
      diagnosticSeverity: 'warning',
    });

    const errorStore = buildJsonStoreWithError();
    const errorDesc = createJsonNodeDescriber()(
      errorStore.store.reader,
      errorStore.errorNodeId,
    );
    expect(errorDesc).toMatchObject({
      nodeId: errorStore.errorNodeId,
      surface: 'error',
      decor: 'tag-pill',
      hue: 'red',
      tagText: 'ERR',
      text: 'INVALID',
      mono: true,
      editable: true,
      diagnosticSeverity: 'error',
    });

    // Missing nodes render as neutral placeholders.
    expect(describe(reader, NONE_ID)).toMatchObject({
      nodeId: NONE_ID,
      surface: 'placeholder',
      decor: 'none',
      hue: 'neutral',
      placeholderText: '∅',
      text: '∅',
      mono: true,
    });
    expect(describe(reader, store.allocId())).toMatchObject({
      surface: 'placeholder',
      placeholderText: '∅',
      text: '∅',
    });
  });

  it('describes empty containers, mappings (kv-grid/data-table) and sequences (matrix-grid/data-table)', () => {
    const store = buildJsonStoreFromText(richJson);
    const reader = store.reader;
    const rootId = reader.rootId;
    const describe = createJsonNodeDescriber();

    const emptyObjId = valueIdForKey(reader, rootId, 'emptyObj');
    expect(describe(reader, emptyObjId)).toMatchObject({
      nodeId: emptyObjId,
      surface: 'placeholder',
      decor: 'none',
      hue: 'neutral',
      placeholderText: '{}',
      text: '{}',
      mono: true,
      editable: false,
    });

    const emptyArrId = valueIdForKey(reader, rootId, 'emptyArr');
    expect(describe(reader, emptyArrId)).toMatchObject({
      nodeId: emptyArrId,
      surface: 'placeholder',
      decor: 'none',
      hue: 'neutral',
      placeholderText: '[]',
      text: '[]',
      mono: true,
      editable: false,
    });

    // Non-homogeneous mapping => kv-grid.
    expect(describe(reader, rootId)).toMatchObject({
      nodeId: rootId,
      surface: 'none',
      decor: 'hint-bar',
      hue: 'cyan',
      container: 'kv-grid',
    });

    // Homogeneous mapping auto-detects data-table.
    const homStore = buildJsonStoreFromText(
      '{"a":{"id":1,"name":"A"},"b":{"id":2,"name":"B"}}',
    );
    const homReader = homStore.reader;
    const homRoot = homReader.rootId;
    const homDesc = createJsonNodeDescriber()(homReader, homRoot);
    expect(homDesc).toMatchObject({
      surface: 'none',
      decor: 'hint-bar',
      hue: 'cyan',
      container: 'data-table',
    });
    expect(homDesc.tableMeta?.columns[0]?.key).toBe(TABLE_MAP_KEY_COL);

    // Forced block mode disables auto table detection.
    const forcedBlockDesc = createJsonNodeDescriber({
      rootViewMode: 'block',
    })(homReader, homRoot);
    expect(forcedBlockDesc).toMatchObject({
      surface: 'none',
      decor: 'hint-bar',
      hue: 'cyan',
      container: 'kv-grid',
    });

    const homViewState = createJsonViewStateStore();
    homViewState.setLensMode(homRoot, 'block');
    const forcedBlockViaViewState = createJsonNodeDescriber({
      viewState: homViewState,
    })(homReader, homRoot);
    expect(forcedBlockViaViewState.container).toBe('kv-grid');

    // Forced table mode on a non-homogeneous mapping.
    const richViewState = createJsonViewStateStore();
    richViewState.setLensMode(rootId, 'table');
    const forcedTable = createJsonNodeDescriber({
      viewState: richViewState,
    })(reader, rootId);
    expect(forcedTable).toMatchObject({
      surface: 'none',
      decor: 'hint-bar',
      hue: 'cyan',
      container: 'data-table',
    });
    expect(forcedTable.tableMeta).toBeDefined();

    // Forced table mode on a projected viewRootId even for a small nested array.
    const usersStore = buildJsonStoreFromText(
      '{"users":[{"id":1,"name":"Alice"},{"id":2,"name":"Bob"}]}',
    );
    const usersReader = usersStore.reader;
    const usersId = valueIdForKey(usersReader, usersReader.rootId, 'users');
    expect(usersId).not.toBe(usersReader.rootId);
    const projectedTableDesc = createJsonNodeDescriber({
      viewRootId: usersId,
      rootViewMode: 'table',
    })(usersReader, usersId);
    expect(projectedTableDesc).toMatchObject({
      surface: 'none',
      decor: 'sbracket',
      hue: 'purple',
      container: 'data-table',
    });
    expect(
      projectedTableDesc.tableMeta?.columns.map((col) => col.key),
    ).toEqual(['id', 'name']);

    // Object array => data-table.
    const arrStore = buildJsonStoreFromText('[{"a":1},{"a":2}]');
    const arrRoot = arrStore.reader.rootId;
    const tableDesc = createJsonNodeDescriber()(arrStore.reader, arrRoot);
    expect(tableDesc).toMatchObject({
      surface: 'none',
      decor: 'sbracket',
      hue: 'purple',
      container: 'data-table',
    });
    expect(tableDesc.tableMeta?.rowIds.length).toBe(2);

    // Numeric array => matrix-grid.
    const matrixStore = buildJsonStoreFromText('[1,2,3]');
    const matrixReader = matrixStore.reader;
    const matrixRoot = matrixReader.rootId;
    const matrixDesc = createJsonNodeDescriber()(
      matrixReader,
      matrixRoot,
    );
    expect(matrixDesc).toMatchObject({
      surface: 'none',
      decor: 'sbracket',
      hue: 'purple',
      container: 'matrix-grid',
      columns: 3,
      scalableRight: true,
    });

    const matrixViewState = createJsonViewStateStore();
    matrixViewState.setMatrixColumns(matrixRoot, 5);
    const customColsDesc = createJsonNodeDescriber({
      viewState: matrixViewState,
    })(matrixReader, matrixRoot);
    expect(customColsDesc.columns).toBe(5);
  });

  it('summarizes flattened nested columns and synthetic columns in the footer row', () => {
    const usersStore = buildJsonStoreFromText(
      '{"users":[{"id":1,"name":"Alice","meta":{"role":"admin","score":98}},{"id":2,"name":"Bob","meta":{"role":"editor","score":87}}]}',
    );
    const reader = usersStore.reader;
    const usersId = valueIdForKey(reader, reader.rootId, 'users');
    const viewState = createJsonViewStateStore();
    viewState.updateTableConfig(usersId, (prev) => ({
      ...prev,
      flattenNestedPaths: true,
    }));
    const meta = buildJsonDataTableMeta(reader, usersId, {
      viewState,
      includeSummaryRow: true,
    });
    expect(meta.columns.map((col) => col.key)).toContain('meta.role');
    expect(meta.columns.map((col) => col.key)).toContain('meta.score');
    expect(meta.footerSummary?.['meta.role']?.text).toBe('2/2');
    expect(meta.footerSummary?.['meta.score']?.text).toBe('Σ 185');

    const flatStore = buildJsonStoreFromText(
      '{"host":"localhost","port":8080,"tls":true}',
    );
    const flatReader = flatStore.reader;
    const flatMeta = buildJsonDataTableMeta(flatReader, flatReader.rootId, {
      includeSummaryRow: true,
    });
    expect(flatMeta.footerSummary?.['$key']?.text).toBe('3 rows');
    expect(flatMeta.footerSummary?.['$type']?.text).toBe('3/3');
    expect(flatMeta.footerSummary?.['$value']?.text).toBe('3/3');
  });

  it('supports widgetResolver, diagnosticsByNode, schemaColumnsResolver and tableFilterMatcher', () => {
    const store = buildJsonStoreFromText(richJson);
    const reader = store.reader;
    const rootId = reader.rootId;
    const strId = valueIdForKey(reader, rootId, 'str');
    const numId = valueIdForKey(reader, rootId, 'num');

    const widgetCalledFor: NodeId[] = [];
    const withWidget = createJsonNodeDescriber({
      widgetResolver: (_reader, nodeId) => {
        widgetCalledFor.push(nodeId);
        if (nodeId === strId) return 'slot-string';
        if (nodeId === numId) return 'slot-num';
        if (nodeId === rootId) return 'slot-root';
        return undefined;
      },
    });

    expect(withWidget(reader, strId)).toMatchObject({
      nodeId: strId,
      domSlotId: 'slot-string',
      surface: 'bg',
      decor: 'none',
      hue: 'amber',
      text: 'hello',
    });
    expect(withWidget(reader, numId)).toMatchObject({
      nodeId: numId,
      domSlotId: 'slot-num',
      surface: 'bg',
      decor: 'none',
      hue: 'green',
      align: 'right',
      text: '42',
    });
    expect(widgetCalledFor).toEqual([strId, numId]);

    widgetCalledFor.length = 0;
    const rootDesc = withWidget(reader, rootId);
    expect(rootDesc).toMatchObject({
      nodeId: rootId,
      surface: 'none',
      decor: 'hint-bar',
      hue: 'cyan',
      container: 'kv-grid',
    });
    expect(rootDesc.container).toBe('kv-grid');
    expect(rootDesc.domSlotId).toBeUndefined();
    expect(widgetCalledFor).not.toContain(rootId);
    expect(widgetCalledFor).toEqual([]);

    const diagnostics = new Map<NodeId, 'error' | 'warning'>();
    diagnostics.set(strId, 'warning');
    diagnostics.set(numId, 'error');
    const withDiagnostics = createJsonNodeDescriber({
      diagnosticsByNode: diagnostics,
    });
    expect(withDiagnostics(reader, strId).diagnosticSeverity).toBe('warning');
    expect(withDiagnostics(reader, numId).diagnosticSeverity).toBe('error');
    expect(
      withDiagnostics(reader, valueIdForKey(reader, rootId, 'n'))
        .diagnosticSeverity,
    ).toBeUndefined();

    const tableStore = buildJsonStoreFromText(
      '[{"a":1},{"a":2},{"a":3}]',
    );
    const tableReader = tableStore.reader;
    const tableRoot = tableReader.rootId;
    const rows = childIds(tableReader, tableRoot);
    const targetRow = must(rows[1], 'target row');
    const withSchemaAndFilter = createJsonNodeDescriber({
      rootViewMode: 'table',
      schemaColumnsResolver: () => ['a', 'ghost'],
      tableFilterMatcher: (tableId, rowId) =>
        tableId === tableRoot && rowId === targetRow,
    });
    const tableDesc = withSchemaAndFilter(tableReader, tableRoot);
    expect(tableDesc.container).toBe('data-table');
    expect(tableDesc.tableMeta?.columns.map((col) => col.key)).toEqual([
      'a',
      'ghost',
    ]);
    expect(tableDesc.tableMeta?.rowIds).toEqual([targetRow]);
    expect(tableDesc.tableMeta?.totalRows).toBe(1);
  });

  it('integrates with LayoutArena.compute', () => {
    const store = buildJsonStoreFromText('[{"a":1},{"a":2}]');
    const reader = store.reader;
    const rootId = reader.rootId;
    const describer = createJsonNodeDescriber();
    const arena = new LayoutArena();

    arena.compute(reader, describer, { store });
    expect(arena.rootId).toBe(rootId);
    expect(arena.contentSize.width).toBeGreaterThan(0);
    expect(arena.contentSize.height).toBeGreaterThan(0);
    expect(arena.getBox(rootId)).toBeDefined();
    const tableRegion = arena.getTableRegion(rootId);
    expect(tableRegion).toBeDefined();
    expect(tableRegion?.tableId).toBe(rootId);
    const row0 = must(childIds(reader, rootId)[0], 'row 0');
    expect(arena.getCellRect(rootId, row0, 'a')).toBeDefined();
  });

  it('exposes block, matrix, table and raw lens plugins', () => {
    expect(jsonBlockLens).toMatchObject({
      id: 'json.block',
      labelKey: 'json.lens.block',
      icon: 'blocks',
      priority: Prec.Format,
      supportedKinds: [
        NodeKind.Mapping,
        NodeKind.Sequence,
        NodeKind.Scalar,
        NodeKind.Error,
      ],
      capabilities: {
        supportsInlineEdit: true,
        supportsVirtualScroll: true,
      },
    });
    expect(jsonMatrixLens).toMatchObject({
      id: 'json.matrix',
      labelKey: 'json.lens.matrix',
      icon: 'grid',
      priority: Prec.Format,
      supportedKinds: [NodeKind.Sequence],
      capabilities: {
        supportsInlineEdit: true,
        supportsVirtualScroll: true,
      },
    });
    expect(jsonTableLens).toMatchObject({
      id: 'json.table',
      labelKey: 'json.lens.table',
      icon: 'table',
      priority: Prec.Plugin,
      supportedKinds: [NodeKind.Sequence, NodeKind.Mapping],
      capabilities: {
        supportsCellSelection: true,
        supportsInlineEdit: true,
        supportsVirtualScroll: true,
      },
    });
    expect(jsonRawLens).toMatchObject({
      id: 'json.raw',
      labelKey: 'json.lens.raw',
      icon: 'code',
      priority: Prec.Core,
      supportedKinds: [
        NodeKind.Mapping,
        NodeKind.Sequence,
        NodeKind.Scalar,
        NodeKind.Error,
      ],
      capabilities: {
        supportsInlineEdit: true,
        supportsVirtualScroll: true,
      },
    });
    expect(ALL_JSON_LENSES.map((lens) => lens.id)).toEqual([
      'json.block',
      'json.matrix',
      'json.table',
      'json.raw',
    ]);

    const homStore = buildJsonStoreFromText(
      '{"a":{"id":1},"b":{"id":2}}',
    );
    const homReader = homStore.reader;
    const homRoot = homReader.rootId;
    const objectArrayStore = buildJsonStoreFromText(
      '[{"a":1},{"a":2}]',
    );
    const objectArrayReader = objectArrayStore.reader;
    const objectArrayRoot = objectArrayReader.rootId;

    // Block lens can render any existing node and renders inline block mode.
    expect(
      jsonBlockLens.canRender(matchCtx(homReader, homRoot)),
    ).toBe(true);
    expect(
      jsonBlockLens.canRender(matchCtx(homReader, NONE_ID)),
    ).toBe(false);
    const blockDesc: PrimitiveDescriptor = invokeRender(
      jsonBlockLens,
      homReader,
      homStore,
      homRoot,
    );
    expect(blockDesc.container).toBe('kv-grid');
    expect(blockDesc.decor).toBe('hint-bar');

    // Matrix lens only renders 1D arrays.
    const matrixStore = buildJsonStoreFromText('[1,2,3]');
    const matrixReader = matrixStore.reader;
    const matrixRoot = matrixReader.rootId;
    expect(
      jsonMatrixLens.canRender(matchCtx(matrixReader, matrixRoot)),
    ).toBe(true);
    expect(
      jsonMatrixLens.canRender(
        matchCtx(matrixReader, childIds(matrixReader, matrixRoot)[0] ?? NONE_ID),
      ),
    ).toBe(false);
    expect(
      jsonMatrixLens.canRender(matchCtx(homReader, homRoot)),
    ).toBe(false);
    const matrixDesc = invokeRender(
      jsonMatrixLens,
      matrixReader,
      matrixStore,
      matrixRoot,
    );
    expect(matrixDesc).toMatchObject({
      container: 'matrix-grid',
      decor: 'sbracket',
      hue: 'purple',
      columns: 3,
      scalableRight: true,
    });

    // Table lens only renders recommended tabular containers.
    expect(
      jsonTableLens.canRender(matchCtx(objectArrayReader, objectArrayRoot)),
    ).toBe(true);
    expect(jsonTableLens.canRender(matchCtx(homReader, homRoot))).toBe(true);
    expect(
      jsonTableLens.canRender(matchCtx(matrixReader, matrixRoot)),
    ).toBe(false);
    const plainObjectStore = buildJsonStoreFromText('{"a":1,"b":2}');
    expect(
      jsonTableLens.canRender(
        matchCtx(plainObjectStore.reader, plainObjectStore.reader.rootId),
      ),
    ).toBe(false);
    const tableDesc = invokeRender(
      jsonTableLens,
      objectArrayReader,
      objectArrayStore,
      objectArrayRoot,
    );
    expect(tableDesc.container).toBe('data-table');
    expect(tableDesc.tableMeta?.rowIds.length).toBe(2);
    const mapTableDesc = invokeRender(
      jsonTableLens,
      homReader,
      homStore,
      homRoot,
    );
    expect(mapTableDesc.container).toBe('data-table');
    expect(mapTableDesc.tableMeta?.columns[0]?.key).toBe(TABLE_MAP_KEY_COL);

    // Raw lens renders byte spans.
    expect(
      jsonRawLens.canRender(matchCtx(matrixReader, matrixRoot)),
    ).toBe(true);
    expect(
      jsonRawLens.canRender(matchCtx(matrixReader, NONE_ID)),
    ).toBe(false);
    const rawSpan = invokeRender(
      jsonRawLens,
      matrixReader,
      matrixStore,
      matrixRoot,
    );
    expect(rawSpan).toEqual({ start: 0, end: 7 });
    expect(rawSpan).toEqual(projectNodeToByteSpan(matrixReader, matrixRoot));

    // Synthetic un-spanned node renders null in the raw lens.
    const syntheticStore = buildJsonStoreFromText('[{"a":1}]');
    const syntheticRoot = syntheticStore.reader.rootId;
    const syntheticRow = must(
      childIds(syntheticStore.reader, syntheticRoot)[0],
      'synthetic row',
    );
    const ghostTxn = buildGhostCellInsertTransaction(
      syntheticStore,
      syntheticRow,
      'b',
      2,
    );
    expect(ghostTxn).not.toBeNull();
    if (ghostTxn !== null) syntheticStore.dispatch(ghostTxn);
    const insertedValue = valueIdForKey(
      syntheticStore.reader,
      syntheticRow,
      'b',
    );
    const syntheticSpan = invokeRender(
      jsonRawLens,
      syntheticStore.reader,
      syntheticStore,
      insertedValue,
    );
    expect(syntheticSpan).toBeNull();

    // Non-root nested nodes also respect each LensPlugin's explicit mode.
    const nestedStore = buildJsonStoreFromText(
      '{"items":[{"a":1},{"a":2}],"cfg":{"x":1,"y":2}}',
    );
    const nestedReader = nestedStore.reader;
    const nestedRoot = nestedReader.rootId;
    const nestedItems = valueIdForKey(nestedReader, nestedRoot, 'items');
    const nestedCfg = valueIdForKey(nestedReader, nestedRoot, 'cfg');
    expect(
      invokeRender(jsonBlockLens, nestedReader, nestedStore, nestedItems)
        .container,
    ).toBe('matrix-grid');
    expect(
      invokeRender(jsonMatrixLens, nestedReader, nestedStore, nestedItems)
        .container,
    ).toBe('matrix-grid');
    expect(
      invokeRender(jsonTableLens, nestedReader, nestedStore, nestedItems)
        .container,
    ).toBe('data-table');
    expect(
      invokeRender(jsonTableLens, nestedReader, nestedStore, nestedCfg)
        .container,
    ).toBe('data-table');
  });
});

// ---------------------------------------------------------------------------
// 6. Raw split lens
// ---------------------------------------------------------------------------

describe('JSON raw split lens', () => {
  it('projects nodes to exact UTF-8 byte spans and rejects synthetic/missing nodes', () => {
    const text = '{"a":{"b":123},"cjk":"中文😀"}';
    const store = buildJsonStoreFromText(text);
    const reader = store.reader;
    const rootId = reader.rootId;
    const encoder = new TextEncoder();
    const byteAt = (utf16Index: number): number =>
      encoder.encode(text.slice(0, utf16Index)).length;

    expect(projectNodeToByteSpan(reader, rootId)).toEqual({
      start: 0,
      end: encoder.encode(text).length,
    });

    const numId = valueIdForKey(
      reader,
      valueIdForKey(reader, rootId, 'a'),
      'b',
    );
    const numIndex = text.indexOf('123');
    expect(projectNodeToByteSpan(reader, numId)).toEqual({
      start: byteAt(numIndex),
      end: byteAt(numIndex + 3),
    });

    const cjkId = valueIdForKey(reader, rootId, 'cjk');
    const cjkIndex = text.indexOf('"中文😀"');
    const cjkStart = byteAt(cjkIndex);
    const cjkEnd = byteAt(cjkIndex + '"中文😀"'.length);
    expect(cjkEnd - cjkStart).toBe(12);
    expect(projectNodeToByteSpan(reader, cjkId)).toEqual({
      start: cjkStart,
      end: cjkEnd,
    });

    expect(projectNodeToByteSpan(reader, NONE_ID)).toBeNull();
    expect(projectNodeToByteSpan(reader, store.allocId())).toBeNull();

    const syntheticStore = buildJsonStoreFromText('[{"a":1}]');
    const syntheticRoot = syntheticStore.reader.rootId;
    const syntheticRow = must(
      childIds(syntheticStore.reader, syntheticRoot)[0],
      'synthetic row',
    );
    const txn = buildGhostCellInsertTransaction(
      syntheticStore,
      syntheticRow,
      'b',
      2,
    );
    expect(txn).not.toBeNull();
    if (txn !== null) syntheticStore.dispatch(txn);
    const insertedValue = valueIdForKey(
      syntheticStore.reader,
      syntheticRow,
      'b',
    );
    expect(projectNodeToByteSpan(syntheticStore.reader, insertedValue)).toBeNull();
    expect(
      projectNodeToByteSpan(
        syntheticStore.reader,
        keyIdForKey(syntheticStore.reader, syntheticRow, 'b'),
      ),
    ).toBeNull();
  });

  it('maps byte offsets to the deepest containing node', () => {
    const text = '{"a":{"b":123},"cjk":"中文😀"}';
    const store = buildJsonStoreFromText(text);
    const reader = store.reader;
    const rootId = reader.rootId;
    const encoder = new TextEncoder();
    const byteAt = (utf16Index: number): number =>
      encoder.encode(text.slice(0, utf16Index)).length;

    const pairA = must(mappingPairsOf(reader, rootId)[0], 'pair a');
    const pairB = must(
      mappingPairsOf(reader, pairA.valueId)[0],
      'pair b',
    );
    const pairCjk = must(mappingPairsOf(reader, rootId)[1], 'pair cjk');

    // Root opening brace.
    expect(projectByteOffsetToNode(reader, 0)).toBe(rootId);

    // Inside the key "a".
    const keyAIndex = text.indexOf('"a"');
    expect(projectByteOffsetToNode(reader, byteAt(keyAIndex + 1))).toBe(
      pairA.keyId,
    );

    // Nested object at its opening brace.
    const nestedIndex = text.indexOf('{"b":123}');
    expect(projectByteOffsetToNode(reader, byteAt(nestedIndex))).toBe(
      pairA.valueId,
    );

    // Scalar leaf number.
    const numIndex = text.indexOf('123');
    expect(projectByteOffsetToNode(reader, byteAt(numIndex + 1))).toBe(
      pairB.valueId,
    );

    // CJK/emoji string leaf (offset lands inside its UTF-8 bytes).
    const cjkIndex = text.indexOf('"中文😀"');
    expect(projectByteOffsetToNode(reader, byteAt(cjkIndex + 2))).toBe(
      pairCjk.valueId,
    );

    // Out of bounds / invalid offsets.
    expect(projectByteOffsetToNode(reader, -1)).toBeNull();
    expect(projectByteOffsetToNode(reader, byteAt(text.length))).toBeNull();
    expect(projectByteOffsetToNode(reader, 99999)).toBeNull();
    expect(projectByteOffsetToNode(reader, Number.NaN)).toBeNull();
  });

  it('projects all four SemanticSelection kinds to raw byte ranges', () => {
    const text = '{"a":{"b":123},"cjk":"中文😀"}';
    const store = buildJsonStoreFromText(text);
    const reader = store.reader;
    const rootId = reader.rootId;
    const encoder = new TextEncoder();

    const pairA = must(mappingPairsOf(reader, rootId)[0], 'pair a');
    const pairB = must(
      mappingPairsOf(reader, pairA.valueId)[0],
      'pair b',
    );
    const pairCjk = must(mappingPairsOf(reader, rootId)[1], 'pair cjk');

    const numSpan = must(
      projectNodeToByteSpan(reader, pairB.valueId),
      'number span',
    );
    const cjkSpan = must(
      projectNodeToByteSpan(reader, pairCjk.valueId),
      'cjk span',
    );

    // nodes union
    const nodesSelection: SemanticSelection = {
      type: 'nodes',
      anchorId: pairB.valueId,
      focusId: pairCjk.valueId,
      nodeIds: [pairCjk.valueId, pairB.valueId],
    };
    expect(projectSelectionToRawRange(reader, nodesSelection)).toEqual({
      start: numSpan.start,
      end: cjkSpan.end,
    });

    // text with multibyte UTF-8 offsets (UTF-16 code unit offsets)
    const cjkRaw = reader.rawText(pairCjk.valueId);
    expect(cjkRaw).toBe('"中文😀"');
    const textSelection: SemanticSelection = {
      type: 'text',
      nodeId: pairCjk.valueId,
      anchorOffset: 1,
      focusOffset: 5,
    };
    const textExpected = {
      start: cjkSpan.start + encoder.encode(cjkRaw.slice(0, 1)).length,
      end: cjkSpan.start + encoder.encode(cjkRaw.slice(0, 5)).length,
    };
    expect(textExpected.start).toBe(cjkSpan.start + 1);
    expect(textExpected.end).toBe(cjkSpan.start + 11);
    expect(projectSelectionToRawRange(reader, textSelection)).toEqual(
      textExpected,
    );

    const reversedTextSelection: SemanticSelection = {
      type: 'text',
      nodeId: pairCjk.valueId,
      anchorOffset: 5,
      focusOffset: 1,
    };
    expect(projectSelectionToRawRange(reader, reversedTextSelection)).toEqual(
      textExpected,
    );

    // cells, including a ghost/NONE_ID cell falling back to its row.
    const tableStore = buildJsonStoreFromText('[{"a":1,"b":2},{"a":3}]');
    const tableReader = tableStore.reader;
    const tableRoot = tableReader.rootId;
    const meta = buildJsonDataTableMeta(tableReader, tableRoot, {
      schemaColumns: ['a', 'b'],
    });
    const row0 = must(meta.rowIds[0], 'table row 0');
    const row1 = must(meta.rowIds[1], 'table row 1');
    const cellA0 = must(meta.getCellNodeId?.(row0, 'a'), 'cell a0');
    expect(meta.isGhostCell?.(row1, 'b')).toBe(true);
    expect(meta.getCellNodeId?.(row1, 'b')).toBeUndefined();

    const a0Span = must(projectNodeToByteSpan(tableReader, cellA0), 'a0 span');
    const row1Span = must(projectNodeToByteSpan(tableReader, row1), 'row1 span');
    const cellsSelection: SemanticSelection = {
      type: 'cells',
      containerId: tableRoot,
      anchor: { rowId: row0, colKey: 'a', cellNodeId: cellA0 },
      focus: { rowId: row1, colKey: 'b', cellNodeId: NONE_ID },
    };
    expect(projectSelectionToRawRange(tableReader, cellsSelection)).toEqual({
      start: Math.min(a0Span.start, row1Span.start),
      end: Math.max(a0Span.end, row1Span.end),
    });

    const ghostAnchorSelection: SemanticSelection = {
      type: 'cells',
      containerId: tableRoot,
      anchor: { rowId: row1, colKey: 'b' },
      focus: { rowId: row0, colKey: 'a', cellNodeId: cellA0 },
    };
    expect(
      projectSelectionToRawRange(tableReader, ghostAnchorSelection),
    ).toEqual({
      start: Math.min(a0Span.start, row1Span.start),
      end: Math.max(a0Span.end, row1Span.end),
    });

    // slot: start insertion cardinals, end cardinal, and empty parent fallback.
    const arrayStore = buildJsonStoreFromText('[1,2,3]');
    const arrayReader = arrayStore.reader;
    const arrayRoot = arrayReader.rootId;
    const arrayChildren = childIds(arrayReader, arrayRoot);
    const c0Span = must(
      projectNodeToByteSpan(arrayReader, must(arrayChildren[0], 'c0')),
      'c0 span',
    );
    const c1Span = must(
      projectNodeToByteSpan(arrayReader, must(arrayChildren[1], 'c1')),
      'c1 span',
    );
    const c2Span = must(
      projectNodeToByteSpan(arrayReader, must(arrayChildren[2], 'c2')),
      'c2 span',
    );

    const slot0: SemanticSelection = {
      type: 'slot',
      parentId: arrayRoot,
      index: 0,
    };
    expect(projectSelectionToRawRange(arrayReader, slot0)).toEqual({
      start: c0Span.start,
      end: c0Span.start,
    });

    const slot1: SemanticSelection = {
      type: 'slot',
      parentId: arrayRoot,
      index: 1,
    };
    expect(projectSelectionToRawRange(arrayReader, slot1)).toEqual({
      start: c1Span.start,
      end: c1Span.start,
    });

    const slotEnd: SemanticSelection = {
      type: 'slot',
      parentId: arrayRoot,
      index: 3,
    };
    expect(projectSelectionToRawRange(arrayReader, slotEnd)).toEqual({
      start: c2Span.end,
      end: c2Span.end,
    });

    const emptyArrayStore = buildJsonStoreFromText('[]');
    const emptyRoot = emptyArrayStore.reader.rootId;
    const emptySlot: SemanticSelection = {
      type: 'slot',
      parentId: emptyRoot,
      index: 0,
    };
    expect(projectSelectionToRawRange(emptyArrayStore.reader, emptySlot)).toEqual(
      { start: 0, end: 2 },
    );

    expect(projectSelectionToRawRange(reader, null)).toBeNull();
  });

  it('round-trips raw offsets <-> selections and validates selections', () => {
    const text = '{"a":{"b":123},"cjk":"中文😀","arr":[true,null]}';
    const store = buildJsonStoreFromText(text);
    const reader = store.reader;
    const rootId = reader.rootId;
    const allIds = findAllNodeIds(reader, rootId);
    expect(allIds.length).toBeGreaterThan(8);

    for (const nodeId of allIds) {
      const span = must(
        projectNodeToByteSpan(reader, nodeId),
        `span for node ${nodeId}`,
      );
      const selection = projectRawOffsetToSelection(reader, span.start);
      expect(selection).not.toBeNull();
      if (selection === null) throw new Error('Expected selection');
      expect(selection).toEqual({
        type: 'nodes',
        anchorId: nodeId,
        focusId: nodeId,
        nodeIds: [nodeId],
      });
      expect(validateSelection(reader, selection)).toBe(true);
      const range = projectSelectionToRawRange(reader, selection);
      expect(range).toEqual(span);
    }

    // Out-of-bounds offsets yield null selections.
    expect(projectRawOffsetToSelection(reader, -1)).toBeNull();
    expect(projectRawOffsetToSelection(reader, 999999)).toBeNull();
    expect(projectRawOffsetToSelection(reader, Number.NaN)).toBeNull();

    // A selection projected to raw range then back yields an equivalent node
    // selection for a scalar leaf.
    const cjkId = valueIdForKey(reader, rootId, 'cjk');
    const cjkSpan = must(projectNodeToByteSpan(reader, cjkId), 'cjk span');
    const selection = projectRawOffsetToSelection(reader, cjkSpan.start);
    expect(selection).not.toBeNull();
    if (selection === null) throw new Error('Expected cjk selection');
    expect(validateSelection(reader, selection)).toBe(true);
    expect(selection.type).toBe('nodes');
    if (selection.type === 'nodes') {
      expect(selection.focusId).toBe(cjkId);
      expect(selection.nodeIds).toEqual([cjkId]);
    }
  });
});
