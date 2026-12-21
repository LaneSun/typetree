import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  cloneSelection,
  serializeSubtree,
  type CellSelection,
  type DocReader,
  type DocStore,
  type MoveChildrenStep,
  type NodeId,
  type SerializedSubtree,
  type SetScalarStep,
  type SemanticSelection,
  type SpliceChildrenStep,
  type Step,
  type Transaction,
  type ViewStateEffect,
} from '@typetree/core';
import type { DataTableMeta } from '@typetree/layout-renderer';
import {
  VIEW_KEY_TABLE_CONFIG,
  allocJsonContainerSubtree,
  allocJsonKeySubtree,
  allocJsonScalarSubtree,
  buildJsonSubtreeFromValue,
  childIdsOf,
  cloneJsonKeySubtree,
  encodeJsonStringLiteral,
  isJsonArray,
  isJsonBigIntLexeme,
  isJsonObject,
  isValidJsonNumber,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  stringifyJsonValueLossless,
  type JsonTableConfig,
  type JsonViewStateStore,
  type TableAggMode,
} from '../contracts.js';
import {
  TABLE_EXTRA_COL,
  TABLE_MAP_KEY_COL,
  buildProjectedTableModel,
} from './projected-table.js';

export interface InsertTableRowOptions {
  readonly afterRowId?: NodeId;
  readonly columns?: readonly string[];
  readonly defaultRow?: Record<string, unknown>;
  readonly mapRowKey?: string;
}

export interface InsertTableRowResult {
  readonly tx: Transaction;
  readonly newRowId: NodeId;
  readonly firstCellId: NodeId;
}

const INSERT_SAMPLE_ROW_LIMIT = 32;
const INSERT_TYPE_SAMPLE_ROW_LIMIT = 16;

function nodeSelection(nodeId: NodeId): SemanticSelection {
  return {
    type: 'nodes',
    anchorId: nodeId,
    focusId: nodeId,
    nodeIds: [nodeId],
  };
}

function cellSelection(
  containerId: NodeId,
  rowId: NodeId,
  colKey: string,
  cellNodeId?: NodeId,
): CellSelection {
  const coord =
    cellNodeId !== undefined
      ? { rowId, colKey, cellNodeId }
      : { rowId, colKey };
  return {
    type: 'cells',
    containerId,
    anchor: coord,
    focus: coord,
  };
}

function cloneSelectionSafe(
  selection: SemanticSelection | null,
): SemanticSelection | null {
  return selection === null ? null : cloneSelection(selection);
}

function isTableConfigLike(value: unknown): value is JsonTableConfig {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value)
  );
}

function isJsonViewStateStore(value: unknown): value is JsonViewStateStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getTableConfig?: unknown }).getTableConfig ===
      'function'
  );
}

function readRawTableConfig(
  store: DocStore,
  tableId: NodeId,
): JsonTableConfig | undefined {
  const raw = store.getViewState(tableId, VIEW_KEY_TABLE_CONFIG);
  return isTableConfigLike(raw) ? raw : undefined;
}

function resolveCurrentTableConfig(
  store: DocStore,
  tableId: NodeId,
  viewState?: JsonViewStateStore,
): JsonTableConfig | undefined {
  if (viewState !== undefined) {
    const viewStateConfig = viewState.getTableConfig(tableId);
    if (viewStateConfig !== undefined) return viewStateConfig;
  }
  return readRawTableConfig(store, tableId);
}

function pruneTableConfig(
  config: JsonTableConfig,
): JsonTableConfig | undefined {
  const out: {
    -readonly [K in keyof JsonTableConfig]: JsonTableConfig[K];
  } = {};
  let any = false;
  if (config.promotedColumns !== undefined) {
    out.promotedColumns = config.promotedColumns;
    any = true;
  }
  if (config.hiddenColumns !== undefined) {
    out.hiddenColumns = config.hiddenColumns;
    any = true;
  }
  if (config.columnOrder !== undefined) {
    out.columnOrder = config.columnOrder;
    any = true;
  }
  if (config.columnWidths !== undefined) {
    out.columnWidths = config.columnWidths;
    any = true;
  }
  if (config.columnAggregations !== undefined) {
    out.columnAggregations = config.columnAggregations;
    any = true;
  }
  if (config.showSummaryRow !== undefined) {
    out.showSummaryRow = config.showSummaryRow;
    any = true;
  }
  if (config.sort !== undefined) {
    out.sort = config.sort;
    any = true;
  }
  if (config.filter !== undefined) {
    out.filter = config.filter;
    any = true;
  }
  if (config.maxPreviewRows !== undefined) {
    out.maxPreviewRows = config.maxPreviewRows;
    any = true;
  }
  return any ? out : undefined;
}

function stringListsEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function stringRecordsEqual(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function sortConfigEqual(
  a: JsonTableConfig['sort'],
  b: JsonTableConfig['sort'],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.colKey === b.colKey && a.dir === b.dir;
}

function filterConfigEqual(
  a: JsonTableConfig['filter'],
  b: JsonTableConfig['filter'],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.query === b.query &&
    a.colKey === b.colKey &&
    a.isJsonPath === b.isJsonPath
  );
}

function tableConfigEqual(
  a: JsonTableConfig | undefined,
  b: JsonTableConfig | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    stringListsEqual(a.promotedColumns, b.promotedColumns) &&
    stringListsEqual(a.hiddenColumns, b.hiddenColumns) &&
    stringListsEqual(a.columnOrder, b.columnOrder) &&
    stringRecordsEqual(
      a.columnWidths as Readonly<Record<string, unknown>> | undefined,
      b.columnWidths as Readonly<Record<string, unknown>> | undefined,
    ) &&
    stringRecordsEqual(
      a.columnAggregations as
        | Readonly<Record<string, unknown>>
        | undefined,
      b.columnAggregations as
        | Readonly<Record<string, unknown>>
        | undefined,
    ) &&
    a.showSummaryRow === b.showSummaryRow &&
    sortConfigEqual(a.sort, b.sort) &&
    filterConfigEqual(a.filter, b.filter) &&
    a.maxPreviewRows === b.maxPreviewRows
  );
}

function buildTableConfigViewEffects(
  store: DocStore,
  tableId: NodeId,
  viewState: JsonViewStateStore | undefined,
  nextConfig: JsonTableConfig | undefined,
): ViewStateEffect[] {
  const rawPrev = readRawTableConfig(store, tableId);
  const prev = resolveCurrentTableConfig(store, tableId, viewState);
  if (viewState !== undefined && !tableConfigEqual(rawPrev, prev)) {
    store.setViewStateDirect(tableId, VIEW_KEY_TABLE_CONFIG, prev);
  }
  if (tableConfigEqual(prev, nextConfig)) return [];
  return [
    {
      nodeId: tableId,
      key: VIEW_KEY_TABLE_CONFIG,
      prev: prev ?? undefined,
      next: nextConfig ?? undefined,
    },
  ];
}

function renameKeyInList(
  list: readonly string[],
  oldKey: string,
  newKey: string,
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of list) {
    const mapped = key === oldKey ? newKey : key;
    if (seen.has(mapped)) continue;
    seen.add(mapped);
    out.push(mapped);
  }
  return out;
}

function renameKeyInRecord<T>(
  record: Readonly<Record<string, T>>,
  oldKey: string,
  newKey: string,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record)) {
    if (key === oldKey) continue;
    const value = record[key];
    if (value === undefined) continue;
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  const oldValue = record[oldKey];
  if (oldValue !== undefined) {
    Object.defineProperty(out, newKey, {
      value: oldValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

interface ConfigMutationResult {
  readonly changed: boolean;
  readonly next: JsonTableConfig | undefined;
}

function migrateTableConfigForRename(
  config: JsonTableConfig,
  oldKey: string,
  newKey: string,
): ConfigMutationResult {
  if (oldKey === newKey) return { changed: false, next: undefined };
  let changed = false;
  const next: {
    -readonly [K in keyof JsonTableConfig]: JsonTableConfig[K];
  } = { ...config };

  if (
    config.columnOrder !== undefined &&
    config.columnOrder.includes(oldKey)
  ) {
    next.columnOrder = renameKeyInList(
      config.columnOrder,
      oldKey,
      newKey,
    );
    changed = true;
  }
  if (
    config.columnWidths !== undefined &&
    Object.prototype.hasOwnProperty.call(config.columnWidths, oldKey)
  ) {
    next.columnWidths = renameKeyInRecord(
      config.columnWidths,
      oldKey,
      newKey,
    );
    changed = true;
  }
  if (
    config.columnAggregations !== undefined &&
    Object.prototype.hasOwnProperty.call(
      config.columnAggregations,
      oldKey,
    )
  ) {
    next.columnAggregations = renameKeyInRecord(
      config.columnAggregations,
      oldKey,
      newKey,
    );
    changed = true;
  }
  if (
    config.promotedColumns !== undefined &&
    config.promotedColumns.includes(oldKey)
  ) {
    next.promotedColumns = renameKeyInList(
      config.promotedColumns,
      oldKey,
      newKey,
    );
    changed = true;
  }
  if (
    config.hiddenColumns !== undefined &&
    config.hiddenColumns.includes(oldKey)
  ) {
    next.hiddenColumns = renameKeyInList(
      config.hiddenColumns,
      oldKey,
      newKey,
    );
    changed = true;
  }
  if (config.sort !== undefined && config.sort.colKey === oldKey) {
    next.sort = { ...config.sort, colKey: newKey };
    changed = true;
  }
  if (config.filter !== undefined && config.filter.colKey === oldKey) {
    next.filter = { ...config.filter, colKey: newKey };
    changed = true;
  }
  if (!changed) return { changed: false, next: undefined };
  return { changed: true, next: pruneTableConfig(next) };
}

function cleanupTableConfigForAddColumn(
  config: JsonTableConfig,
  colKey: string,
  afterColumn?: string,
): ConfigMutationResult {
  let changed = false;
  const next: {
    -readonly [K in keyof JsonTableConfig]: JsonTableConfig[K];
  } = { ...config };

  if (
    config.hiddenColumns !== undefined &&
    config.hiddenColumns.includes(colKey)
  ) {
    const filtered = config.hiddenColumns.filter((key) => key !== colKey);
    next.hiddenColumns = filtered.length > 0 ? filtered : undefined;
    changed = true;
  }
  if (
    config.promotedColumns !== undefined &&
    config.promotedColumns.includes(colKey)
  ) {
    const filtered = config.promotedColumns.filter(
      (key) => key !== colKey,
    );
    next.promotedColumns = filtered.length > 0 ? filtered : undefined;
    changed = true;
  }
  if (
    config.columnOrder !== undefined &&
    !config.columnOrder.includes(colKey)
  ) {
    const order = config.columnOrder.slice();
    const afterIdx =
      afterColumn !== undefined ? order.indexOf(afterColumn) : -1;
    if (afterIdx >= 0) {
      order.splice(afterIdx + 1, 0, colKey);
    } else {
      order.push(colKey);
    }
    next.columnOrder = order;
    changed = true;
  }
  if (!changed) return { changed: false, next: undefined };
  return { changed: true, next: pruneTableConfig(next) };
}

function cleanupTableConfigForDeleteColumn(
  config: JsonTableConfig,
  colKey: string,
): ConfigMutationResult {
  let changed = false;
  const next: {
    -readonly [K in keyof JsonTableConfig]: JsonTableConfig[K];
  } = { ...config };

  if (
    config.columnOrder !== undefined &&
    config.columnOrder.includes(colKey)
  ) {
    const filtered = config.columnOrder.filter((key) => key !== colKey);
    next.columnOrder = filtered.length > 0 ? filtered : undefined;
    changed = true;
  }
  if (
    config.hiddenColumns !== undefined &&
    config.hiddenColumns.includes(colKey)
  ) {
    const filtered = config.hiddenColumns.filter((key) => key !== colKey);
    next.hiddenColumns = filtered.length > 0 ? filtered : undefined;
    changed = true;
  }
  if (
    config.promotedColumns !== undefined &&
    config.promotedColumns.includes(colKey)
  ) {
    const filtered = config.promotedColumns.filter(
      (key) => key !== colKey,
    );
    next.promotedColumns = filtered.length > 0 ? filtered : undefined;
    changed = true;
  }
  if (
    config.columnWidths !== undefined &&
    Object.prototype.hasOwnProperty.call(config.columnWidths, colKey)
  ) {
    const widths: Record<string, number> = {};
    for (const key of Object.keys(config.columnWidths)) {
      if (key === colKey) continue;
      const width = config.columnWidths[key];
      if (width === undefined) continue;
      Object.defineProperty(widths, key, {
        value: width,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    next.columnWidths = Object.keys(widths).length > 0 ? widths : undefined;
    changed = true;
  }
  if (
    config.columnAggregations !== undefined &&
    Object.prototype.hasOwnProperty.call(
      config.columnAggregations,
      colKey,
    )
  ) {
    const aggs: Record<string, TableAggMode> = {};
    for (const key of Object.keys(config.columnAggregations)) {
      if (key === colKey) continue;
      const agg = config.columnAggregations[key];
      if (agg === undefined) continue;
      Object.defineProperty(aggs, key, {
        value: agg,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    next.columnAggregations =
      Object.keys(aggs).length > 0 ? aggs : undefined;
    changed = true;
  }
  if (config.sort !== undefined && config.sort.colKey === colKey) {
    next.sort = undefined;
    changed = true;
  }
  if (config.filter !== undefined && config.filter.colKey === colKey) {
    const { colKey: _omitColKey, ...restFilter } = config.filter;
    next.filter =
      restFilter.query.trim().length > 0 || restFilter.isJsonPath === true
        ? restFilter
        : undefined;
    changed = true;
  }
  if (!changed) return { changed: false, next: undefined };
  return { changed: true, next: pruneTableConfig(next) };
}

function clearTableConfigSort(
  config: JsonTableConfig | undefined,
): JsonTableConfig | undefined {
  if (config === undefined || config.sort === undefined) return undefined;
  const { sort: _omitSort, ...rest } = config;
  return pruneTableConfig(rest);
}

function cloneSubtreeWithFreshIds(
  store: DocStore,
  reader: DocReader,
  sourceId: NodeId,
): SerializedSubtree {
  const source = serializeSubtree(reader, sourceId);
  const clone = (sub: SerializedSubtree): SerializedSubtree => {
    const isLeaf =
      sub.kind === NodeKind.Scalar || sub.kind === NodeKind.Error;
    const raw = isLeaf ? reader.rawText(sub.id) : undefined;
    const trivia = sub.trivia;
    let copiedTrivia: SerializedSubtree['trivia'];
    if (trivia !== undefined) {
      const copy: {
        leading?: string;
        trailing?: string;
        dangling?: string;
      } = {};
      if (trivia.leading !== undefined) copy.leading = trivia.leading;
      if (trivia.trailing !== undefined) copy.trailing = trivia.trailing;
      if (trivia.dangling !== undefined) copy.dangling = trivia.dangling;
      copiedTrivia = copy;
    }
    return {
      ...sub,
      id: store.allocId(),
      spanStart: 0,
      spanEnd: 0,
      ...(raw !== undefined ? { raw } : {}),
      ...(copiedTrivia !== undefined ? { trivia: copiedTrivia } : {}),
      children: sub.children.map(clone),
    };
  };
  return clone(source);
}

function firstEditableCellIdOfRowSubtree(
  rowSub: SerializedSubtree,
): NodeId {
  const valueChild = rowSub.children[1];
  if (valueChild !== undefined) return valueChild.id;
  const firstChild = rowSub.children[0];
  if (firstChild !== undefined) return firstChild.id;
  return rowSub.id;
}

function selectionReferencesAnyNode(
  selection: SemanticSelection,
  nodeIds: ReadonlySet<NodeId>,
): boolean {
  switch (selection.type) {
    case 'nodes':
      return (
        nodeIds.has(selection.anchorId) ||
        nodeIds.has(selection.focusId) ||
        selection.nodeIds.some((id) => nodeIds.has(id))
      );
    case 'slot':
      return nodeIds.has(selection.parentId);
    case 'cells':
      return (
        nodeIds.has(selection.anchor.rowId) ||
        nodeIds.has(selection.focus.rowId) ||
        (selection.anchor.cellNodeId !== undefined &&
          nodeIds.has(selection.anchor.cellNodeId)) ||
        (selection.focus.cellNodeId !== undefined &&
          nodeIds.has(selection.focus.cellNodeId))
      );
    case 'text':
      return nodeIds.has(selection.nodeId);
  }
}

function makeUniqueMapKey(base: string, usedKeys: Set<string>): string {
  let suffix = 2;
  let candidate = `${base}_${suffix}`;
  while (usedKeys.has(candidate)) {
    suffix += 1;
    candidate = `${base}_${suffix}`;
  }
  usedKeys.add(candidate);
  return candidate;
}

function collectInsertSampleRows(
  reader: DocReader,
  tableId: NodeId,
  isMap: boolean,
): NodeId[] {
  const rows: NodeId[] = [];
  if (isMap) {
    let keyId = reader.firstChild(tableId);
    while (keyId !== NONE_ID && rows.length < INSERT_SAMPLE_ROW_LIMIT) {
      const valueId = reader.nextSibling(keyId);
      if (valueId === NONE_ID) break;
      if (isJsonObject(reader, valueId)) rows.push(valueId);
      keyId = reader.nextSibling(valueId);
    }
  } else {
    for (
      let childId = reader.firstChild(tableId);
      childId !== NONE_ID && rows.length < INSERT_SAMPLE_ROW_LIMIT;
      childId = reader.nextSibling(childId)
    ) {
      if (isJsonObject(reader, childId)) rows.push(childId);
    }
  }
  return rows;
}

function findMappingValueId(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): NodeId | undefined {
  let keyId = reader.firstChild(mappingId);
  while (keyId !== NONE_ID) {
    const valueId = reader.nextSibling(keyId);
    if (valueId === NONE_ID) break;
    if (readJsonKey(reader, keyId) === key) return valueId;
    keyId = reader.nextSibling(valueId);
  }
  return undefined;
}

function buildInferredDefaultCellSubtree(
  store: DocStore,
  reader: DocReader,
  sampleRowIds: readonly NodeId[],
  key: string,
): SerializedSubtree {
  for (const rowId of sampleRowIds) {
    const valueId = findMappingValueId(reader, rowId, key);
    if (valueId === undefined || !reader.exists(valueId)) continue;
    if (reader.kind(valueId) === NodeKind.Scalar) {
      const sub = reader.subKind(valueId);
      if (sub === ScalarSubKind.Null) continue;
      switch (sub) {
        case ScalarSubKind.Number:
        case ScalarSubKind.BigInt:
          return allocJsonScalarSubtree(store, ScalarSubKind.Number, '0');
        case ScalarSubKind.BoolTrue:
        case ScalarSubKind.BoolFalse:
          return allocJsonScalarSubtree(store, ScalarSubKind.BoolFalse, 'false');
        case ScalarSubKind.String:
        default:
          return allocJsonScalarSubtree(store, ScalarSubKind.String, '');
      }
    }
    if (isJsonArray(reader, valueId)) {
      return allocJsonContainerSubtree(store, NodeKind.Sequence, []);
    }
    if (isJsonObject(reader, valueId)) {
      return allocJsonContainerSubtree(store, NodeKind.Mapping, []);
    }
    return allocJsonScalarSubtree(store, ScalarSubKind.String, '');
  }
  return allocJsonScalarSubtree(store, ScalarSubKind.String, '');
}

export function buildInsertTableRowTransaction(
  store: DocStore,
  tableId: NodeId,
  options?: InsertTableRowOptions,
): InsertTableRowResult | null {
  if (tableId === NONE_ID || !store.reader.exists(tableId)) return null;
  const reader = store.reader;
  const isArr = isJsonArray(reader, tableId);
  const isMap = isJsonObject(reader, tableId);
  if (!isArr && !isMap) return null;

  const rowChildren: SerializedSubtree[] = [];
  const defaultRow = options?.defaultRow;

  if (defaultRow !== undefined && options?.columns === undefined) {
    for (const key of Object.keys(defaultRow)) {
      rowChildren.push(
        allocJsonKeySubtree(store, key),
        buildJsonSubtreeFromValue(store, defaultRow[key]),
      );
    }
  } else {
    const sampleRows = collectInsertSampleRows(reader, tableId, isMap);
    const colKeys: string[] = [];
    const seenCols = new Set<string>();
    const addCol = (key: string): void => {
      if (key === TABLE_EXTRA_COL) return;
      if (isMap && key === TABLE_MAP_KEY_COL) return;
      if (seenCols.has(key)) return;
      seenCols.add(key);
      colKeys.push(key);
    };

    if (options?.columns !== undefined && options.columns.length > 0) {
      for (const key of options.columns) addCol(key);
    } else {
      for (const rowId of sampleRows) {
        let keyId = reader.firstChild(rowId);
        while (keyId !== NONE_ID) {
          const valueId = reader.nextSibling(keyId);
          if (valueId === NONE_ID) break;
          addCol(readJsonKey(reader, keyId));
          keyId = reader.nextSibling(valueId);
        }
      }
    }

    const typeSampleRows = sampleRows.slice(0, INSERT_TYPE_SAMPLE_ROW_LIMIT);
    for (const key of colKeys) {
      const valueSub =
        defaultRow !== undefined &&
        Object.prototype.hasOwnProperty.call(defaultRow, key)
          ? buildJsonSubtreeFromValue(store, defaultRow[key])
          : buildInferredDefaultCellSubtree(
              store,
              reader,
              typeSampleRows,
              key,
            );
      rowChildren.push(allocJsonKeySubtree(store, key), valueSub);
    }

    if (defaultRow !== undefined) {
      for (const key of Object.keys(defaultRow)) {
        if (seenCols.has(key)) continue;
        rowChildren.push(
          allocJsonKeySubtree(store, key),
          buildJsonSubtreeFromValue(store, defaultRow[key]),
        );
      }
    }
  }

  const rowSub = allocJsonContainerSubtree(store, NodeKind.Mapping, rowChildren);
  const newRowId = rowSub.id;
  const afterRowId = options?.afterRowId;

  const selectionBefore = store.selection.peek();
  const inTableCells =
    selectionBefore !== null &&
    selectionBefore.type === 'cells' &&
    selectionBefore.containerId === tableId;
  const firstInsertedColKey =
    rowChildren.length >= 2
      ? (rowChildren[0]?.raw ??
        (rowChildren[0]?.keyId !== undefined
          ? reader.keys.get(rowChildren[0].keyId)
          : undefined))
      : undefined;

  if (isArr) {
    let insertIndex = reader.childCount(tableId);
    if (afterRowId !== undefined) {
      const children = childIdsOf(reader, tableId);
      const idx = children.indexOf(afterRowId);
      if (idx >= 0) insertIndex = idx + 1;
    }
    const firstCellId =
      rowChildren.length >= 2 ? rowChildren[1]!.id : newRowId;
    const step: SpliceChildrenStep = {
      type: 'SpliceChildren',
      parentId: tableId,
      index: insertIndex,
      deleteCount: 0,
      insert: [rowSub],
    };
    const selectionAfter: SemanticSelection =
      inTableCells && firstInsertedColKey !== undefined
        ? cellSelection(tableId, newRowId, firstInsertedColKey, firstCellId)
        : {
            type: 'nodes',
            anchorId: firstCellId,
            focusId: firstCellId,
            nodeIds: [firstCellId],
          };
    const tx: Transaction = {
      steps: [step],
      selectionBefore,
      selectionAfter,
      label: 'Insert table row',
      origin: 'json.table.insertRow',
    };
    return { tx, newRowId, firstCellId };
  }

  const pairs = mappingPairsOf(reader, tableId);
  const usedKeys = new Set(pairs.map((pair) => pair.key));
  let rowKey: string;
  const requestedKey = options?.mapRowKey;
  if (requestedKey !== undefined && requestedKey.length > 0) {
    if (!usedKeys.has(requestedKey)) {
      rowKey = requestedKey;
    } else {
      let suffix = 1;
      let candidate = `${requestedKey}_${suffix}`;
      while (usedKeys.has(candidate)) {
        suffix++;
        candidate = `${requestedKey}_${suffix}`;
      }
      rowKey = candidate;
    }
  } else {
    let n = pairs.length + 1;
    let candidate = `row_${n}`;
    while (usedKeys.has(candidate)) {
      n++;
      candidate = `row_${n}`;
    }
    rowKey = candidate;
  }

  let insertIndex = reader.childCount(tableId);
  if (afterRowId !== undefined) {
    for (const pair of pairs) {
      if (pair.valueId === afterRowId || pair.keyId === afterRowId) {
        insertIndex = pair.childIndex + 2;
        break;
      }
    }
  }
  const rowKeySub = allocJsonKeySubtree(store, rowKey);
  const firstCellId =
    rowChildren.length >= 2 ? rowChildren[1]!.id : rowKeySub.id;
  const step: SpliceChildrenStep = {
    type: 'SpliceChildren',
    parentId: tableId,
    index: insertIndex,
    deleteCount: 0,
    insert: [rowKeySub, rowSub],
  };
  const mapSelectionAfter: SemanticSelection =
    inTableCells
      ? cellSelection(
          tableId,
          newRowId,
          firstInsertedColKey ?? TABLE_MAP_KEY_COL,
          firstCellId,
        )
      : {
          type: 'nodes',
          anchorId: firstCellId,
          focusId: firstCellId,
          nodeIds: [firstCellId],
        };
  const tx: Transaction = {
    steps: [step],
    selectionBefore,
    selectionAfter: mapSelectionAfter,
    label: 'Insert table row',
    origin: 'json.table.insertRow',
  };
  return { tx, newRowId, firstCellId };
}

export function buildGhostCellInsertTransaction(
  store: DocStore,
  rowId: NodeId,
  colKey: string,
  value: unknown,
): Transaction | null {
  if (rowId === NONE_ID || !store.reader.exists(rowId)) return null;
  if (!isJsonObject(store.reader, rowId)) return null;
  if (mappingPairsOf(store.reader, rowId).some((pair) => pair.key === colKey)) {
    return null;
  }

  const keySub = allocJsonKeySubtree(store, colKey);
  const valSub = buildJsonSubtreeFromValue(store, value);
  const step: SpliceChildrenStep = {
    type: 'SpliceChildren',
    parentId: rowId,
    index: store.reader.childCount(rowId),
    deleteCount: 0,
    insert: [keySub, valSub],
  };
  const selectionBefore = store.selection.peek();
  const parentId = store.reader.parent(rowId);
  let selectionAfter: SemanticSelection;
  if (
    selectionBefore !== null &&
    selectionBefore.type === 'cells' &&
    selectionBefore.containerId === parentId
  ) {
    const sel = selectionBefore;
    const mapCoord = (coord: typeof sel.anchor) =>
      coord.rowId === rowId && coord.colKey === colKey
        ? { ...coord, cellNodeId: valSub.id }
        : coord;
    selectionAfter = {
      type: 'cells',
      containerId: sel.containerId,
      anchor: mapCoord(sel.anchor),
      focus: mapCoord(sel.focus),
    };
  } else if (parentId !== NONE_ID && store.reader.exists(parentId)) {
    selectionAfter = cellSelection(parentId, rowId, colKey, valSub.id);
  } else {
    selectionAfter = nodeSelection(valSub.id);
  }
  return {
    steps: [step],
    selectionBefore,
    selectionAfter,
    label: `Insert "${colKey}"`,
    origin: 'json.table.ghostInsert',
  };
}

export function buildDiscreteRowDeleteTransaction(
  store: DocStore,
  tableId: NodeId,
  rowIds: readonly NodeId[],
): Transaction | null {
  if (tableId === NONE_ID || !store.reader.exists(tableId)) return null;
  const reader = store.reader;
  const targetSet = new Set<NodeId>(rowIds);
  const targets: Array<{ readonly childIndex: number; readonly deleteCount: number }> = [];
  let orderedRowIds: NodeId[] = [];

  if (isJsonArray(reader, tableId)) {
    const children = childIdsOf(reader, tableId);
    orderedRowIds = children;
    for (let i = 0; i < children.length; i++) {
      const childId = children[i]!;
      if (targetSet.has(childId)) {
        targets.push({ childIndex: i, deleteCount: 1 });
      }
    }
  } else if (isJsonObject(reader, tableId)) {
    const pairs = mappingPairsOf(reader, tableId);
    orderedRowIds = pairs.map((pair) => pair.valueId);
    for (const pair of pairs) {
      if (targetSet.has(pair.valueId) || targetSet.has(pair.keyId)) {
        targets.push({ childIndex: pair.childIndex, deleteCount: 2 });
      }
    }
  } else {
    return null;
  }

  if (targets.length === 0) return null;

  targets.sort((a, b) => b.childIndex - a.childIndex);
  const steps: Step[] = targets.map((target) => ({
    type: 'SpliceChildren',
    parentId: tableId,
    index: target.childIndex,
    deleteCount: target.deleteCount,
    insert: [],
  }));

  const selectionBefore = store.selection.peek();
  const deletedRows = new Set<NodeId>();
  if (isJsonObject(reader, tableId)) {
    for (const pair of mappingPairsOf(reader, tableId)) {
      if (targetSet.has(pair.valueId) || targetSet.has(pair.keyId)) {
        deletedRows.add(pair.valueId);
      }
    }
  } else {
    for (const id of targetSet) {
      if (orderedRowIds.includes(id)) deletedRows.add(id);
    }
  }
  const survivingRows = orderedRowIds.filter(
    (id) => !deletedRows.has(id),
  );
  let selectionAfter: SemanticSelection;
  if (survivingRows.length === 0) {
    selectionAfter = nodeSelection(tableId);
  } else {
    let refRowId: NodeId | undefined;
    if (
      selectionBefore !== null &&
      selectionBefore.type === 'cells' &&
      selectionBefore.containerId === tableId
    ) {
      refRowId = selectionBefore.focus.rowId;
    }
    if (refRowId === undefined || !orderedRowIds.includes(refRowId)) {
      refRowId =
        orderedRowIds.find((id) => deletedRows.has(id)) ??
        orderedRowIds[0];
    }
    const refIdx =
      refRowId !== undefined ? orderedRowIds.indexOf(refRowId) : -1;
    let focusedRowId: NodeId | undefined;
    if (refIdx >= 0) {
      for (let i = refIdx; i < orderedRowIds.length; i++) {
        const candidate = orderedRowIds[i]!;
        if (!deletedRows.has(candidate)) {
          focusedRowId = candidate;
          break;
        }
      }
      if (focusedRowId === undefined) {
        for (let i = refIdx - 1; i >= 0; i--) {
          const candidate = orderedRowIds[i]!;
          if (!deletedRows.has(candidate)) {
            focusedRowId = candidate;
            break;
          }
        }
      }
    }
    focusedRowId ??= survivingRows[0];
    if (
      focusedRowId !== undefined &&
      selectionBefore !== null &&
      selectionBefore.type === 'cells' &&
      selectionBefore.containerId === tableId
    ) {
      const colKey = selectionBefore.focus.colKey;
      let cellNodeId: NodeId | undefined;
      if (colKey === TABLE_MAP_KEY_COL && isJsonObject(reader, tableId)) {
        cellNodeId = mappingPairsOf(reader, tableId).find(
          (pair) => pair.valueId === focusedRowId,
        )?.keyId;
      } else if (isJsonObject(reader, focusedRowId)) {
        cellNodeId = mappingPairsOf(reader, focusedRowId).find(
          (pair) => pair.key === colKey,
        )?.valueId;
      }
      selectionAfter = cellSelection(tableId, focusedRowId, colKey, cellNodeId);
    } else {
      selectionAfter = nodeSelection(focusedRowId ?? tableId);
    }
  }

  return {
    steps,
    selectionBefore,
    selectionAfter,
    label: `Delete ${targets.length} row${targets.length === 1 ? '' : 's'}`,
    origin: 'json.table.deleteRows',
  };
}

export function buildWriteBackSortOrderTransaction(
  store: DocStore,
  tableId: NodeId,
  orderedRowIds: readonly NodeId[],
): Transaction | null {
  if (tableId === NONE_ID || !store.reader.exists(tableId)) return null;
  const reader = store.reader;
  const steps: MoveChildrenStep[] = [];

  if (isJsonArray(reader, tableId)) {
    const current = childIdsOf(reader, tableId);
    const currentSet = new Set<NodeId>(current);
    const seen = new Set<NodeId>();
    const desired: NodeId[] = [];
    for (const id of orderedRowIds) {
      if (currentSet.has(id) && !seen.has(id)) {
        seen.add(id);
        desired.push(id);
      }
    }
    for (const id of current) {
      if (!seen.has(id)) {
        seen.add(id);
        desired.push(id);
      }
    }

    let same = desired.length === current.length;
    if (same) {
      for (let i = 0; i < desired.length; i++) {
        if (desired[i] !== current[i]) {
          same = false;
          break;
        }
      }
    }
    if (same) return null;

    const working = current.slice();
    for (let targetIdx = 0; targetIdx < desired.length; targetIdx++) {
      const id = desired[targetIdx]!;
      const curIdx = working.indexOf(id, targetIdx);
      if (curIdx > targetIdx) {
        steps.push({
          type: 'MoveChildren',
          parentId: tableId,
          fromIndex: curIdx,
          count: 1,
          toIndex: targetIdx,
        });
        working.splice(curIdx, 1);
        working.splice(targetIdx, 0, id);
      }
    }
  } else if (isJsonObject(reader, tableId)) {
    const pairs = mappingPairsOf(reader, tableId);
    const selected = new Set<number>();
    const desiredPairs: typeof pairs = [];

    for (const id of orderedRowIds) {
      for (let i = 0; i < pairs.length; i++) {
        if (selected.has(i)) continue;
        const pair = pairs[i]!;
        if (pair.valueId === id || pair.keyId === id) {
          selected.add(i);
          desiredPairs.push(pair);
          break;
        }
      }
    }
    for (let i = 0; i < pairs.length; i++) {
      if (!selected.has(i)) {
        selected.add(i);
        desiredPairs.push(pairs[i]!);
      }
    }

    let same = desiredPairs.length === pairs.length;
    if (same) {
      for (let i = 0; i < desiredPairs.length; i++) {
        if (desiredPairs[i] !== pairs[i]) {
          same = false;
          break;
        }
      }
    }
    if (same) return null;

    const working = pairs.slice();
    for (let targetPairIdx = 0; targetPairIdx < desiredPairs.length; targetPairIdx++) {
      const targetPair = desiredPairs[targetPairIdx]!;
      const curPairIdx = working.indexOf(targetPair, targetPairIdx);
      if (curPairIdx > targetPairIdx) {
        steps.push({
          type: 'MoveChildren',
          parentId: tableId,
          fromIndex: curPairIdx * 2,
          count: 2,
          toIndex: targetPairIdx * 2,
        });
        working.splice(curPairIdx, 1);
        working.splice(targetPairIdx, 0, targetPair);
      }
    }
  } else {
    return null;
  }

  if (steps.length === 0) return null;
  const selectionBefore = store.selection.peek();
  return {
    steps,
    selectionBefore,
    selectionAfter: cloneSelectionSafe(selectionBefore),
    label: 'Write back table sort order',
    origin: 'json.table.writeBackSort',
  };
}

export function getTableRowObjectIds(
  reader: DocReader,
  tableId: NodeId,
): NodeId[] {
  if (tableId === NONE_ID || !reader.exists(tableId)) return [];
  if (isJsonArray(reader, tableId)) {
    return childIdsOf(reader, tableId).filter((id) =>
      isJsonObject(reader, id),
    );
  }
  if (isJsonObject(reader, tableId)) {
    return mappingPairsOf(reader, tableId)
      .map((pair) => pair.valueId)
      .filter((id) => isJsonObject(reader, id));
  }
  return [];
}

export function detectColumnRenameConflicts(
  reader: DocReader,
  tableId: NodeId,
  oldKey: string,
  newKey: string,
): readonly NodeId[] {
  if (oldKey === newKey || !reader.exists(tableId)) return [];
  const conflicts: NodeId[] = [];
  for (const rowId of getTableRowObjectIds(reader, tableId)) {
    const pairs = mappingPairsOf(reader, rowId);
    const hasOld = pairs.some((pair) => pair.key === oldKey);
    const hasNew = pairs.some((pair) => pair.key === newKey);
    if (hasOld && hasNew) conflicts.push(rowId);
  }
  return conflicts;
}

export type ColumnRenameStrategy = 'skip' | 'overwrite' | 'keep-both';

export type ColumnRenameViewStateOption =
  | JsonViewStateStore
  | { readonly viewState?: JsonViewStateStore };

export function buildRenameColumnTransaction(
  store: DocStore,
  tableId: NodeId,
  oldKey: string,
  newKey: string,
  strategy: ColumnRenameStrategy,
  viewStateOrOptions?: ColumnRenameViewStateOption,
): Transaction | null {
  if (
    oldKey === newKey ||
    newKey.length === 0 ||
    tableId === NONE_ID ||
    !store.reader.exists(tableId)
  ) {
    return null;
  }
  const viewState = isJsonViewStateStore(viewStateOrOptions)
    ? viewStateOrOptions
    : viewStateOrOptions?.viewState;
  const reader = store.reader;
  const steps: Step[] = [];
  const deletedNodeIds = new Set<NodeId>();
  const rowRenames = new Map<
    NodeId,
    {
      readonly oldTargets: Array<{
        readonly oldValueId: NodeId;
        readonly actualKey: string;
      }>;
      readonly overwriteConflict: boolean;
    }
  >();

  for (const rowId of getTableRowObjectIds(reader, tableId)) {
    const pairs = mappingPairsOf(reader, rowId);
    const oldPairs = pairs.filter((pair) => pair.key === oldKey);
    if (oldPairs.length === 0) continue;
    const newPairs = pairs.filter((pair) => pair.key === newKey);
    const hasConflict = newPairs.length > 0;

    if (hasConflict && strategy === 'skip') {
      rowRenames.set(rowId, {
        oldTargets: oldPairs.map((pair) => ({
          oldValueId: pair.valueId,
          actualKey: oldKey,
        })),
        overwriteConflict: false,
      });
      continue;
    }

    if (hasConflict && strategy === 'overwrite') {
      const sortedNewPairs = newPairs
        .slice()
        .sort((a, b) => b.childIndex - a.childIndex);
      for (const pair of sortedNewPairs) {
        deletedNodeIds.add(pair.keyId);
        deletedNodeIds.add(pair.valueId);
        const step: SpliceChildrenStep = {
          type: 'SpliceChildren',
          parentId: rowId,
          index: pair.childIndex,
          deleteCount: 2,
          insert: [],
        };
        steps.push(step);
      }
      const oldTargets: Array<{
        readonly oldValueId: NodeId;
        readonly actualKey: string;
      }> = [];
      for (const pair of oldPairs) {
        const step: SetScalarStep = {
          type: 'SetScalar',
          nodeId: pair.keyId,
          value: newKey,
        };
        steps.push(step);
        oldTargets.push({ oldValueId: pair.valueId, actualKey: newKey });
      }
      rowRenames.set(rowId, {
        oldTargets,
        overwriteConflict: true,
      });
      continue;
    }

    if (hasConflict && strategy === 'keep-both') {
      const usedKeys = new Set(pairs.map((pair) => pair.key));
      const oldTargets: Array<{
        readonly oldValueId: NodeId;
        readonly actualKey: string;
      }> = [];
      for (const pair of oldPairs) {
        const actualKey = makeUniqueMapKey(newKey, usedKeys);
        const step: SetScalarStep = {
          type: 'SetScalar',
          nodeId: pair.keyId,
          value: actualKey,
        };
        steps.push(step);
        oldTargets.push({ oldValueId: pair.valueId, actualKey });
      }
      rowRenames.set(rowId, {
        oldTargets,
        overwriteConflict: false,
      });
      continue;
    }

    const oldTargets: Array<{
      readonly oldValueId: NodeId;
      readonly actualKey: string;
    }> = [];
    for (const pair of oldPairs) {
      const step: SetScalarStep = {
        type: 'SetScalar',
        nodeId: pair.keyId,
        value: newKey,
      };
      steps.push(step);
      oldTargets.push({ oldValueId: pair.valueId, actualKey: newKey });
    }
    rowRenames.set(rowId, {
      oldTargets,
      overwriteConflict: false,
    });
  }

  if (steps.length === 0) return null;

  const selectionBefore = store.selection.peek();
  let selectionAfter: SemanticSelection | null = cloneSelectionSafe(selectionBefore);
  if (
    selectionBefore !== null &&
    selectionBefore.type === 'cells'
  ) {
    const mapCoord = (
      coord: typeof selectionBefore.anchor,
    ): typeof selectionBefore.anchor => {
      const renameInfo = rowRenames.get(coord.rowId);
      if (renameInfo === undefined) return coord;
      if (coord.colKey === oldKey) {
        const matched =
          (coord.cellNodeId !== undefined
            ? renameInfo.oldTargets.find(
                (target) => target.oldValueId === coord.cellNodeId,
              )
            : undefined) ?? renameInfo.oldTargets[0];
        if (matched === undefined) return coord;
        return {
          ...coord,
          colKey: matched.actualKey,
          cellNodeId: matched.oldValueId,
        };
      }
      if (
        renameInfo.overwriteConflict &&
        coord.colKey === newKey
      ) {
        const matched = renameInfo.oldTargets[0];
        if (matched === undefined) return coord;
        return {
          ...coord,
          colKey: newKey,
          cellNodeId: matched.oldValueId,
        };
      }
      return coord;
    };
    selectionAfter = {
      type: 'cells',
      containerId: selectionBefore.containerId,
      anchor: mapCoord(selectionBefore.anchor),
      focus: mapCoord(selectionBefore.focus),
    };
  } else if (
    selectionBefore !== null &&
    selectionReferencesAnyNode(selectionBefore, deletedNodeIds)
  ) {
    selectionAfter = nodeSelection(tableId);
  }

  const currentConfig = resolveCurrentTableConfig(
    store,
    tableId,
    viewState,
  );
  const migration =
    currentConfig !== undefined
      ? migrateTableConfigForRename(currentConfig, oldKey, newKey)
      : { changed: false, next: undefined };
  const viewEffects = migration.changed
    ? buildTableConfigViewEffects(
        store,
        tableId,
        viewState,
        migration.next,
      )
    : [];

  return {
    steps,
    ...(viewEffects.length > 0 ? { viewEffects } : {}),
    selectionBefore,
    selectionAfter,
    label: `Rename column "${oldKey}" to "${newKey}"`,
    origin: 'json.table.renameColumn',
  };
}

export interface CommitTableSortOptions {
  readonly colKey?: string;
  readonly dir?: 'asc' | 'desc';
  readonly viewState?: JsonViewStateStore;
  readonly config?: JsonTableConfig;
}

export function buildCommitTableSortTransaction(
  store: DocStore,
  tableId: NodeId,
  colKey: string,
  dir: 'asc' | 'desc',
  viewState?: JsonViewStateStore,
): Transaction | null;
export function buildCommitTableSortTransaction(
  store: DocStore,
  tableId: NodeId,
  viewState: JsonViewStateStore,
  colKey: string,
  dir: 'asc' | 'desc',
): Transaction | null;
export function buildCommitTableSortTransaction(
  store: DocStore,
  tableId: NodeId,
  options: CommitTableSortOptions,
): Transaction | null;
export function buildCommitTableSortTransaction(
  store: DocStore,
  tableId: NodeId,
  arg3:
    | string
    | JsonViewStateStore
    | CommitTableSortOptions,
  arg4?: string | JsonViewStateStore,
  arg5?: string | JsonViewStateStore,
): Transaction | null {
  const reader = store.reader;
  if (
    tableId === NONE_ID ||
    !reader.exists(tableId) ||
    (!isJsonObject(reader, tableId) && !isJsonArray(reader, tableId))
  ) {
    return null;
  }

  let colKey: string | undefined;
  let dir: 'asc' | 'desc' | undefined;
  let viewState: JsonViewStateStore | undefined;
  let explicitConfig: JsonTableConfig | undefined;

  if (typeof arg3 === 'string') {
    colKey = arg3;
    if (arg4 === 'asc' || arg4 === 'desc') {
      dir = arg4;
    } else if (isJsonViewStateStore(arg4)) {
      viewState = arg4;
    }
    if (arg5 === 'asc' || arg5 === 'desc') {
      dir = arg5;
    } else if (isJsonViewStateStore(arg5)) {
      viewState = arg5;
    }
  } else if (isJsonViewStateStore(arg3)) {
    viewState = arg3;
    if (
      typeof arg4 === 'string' &&
      arg4 !== 'asc' &&
      arg4 !== 'desc'
    ) {
      colKey = arg4;
    } else if (arg4 === 'asc' || arg4 === 'desc') {
      dir = arg4;
    }
    if (arg5 === 'asc' || arg5 === 'desc') {
      dir = arg5;
    } else if (isJsonViewStateStore(arg5)) {
      viewState = arg5;
    }
  } else if (arg3 !== null && typeof arg3 === 'object') {
    colKey = arg3.colKey;
    dir = arg3.dir;
    viewState = arg3.viewState;
    explicitConfig = arg3.config;
  }

  const currentConfig =
    explicitConfig ?? resolveCurrentTableConfig(store, tableId, viewState);
  const effectiveSort =
    colKey !== undefined
      ? { colKey, dir: dir ?? 'asc' }
      : currentConfig?.sort;
  if (effectiveSort === undefined) return null;

  const modelConfig: JsonTableConfig = {
    ...(currentConfig ?? {}),
    sort: effectiveSort,
  };
  const model = buildProjectedTableModel(
    reader,
    tableId,
    modelConfig,
    {},
  );
  const isMap = isJsonObject(reader, tableId);
  const rawRows = isMap
    ? mappingPairsOf(reader, tableId).map((pair) => pair.valueId)
    : childIdsOf(reader, tableId);
  const sortedVisible = model.rowIds.slice();
  const hasActiveFilter =
    currentConfig?.filter !== undefined &&
    currentConfig.filter.query.trim().length > 0;
  let desiredOrder: NodeId[];
  if (hasActiveFilter) {
    const visibleSet = new Set(sortedVisible);
    const positions: number[] = [];
    for (let i = 0; i < rawRows.length; i++) {
      if (visibleSet.has(rawRows[i]!)) positions.push(i);
    }
    desiredOrder = rawRows.slice();
    const limit = Math.min(positions.length, sortedVisible.length);
    for (let i = 0; i < limit; i++) {
      desiredOrder[positions[i]!] = sortedVisible[i]!;
    }
  } else {
    desiredOrder = sortedVisible;
  }

  const sortTx = buildWriteBackSortOrderTransaction(
    store,
    tableId,
    desiredOrder,
  );
  const steps = sortTx?.steps ?? [];

  const nextConfig = clearTableConfigSort(currentConfig);
  const viewEffects =
    nextConfig !== undefined || currentConfig?.sort !== undefined
      ? buildTableConfigViewEffects(
          store,
          tableId,
          viewState,
          nextConfig,
        )
      : [];
  if (steps.length === 0 && viewEffects.length === 0) return null;

  const selectionBefore = store.selection.peek();
  return {
    steps,
    ...(viewEffects.length > 0 ? { viewEffects } : {}),
    selectionBefore,
    selectionAfter: cloneSelectionSafe(selectionBefore),
    label: 'Commit table sort',
    origin: 'json.table.commitSort',
  };
}

export interface DuplicateTableRowsOptions {
  readonly afterEach?: boolean;
}

export function buildDuplicateTableRowsTransaction(
  store: DocStore,
  tableId: NodeId,
  rowIds: readonly NodeId[],
  options?: DuplicateTableRowsOptions,
): Transaction | null {
  if (
    tableId === NONE_ID ||
    !store.reader.exists(tableId) ||
    rowIds.length === 0
  ) {
    return null;
  }
  const reader = store.reader;
  const targetSet = new Set<NodeId>(rowIds);
  const steps: Step[] = [];
  let firstDuplicateRowId: NodeId | undefined;
  let firstDuplicateCellId: NodeId | undefined;
  let firstDuplicateColKey: string | undefined;

  if (isJsonArray(reader, tableId)) {
    const children = childIdsOf(reader, tableId);
    const selected: Array<{ readonly index: number; readonly id: NodeId }> =
      [];
    for (let i = 0; i < children.length; i++) {
      const childId = children[i]!;
      if (targetSet.has(childId)) selected.push({ index: i, id: childId });
    }
    if (selected.length === 0) return null;
    const clones = selected.map((entry) => {
      const clone = cloneSubtreeWithFreshIds(store, reader, entry.id);
      if (firstDuplicateRowId === undefined) {
        firstDuplicateRowId = clone.id;
        firstDuplicateCellId = firstEditableCellIdOfRowSubtree(clone);
        if (clone.children.length >= 2) {
          const firstKeySub = clone.children[0];
          firstDuplicateColKey =
            firstKeySub?.raw ??
            (firstKeySub?.keyId !== undefined
              ? reader.keys.get(firstKeySub.keyId)
              : undefined);
        }
      }
      return { ...entry, clone };
    });
    if (options?.afterEach === true) {
      const descending = clones.slice().sort((a, b) => b.index - a.index);
      for (const entry of descending) {
        steps.push({
          type: 'SpliceChildren',
          parentId: tableId,
          index: entry.index + 1,
          deleteCount: 0,
          insert: [entry.clone],
        });
      }
    } else {
      const lastIndex = clones[clones.length - 1]!.index;
      steps.push({
        type: 'SpliceChildren',
        parentId: tableId,
        index: lastIndex + 1,
        deleteCount: 0,
        insert: clones.map((entry) => entry.clone),
      });
    }
  } else if (isJsonObject(reader, tableId)) {
    const pairs = mappingPairsOf(reader, tableId);
    const selected = pairs.filter(
      (pair) => targetSet.has(pair.valueId) || targetSet.has(pair.keyId),
    );
    if (selected.length === 0) return null;
    const usedKeys = new Set(pairs.map((pair) => pair.key));
    const clones = selected.map((pair) => {
      const key = makeUniqueMapKey(pair.key, usedKeys);
      const keySub = cloneJsonKeySubtree(store, reader, pair.keyId, key);
      const valueClone = cloneSubtreeWithFreshIds(
        store,
        reader,
        pair.valueId,
      );
      if (firstDuplicateRowId === undefined) {
        firstDuplicateRowId = valueClone.id;
        firstDuplicateCellId = firstEditableCellIdOfRowSubtree(valueClone);
        if (valueClone.children.length >= 2) {
          const firstKeySub = valueClone.children[0];
          firstDuplicateColKey =
            firstKeySub?.raw ??
            (firstKeySub?.keyId !== undefined
              ? reader.keys.get(firstKeySub.keyId)
              : undefined);
        }
      }
      return { pair, keySub, valueClone };
    });
    if (options?.afterEach === true) {
      const descending = clones
        .slice()
        .sort((a, b) => b.pair.childIndex - a.pair.childIndex);
      for (const entry of descending) {
        steps.push({
          type: 'SpliceChildren',
          parentId: tableId,
          index: entry.pair.childIndex + 2,
          deleteCount: 0,
          insert: [entry.keySub, entry.valueClone],
        });
      }
    } else {
      const lastPair = clones[clones.length - 1]!.pair;
      const insert: SerializedSubtree[] = [];
      for (const entry of clones) {
        insert.push(entry.keySub, entry.valueClone);
      }
      steps.push({
        type: 'SpliceChildren',
        parentId: tableId,
        index: lastPair.childIndex + 2,
        deleteCount: 0,
        insert,
      });
    }
  } else {
    return null;
  }

  if (steps.length === 0) return null;
  const selectionBefore = store.selection.peek();
  let dupSelectionAfter: SemanticSelection = nodeSelection(
    firstDuplicateCellId ?? tableId,
  );
  if (
    firstDuplicateRowId !== undefined &&
    selectionBefore !== null &&
    selectionBefore.type === 'cells' &&
    selectionBefore.containerId === tableId
  ) {
    const colKey = firstDuplicateColKey ?? selectionBefore.focus.colKey;
    dupSelectionAfter = cellSelection(
      tableId,
      firstDuplicateRowId,
      colKey,
      firstDuplicateCellId !== firstDuplicateRowId
        ? firstDuplicateCellId
        : undefined,
    );
  }
  return {
    steps,
    selectionBefore,
    selectionAfter: dupSelectionAfter,
    label: `Duplicate ${rowIds.length} row${rowIds.length === 1 ? '' : 's'}`,
    origin: 'json.table.duplicateRows',
  };
}

export interface AddTableColumnOptions {
  readonly defaultValue?: unknown;
  readonly value?: unknown;
  readonly afterColumn?: string;
  readonly afterColKey?: string;
  readonly viewState?: JsonViewStateStore;
}

function resolveAddColumnArgs(
  optionsOrValue: unknown,
  viewStateArg?: JsonViewStateStore,
): {
  readonly defaultValue: unknown;
  readonly afterColumn: string | undefined;
  readonly viewState: JsonViewStateStore | undefined;
} {
  if (isJsonViewStateStore(optionsOrValue)) {
    return {
      defaultValue: null,
      afterColumn: undefined,
      viewState: viewStateArg ?? optionsOrValue,
    };
  }
  if (
    optionsOrValue !== null &&
    typeof optionsOrValue === 'object' &&
    !Array.isArray(optionsOrValue) &&
    ('defaultValue' in optionsOrValue ||
      'value' in optionsOrValue ||
      'afterColumn' in optionsOrValue ||
      'afterColKey' in optionsOrValue ||
      'viewState' in optionsOrValue)
  ) {
    const opts = optionsOrValue as AddTableColumnOptions;
    const hasDefault = Object.prototype.hasOwnProperty.call(
      opts,
      'defaultValue',
    );
    const hasValue = Object.prototype.hasOwnProperty.call(opts, 'value');
    return {
      defaultValue: hasDefault
        ? opts.defaultValue
        : hasValue
          ? opts.value
          : null,
      afterColumn: opts.afterColumn ?? opts.afterColKey,
      viewState: viewStateArg ?? opts.viewState,
    };
  }
  return {
    defaultValue: optionsOrValue === undefined ? null : optionsOrValue,
    afterColumn: undefined,
    viewState: viewStateArg,
  };
}

export function buildAddTableColumnTransaction(
  store: DocStore,
  tableId: NodeId,
  colKey: string,
  optionsOrValue?: unknown,
  viewStateArg?: JsonViewStateStore,
): Transaction | null {
  if (
    tableId === NONE_ID ||
    !store.reader.exists(tableId) ||
    colKey.length === 0 ||
    colKey === TABLE_EXTRA_COL ||
    colKey === TABLE_MAP_KEY_COL
  ) {
    return null;
  }
  const reader = store.reader;
  if (!isJsonObject(reader, tableId) && !isJsonArray(reader, tableId)) {
    return null;
  }
  const { defaultValue, afterColumn, viewState } = resolveAddColumnArgs(
    optionsOrValue,
    viewStateArg,
  );
  const steps: Step[] = [];
  let firstInsertedRowId: NodeId | undefined;
  let firstInsertedValueId: NodeId | undefined;

  for (const rowId of getTableRowObjectIds(reader, tableId)) {
    const pairs = mappingPairsOf(reader, rowId);
    if (pairs.some((pair) => pair.key === colKey)) continue;
    let insertIndex = reader.childCount(rowId);
    if (afterColumn !== undefined) {
      const afterPair = pairs.find((pair) => pair.key === afterColumn);
      if (afterPair !== undefined) {
        insertIndex = afterPair.childIndex + 2;
      }
    }
    const keySub = allocJsonKeySubtree(store, colKey);
    const valueSub = buildJsonSubtreeFromValue(store, defaultValue);
    if (firstInsertedValueId === undefined) {
      firstInsertedRowId = rowId;
      firstInsertedValueId = valueSub.id;
    }
    steps.push({
      type: 'SpliceChildren',
      parentId: rowId,
      index: insertIndex,
      deleteCount: 0,
      insert: [keySub, valueSub],
    });
  }

  if (steps.length === 0) return null;

  const currentConfig = resolveCurrentTableConfig(
    store,
    tableId,
    viewState,
  );
  const cleanup =
    currentConfig !== undefined
      ? cleanupTableConfigForAddColumn(
          currentConfig,
          colKey,
          afterColumn,
        )
      : { changed: false, next: undefined };
  const viewEffects = cleanup.changed
    ? buildTableConfigViewEffects(
        store,
        tableId,
        viewState,
        cleanup.next,
      )
    : [];
  const selectionBefore = store.selection.peek();
  const addSelectionAfter: SemanticSelection =
    firstInsertedRowId !== undefined &&
    firstInsertedValueId !== undefined &&
    selectionBefore !== null &&
    selectionBefore.type === 'cells' &&
    selectionBefore.containerId === tableId
      ? cellSelection(tableId, firstInsertedRowId, colKey, firstInsertedValueId)
      : nodeSelection(firstInsertedValueId ?? tableId);
  return {
    steps,
    ...(viewEffects.length > 0 ? { viewEffects } : {}),
    selectionBefore,
    selectionAfter: addSelectionAfter,
    label: `Add column "${colKey}"`,
    origin: 'json.table.addColumn',
  };
}

export type DeleteTableColumnViewStateOption =
  | JsonViewStateStore
  | { readonly viewState?: JsonViewStateStore };

export function buildDeleteTableColumnTransaction(
  store: DocStore,
  tableId: NodeId,
  colKey: string,
  viewStateOrOptions?: DeleteTableColumnViewStateOption,
): Transaction | null {
  if (
    tableId === NONE_ID ||
    !store.reader.exists(tableId) ||
    colKey.length === 0
  ) {
    return null;
  }
  const viewState = isJsonViewStateStore(viewStateOrOptions)
    ? viewStateOrOptions
    : viewStateOrOptions?.viewState;
  const reader = store.reader;
  if (!isJsonObject(reader, tableId) && !isJsonArray(reader, tableId)) {
    return null;
  }
  const steps: Step[] = [];
  const deletedNodeIds = new Set<NodeId>();

  for (const rowId of getTableRowObjectIds(reader, tableId)) {
    const pairs = mappingPairsOf(reader, rowId).filter(
      (pair) => pair.key === colKey,
    );
    if (pairs.length === 0) continue;
    pairs.sort((a, b) => b.childIndex - a.childIndex);
    for (const pair of pairs) {
      deletedNodeIds.add(pair.keyId);
      deletedNodeIds.add(pair.valueId);
      steps.push({
        type: 'SpliceChildren',
        parentId: rowId,
        index: pair.childIndex,
        deleteCount: 2,
        insert: [],
      });
    }
  }

  if (steps.length === 0) return null;

  const currentConfig = resolveCurrentTableConfig(
    store,
    tableId,
    viewState,
  );
  const cleanup =
    currentConfig !== undefined
      ? cleanupTableConfigForDeleteColumn(currentConfig, colKey)
      : { changed: false, next: undefined };
  const viewEffects = cleanup.changed
    ? buildTableConfigViewEffects(
        store,
        tableId,
        viewState,
        cleanup.next,
      )
    : [];
  const selectionBefore = store.selection.peek();
  let selectionAfter: SemanticSelection;
  if (selectionBefore === null) {
    selectionAfter = nodeSelection(tableId);
  } else if (
    selectionBefore.type === 'cells' &&
    (selectionBefore.anchor.colKey === colKey ||
      selectionBefore.focus.colKey === colKey)
  ) {
    selectionAfter = nodeSelection(tableId);
  } else if (
    selectionReferencesAnyNode(selectionBefore, deletedNodeIds)
  ) {
    selectionAfter = nodeSelection(tableId);
  } else {
    selectionAfter = cloneSelectionSafe(selectionBefore) ?? nodeSelection(tableId);
  }
  return {
    steps,
    ...(viewEffects.length > 0 ? { viewEffects } : {}),
    selectionBefore,
    selectionAfter,
    label: `Delete column "${colKey}"`,
    origin: 'json.table.deleteColumn',
  };
}

function quoteTsvField(value: string): string {
  if (/[\t\n\r"]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeTableSelectionToTsv(
  reader: DocReader,
  tableId: NodeId,
  selection: CellSelection | null,
  tableMeta: DataTableMeta,
): string {
  const dataCols = tableMeta.columns.filter(
    (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
  );
  const rows = tableMeta.rowIds;
  if (dataCols.length === 0 || rows.length === 0) return '';

  let rStart: number;
  let rEnd: number;
  let cStart: number;
  let cEnd: number;

  if (selection === null) {
    rStart = 0;
    rEnd = rows.length - 1;
    cStart = 0;
    cEnd = dataCols.length - 1;
  } else {
    if (selection.containerId !== tableId) return '';
    const anchorRow = rows.indexOf(selection.anchor.rowId);
    const focusRow = rows.indexOf(selection.focus.rowId);
    const anchorCol = dataCols.findIndex(
      (col) => col.key === selection.anchor.colKey,
    );
    const focusCol = dataCols.findIndex(
      (col) => col.key === selection.focus.colKey,
    );
    if (anchorRow < 0 || focusRow < 0 || anchorCol < 0 || focusCol < 0) {
      return '';
    }
    rStart = Math.min(anchorRow, focusRow);
    rEnd = Math.max(anchorRow, focusRow);
    cStart = Math.min(anchorCol, focusCol);
    cEnd = Math.max(anchorCol, focusCol);
  }

  const lines: string[] = [];
  for (let r = rStart; r <= rEnd; r++) {
    const rowId = rows[r]!;
    const fields: string[] = [];
    for (let c = cStart; c <= cEnd; c++) {
      const col = dataCols[c]!;
      const colKey = col.key;
      const cellNodeId = tableMeta.getCellNodeId?.(rowId, colKey);
      const isGhost =
        tableMeta.isGhostCell !== undefined
          ? tableMeta.isGhostCell(rowId, colKey)
          : tableMeta.getCellNodeId !== undefined && cellNodeId === undefined;
      if (isGhost) {
        fields.push('');
        continue;
      }

      let value: string;
      if (
        cellNodeId !== undefined &&
        cellNodeId !== NONE_ID &&
        reader.exists(cellNodeId)
      ) {
        if ((reader.flags(cellNodeId) & FLAG_IS_KEY) !== 0) {
          value = readJsonKey(reader, cellNodeId);
        } else if (reader.kind(cellNodeId) === NodeKind.Scalar) {
          const sub = reader.subKind(cellNodeId);
          switch (sub) {
            case ScalarSubKind.Null:
              value = 'null';
              break;
            case ScalarSubKind.BoolFalse:
              value = 'false';
              break;
            case ScalarSubKind.BoolTrue:
              value = 'true';
              break;
            case ScalarSubKind.Number:
            case ScalarSubKind.BigInt:
              value = readJsonNumberRaw(reader, cellNodeId);
              break;
            case ScalarSubKind.String:
              value = readJsonString(reader, cellNodeId);
              break;
            default:
              value = reader.rawText(cellNodeId);
              break;
          }
        } else if (
          isJsonObject(reader, cellNodeId) ||
          isJsonArray(reader, cellNodeId)
        ) {
          value = stringifyJsonValueLossless(
            materializeJsonValue(reader, cellNodeId),
          );
        } else {
          value = reader.rawText(cellNodeId);
        }
      } else {
        value = tableMeta.getCellText?.(rowId, colKey) ?? '';
      }
      fields.push(quoteTsvField(value));
    }
    lines.push(fields.join('\t'));
  }

  return lines.join('\n');
}

export function parseTsvGrid(text: string): string[][] {
  if (text.length === 0) return [];

  let src = text;
  if (src.endsWith('\r\n')) {
    src = src.slice(0, -2);
  } else if (src.endsWith('\n')) {
    src = src.slice(0, -1);
  }
  if (src.length === 0) return [['']];

  const grid: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < src.length && src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === '\t') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < src.length && src[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      row.push(field);
      field = '';
      grid.push(row);
      row = [];
      continue;
    }

    field += ch;
    i += 1;
  }

  row.push(field);
  grid.push(row);
  return grid;
}

interface ParsedPastedScalar {
  readonly subKind: ScalarSubKind;
  readonly raw: string;
}

function parsePastedScalar(raw: string): ParsedPastedScalar {
  const trimmed = raw.trim();
  if (trimmed === 'null') {
    return { subKind: ScalarSubKind.Null, raw: 'null' };
  }
  if (trimmed === 'true') {
    return { subKind: ScalarSubKind.BoolTrue, raw: 'true' };
  }
  if (trimmed === 'false') {
    return { subKind: ScalarSubKind.BoolFalse, raw: 'false' };
  }
  if (isValidJsonNumber(trimmed)) {
    return {
      subKind: isJsonBigIntLexeme(trimmed)
        ? ScalarSubKind.BigInt
        : ScalarSubKind.Number,
      raw: trimmed,
    };
  }
  return {
    subKind: ScalarSubKind.String,
    raw: encodeJsonStringLiteral(raw),
  };
}

export function buildPasteTsvTransaction(
  store: DocStore,
  tableId: NodeId,
  startRowIndex: number,
  startColIndex: number,
  tsvText: string,
  tableMeta: DataTableMeta,
): Transaction | null {
  const grid = parseTsvGrid(tsvText);
  if (grid.length === 0) return null;

  const reader = store.reader;
  if (tableId === NONE_ID || !reader.exists(tableId)) return null;
  const isMap = isJsonObject(reader, tableId);
  const isArr = isJsonArray(reader, tableId);
  if (!isMap && !isArr) return null;

  const dataCols = tableMeta.columns.filter(
    (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
  );
  if (
    startRowIndex < 0 ||
    startColIndex < 0 ||
    startColIndex >= dataCols.length
  ) {
    return null;
  }

  const steps: Step[] = [];
  const appendedSubtrees: SerializedSubtree[] = [];
  const usedMapKeys = isMap
    ? new Set(mappingPairsOf(reader, tableId).map((pair) => pair.key))
    : undefined;
  let newRowOffset = 0;
  const selectionBefore = store.selection.peek();
  let focusRowId: NodeId | undefined;
  let focusColKey: string | undefined;
  let focusCellNodeId: NodeId | undefined;
  const setFocus = (
    rowId: NodeId,
    colKey: string,
    cellNodeId?: NodeId,
  ): void => {
    if (focusRowId !== undefined) return;
    if (colKey.length === 0) return;
    focusRowId = rowId;
    focusColKey = colKey;
    focusCellNodeId = cellNodeId;
  };

  for (let dr = 0; dr < grid.length; dr++) {
    const rowCells = grid[dr]!;
    const targetRowIdx = startRowIndex + dr;

    if (targetRowIdx < tableMeta.rowIds.length) {
      const rowId = tableMeta.rowIds[targetRowIdx]!;
      const ghostInsertSubtrees: SerializedSubtree[] = [];

      for (let dc = 0; dc < rowCells.length; dc++) {
        const c = startColIndex + dc;
        if (c >= dataCols.length) break;
        const col = dataCols[c]!;
        const cellText = rowCells[dc]!;

        if (isMap && col.key === TABLE_MAP_KEY_COL) {
          const keyNodeId = tableMeta.getCellNodeId?.(
            rowId,
            TABLE_MAP_KEY_COL,
          );
          if (
            keyNodeId !== undefined &&
            keyNodeId !== NONE_ID &&
            reader.exists(keyNodeId) &&
            cellText.length > 0
          ) {
            const step: SetScalarStep = {
              type: 'SetScalar',
              nodeId: keyNodeId,
              value: cellText,
            };
            steps.push(step);
            setFocus(rowId, TABLE_MAP_KEY_COL, keyNodeId);
          }
          continue;
        }

        const cellNodeId = tableMeta.getCellNodeId?.(rowId, col.key);
        const isGhost =
          tableMeta.isGhostCell?.(rowId, col.key) ??
          (cellNodeId === undefined);

        if (
          !isGhost &&
          cellNodeId !== undefined &&
          reader.exists(cellNodeId)
        ) {
          const parsed = parsePastedScalar(cellText);
          if (reader.kind(cellNodeId) === NodeKind.Scalar) {
            const step: SetScalarStep = {
              type: 'SetScalar',
              nodeId: cellNodeId,
              value: parsed.raw,
              subKind: parsed.subKind,
            };
            steps.push(step);
            setFocus(rowId, col.key, cellNodeId);
          } else if (isJsonObject(reader, rowId)) {
            const pair = mappingPairsOf(reader, rowId).find(
              (candidate) => candidate.valueId === cellNodeId,
            );
            if (pair !== undefined) {
              const replacement = allocJsonScalarSubtree(
                store,
                parsed.subKind,
                parsed.raw,
                true,
              );
              const step: SpliceChildrenStep = {
                type: 'SpliceChildren',
                parentId: rowId,
                index: pair.childIndex + 1,
                deleteCount: 1,
                insert: [replacement],
              };
              steps.push(step);
              setFocus(rowId, col.key, replacement.id);
            }
          }
        } else if (isGhost && isJsonObject(reader, rowId)) {
          if (cellText === '') continue;
          const parsed = parsePastedScalar(cellText);
          const ghostValue = allocJsonScalarSubtree(
            store,
            parsed.subKind,
            parsed.raw,
            true,
          );
          ghostInsertSubtrees.push(
            allocJsonKeySubtree(store, col.key),
            ghostValue,
          );
          setFocus(rowId, col.key, ghostValue.id);
        }
      }

      if (ghostInsertSubtrees.length > 0) {
        const step: SpliceChildrenStep = {
          type: 'SpliceChildren',
          parentId: rowId,
          index: reader.childCount(rowId),
          deleteCount: 0,
          insert: ghostInsertSubtrees,
        };
        steps.push(step);
      }
    } else {
      let mapKey: string | undefined;
      const objChildren: SerializedSubtree[] = [];

      for (let dc = 0; dc < rowCells.length; dc++) {
        const c = startColIndex + dc;
        if (c >= dataCols.length) break;
        const col = dataCols[c]!;
        const cellText = rowCells[dc]!;

        if (isMap && col.key === TABLE_MAP_KEY_COL) {
          if (cellText.length > 0) mapKey = cellText;
          continue;
        }
        if (cellText === '') continue;
        const parsed = parsePastedScalar(cellText);
        objChildren.push(
          allocJsonKeySubtree(store, col.key),
          allocJsonScalarSubtree(store, parsed.subKind, parsed.raw, true),
        );
      }

      if (isArr) {
        const rowSub = allocJsonContainerSubtree(
          store,
          NodeKind.Mapping,
          objChildren,
        );
        appendedSubtrees.push(rowSub);
        const firstValueSub = objChildren[1] ?? objChildren[0];
        setFocus(
          rowSub.id,
          dataCols[startColIndex]?.key ?? 'col',
          firstValueSub?.id,
        );
      } else {
        let key = mapKey;
        if (key === undefined) {
          let idx = tableMeta.rowIds.length + newRowOffset;
          key = `row_${idx}`;
          while (usedMapKeys !== undefined && usedMapKeys.has(key)) {
            idx++;
            key = `row_${idx}`;
          }
        }
        usedMapKeys?.add(key);
        const keySub = allocJsonKeySubtree(store, key);
        const rowSub = allocJsonContainerSubtree(
          store,
          NodeKind.Mapping,
          objChildren,
        );
        appendedSubtrees.push(keySub, rowSub);
        const firstValueSub = objChildren[1] ?? objChildren[0];
        setFocus(
          rowSub.id,
          dataCols[startColIndex]?.key ?? 'col',
          firstValueSub?.id,
        );
      }
      newRowOffset++;
    }
  }

  if (appendedSubtrees.length > 0) {
    const step: SpliceChildrenStep = {
      type: 'SpliceChildren',
      parentId: tableId,
      index: reader.childCount(tableId),
      deleteCount: 0,
      insert: appendedSubtrees,
    };
    steps.push(step);
  }

  if (steps.length === 0) return null;
  let selectionAfter: SemanticSelection;
  if (
    focusRowId !== undefined &&
    focusColKey !== undefined &&
    focusColKey.length > 0
  ) {
    selectionAfter = cellSelection(
      tableId,
      focusRowId,
      focusColKey,
      focusCellNodeId,
    );
  } else {
    selectionAfter =
      cloneSelectionSafe(selectionBefore) ?? nodeSelection(tableId);
  }
  return {
    steps,
    selectionBefore,
    selectionAfter,
    label: 'Paste TSV into table',
    origin: 'json.table.pasteTsv',
  };
}
