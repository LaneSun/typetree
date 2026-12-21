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
  DataTableMeta,
  TableColumnDef,
} from '@typetree/layout-renderer';
import {
  MAX_AUTO_TABLE_COLS,
  isJsonArray,
  isJsonError,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonMappingPair,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';
import { computeTableFooterSummary } from './tabular-summary.js';

export const TABLE_MAP_KEY_COL = '$key' as const;
export const TABLE_EXTRA_COL = '_extra' as const;

export type TabularKind = 'object-array' | 'homogeneous-map';

export interface JsonDataTableMeta extends DataTableMeta {
  readonly getCellHue: (rowId: NodeId, colKey: string) => BuiltinHueName;
}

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

const SAMPLE_LIMIT = 8;
const AUTO_DISCOVERY_ROW_LIMIT = 512;
const ALIGN_SAMPLE_LIMIT = 64;
const EAGER_CELL_MAP_ROW_LIMIT = 200;

export function computeJaccardOverlap(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const key of small) {
    if (large.has(key)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function averagePairwiseJaccard(keySets: readonly Set<string>[]): number {
  const n = keySets.length;
  const pairCount = (n * (n - 1)) / 2;
  if (pairCount <= 0) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = keySets[i]!;
    for (let j = i + 1; j < n; j++) {
      total += computeJaccardOverlap(a, keySets[j]!);
    }
  }
  return total / pairCount;
}

function collectObjectKeySet(reader: DocReader, objectId: NodeId): Set<string> {
  const keys = new Set<string>();
  let keyId = reader.firstChild(objectId);
  while (keyId !== NONE_ID) {
    const valueId = reader.nextSibling(keyId);
    if (valueId === NONE_ID) break;
    keys.add(readJsonKey(reader, keyId));
    keyId = reader.nextSibling(valueId);
  }
  return keys;
}

export function detectTabularKind(
  reader: DocReader,
  nodeId: NodeId,
): TabularKind | null {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;

  if (isJsonArray(reader, nodeId)) {
    const sampled: NodeId[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      sampled.push(child);
      if (sampled.length >= SAMPLE_LIMIT) break;
    }
    if (sampled.length < 2) return null;

    const keySets: Set<string>[] = [];
    for (const childId of sampled) {
      if (isJsonObject(reader, childId)) {
        keySets.push(collectObjectKeySet(reader, childId));
      }
    }
    if (keySets.length < 2) return null;
    if (keySets.length / sampled.length < 0.7) return null;

    const avg = averagePairwiseJaccard(keySets);
    return avg >= 0.5 ? 'object-array' : null;
  }

  if (isJsonObject(reader, nodeId)) {
    const sampledValues: NodeId[] = [];
    let isKeyTurn = true;
    for (const childId of reader.childrenOf(nodeId)) {
      if (isKeyTurn) {
        isKeyTurn = false;
      } else {
        sampledValues.push(childId);
        isKeyTurn = true;
        if (sampledValues.length >= SAMPLE_LIMIT) break;
      }
    }
    if (sampledValues.length < 2) return null;

    const keySets: Set<string>[] = [];
    for (const valueId of sampledValues) {
      if (isJsonObject(reader, valueId)) {
        keySets.push(collectObjectKeySet(reader, valueId));
      }
    }
    if (keySets.length < 2) return null;
    if (keySets.length / sampledValues.length < 0.7) return null;

    const avg = averagePairwiseJaccard(keySets);
    return avg >= 0.5 ? 'homogeneous-map' : null;
  }

  return null;
}

export function shouldRecommendTable(
  reader: DocReader,
  nodeId: NodeId,
): boolean {
  return detectTabularKind(reader, nodeId) !== null;
}

export interface BuildJsonDataTableOptions {
  readonly config?: JsonTableConfig;
  readonly schemaColumns?: readonly string[];
  readonly viewState?: JsonViewStateStore;
  readonly filterMatcher?: (rowId: NodeId) => boolean;
  readonly includeSummaryRow?: boolean;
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
      return JSON.stringify(materialized) ?? reader.rawText(nodeId);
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

export function buildJsonDataTableMeta(
  reader: DocReader,
  containerId: NodeId,
  options?: BuildJsonDataTableOptions,
): JsonDataTableMeta {
  if (containerId === NONE_ID || !reader.exists(containerId)) {
    return {
      columns: [],
      rowIds: [],
      totalRows: 0,
      getCellHue: () => 'neutral',
    };
  }

  const isMap = isJsonObject(reader, containerId);
  const isArr = isJsonArray(reader, containerId);
  if (!isMap && !isArr) {
    return {
      columns: [],
      rowIds: [],
      totalRows: 0,
      getCellHue: () => 'neutral',
    };
  }

  const rawRowIds: NodeId[] = [];
  const rowKeyIdMap = new Map<NodeId, NodeId>();

  if (isMap) {
    let keyId = reader.firstChild(containerId);
    while (keyId !== NONE_ID) {
      const valueId = reader.nextSibling(keyId);
      if (valueId === NONE_ID) break;
      rawRowIds.push(valueId);
      rowKeyIdMap.set(valueId, keyId);
      keyId = reader.nextSibling(valueId);
    }
  } else {
    for (
      let childId = reader.firstChild(containerId);
      childId !== NONE_ID;
      childId = reader.nextSibling(childId)
    ) {
      rawRowIds.push(childId);
    }
  }

  const config =
    options?.config ?? options?.viewState?.getTableConfig(containerId);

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

  // Per-row key -> first value node mapping.
  const rowCellMap = new Map<NodeId, Map<string, NodeId>>();
  const populateRowCells = (
    rowId: NodeId,
  ): Map<string, NodeId> | undefined => {
    const cached = rowCellMap.get(rowId);
    if (cached !== undefined) return cached;
    if (!isJsonObject(reader, rowId)) return undefined;
    const cells = new Map<string, NodeId>();
    let keyId = reader.firstChild(rowId);
    while (keyId !== NONE_ID) {
      const valueId = reader.nextSibling(keyId);
      if (valueId === NONE_ID) break;
      const key = readJsonKey(reader, keyId);
      if (!cells.has(key)) {
        cells.set(key, valueId);
      }
      keyId = reader.nextSibling(valueId);
    }
    rowCellMap.set(rowId, cells);
    return cells;
  };

  const resolveCellNode = (
    rowId: NodeId,
    colKey: string,
  ): NodeId | undefined => {
    const cells = rowCellMap.get(rowId);
    if (cells !== undefined) return cells.get(colKey);
    if (eagerRowMap) return undefined;
    return populateRowCells(rowId)?.get(colKey);
  };

  if (eagerRowMap) {
    for (const rowId of rawRowIds) {
      populateRowCells(rowId);
    }
  }

  // Candidate data keys: schema columns first, then auto-discovered keys.
  const candidateKeys: string[] = [];
  const seenCandidates = new Set<string>();
  const addCandidate = (key: string): void => {
    if (seenCandidates.has(key)) return;
    seenCandidates.add(key);
    candidateKeys.push(key);
  };

  const hasExplicitSchemaCols =
    options?.schemaColumns !== undefined && options.schemaColumns.length > 0;
  for (const key of options?.schemaColumns ?? []) {
    if (isMap && key === TABLE_MAP_KEY_COL) continue;
    addCandidate(key);
  }

  if (!hasExplicitSchemaCols) {
    const discoveryRows = Math.min(
      rawRowIds.length,
      AUTO_DISCOVERY_ROW_LIMIT,
    );
    if (eagerRowMap) {
      for (let i = 0; i < discoveryRows; i++) {
        const rowId = rawRowIds[i]!;
        const cells = rowCellMap.get(rowId);
        if (cells === undefined) continue;
        for (const key of cells.keys()) {
          addCandidate(key);
        }
      }
    } else {
      for (let i = 0; i < discoveryRows; i++) {
        const rowId = rawRowIds[i]!;
        if (!isJsonObject(reader, rowId)) continue;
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

  const hiddenSet = new Set(config?.hiddenColumns ?? []);
  const visibleDataKeys = candidateKeys
    .slice(0, MAX_AUTO_TABLE_COLS)
    .filter((key) => !hiddenSet.has(key));

  for (const promoted of config?.promotedColumns ?? []) {
    if (hiddenSet.has(promoted)) continue;
    if (!visibleDataKeys.includes(promoted)) {
      visibleDataKeys.push(promoted);
    }
  }

  const mapKeyVisible = isMap && !hiddenSet.has(TABLE_MAP_KEY_COL);
  const baseColumnKeys: string[] = [];
  if (mapKeyVisible) baseColumnKeys.push(TABLE_MAP_KEY_COL);
  for (const key of visibleDataKeys) {
    if (isMap && key === TABLE_MAP_KEY_COL) continue;
    if (!baseColumnKeys.includes(key)) baseColumnKeys.push(key);
  }

  let orderedColumnKeys: string[];
  if (config?.columnOrder !== undefined) {
    const visibleSet = new Set(baseColumnKeys);
    const ordered: string[] = [];
    const seenOrdered = new Set<string>();
    if (mapKeyVisible && !config.columnOrder.includes(TABLE_MAP_KEY_COL)) {
      ordered.push(TABLE_MAP_KEY_COL);
      seenOrdered.add(TABLE_MAP_KEY_COL);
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
    columns.push({
      key: colKey,
      title: isSyntheticKey ? 'Key' : colKey,
      align: isSyntheticKey ? 'left' : computeColumnAlign(colKey),
      ...widthProp,
    });
  }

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
        viewRowOrder = viewRowOrder.filter((rowId) => {
          if (isMap && colKey === TABLE_MAP_KEY_COL) {
            const keyText = getRowKeyText(rowId);
            return keyText !== undefined && keyText.toLowerCase().includes(q);
          }
          const cellId = resolveCellNode(rowId, colKey);
          if (cellId === undefined) return false;
          return valueToSearchString(reader, cellId).toLowerCase().includes(q);
        });
      } else {
        viewRowOrder = viewRowOrder.filter((rowId) => {
          if (isMap) {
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
          !col.isExtra &&
          !(isMap && col.key === TABLE_MAP_KEY_COL),
      )
      .map((col) => col.key),
  );
  const extraCountCache = new Map<NodeId, number>();
  const getExtraCount = (rowId: NodeId): number => {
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
      if (!visibleDataKeySet.has(key)) count++;
      keyId = reader.nextSibling(valueId);
    }
    extraCountCache.set(rowId, count);
    return count;
  };

  const extraCounts = new Map<NodeId, number>();
  let hasExtra = false;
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
    if (isMap && colKey === TABLE_MAP_KEY_COL) {
      return rowKeyIdMap.get(rowId);
    }
    if (colKey === TABLE_EXTRA_COL) return undefined;
    return resolveCellNode(rowId, colKey);
  };

  const isGhostCell = (rowId: NodeId, colKey: string): boolean => {
    if (colKey === TABLE_EXTRA_COL) return false;
    if (isMap && colKey === TABLE_MAP_KEY_COL) return false;
    return resolveCellNode(rowId, colKey) === undefined;
  };

  const getCellText = (rowId: NodeId, colKey: string): string => {
    if (colKey === TABLE_EXTRA_COL) {
      const count = getExtraCount(rowId);
      return count > 0 ? `+${count}` : '';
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
    if (isMap && colKey === TABLE_MAP_KEY_COL) {
      const keyId = rowKeyIdMap.get(rowId);
      return keyId !== undefined ? resolveJsonCellHue(reader, keyId) : 'neutral';
    }
    const cellId = resolveCellNode(rowId, colKey);
    return cellId !== undefined
      ? resolveJsonCellHue(reader, cellId)
      : 'neutral';
  };

  const baseMeta: JsonDataTableMeta = {
    columns,
    rowIds: viewRowOrder,
    totalRows: viewRowOrder.length,
    ...(config?.maxPreviewRows !== undefined
      ? { maxPreviewRows: config.maxPreviewRows }
      : {}),
    ...(config?.sort !== undefined
      ? { sortKey: config.sort.colKey, sortDir: config.sort.dir }
      : {}),
    ...(extraCounts.size > 0 ? { extraCounts } : {}),
    getExtraCount,
    getCellNodeId,
    isGhostCell,
    getCellText,
    getCellHue,
  };
  const shouldIncludeSummary =
    config?.showSummaryRow !== undefined
      ? config.showSummaryRow
      : options?.includeSummaryRow === true;
  if (shouldIncludeSummary && columns.length > 0) {
    const footerSummary = computeTableFooterSummary(reader, baseMeta, config);
    if (Object.keys(footerSummary).length > 0) {
      return { ...baseMeta, footerSummary };
    }
  }
  return baseMeta;
}

export function getExtraRowEntries(
  reader: DocReader,
  rowId: NodeId,
  visibleColKeys: ReadonlySet<string>,
): readonly JsonMappingPair[] {
  if (rowId === NONE_ID || !reader.exists(rowId)) return [];
  if (!isJsonObject(reader, rowId)) return [];
  return mappingPairsOf(reader, rowId).filter(
    (pair) => !visibleColKeys.has(pair.key),
  );
}

export function promoteExtraColumn(
  viewState: JsonViewStateStore,
  tableId: NodeId,
  colKey: string,
): void {
  viewState.updateTableConfig(tableId, (prev) => {
    let hidden = prev.hiddenColumns;
    if (hidden !== undefined && hidden.includes(colKey)) {
      const filtered = hidden.filter((key) => key !== colKey);
      hidden = filtered.length > 0 ? filtered : undefined;
    }
    const promoted = prev.promotedColumns ?? [];
    const nextPromoted = promoted.includes(colKey)
      ? promoted
      : [...promoted, colKey];
    const { hiddenColumns: _omitHidden, ...rest } = prev;
    return {
      ...rest,
      ...(hidden !== undefined ? { hiddenColumns: hidden } : {}),
      promotedColumns: nextPromoted,
    };
  });
}

export function hideTableColumn(
  viewState: JsonViewStateStore,
  tableId: NodeId,
  colKey: string,
): void {
  viewState.updateTableConfig(tableId, (prev) => {
    let promoted = prev.promotedColumns;
    if (promoted !== undefined && promoted.includes(colKey)) {
      const filtered = promoted.filter((key) => key !== colKey);
      promoted = filtered.length > 0 ? filtered : undefined;
    }
    const hidden = prev.hiddenColumns ?? [];
    const nextHidden = hidden.includes(colKey) ? hidden : [...hidden, colKey];
    const { promotedColumns: _omitPromoted, ...rest } = prev;
    return {
      ...rest,
      ...(promoted !== undefined ? { promotedColumns: promoted } : {}),
      hiddenColumns: nextHidden,
    };
  });
}

export function reorderTableColumns(
  viewState: JsonViewStateStore,
  tableId: NodeId,
  orderedKeys: readonly string[],
): void {
  viewState.updateTableConfig(tableId, (prev) => ({
    ...prev,
    columnOrder: [...orderedKeys],
  }));
}

export interface TableDrillEntry {
  readonly nodeId: NodeId;
  readonly label: string;
}

export class TableDrillStack {
  private _entries: TableDrillEntry[];

  constructor(rootId: NodeId, rootLabel = '$') {
    this._entries = [{ nodeId: rootId, label: rootLabel }];
  }

  get breadcrumbs(): readonly TableDrillEntry[] {
    return this._entries;
  }

  get activeRootId(): NodeId {
    const last = this._entries[this._entries.length - 1];
    return last !== undefined ? last.nodeId : NONE_ID;
  }

  get depth(): number {
    return this._entries.length;
  }

  get canPop(): boolean {
    return this._entries.length > 1;
  }

  push(nodeId: NodeId, label: string): void {
    if (this.activeRootId === nodeId) return;
    this._entries = [...this._entries, { nodeId, label }];
  }

  pop(): TableDrillEntry | undefined {
    if (this._entries.length <= 1) return undefined;
    const popped = this._entries[this._entries.length - 1];
    this._entries = this._entries.slice(0, -1);
    return popped;
  }

  jumpTo(index: number): boolean {
    if (!Number.isInteger(index)) return false;
    if (index < 0 || index >= this._entries.length) return false;
    if (index === this._entries.length - 1) return false;
    this._entries = this._entries.slice(0, index + 1);
    return true;
  }

  reset(rootId: NodeId, rootLabel = '$'): void {
    this._entries = [{ nodeId: rootId, label: rootLabel }];
  }
}
