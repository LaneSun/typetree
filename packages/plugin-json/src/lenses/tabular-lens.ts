import {
  NONE_ID,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  BuiltinHueName,
  DataTableMeta,
} from '@typetree/layout-renderer';
import {
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  readJsonKey,
  type JsonMappingPair,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';
import {
  TABLE_COMMENT_COL,
  TABLE_EXTRA_COL,
  TABLE_INDEX_COL,
  TABLE_MAP_KEY_COL,
  TABLE_TYPE_COL,
  TABLE_VALUE_COL,
  buildProjectedTableModel,
  formatCompactCellValue,
  resolveJsonCellHue,
  type CellDiagnostic,
  type TabularKind,
} from './projected-table.js';
import { computeTableFooterSummary } from './tabular-summary.js';

export {
  TABLE_COMMENT_COL,
  TABLE_EXTRA_COL,
  TABLE_INDEX_COL,
  TABLE_MAP_KEY_COL,
  TABLE_TYPE_COL,
  TABLE_VALUE_COL,
  formatCompactCellValue,
  resolveJsonCellHue,
} from './projected-table.js';
export type { CellDiagnostic, TabularKind } from './projected-table.js';

export interface JsonDataTableMeta extends DataTableMeta {
  readonly getCellHue: (rowId: NodeId, colKey: string) => BuiltinHueName;
}

const SAMPLE_LIMIT = 8;
const MATRIX_SAMPLE_LIMIT = 16;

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

export function detectAnyTabularKind(
  reader: DocReader,
  nodeId: NodeId,
): TabularKind | null {
  const structuredKind = detectTabularKind(reader, nodeId);
  if (structuredKind !== null) return structuredKind;
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;

  if (isJsonArray(reader, nodeId)) {
    const sampled: NodeId[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      sampled.push(child);
      if (sampled.length >= MATRIX_SAMPLE_LIMIT) break;
    }
    if (sampled.length === 0) return null;
    if (sampled.length >= 2) {
      let arrayCount = 0;
      let hasNonEmptyArray = false;
      for (const childId of sampled) {
        if (isJsonArray(reader, childId)) {
          arrayCount++;
          if (reader.childCount(childId) > 0) hasNonEmptyArray = true;
        }
      }
      if (
        hasNonEmptyArray &&
        arrayCount / sampled.length >= 0.7
      ) {
        return 'matrix-2d-array';
      }
    }
    return 'primitive-array';
  }

  if (isJsonObject(reader, nodeId) && reader.childCount(nodeId) >= 2) {
    return 'flat-object';
  }

  return null;
}

export interface BuildJsonDataTableOptions {
  readonly config?: JsonTableConfig;
  readonly schemaColumns?: readonly string[];
  readonly viewState?: JsonViewStateStore;
  readonly filterMatcher?: (rowId: NodeId) => boolean;
  readonly includeSummaryRow?: boolean;
  readonly diagnosticMap?: ReadonlyMap<NodeId, CellDiagnostic>;
  readonly pinnedColumns?: readonly string[];
  readonly frozenLeftCols?: number;
  readonly showComments?: boolean;
}

export function buildJsonDataTableMeta(
  reader: DocReader,
  containerId: NodeId,
  options?: BuildJsonDataTableOptions,
): JsonDataTableMeta {
  const model = buildProjectedTableModel(
    reader,
    containerId,
    options?.viewState,
    {
      ...(options?.config !== undefined ? { config: options.config } : {}),
      ...(options?.schemaColumns !== undefined
        ? { schemaColumns: options.schemaColumns }
        : {}),
      ...(options?.filterMatcher !== undefined
        ? { filterMatcher: options.filterMatcher }
        : {}),
      ...(options?.diagnosticMap !== undefined
        ? { diagnosticMap: options.diagnosticMap }
        : {}),
      ...(options?.pinnedColumns !== undefined
        ? { pinnedColumns: options.pinnedColumns }
        : {}),
      ...(options?.frozenLeftCols !== undefined
        ? { frozenLeftCols: options.frozenLeftCols }
        : {}),
      ...(options?.showComments !== undefined
        ? { showComments: options.showComments }
        : {}),
    },
  );

  const baseMeta: JsonDataTableMeta = {
    columns: model.columns,
    rowIds: model.rowIds,
    totalRows: model.totalRows,
    ...(model.maxPreviewRows !== undefined
      ? { maxPreviewRows: model.maxPreviewRows }
      : {}),
    ...(model.sortKey !== undefined
      ? {
          sortKey: model.sortKey,
          ...(model.sortDir !== undefined ? { sortDir: model.sortDir } : {}),
        }
      : {}),
    ...(model.extraCounts !== undefined
      ? { extraCounts: model.extraCounts }
      : {}),
    getExtraCount: model.getExtraCount,
    getCellNodeId: model.getCellNodeId,
    isGhostCell: model.isGhostCell,
    getCellText: model.getCellText,
    getCellHue: model.getCellHue,
    getCellDiagnostic: model.getCellDiagnostic,
    ...(model.getCellComment !== undefined
      ? { getCellComment: model.getCellComment }
      : {}),
    ...(model.getRowComment !== undefined
      ? { getRowComment: model.getRowComment }
      : {}),
    frozenLeftCols: model.frozenLeftCols,
    hasExtraData: model.hasExtraData,
    stickyHeader: true,
    stickyFooter: true,
  };
  const config = model.config;
  const shouldIncludeSummary =
    config?.showSummaryRow !== undefined
      ? config.showSummaryRow
      : options?.includeSummaryRow === true;
  if (shouldIncludeSummary && model.columns.length > 0) {
    const footerSummary = computeTableFooterSummary(
      reader,
      baseMeta,
      config,
    );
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
