import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  BuiltinHueName,
  TableCellCommentSummary,
  TableColumnDef,
} from '@typetree/layout-renderer';
import {
  MAX_AUTO_TABLE_COLS,
  buildJsonCommentDescriptor,
  hasDuplicateKeyFlag,
  isJsonArray,
  isJsonError,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  stringifyJsonValueLossless,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';

import { detectTabularKind } from './tabular-lens.js';

export const TABLE_MAP_KEY_COL = '$key' as const;
export const TABLE_EXTRA_COL = '_extra' as const;
export const TABLE_INDEX_COL = '$index' as const;
export const TABLE_TYPE_COL = '$type' as const;
export const TABLE_VALUE_COL = '$value' as const;
export const TABLE_COMMENT_COL = '$comment' as const;

export type TabularKind =
  | 'object-array'
  | 'homogeneous-map'
  | 'matrix-2d-array'
  | 'flat-object'
  | 'primitive-array';
export type CellDiagnostic = 'error' | 'warning';

const AUTO_DISCOVERY_ROW_LIMIT = 512;
const ALIGN_SAMPLE_LIMIT = 64;
const EAGER_CELL_MAP_ROW_LIMIT = 200;
const MATRIX_DISCOVERY_ROW_LIMIT = 512;
const FLATTEN_MAX_DEPTH = 3;
const FLATTEN_MAX_COLS = 48;
const MATRIX_SAMPLE_LIMIT = 16;

export function resolveJsonCellHue(
  reader: DocReader,
  nodeId: NodeId,
): BuiltinHueName {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return 'neutral';
  if (isJsonError(reader, nodeId)) return 'red';
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) return 'cyan';

  if (reader.kind(nodeId) === NodeKind.Scalar) {
    switch (reader.subKind(nodeId)) {
      case ScalarSubKind.Null:
        return 'neutral';
      case ScalarSubKind.BoolTrue:
      case ScalarSubKind.BoolFalse:
        return 'blue';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt:
        return 'green';
      case ScalarSubKind.String:
      default:
        return 'amber';
    }
  }

  if (isJsonObject(reader, nodeId)) return 'cyan';
  if (isJsonArray(reader, nodeId)) return 'purple';
  return 'neutral';
}

export function formatCompactCellValue(
  reader: DocReader,
  nodeId: NodeId,
): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const sub = reader.subKind(nodeId);
    switch (sub) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolFalse:
        return 'false';
      case ScalarSubKind.BoolTrue:
        return 'true';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt:
        return readJsonNumberRaw(reader, nodeId);
      case ScalarSubKind.String: {
        const decoded = readJsonString(reader, nodeId);
        if (!/[\r\n]/.test(decoded) && decoded.length <= 32) {
          return decoded;
        }
        const collapsed = decoded.replace(/\r\n|\r|\n/g, '↵');
        if (collapsed.length > 31) {
          return `${collapsed.slice(0, 31)}…`;
        }
        return collapsed;
      }
      default:
        return reader.rawText(nodeId);
    }
  }
  if (isJsonObject(reader, nodeId)) {
    return `{${Math.floor(reader.childCount(nodeId) / 2)}}`;
  }
  if (isJsonArray(reader, nodeId)) {
    return `[${reader.childCount(nodeId)}]`;
  }
  if (kind === NodeKind.Error) {
    return reader.rawText(nodeId) || 'ERR';
  }
  return reader.rawText(nodeId);
}

export function conciseJsonTypeLabel(
  reader: DocReader,
  nodeId: NodeId,
): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return 'null';
  if (isJsonError(reader, nodeId)) return 'error';
  if (reader.kind(nodeId) === NodeKind.Scalar) {
    switch (reader.subKind(nodeId)) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolTrue:
      case ScalarSubKind.BoolFalse:
        return 'boolean';
      case ScalarSubKind.Number:
        return 'number';
      case ScalarSubKind.BigInt:
        return 'bigint';
      case ScalarSubKind.String:
      default:
        return 'string';
    }
  }
  if (isJsonObject(reader, nodeId)) return 'object';
  if (isJsonArray(reader, nodeId)) return 'array';
  if (reader.kind(nodeId) === NodeKind.Error) return 'error';
  return 'null';
}

function valueToSearchString(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const sub = reader.subKind(nodeId);
    switch (sub) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolFalse:
        return 'false';
      case ScalarSubKind.BoolTrue:
        return 'true';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt:
        return readJsonNumberRaw(reader, nodeId);
      case ScalarSubKind.String:
      default:
        return readJsonString(reader, nodeId);
    }
  }
  if (kind === NodeKind.Error) {
    return reader.rawText(nodeId);
  }
  if (isJsonObject(reader, nodeId) || isJsonArray(reader, nodeId)) {
    try {
      const materialized = materializeJsonValue(reader, nodeId);
      return stringifyJsonValueLossless(materialized) || reader.rawText(nodeId);
    } catch {
      return reader.rawText(nodeId);
    }
  }
  return reader.rawText(nodeId);
}

interface SortCell {
  readonly isNull: boolean;
  readonly rank: number;
  readonly raw?: string;
  readonly bool?: boolean;
  readonly text?: string;
}

const EXACT_INTEGER_RE = /^-?(?:0|[1-9]\d*)$/;

function compareNumericRaw(a: string, b: string): number {
  if (EXACT_INTEGER_RE.test(a) && EXACT_INTEGER_RE.test(b)) {
    try {
      const ba = BigInt(a);
      const bb = BigInt(b);
      return ba < bb ? -1 : ba > bb ? 1 : 0;
    } catch {
      // Fall through to Number comparison.
    }
  }
  const na = Number(a);
  const nb = Number(b);
  if (na < nb) return -1;
  if (na > nb) return 1;
  if (na === nb) return 0;
  return a.localeCompare(b, undefined, { numeric: true });
}

export interface ProjectedTableOptions {
  readonly config?: JsonTableConfig;
  readonly schemaColumns?: readonly string[];
  readonly viewState?: JsonViewStateStore;
  readonly filterMatcher?: (rowId: NodeId) => boolean;
  readonly diagnosticMap?: ReadonlyMap<NodeId, CellDiagnostic>;
  readonly pinnedColumns?: readonly string[];
  readonly frozenLeftCols?: number;
  readonly showComments?: boolean;
  readonly flattenNestedPaths?: boolean;
  readonly forceProjectionKind?: TabularKind;
}

export interface ProjectedTableCell {
  readonly rowId: NodeId;
  readonly colKey: string;
  readonly nodeId?: NodeId;
  readonly text: string;
  readonly hue: BuiltinHueName;
  readonly isGhost: boolean;
  readonly isExtra: boolean;
  readonly diagnosticSeverity?: CellDiagnostic;
}

export interface ProjectedTableModel {
  readonly tableId: NodeId;
  readonly kind: TabularKind | null;
  readonly isMap: boolean;
  readonly isHomogeneousMap: boolean;
  readonly config?: JsonTableConfig;
  readonly schemaColumns: readonly string[];
  readonly promotedColumns: readonly string[];
  readonly hiddenColumns: readonly string[];
  readonly visibleDataKeys: readonly string[];
  readonly columns: readonly TableColumnDef[];
  readonly rowIds: readonly NodeId[];
  readonly allRowIds: readonly NodeId[];
  readonly totalRows: number;
  readonly frozenLeftCols: number;
  readonly hasExtra: boolean;
  readonly hasExtraData: boolean;
  readonly hasMapKeyColumn: boolean;
  readonly extraCounts?: ReadonlyMap<NodeId, number>;
  readonly sortKey?: string;
  readonly sortDir?: 'asc' | 'desc';
  readonly maxPreviewRows?: number;
  readonly rowKeyIdMap: ReadonlyMap<NodeId, NodeId>;
  readonly rowIndexMap: ReadonlyMap<NodeId, number>;
  readonly getRowKeyText: (rowId: NodeId) => string | undefined;
  readonly getExtraCount: (rowId: NodeId) => number;
  readonly getCellNodeId: (
    rowId: NodeId,
    colKey: string,
  ) => NodeId | undefined;
  readonly isGhostCell: (rowId: NodeId, colKey: string) => boolean;
  readonly getCellText: (rowId: NodeId, colKey: string) => string;
  readonly getCellHue: (rowId: NodeId, colKey: string) => BuiltinHueName;
  readonly getCellDiagnostic: (
    rowId: NodeId,
    colKey: string,
  ) => CellDiagnostic | undefined;
  readonly resolveCell: (
    rowId: NodeId,
    colKey: string,
  ) => ProjectedTableCell;
  readonly getCellComment?: (
    rowId: NodeId,
    colKey: string,
  ) => TableCellCommentSummary | undefined;
  readonly getRowComment?: (
    rowId: NodeId,
  ) => TableCellCommentSummary | undefined;
}

function isViewStateStore(value: unknown): value is JsonViewStateStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getTableConfig?: unknown }).getTableConfig ===
      'function'
  );
}

function createEmptyProjectedTableModel(
  tableId: NodeId,
  config?: JsonTableConfig,
): ProjectedTableModel {
  const emptyRowKeyMap = new Map<NodeId, NodeId>();
  const emptyRowIndexMap = new Map<NodeId, number>();
  const emptyExtraCount = (): number => 0;
  const emptyCellNode = (): NodeId | undefined => undefined;
  const isGhost = (): boolean => false;
  const getText = (): string => '';
  const getHue = (): BuiltinHueName => 'neutral';
  const getDiagnostic = (): CellDiagnostic | undefined => undefined;
  const model: ProjectedTableModel = {
    tableId,
    kind: null,
    isMap: false,
    isHomogeneousMap: false,
    ...(config !== undefined ? { config } : {}),
    schemaColumns: [],
    promotedColumns: config?.promotedColumns ?? [],
    hiddenColumns: config?.hiddenColumns ?? [],
    visibleDataKeys: [],
    columns: [],
    rowIds: [],
    allRowIds: [],
    totalRows: 0,
    frozenLeftCols: 0,
    hasExtra: false,
    hasExtraData: false,
    hasMapKeyColumn: false,
    rowKeyIdMap: emptyRowKeyMap,
    rowIndexMap: emptyRowIndexMap,
    getRowKeyText: () => undefined,
    getExtraCount: emptyExtraCount,
    getCellNodeId: emptyCellNode,
    isGhostCell: isGhost,
    getCellText: getText,
    getCellHue: getHue,
    getCellDiagnostic: getDiagnostic,
    resolveCell: (rowId, colKey) => ({
      rowId,
      colKey,
      text: '',
      hue: 'neutral',
      isGhost: false,
      isExtra: colKey === TABLE_EXTRA_COL,
    }),
  };
  return model;
}

export function buildProjectedTableModel(
  reader: DocReader,
  tableId: NodeId,
  viewStateOrConfig?: JsonViewStateStore | JsonTableConfig | null,
  options?: ProjectedTableOptions,
): ProjectedTableModel {
  let viewState: JsonViewStateStore | undefined = options?.viewState;
  let explicitConfig: JsonTableConfig | undefined = options?.config;

  if (viewStateOrConfig !== undefined && viewStateOrConfig !== null) {
    if (isViewStateStore(viewStateOrConfig)) {
      viewState = viewStateOrConfig;
    } else if (typeof viewStateOrConfig === 'object') {
      explicitConfig = viewStateOrConfig;
    }
  }

  const config =
    explicitConfig ??
    (viewState !== undefined ? viewState.getTableConfig(tableId) : undefined);

  if (
    tableId === NONE_ID ||
    !reader.exists(tableId) ||
    (!isJsonObject(reader, tableId) && !isJsonArray(reader, tableId))
  ) {
    return createEmptyProjectedTableModel(tableId, config);
  }

  const isMap = isJsonObject(reader, tableId);
  const schemaColumns = options?.schemaColumns ?? [];
  const hasExplicitSchemaCols = schemaColumns.length > 0;

  let kind: TabularKind;
  if (options?.forceProjectionKind !== undefined) {
    kind = options.forceProjectionKind;
  } else if (isMap) {
    const pairs = mappingPairsOf(reader, tableId);
    if (detectTabularKind(reader, tableId) === 'homogeneous-map') {
      kind = 'homogeneous-map';
    } else if (hasExplicitSchemaCols) {
      kind = 'homogeneous-map';
    } else if (
      pairs.length > 0 &&
      pairs.every(
        (pair) =>
          isJsonObject(reader, pair.valueId) &&
          reader.childCount(pair.valueId) >= 4,
      )
    ) {
      kind = 'homogeneous-map';
    } else if (pairs.length > 0) {
      kind = 'flat-object';
    } else {
      kind = 'homogeneous-map';
    }
  } else {
    const sampled: NodeId[] = [];
    for (const child of reader.childrenOf(tableId)) {
      sampled.push(child);
      if (sampled.length >= MATRIX_SAMPLE_LIMIT) break;
    }
    if (detectTabularKind(reader, tableId) === 'object-array') {
      kind = 'object-array';
    } else if (
      sampled.length > 0 &&
      (hasExplicitSchemaCols ||
        sampled.every((childId) => isJsonObject(reader, childId)))
    ) {
      kind = 'object-array';
    } else {
      let arrayCount = 0;
      let hasNonEmptyArray = false;
      for (const childId of sampled) {
        if (isJsonArray(reader, childId)) {
          arrayCount++;
          if (reader.childCount(childId) > 0) hasNonEmptyArray = true;
        }
      }
      if (
        sampled.length > 0 &&
        arrayCount >= 1 &&
        hasNonEmptyArray &&
        arrayCount / sampled.length >= 0.7
      ) {
        kind = 'matrix-2d-array';
      } else if (sampled.length > 0) {
        kind = 'primitive-array';
      } else {
        kind = 'object-array';
      }
    }
  }

  const isHomogeneousMap = kind === 'homogeneous-map';
  const isFlatObject = kind === 'flat-object';
  const isPrimitiveArray = kind === 'primitive-array';
  const isMatrix2D = kind === 'matrix-2d-array';
  const isObjectArray = kind === 'object-array';
  const isStructured = isHomogeneousMap || isObjectArray;
  const flattenNestedPaths =
    options?.flattenNestedPaths === true ||
    config?.flattenNestedPaths === true;

  const rawRowIds: NodeId[] = [];
  const rowKeyIdMap = new Map<NodeId, NodeId>();
  const rowIndexMap = new Map<NodeId, number>();

  if (isMap) {
    for (const pair of mappingPairsOf(reader, tableId)) {
      rawRowIds.push(pair.valueId);
      rowKeyIdMap.set(pair.valueId, pair.keyId);
    }
  } else {
    let index = 0;
    for (const childId of reader.childrenOf(tableId)) {
      rawRowIds.push(childId);
      rowIndexMap.set(childId, index);
      index++;
    }
  }

  const flatCommentTextCache = new Map<NodeId, string>();
  const getFlatObjectCommentText = (rowId: NodeId): string => {
    if (!isFlatObject) return '';
    const cached = flatCommentTextCache.get(rowId);
    if (cached !== undefined) return cached;
    const keyId = rowKeyIdMap.get(rowId);
    const keyTrivia = keyId !== undefined ? reader.triviaOf(keyId) : undefined;
    const valTrivia = reader.triviaOf(rowId);
    const leadingRaw = keyTrivia?.leading ?? valTrivia?.leading;
    const trailingRaw = valTrivia?.trailing ?? keyTrivia?.trailing;
    const parts: string[] = [];
    if (leadingRaw !== undefined) {
      const descriptor = buildJsonCommentDescriptor(
        leadingRaw,
        keyId ?? rowId,
      );
      if (descriptor !== undefined && descriptor.text.trim().length > 0) {
        parts.push(descriptor.text);
      }
    }
    if (trailingRaw !== undefined) {
      const descriptor = buildJsonCommentDescriptor(trailingRaw, rowId);
      if (descriptor !== undefined && descriptor.text.trim().length > 0) {
        parts.push(descriptor.text);
      }
    }
    const text = parts.join('\n');
    flatCommentTextCache.set(rowId, text);
    return text;
  };

  const typeLabelCache = new Map<NodeId, string>();
  const getTypeLabel = (rowId: NodeId): string => {
    const cached = typeLabelCache.get(rowId);
    if (cached !== undefined) return cached;
    const label = conciseJsonTypeLabel(reader, rowId);
    typeLabelCache.set(rowId, label);
    return label;
  };

  const rowKeyTextCache = new Map<NodeId, string>();
  const getRowKeyText = (rowId: NodeId): string | undefined => {
    const cached = rowKeyTextCache.get(rowId);
    if (cached !== undefined) return cached;
    const keyId = rowKeyIdMap.get(rowId);
    if (keyId === undefined) return undefined;
    const text = readJsonKey(reader, keyId);
    rowKeyTextCache.set(rowId, text);
    return text;
  };

  const hasActiveFilter =
    options?.filterMatcher !== undefined ||
    (config?.filter !== undefined && config.filter.query.trim().length > 0);
  const hasActiveSort = config?.sort !== undefined;
  const eagerRowMap =
    rawRowIds.length <= EAGER_CELL_MAP_ROW_LIMIT ||
    hasActiveFilter ||
    hasActiveSort;

  // Per-row key -> first value node mapping (structured table rows only).
  const rowCellMap = new Map<NodeId, Map<string, NodeId>>();
  const rowCellKeyMap = new Map<NodeId, Map<string, NodeId>>();
  const populateRowCells = (
    rowId: NodeId,
  ): Map<string, NodeId> | undefined => {
    if (!isStructured) return undefined;
    const cached = rowCellMap.get(rowId);
    if (cached !== undefined) return cached;
    if (!isJsonObject(reader, rowId)) return undefined;
    const cells = new Map<string, NodeId>();
    const cellKeys = new Map<string, NodeId>();
    let keyId = reader.firstChild(rowId);
    while (keyId !== NONE_ID) {
      const valueId = reader.nextSibling(keyId);
      if (valueId === NONE_ID) break;
      const key = readJsonKey(reader, keyId);
      if (!cells.has(key)) {
        cells.set(key, valueId);
        cellKeys.set(key, keyId);
      }
      keyId = reader.nextSibling(valueId);
    }
    rowCellMap.set(rowId, cells);
    rowCellKeyMap.set(rowId, cellKeys);
    return cells;
  };

  const resolveNestedPathValue = (
    startNodeId: NodeId,
    segments: readonly string[],
  ): NodeId | undefined => {
    let current = startNodeId;
    for (const segment of segments) {
      if (!isJsonObject(reader, current)) return undefined;
      let found: NodeId | undefined;
      let keyId = reader.firstChild(current);
      while (keyId !== NONE_ID) {
        const valueId = reader.nextSibling(keyId);
        if (valueId === NONE_ID) break;
        if (readJsonKey(reader, keyId) === segment) {
          found = valueId;
          break;
        }
        keyId = reader.nextSibling(valueId);
      }
      if (found === undefined) return undefined;
      current = found;
    }
    return current;
  };

  const resolveNestedPathKey = (
    startNodeId: NodeId,
    segments: readonly string[],
  ): NodeId | undefined => {
    let current = startNodeId;
    let lastKeyId: NodeId | undefined;
    for (const segment of segments) {
      if (!isJsonObject(reader, current)) return undefined;
      let foundValue: NodeId | undefined;
      let foundKey: NodeId | undefined;
      let keyId = reader.firstChild(current);
      while (keyId !== NONE_ID) {
        const valueId = reader.nextSibling(keyId);
        if (valueId === NONE_ID) break;
        if (readJsonKey(reader, keyId) === segment) {
          foundKey = keyId;
          foundValue = valueId;
          break;
        }
        keyId = reader.nextSibling(valueId);
      }
      if (foundValue === undefined || foundKey === undefined) return undefined;
      current = foundValue;
      lastKeyId = foundKey;
    }
    return lastKeyId;
  };

  const resolveCellNode = (
    rowId: NodeId,
    colKey: string,
  ): NodeId | undefined => {
    if (isFlatObject || isPrimitiveArray) {
      return colKey === TABLE_VALUE_COL ? rowId : undefined;
    }
    if (isMatrix2D) {
      if (!/^(?:0|[1-9]\d*)$/.test(colKey)) return undefined;
      if (rowId === NONE_ID || !reader.exists(rowId)) return undefined;
      if (!isJsonArray(reader, rowId)) return undefined;
      const idx = Number(colKey);
      if (idx >= reader.childCount(rowId)) return undefined;
      const child = reader.childAt(rowId, idx);
      return child === NONE_ID ? undefined : child;
    }
    if (!isStructured) return undefined;
    let cells = rowCellMap.get(rowId);
    if (cells === undefined) {
      cells = populateRowCells(rowId);
    }
    const direct = cells?.get(colKey);
    if (direct !== undefined) return direct;
    if (flattenNestedPaths && colKey.includes('.')) {
      return resolveNestedPathValue(rowId, colKey.split('.'));
    }
    return undefined;
  };

  const resolveCellKeyId = (
    rowId: NodeId,
    colKey: string,
  ): NodeId | undefined => {
    if (!isStructured) return undefined;
    let keys = rowCellKeyMap.get(rowId);
    if (keys === undefined) {
      if (!isJsonObject(reader, rowId)) return undefined;
      populateRowCells(rowId);
      keys = rowCellKeyMap.get(rowId);
    }
    const direct = keys?.get(colKey);
    if (direct !== undefined) return direct;
    if (flattenNestedPaths && colKey.includes('.')) {
      return resolveNestedPathKey(rowId, colKey.split('.'));
    }
    return undefined;
  };

  if (isStructured && eagerRowMap) {
    for (const rowId of rawRowIds) {
      populateRowCells(rowId);
    }
  }

  // Candidate data keys: schema columns first, then auto-discovered keys.
  const candidateKeys: string[] = [];
  const seenCandidates = new Set<string>();
  const columnLimit =
    isStructured && flattenNestedPaths ? FLATTEN_MAX_COLS : MAX_AUTO_TABLE_COLS;
  const addCandidate = (key: string): void => {
    if (seenCandidates.has(key)) return;
    seenCandidates.add(key);
    candidateKeys.push(key);
  };

  if (isStructured) {
    for (const key of schemaColumns) {
      if (isHomogeneousMap && key === TABLE_MAP_KEY_COL) continue;
      addCandidate(key);
    }

    if (!hasExplicitSchemaCols) {
      const collectFlattenedCandidates = (
        objectId: NodeId,
        prefix: string,
        depth: number,
      ): void => {
        if (candidateKeys.length >= columnLimit) return;
        let keyId = reader.firstChild(objectId);
        while (keyId !== NONE_ID) {
          if (candidateKeys.length >= columnLimit) break;
          const valueId = reader.nextSibling(keyId);
          if (valueId === NONE_ID) break;
          const key = readJsonKey(reader, keyId);
          const path = prefix.length > 0 ? `${prefix}.${key}` : key;
          const segments = depth + 1;
          if (
            isJsonObject(reader, valueId) &&
            reader.childCount(valueId) > 0 &&
            segments < FLATTEN_MAX_DEPTH
          ) {
            collectFlattenedCandidates(valueId, path, segments);
          } else {
            addCandidate(path);
          }
          keyId = reader.nextSibling(valueId);
        }
      };

      const discoveryRows = Math.min(
        rawRowIds.length,
        AUTO_DISCOVERY_ROW_LIMIT,
      );
      for (let i = 0; i < discoveryRows; i++) {
        const rowId = rawRowIds[i]!;
        if (!isJsonObject(reader, rowId)) continue;
        if (flattenNestedPaths) {
          collectFlattenedCandidates(rowId, '', 0);
        } else {
          let keyId = reader.firstChild(rowId);
          while (keyId !== NONE_ID) {
            const valueId = reader.nextSibling(keyId);
            if (valueId === NONE_ID) break;
            addCandidate(readJsonKey(reader, keyId));
            keyId = reader.nextSibling(valueId);
          }
        }
      }
    }
  }

  const hiddenSet = new Set(config?.hiddenColumns ?? []);
  const promotedColumns = config?.promotedColumns ?? [];
  let visibleDataKeys: string[];
  let mapKeyVisible = false;
  let indexColumnVisible = false;
  let baseColumnKeys: string[];

  if (isStructured) {
    visibleDataKeys = candidateKeys
      .slice(0, columnLimit)
      .filter((key) => !hiddenSet.has(key));
    for (const promoted of promotedColumns) {
      if (hiddenSet.has(promoted)) continue;
      if (!visibleDataKeys.includes(promoted)) {
        visibleDataKeys.push(promoted);
      }
    }
    mapKeyVisible = isHomogeneousMap && !hiddenSet.has(TABLE_MAP_KEY_COL);
    baseColumnKeys = [];
    if (mapKeyVisible) baseColumnKeys.push(TABLE_MAP_KEY_COL);
    for (const key of visibleDataKeys) {
      if (isHomogeneousMap && key === TABLE_MAP_KEY_COL) continue;
      if (!baseColumnKeys.includes(key)) baseColumnKeys.push(key);
    }
  } else if (isFlatObject) {
    mapKeyVisible = !hiddenSet.has(TABLE_MAP_KEY_COL);
    baseColumnKeys = [];
    if (mapKeyVisible) baseColumnKeys.push(TABLE_MAP_KEY_COL);
    if (!hiddenSet.has(TABLE_TYPE_COL)) baseColumnKeys.push(TABLE_TYPE_COL);
    if (!hiddenSet.has(TABLE_VALUE_COL)) baseColumnKeys.push(TABLE_VALUE_COL);
    const includeFlatCommentCol =
      options?.showComments !== false &&
      rawRowIds.some((rowId) => getFlatObjectCommentText(rowId).length > 0);
    if (includeFlatCommentCol && !hiddenSet.has(TABLE_COMMENT_COL)) {
      baseColumnKeys.push(TABLE_COMMENT_COL);
    }
    visibleDataKeys = baseColumnKeys.slice();
  } else if (isPrimitiveArray) {
    baseColumnKeys = [];
    if (!hiddenSet.has(TABLE_INDEX_COL)) {
      baseColumnKeys.push(TABLE_INDEX_COL);
    }
    if (!hiddenSet.has(TABLE_TYPE_COL)) baseColumnKeys.push(TABLE_TYPE_COL);
    if (!hiddenSet.has(TABLE_VALUE_COL)) baseColumnKeys.push(TABLE_VALUE_COL);
    indexColumnVisible = baseColumnKeys.includes(TABLE_INDEX_COL);
    visibleDataKeys = baseColumnKeys.slice();
  } else {
    indexColumnVisible = !hiddenSet.has(TABLE_INDEX_COL);
    baseColumnKeys = [];
    if (indexColumnVisible) baseColumnKeys.push(TABLE_INDEX_COL);
    let maxCols = 0;
    const matrixRows = Math.min(
      rawRowIds.length,
      MATRIX_DISCOVERY_ROW_LIMIT,
    );
    for (let i = 0; i < matrixRows; i++) {
      const rowId = rawRowIds[i]!;
      if (!isJsonArray(reader, rowId)) continue;
      const len = reader.childCount(rowId);
      if (len > maxCols) maxCols = len;
    }
    maxCols = Math.min(MAX_AUTO_TABLE_COLS, maxCols);
    for (let col = 0; col < maxCols; col++) {
      const key = String(col);
      if (!hiddenSet.has(key)) baseColumnKeys.push(key);
    }
    visibleDataKeys = baseColumnKeys.filter(
      (key) => key !== TABLE_INDEX_COL,
    );
  }

  const anchorColumnKey = mapKeyVisible
    ? TABLE_MAP_KEY_COL
    : indexColumnVisible
      ? TABLE_INDEX_COL
      : undefined;

  let orderedColumnKeys: string[];
  if (config?.columnOrder !== undefined) {
    const visibleSet = new Set(baseColumnKeys);
    const ordered: string[] = [];
    const seenOrdered = new Set<string>();
    if (anchorColumnKey !== undefined && visibleSet.has(anchorColumnKey)) {
      ordered.push(anchorColumnKey);
      seenOrdered.add(anchorColumnKey);
    }
    for (const key of config.columnOrder) {
      if (visibleSet.has(key) && !seenOrdered.has(key)) {
        ordered.push(key);
        seenOrdered.add(key);
      }
    }
    for (const key of baseColumnKeys) {
      if (!seenOrdered.has(key)) {
        ordered.push(key);
        seenOrdered.add(key);
      }
    }
    orderedColumnKeys = ordered;
  } else {
    orderedColumnKeys = baseColumnKeys;
  }

  const pinnedColumnSet = new Set<string>(
    options?.pinnedColumns ?? [],
  );
  const configPinned = (
    config as
      | (JsonTableConfig & { readonly pinnedColumns?: readonly string[] })
      | undefined
  )?.pinnedColumns;
  if (configPinned !== undefined) {
    for (const key of configPinned) pinnedColumnSet.add(key);
  }
  if (anchorColumnKey !== undefined) pinnedColumnSet.add(anchorColumnKey);

  if (pinnedColumnSet.size > 0) {
    const pinnedFirst: string[] = [];
    const remaining: string[] = [];
    for (const key of orderedColumnKeys) {
      if (pinnedColumnSet.has(key)) {
        pinnedFirst.push(key);
      } else {
        remaining.push(key);
      }
    }
    orderedColumnKeys = [...pinnedFirst, ...remaining];
  }

  const computeColumnAlign = (colKey: string): 'left' | 'right' => {
    let presentCount = 0;
    let allNumeric = true;
    const alignRowCount = Math.min(rawRowIds.length, ALIGN_SAMPLE_LIMIT);
    for (let i = 0; i < alignRowCount; i++) {
      const rowId = rawRowIds[i]!;
      const cellId = resolveCellNode(rowId, colKey);
      if (cellId === undefined) continue;
      presentCount++;
      const isNumeric =
        reader.exists(cellId) &&
        reader.kind(cellId) === NodeKind.Scalar &&
        (reader.subKind(cellId) === ScalarSubKind.Number ||
          reader.subKind(cellId) === ScalarSubKind.BigInt);
      if (!isNumeric) {
        allNumeric = false;
        break;
      }
    }
    return presentCount > 0 && allNumeric ? 'right' : 'left';
  };

  const columns: TableColumnDef[] = [];
  for (const colKey of orderedColumnKeys) {
    const isSyntheticKey = isMap && colKey === TABLE_MAP_KEY_COL;
    const width = config?.columnWidths?.[colKey];
    const widthProp =
      typeof width === 'number' && Number.isFinite(width) && width > 0
        ? { width }
        : {};
    const pinnedProp = pinnedColumnSet.has(colKey)
      ? { pinned: 'left' as const }
      : {};
    let title = colKey;
    let align: 'left' | 'right' = computeColumnAlign(colKey);
    if (isSyntheticKey) {
      title = 'Key';
      align = 'left';
    } else if (
      (isPrimitiveArray || isMatrix2D) &&
      colKey === TABLE_INDEX_COL
    ) {
      title = '#';
      align = 'right';
    } else if (
      (isFlatObject || isPrimitiveArray) &&
      colKey === TABLE_TYPE_COL
    ) {
      title = 'Type';
      align = 'left';
    } else if (isFlatObject) {
      if (colKey === TABLE_VALUE_COL) {
        title = 'Value';
        align = 'left';
      } else if (colKey === TABLE_COMMENT_COL) {
        title = 'Comment';
        align = 'left';
      }
    } else if (isPrimitiveArray && colKey === TABLE_VALUE_COL) {
      title = 'Value';
      align = computeColumnAlign(colKey);
    } else if (isMatrix2D && /^(?:0|[1-9]\d*)$/.test(colKey)) {
      title = `[${colKey}]`;
      align = computeColumnAlign(colKey);
    }
    columns.push({
      key: colKey,
      title,
      align,
      ...widthProp,
      ...pinnedProp,
    });
  }

  const getCellFilterText = (rowId: NodeId, colKey: string): string => {
    if (isFlatObject) {
      if (colKey === TABLE_MAP_KEY_COL) return getRowKeyText(rowId) ?? '';
      if (colKey === TABLE_TYPE_COL) return getTypeLabel(rowId);
      if (colKey === TABLE_COMMENT_COL) return getFlatObjectCommentText(rowId);
      if (colKey === TABLE_VALUE_COL) return valueToSearchString(reader, rowId);
    } else if (isPrimitiveArray) {
      if (colKey === TABLE_INDEX_COL) {
        return String(rowIndexMap.get(rowId) ?? '');
      }
      if (colKey === TABLE_TYPE_COL) return getTypeLabel(rowId);
      if (colKey === TABLE_VALUE_COL) return valueToSearchString(reader, rowId);
    } else if (isMatrix2D && colKey === TABLE_INDEX_COL) {
      return String(rowIndexMap.get(rowId) ?? '');
    } else if (isHomogeneousMap && colKey === TABLE_MAP_KEY_COL) {
      return getRowKeyText(rowId) ?? '';
    }
    const cellId = resolveCellNode(rowId, colKey);
    return cellId === undefined ? '' : valueToSearchString(reader, cellId);
  };

  // Non-mutating filtering.
  let viewRowOrder: NodeId[] = rawRowIds.slice();
  if (options?.filterMatcher !== undefined) {
    const matcher = options.filterMatcher;
    viewRowOrder = viewRowOrder.filter((rowId) => matcher(rowId));
  }

  const filter = config?.filter;
  if (filter !== undefined) {
    const q = filter.query.trim().toLowerCase();
    if (q.length > 0) {
      if (filter.colKey !== undefined) {
        const colKey = filter.colKey;
        viewRowOrder = viewRowOrder.filter((rowId) =>
          getCellFilterText(rowId, colKey).toLowerCase().includes(q),
        );
      } else {
        viewRowOrder = viewRowOrder.filter((rowId) => {
          if (isFlatObject) {
            if ((getRowKeyText(rowId) ?? '').toLowerCase().includes(q)) {
              return true;
            }
            if (getTypeLabel(rowId).toLowerCase().includes(q)) return true;
            if (getFlatObjectCommentText(rowId).toLowerCase().includes(q)) {
              return true;
            }
            return valueToSearchString(reader, rowId)
              .toLowerCase()
              .includes(q);
          }
          if (isPrimitiveArray) {
            if (String(rowIndexMap.get(rowId) ?? '').includes(q)) return true;
            if (getTypeLabel(rowId).toLowerCase().includes(q)) return true;
            return valueToSearchString(reader, rowId)
              .toLowerCase()
              .includes(q);
          }
          if (isMatrix2D) {
            if (String(rowIndexMap.get(rowId) ?? '').includes(q)) return true;
            if (isJsonArray(reader, rowId)) {
              for (const childId of reader.childrenOf(rowId)) {
                if (
                  valueToSearchString(reader, childId)
                    .toLowerCase()
                    .includes(q)
                ) {
                  return true;
                }
              }
            }
            return valueToSearchString(reader, rowId)
              .toLowerCase()
              .includes(q);
          }
          if (isHomogeneousMap) {
            const keyText = getRowKeyText(rowId) ?? '';
            if (keyText.toLowerCase().includes(q)) return true;
          }
          if (isJsonObject(reader, rowId)) {
            for (const pair of mappingPairsOf(reader, rowId)) {
              if (pair.key.toLowerCase().includes(q)) return true;
              if (
                valueToSearchString(reader, pair.valueId)
                  .toLowerCase()
                  .includes(q)
              ) {
                return true;
              }
            }
            return false;
          }
          return valueToSearchString(reader, rowId)
            .toLowerCase()
            .includes(q);
        });
      }
    }
  }

  // Non-mutating sorting.
  const sort = config?.sort;
  if (sort !== undefined) {
    const colKey = sort.colKey;
    const dir = sort.dir;
    const sortCellCache = new Map<NodeId, SortCell>();
    const getSortCell = (rowId: NodeId): SortCell => {
      const cached = sortCellCache.get(rowId);
      if (cached !== undefined) return cached;

      let cell: SortCell;
      if (isMap && colKey === TABLE_MAP_KEY_COL) {
        const text = getRowKeyText(rowId);
        cell =
          text === undefined
            ? { isNull: true, rank: -1 }
            : { isNull: false, rank: 2, text };
      } else if (
        (isPrimitiveArray || isMatrix2D) &&
        colKey === TABLE_INDEX_COL
      ) {
        const index = rowIndexMap.get(rowId);
        cell =
          index === undefined
            ? { isNull: true, rank: -1 }
            : { isNull: false, rank: 0, raw: String(index) };
      } else if (
        (isFlatObject || isPrimitiveArray) &&
        colKey === TABLE_TYPE_COL
      ) {
        cell = { isNull: false, rank: 2, text: getTypeLabel(rowId) };
      } else if (isFlatObject && colKey === TABLE_COMMENT_COL) {
        const text = getFlatObjectCommentText(rowId);
        cell =
          text.length === 0
            ? { isNull: true, rank: -1 }
            : { isNull: false, rank: 2, text };
      } else {
        const cellId = resolveCellNode(rowId, colKey);
        if (cellId === undefined || !reader.exists(cellId)) {
          cell = { isNull: true, rank: -1 };
        } else if (reader.kind(cellId) === NodeKind.Scalar) {
          const sub = reader.subKind(cellId);
          switch (sub) {
            case ScalarSubKind.Null:
              cell = { isNull: true, rank: -1 };
              break;
            case ScalarSubKind.Number:
            case ScalarSubKind.BigInt:
              cell = {
                isNull: false,
                rank: 0,
                raw: readJsonNumberRaw(reader, cellId),
              };
              break;
            case ScalarSubKind.BoolFalse:
              cell = { isNull: false, rank: 1, bool: false };
              break;
            case ScalarSubKind.BoolTrue:
              cell = { isNull: false, rank: 1, bool: true };
              break;
            case ScalarSubKind.String:
              cell = {
                isNull: false,
                rank: 2,
                text: readJsonString(reader, cellId),
              };
              break;
            default:
              cell = {
                isNull: false,
                rank: 3,
                text: reader.rawText(cellId),
              };
              break;
          }
        } else {
          cell = {
            isNull: false,
            rank: 3,
            text: formatCompactCellValue(reader, cellId),
          };
        }
      }

      sortCellCache.set(rowId, cell);
      return cell;
    };

    const compareCells = (a: SortCell, b: SortCell): number => {
      if (a.isNull && b.isNull) return 0;
      if (a.isNull) return 1;
      if (b.isNull) return -1;

      let cmp = 0;
      if (a.rank !== b.rank) {
        cmp = a.rank - b.rank;
      } else if (a.rank === 0) {
        cmp = compareNumericRaw(a.raw ?? '', b.raw ?? '');
      } else if (a.rank === 1) {
        cmp = (a.bool ? 1 : 0) - (b.bool ? 1 : 0);
      } else {
        cmp = (a.text ?? '').localeCompare(b.text ?? '', undefined, {
          numeric: true,
        });
      }
      return dir === 'desc' ? -cmp : cmp;
    };

    const sorted = viewRowOrder.slice();
    sorted.sort((a, b) => compareCells(getSortCell(a), getSortCell(b)));
    viewRowOrder = sorted;
  }

  // Extra-column counts based on final visible data columns.
  const visibleDataKeySet = new Set(
    columns
      .filter(
        (col) =>
          !col.isExtra && !(isMap && col.key === TABLE_MAP_KEY_COL),
      )
      .map((col) => col.key),
  );
  const visibleRowRootKeySet = new Set(visibleDataKeySet);
  if (isStructured && flattenNestedPaths) {
    for (const key of visibleDataKeySet) {
      let dot = key.indexOf('.');
      while (dot > 0) {
        visibleRowRootKeySet.add(key.slice(0, dot));
        dot = key.indexOf('.', dot + 1);
      }
    }
  }
  const extraCountCache = new Map<NodeId, number>();
  const getExtraCount = (rowId: NodeId): number => {
    if (!isStructured) return 0;
    const cached = extraCountCache.get(rowId);
    if (cached !== undefined) return cached;
    if (
      rowId === NONE_ID ||
      !reader.exists(rowId) ||
      !isJsonObject(reader, rowId)
    ) {
      extraCountCache.set(rowId, 0);
      return 0;
    }
    let count = 0;
    let keyId = reader.firstChild(rowId);
    while (keyId !== NONE_ID) {
      const valueId = reader.nextSibling(keyId);
      if (valueId === NONE_ID) break;
      const key = readJsonKey(reader, keyId);
      if (!visibleRowRootKeySet.has(key)) count++;
      keyId = reader.nextSibling(valueId);
    }
    extraCountCache.set(rowId, count);
    return count;
  };

  const extraCounts = new Map<NodeId, number>();
  let hasExtra = false;
  if (isStructured) {
    if (viewRowOrder.length <= EAGER_CELL_MAP_ROW_LIMIT) {
      for (const rowId of viewRowOrder) {
        const count = getExtraCount(rowId);
        if (count > 0) extraCounts.set(rowId, count);
      }
      hasExtra = extraCounts.size > 0;
    } else {
      hasExtra = candidateKeys.some((key) => !visibleDataKeySet.has(key));
      if (!hasExtra) {
        const probeRows = Math.min(viewRowOrder.length, 64);
        for (let i = 0; i < probeRows; i++) {
          if (getExtraCount(viewRowOrder[i]!) > 0) {
            hasExtra = true;
            break;
          }
        }
      }
    }
  }
  if (hasExtra) {
    columns.push({
      key: TABLE_EXTRA_COL,
      title: '+…',
      width: 42,
      align: 'center',
      isExtra: true,
    });
  }

  const getCellNodeId = (
    rowId: NodeId,
    colKey: string,
  ): NodeId | undefined => {
    if (colKey === TABLE_EXTRA_COL) return undefined;
    if (isFlatObject) {
      if (colKey === TABLE_MAP_KEY_COL) return rowKeyIdMap.get(rowId);
      if (colKey === TABLE_VALUE_COL) return rowId;
      return undefined;
    }
    if (isPrimitiveArray) {
      if (colKey === TABLE_VALUE_COL) return rowId;
      return undefined;
    }
    if (isMatrix2D) {
      if (colKey === TABLE_INDEX_COL) return undefined;
      return resolveCellNode(rowId, colKey);
    }
    if (isMap && colKey === TABLE_MAP_KEY_COL) {
      return rowKeyIdMap.get(rowId);
    }
    return resolveCellNode(rowId, colKey);
  };

  const isGhostCell = (rowId: NodeId, colKey: string): boolean => {
    if (colKey === TABLE_EXTRA_COL) return false;
    if (isFlatObject) {
      return (
        colKey !== TABLE_MAP_KEY_COL &&
        colKey !== TABLE_TYPE_COL &&
        colKey !== TABLE_VALUE_COL &&
        colKey !== TABLE_COMMENT_COL
      );
    }
    if (isPrimitiveArray) {
      return (
        colKey !== TABLE_INDEX_COL &&
        colKey !== TABLE_TYPE_COL &&
        colKey !== TABLE_VALUE_COL
      );
    }
    if (isMatrix2D) {
      if (colKey === TABLE_INDEX_COL) return false;
      return getCellNodeId(rowId, colKey) === undefined;
    }
    if (isMap && colKey === TABLE_MAP_KEY_COL) return false;
    return resolveCellNode(rowId, colKey) === undefined;
  };

  const getCellText = (rowId: NodeId, colKey: string): string => {
    if (colKey === TABLE_EXTRA_COL) {
      const count = getExtraCount(rowId);
      return count > 0 ? `+${count}` : '';
    }
    if (isFlatObject) {
      if (colKey === TABLE_MAP_KEY_COL) {
        return getRowKeyText(rowId) ?? '';
      }
      if (colKey === TABLE_TYPE_COL) return getTypeLabel(rowId);
      if (colKey === TABLE_VALUE_COL) {
        return formatCompactCellValue(reader, rowId);
      }
      if (colKey === TABLE_COMMENT_COL) {
        return getFlatObjectCommentText(rowId);
      }
    } else if (isPrimitiveArray) {
      if (colKey === TABLE_INDEX_COL) {
        return String(rowIndexMap.get(rowId) ?? '');
      }
      if (colKey === TABLE_TYPE_COL) return getTypeLabel(rowId);
      if (colKey === TABLE_VALUE_COL) {
        return formatCompactCellValue(reader, rowId);
      }
    } else if (isMatrix2D && colKey === TABLE_INDEX_COL) {
      return String(rowIndexMap.get(rowId) ?? '');
    }
    if (isMap && colKey === TABLE_MAP_KEY_COL) {
      return getRowKeyText(rowId) ?? '';
    }
    const cellId = resolveCellNode(rowId, colKey);
    if (cellId === undefined) return '—';
    return formatCompactCellValue(reader, cellId);
  };

  const getCellHue = (
    rowId: NodeId,
    colKey: string,
  ): BuiltinHueName => {
    if (colKey === TABLE_EXTRA_COL) return 'neutral';
    if (isFlatObject) {
      if (colKey === TABLE_MAP_KEY_COL) {
        const keyId = rowKeyIdMap.get(rowId);
        return keyId !== undefined
          ? resolveJsonCellHue(reader, keyId)
          : 'neutral';
      }
      if (colKey === TABLE_TYPE_COL || colKey === TABLE_VALUE_COL) {
        return resolveJsonCellHue(reader, rowId);
      }
      if (colKey === TABLE_COMMENT_COL) return 'neutral';
    } else if (isPrimitiveArray) {
      if (colKey === TABLE_INDEX_COL) return 'neutral';
      if (colKey === TABLE_TYPE_COL || colKey === TABLE_VALUE_COL) {
        return resolveJsonCellHue(reader, rowId);
      }
    } else if (isMatrix2D && colKey === TABLE_INDEX_COL) {
      return 'neutral';
    }
    if (isMap && colKey === TABLE_MAP_KEY_COL) {
      const keyId = rowKeyIdMap.get(rowId);
      return keyId !== undefined ? resolveJsonCellHue(reader, keyId) : 'neutral';
    }
    const cellId = resolveCellNode(rowId, colKey);
    return cellId !== undefined
      ? resolveJsonCellHue(reader, cellId)
      : 'neutral';
  };

  const diagnosticMap = options?.diagnosticMap;
  const getCellDiagnostic = (
    rowId: NodeId,
    colKey: string,
  ): CellDiagnostic | undefined => {
    if (colKey === TABLE_EXTRA_COL) return undefined;
    const cellId = getCellNodeId(rowId, colKey);
    if (
      cellId === undefined ||
      cellId === NONE_ID ||
      !reader.exists(cellId)
    ) {
      return undefined;
    }
    const fromMap = diagnosticMap?.get(cellId);
    if (fromMap !== undefined) return fromMap;
    if (isJsonError(reader, cellId)) return 'error';
    if (
      isMap &&
      colKey === TABLE_MAP_KEY_COL &&
      hasDuplicateKeyFlag(reader, cellId)
    ) {
      return 'warning';
    }
    return undefined;
  };

  const resolveCell = (
    rowId: NodeId,
    colKey: string,
  ): ProjectedTableCell => {
    const isExtra = colKey === TABLE_EXTRA_COL;
    const nodeId = getCellNodeId(rowId, colKey);
    const diagnosticSeverity = getCellDiagnostic(rowId, colKey);
    return {
      rowId,
      colKey,
      ...(nodeId !== undefined ? { nodeId } : {}),
      text: getCellText(rowId, colKey),
      hue: getCellHue(rowId, colKey),
      isGhost: isGhostCell(rowId, colKey),
      isExtra,
      ...(diagnosticSeverity !== undefined ? { diagnosticSeverity } : {}),
    };
  };

  const getCellComment = (
    rowId: NodeId,
    colKey: string,
  ): TableCellCommentSummary | undefined => {
    if (rowId === NONE_ID || !reader.exists(rowId)) return undefined;
    if (colKey === TABLE_EXTRA_COL) return undefined;

    if (isMap && colKey === TABLE_MAP_KEY_COL) {
      const keyId = rowKeyIdMap.get(rowId);
      if (keyId === undefined) return undefined;
      const trivia = reader.triviaOf(keyId);
      if (trivia === undefined) return undefined;
      const leading = buildJsonCommentDescriptor(trivia.leading, keyId);
      const trailing = buildJsonCommentDescriptor(trivia.trailing, keyId);
      if (leading === undefined && trailing === undefined) return undefined;
      return {
        ...(leading !== undefined
          ? { leading, leadingTargetNodeId: keyId }
          : {}),
        ...(trailing !== undefined
          ? { trailing, trailingTargetNodeId: keyId }
          : {}),
      };
    }

    if (isJsonObject(reader, rowId)) {
      const valueId = resolveCellNode(rowId, colKey);
      const keyId = resolveCellKeyId(rowId, colKey);
      if (valueId !== undefined && keyId !== undefined) {
        const keyTrivia = reader.triviaOf(keyId);
        const valTrivia = reader.triviaOf(valueId);
        const leading = buildJsonCommentDescriptor(
          keyTrivia?.leading ?? valTrivia?.leading,
          keyId,
        );
        const trailing = buildJsonCommentDescriptor(
          valTrivia?.trailing ?? keyTrivia?.trailing,
          valueId,
        );
        if (leading === undefined && trailing === undefined) return undefined;
        return {
          ...(leading !== undefined
            ? { leading, leadingTargetNodeId: keyId }
            : {}),
          ...(trailing !== undefined
            ? { trailing, trailingTargetNodeId: valueId }
            : {}),
        };
      }
    }

    const cellNodeId = getCellNodeId(rowId, colKey);
    if (
      cellNodeId === undefined ||
      cellNodeId === NONE_ID ||
      !reader.exists(cellNodeId)
    ) {
      return undefined;
    }
    const trivia = reader.triviaOf(cellNodeId);
    if (trivia === undefined) return undefined;
    const leading = buildJsonCommentDescriptor(trivia.leading, cellNodeId);
    const trailing = buildJsonCommentDescriptor(trivia.trailing, cellNodeId);
    if (leading === undefined && trailing === undefined) return undefined;
    return {
      ...(leading !== undefined
        ? { leading, leadingTargetNodeId: cellNodeId }
        : {}),
      ...(trailing !== undefined
        ? { trailing, trailingTargetNodeId: cellNodeId }
        : {}),
    };
  };

  const getRowComment = (
    rowId: NodeId,
  ): TableCellCommentSummary | undefined => {
    if (rowId === NONE_ID || !reader.exists(rowId)) return undefined;
    if (isMap) {
      const keyId = rowKeyIdMap.get(rowId);
      const keyTrivia =
        keyId !== undefined ? reader.triviaOf(keyId) : undefined;
      const valTrivia = reader.triviaOf(rowId);
      const targetKey = keyId ?? rowId;
      const leading = buildJsonCommentDescriptor(
        keyTrivia?.leading,
        targetKey,
      );
      const trailing = buildJsonCommentDescriptor(
        valTrivia?.trailing,
        rowId,
      );
      if (leading === undefined && trailing === undefined) return undefined;
      return {
        ...(leading !== undefined
          ? { leading, leadingTargetNodeId: targetKey }
          : {}),
        ...(trailing !== undefined
          ? { trailing, trailingTargetNodeId: rowId }
          : {}),
      };
    }
    const trivia = reader.triviaOf(rowId);
    if (trivia === undefined) return undefined;
    const leading = buildJsonCommentDescriptor(trivia.leading, rowId);
    const trailing = buildJsonCommentDescriptor(trivia.trailing, rowId);
    if (leading === undefined && trailing === undefined) return undefined;
    return {
      ...(leading !== undefined
        ? { leading, leadingTargetNodeId: rowId }
        : {}),
      ...(trailing !== undefined
        ? { trailing, trailingTargetNodeId: rowId }
        : {}),
    };
  };

  const includeComments =
    options?.showComments !== false && reader.hasAnyTrivia;

  // Leading pinned columns are what the sticky solver can freeze.
  let leadingPinned = 0;
  for (const col of columns) {
    if (col.isExtra === true) break;
    if (col.pinned === 'left') {
      leadingPinned += 1;
    } else {
      break;
    }
  }
  const requestedFrozen = options?.frozenLeftCols;
  const normalizedRequestedFrozen =
    requestedFrozen !== undefined && Number.isFinite(requestedFrozen)
      ? Math.max(0, Math.floor(requestedFrozen))
      : 0;
  const maxFreezable = Math.max(
    0,
    columns.filter((col) => col.isExtra !== true).length,
  );
  const frozenLeftCols = Math.min(
    maxFreezable,
    Math.max(leadingPinned, normalizedRequestedFrozen),
  );

  return {
    tableId,
    kind,
    isMap,
    isHomogeneousMap,
    ...(config !== undefined ? { config } : {}),
    schemaColumns,
    promotedColumns,
    hiddenColumns: config?.hiddenColumns ?? [],
    visibleDataKeys,
    columns,
    rowIds: viewRowOrder,
    allRowIds: rawRowIds,
    totalRows: viewRowOrder.length,
    frozenLeftCols,
    hasExtra,
    hasExtraData: hasExtra,
    hasMapKeyColumn: mapKeyVisible,
    ...(extraCounts.size > 0 ? { extraCounts } : {}),
    ...(config?.sort !== undefined
      ? { sortKey: config.sort.colKey, sortDir: config.sort.dir }
      : {}),
    ...(config?.maxPreviewRows !== undefined
      ? { maxPreviewRows: config.maxPreviewRows }
      : {}),
    rowKeyIdMap,
    rowIndexMap,
    getRowKeyText,
    getExtraCount,
    getCellNodeId,
    isGhostCell,
    getCellText,
    getCellHue,
    getCellDiagnostic,
    resolveCell,
    ...(includeComments ? { getCellComment, getRowComment } : {}),
  };
}
