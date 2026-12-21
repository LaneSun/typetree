import {
  NONE_ID,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import { createServiceKey } from '@typetree/kernel';
import {
  childIdsOf,
  computeJsonPointer,
  isContainerNode,
  isMappingNode,
  isSequenceNode,
  mappingPairsOf,
} from './structural-reader.js';

export type StructuralLensMode =
  | 'tree'
  | 'table'
  | 'matrix'
  | 'raw'
  | (string & {});

export interface StructuralTableSort {
  readonly colKey: string;
  readonly dir: 'asc' | 'desc';
}

export interface StructuralTableFilter {
  readonly colKey?: string;
  readonly query: string;
  readonly isJsonPath?: boolean;
}

export type StructuralTableAggMode =
  | 'none'
  | 'count'
  | 'non-empty'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max';

export interface StructuralTableConfig {
  readonly promotedColumns?: readonly string[];
  readonly hiddenColumns?: readonly string[];
  readonly columnOrder?: readonly string[];
  readonly columnWidths?: Readonly<Record<string, number>>;
  readonly columnAggregations?: Readonly<
    Record<string, StructuralTableAggMode>
  >;
  readonly showSummaryRow?: boolean;
  readonly sort?: StructuralTableSort;
  readonly filter?: StructuralTableFilter;
  readonly maxPreviewRows?: number;
  readonly flattenNestedPaths?: boolean;
}

export interface StructuralNodeViewState {
  readonly lensMode?: StructuralLensMode;
  readonly matrixColumns?: number;
  readonly collapsed?: boolean;
  readonly tableConfig?: StructuralTableConfig;
}

export interface StructuralViewStateStore {
  get(nodeId: NodeId): StructuralNodeViewState | undefined;
  getLensMode(nodeId: NodeId): StructuralLensMode | undefined;
  setLensMode(nodeId: NodeId, mode: StructuralLensMode): void;
  getMatrixColumns(nodeId: NodeId): number | undefined;
  setMatrixColumns(nodeId: NodeId, cols: number | undefined): void;
  getTableConfig(nodeId: NodeId): StructuralTableConfig | undefined;
  updateTableConfig(
    nodeId: NodeId,
    updater: (prev: StructuralTableConfig) => StructuralTableConfig,
  ): void;
  isCollapsed(nodeId: NodeId): boolean;
  setCollapsed(nodeId: NodeId, collapsed: boolean): void;
  toggleCollapsed(nodeId: NodeId): boolean;
  foldAll(reader: DocReader, minDepth?: number): void;
  unfoldAll(): void;
  clear(): void;
  exportByPointer(
    reader: DocReader,
  ): Readonly<Record<string, StructuralNodeViewState>>;
  importByPointer(
    reader: DocReader,
    snapshot: Readonly<Record<string, StructuralNodeViewState>>,
  ): void;
  applyViewEffect(nodeId: NodeId, key: string, value: unknown): void;
  subscribe(listener: () => void): () => void;
  readonly version: number;
}

export const STRUCTURAL_VIEW_KEY_LENS_MODE = 'structural.lensMode' as const;
export const STRUCTURAL_VIEW_KEY_MATRIX_COLS =
  'structural.matrixColumns' as const;
export const STRUCTURAL_VIEW_KEY_TABLE_CONFIG =
  'structural.tableConfig' as const;
export const STRUCTURAL_VIEW_KEY_COLLAPSED = 'structural.collapsed' as const;

export const StructuralViewStateKey = createServiceKey<StructuralViewStateStore>(
  'typetree.structural.viewState',
);

function isStructuralLensMode(value: unknown): value is StructuralLensMode {
  return typeof value === 'string' && value.length > 0;
}

function pruneEmpty(state: StructuralNodeViewState): StructuralNodeViewState {
  const out: {
    -readonly [K in keyof StructuralNodeViewState]: StructuralNodeViewState[K];
  } = {};
  if (state.lensMode !== undefined) out.lensMode = state.lensMode;
  if (state.matrixColumns !== undefined) {
    out.matrixColumns = state.matrixColumns;
  }
  if (state.collapsed !== undefined) out.collapsed = state.collapsed;
  if (state.tableConfig !== undefined) out.tableConfig = state.tableConfig;
  return out;
}

function isEmptyState(state: StructuralNodeViewState): boolean {
  return (
    state.lensMode === undefined &&
    state.matrixColumns === undefined &&
    state.collapsed === undefined &&
    state.tableConfig === undefined
  );
}

function normalizeTableConfig(
  config: StructuralTableConfig,
): StructuralTableConfig | undefined {
  const hasPromotedColumns = config.promotedColumns !== undefined;
  const hasHiddenColumns = config.hiddenColumns !== undefined;
  const hasColumnOrder = config.columnOrder !== undefined;
  const hasColumnWidths = config.columnWidths !== undefined;
  const hasColumnAggregations = config.columnAggregations !== undefined;
  const hasShowSummaryRow = config.showSummaryRow !== undefined;
  const hasSort = config.sort !== undefined;
  const hasFilter = config.filter !== undefined;
  const hasMaxPreviewRows = config.maxPreviewRows !== undefined;
  const hasFlattenNestedPaths = config.flattenNestedPaths !== undefined;

  if (
    !hasPromotedColumns &&
    !hasHiddenColumns &&
    !hasColumnOrder &&
    !hasColumnWidths &&
    !hasColumnAggregations &&
    !hasShowSummaryRow &&
    !hasSort &&
    !hasFilter &&
    !hasMaxPreviewRows &&
    !hasFlattenNestedPaths
  ) {
    return undefined;
  }

  return {
    ...(hasPromotedColumns
      ? { promotedColumns: config.promotedColumns }
      : {}),
    ...(hasHiddenColumns ? { hiddenColumns: config.hiddenColumns } : {}),
    ...(hasColumnOrder ? { columnOrder: config.columnOrder } : {}),
    ...(hasColumnWidths ? { columnWidths: config.columnWidths } : {}),
    ...(hasColumnAggregations
      ? { columnAggregations: config.columnAggregations }
      : {}),
    ...(hasShowSummaryRow ? { showSummaryRow: config.showSummaryRow } : {}),
    ...(hasSort ? { sort: config.sort } : {}),
    ...(hasFilter ? { filter: config.filter } : {}),
    ...(hasMaxPreviewRows ? { maxPreviewRows: config.maxPreviewRows } : {}),
    ...(hasFlattenNestedPaths
      ? { flattenNestedPaths: config.flattenNestedPaths }
      : {}),
  };
}

function stringArrayEqual(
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

function numberRecordEqual(
  a: Readonly<Record<string, number>> | undefined,
  b: Readonly<Record<string, number>> | undefined,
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

function stringRecordEqual(
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined,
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

function sortEqual(
  a: StructuralTableSort | undefined,
  b: StructuralTableSort | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.colKey === b.colKey && a.dir === b.dir;
}

function filterEqual(
  a: StructuralTableFilter | undefined,
  b: StructuralTableFilter | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.colKey === b.colKey &&
    a.query === b.query &&
    a.isJsonPath === b.isJsonPath
  );
}

function tableConfigsEqual(
  a: StructuralTableConfig | undefined,
  b: StructuralTableConfig | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    stringArrayEqual(a.promotedColumns, b.promotedColumns) &&
    stringArrayEqual(a.hiddenColumns, b.hiddenColumns) &&
    stringArrayEqual(a.columnOrder, b.columnOrder) &&
    numberRecordEqual(a.columnWidths, b.columnWidths) &&
    stringRecordEqual(a.columnAggregations, b.columnAggregations) &&
    a.showSummaryRow === b.showSummaryRow &&
    sortEqual(a.sort, b.sort) &&
    filterEqual(a.filter, b.filter) &&
    a.maxPreviewRows === b.maxPreviewRows &&
    a.flattenNestedPaths === b.flattenNestedPaths
  );
}

function nodeStatesEqual(
  a: StructuralNodeViewState | undefined,
  b: StructuralNodeViewState | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.lensMode === b.lensMode &&
    a.matrixColumns === b.matrixColumns &&
    a.collapsed === b.collapsed &&
    tableConfigsEqual(a.tableConfig, b.tableConfig)
  );
}

const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

function resolvePointerLocal(
  reader: DocReader,
  pointer: string,
): NodeId | undefined {
  if (pointer === '') return reader.rootId;
  if (!pointer.startsWith('/')) return undefined;
  let current = reader.rootId;
  if (current === NONE_ID || !reader.exists(current)) return undefined;

  const segments = pointer.slice(1).split('/');
  for (const rawSegment of segments) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (current === NONE_ID || !reader.exists(current)) return undefined;

    if (isMappingNode(reader, current)) {
      const pairs = mappingPairsOf(reader, current);
      let matched: NodeId | undefined;
      for (const pair of pairs) {
        if (pair.key === segment) {
          matched = pair.valueId;
          break;
        }
      }
      if (matched === undefined) return undefined;
      current = matched;
    } else if (isSequenceNode(reader, current)) {
      if (!ARRAY_INDEX_RE.test(segment)) return undefined;
      const idx = Number(segment);
      const kids = childIdsOf(reader, current);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= kids.length) {
        return undefined;
      }
      current = kids[idx]!;
    } else {
      return undefined;
    }
  }
  return current;
}

export function createStructuralViewStateStore(): StructuralViewStateStore {
  const entries = new Map<NodeId, StructuralNodeViewState>();
  const listeners = new Set<() => void>();
  let version = 0;

  const writeState = (nodeId: NodeId, state: StructuralNodeViewState): void => {
    const pruned = pruneEmpty(state);
    if (isEmptyState(pruned)) {
      entries.delete(nodeId);
    } else {
      entries.set(nodeId, pruned);
    }
  };

  const notify = (): void => {
    version += 1;
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const isCollapsedInternal = (nodeId: NodeId): boolean => {
    return entries.get(nodeId)?.collapsed === true;
  };

  const setCollapsedInternal = (nodeId: NodeId, collapsed: boolean): void => {
    const prev = entries.get(nodeId);
    const nextCollapsed = collapsed ? true : undefined;
    if (prev?.collapsed === nextCollapsed) return;
    const changed = (prev?.collapsed === true) !== collapsed;
    writeState(nodeId, { ...(prev ?? {}), collapsed: nextCollapsed });
    if (changed) notify();
  };

  const store: StructuralViewStateStore = {
    get version(): number {
      return version;
    },

    get(nodeId: NodeId): StructuralNodeViewState | undefined {
      return entries.get(nodeId);
    },

    getLensMode(nodeId: NodeId): StructuralLensMode | undefined {
      return entries.get(nodeId)?.lensMode;
    },

    setLensMode(nodeId: NodeId, mode: StructuralLensMode): void {
      if (!isStructuralLensMode(mode)) return;
      const prev = entries.get(nodeId);
      if (prev?.lensMode === mode) return;
      writeState(nodeId, { ...(prev ?? {}), lensMode: mode });
      notify();
    },

    getMatrixColumns(nodeId: NodeId): number | undefined {
      return entries.get(nodeId)?.matrixColumns;
    },

    setMatrixColumns(nodeId: NodeId, cols: number | undefined): void {
      const normalized =
        cols !== undefined
          ? Number.isFinite(cols)
            ? Math.max(1, Math.floor(cols))
            : undefined
          : undefined;
      const prev = entries.get(nodeId);
      if (prev?.matrixColumns === normalized) return;
      writeState(nodeId, { ...(prev ?? {}), matrixColumns: normalized });
      notify();
    },

    getTableConfig(nodeId: NodeId): StructuralTableConfig | undefined {
      return entries.get(nodeId)?.tableConfig;
    },

    updateTableConfig(
      nodeId: NodeId,
      updater: (prev: StructuralTableConfig) => StructuralTableConfig,
    ): void {
      const prev = entries.get(nodeId)?.tableConfig;
      const next = updater(prev ?? {});
      const normalized = normalizeTableConfig(next);
      if (
        prev === next ||
        prev === normalized ||
        (prev === undefined && normalized === undefined) ||
        tableConfigsEqual(prev, normalized)
      ) {
        return;
      }
      const base = entries.get(nodeId) ?? {};
      writeState(nodeId, { ...base, tableConfig: normalized });
      notify();
    },

    isCollapsed(nodeId: NodeId): boolean {
      return isCollapsedInternal(nodeId);
    },

    setCollapsed(nodeId: NodeId, collapsed: boolean): void {
      setCollapsedInternal(nodeId, collapsed);
    },

    toggleCollapsed(nodeId: NodeId): boolean {
      const next = !isCollapsedInternal(nodeId);
      setCollapsedInternal(nodeId, next);
      return next;
    },

    foldAll(reader: DocReader, minDepth = 1): void {
      if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return;
      const threshold = Number.isFinite(minDepth)
        ? Math.max(0, Math.floor(minDepth))
        : 1;
      const stack: Array<{ nodeId: NodeId; depth: number }> = [
        { nodeId: reader.rootId, depth: 0 },
      ];
      const visited = new Set<NodeId>();
      let changed = false;

      while (stack.length > 0) {
        const item = stack.pop();
        if (item === undefined) break;
        const nodeId = item.nodeId;
        const depth = item.depth;
        if (visited.has(nodeId)) continue;
        visited.add(nodeId);
        if (nodeId === NONE_ID || !reader.exists(nodeId)) continue;
        if (!isContainerNode(reader, nodeId)) continue;

        if (reader.childCount(nodeId) > 0) {
          if (depth >= threshold && entries.get(nodeId)?.collapsed !== true) {
            writeState(nodeId, {
              ...(entries.get(nodeId) ?? {}),
              collapsed: true,
            });
            changed = true;
          }
        }

        let childId = reader.firstChild(nodeId);
        while (childId !== NONE_ID) {
          if (reader.exists(childId) && isContainerNode(reader, childId)) {
            stack.push({ nodeId: childId, depth: depth + 1 });
          }
          childId = reader.nextSibling(childId);
        }
      }

      if (changed) notify();
    },

    unfoldAll(): void {
      let changed = false;
      for (const [nodeId, state] of Array.from(entries.entries())) {
        if (state.collapsed === undefined) continue;
        if (state.collapsed === true) changed = true;
        writeState(nodeId, { ...state, collapsed: undefined });
      }
      if (changed) notify();
    },

    clear(): void {
      if (entries.size === 0) return;
      entries.clear();
      notify();
    },

    exportByPointer(
      reader: DocReader,
    ): Readonly<Record<string, StructuralNodeViewState>> {
      const snapshot: Record<string, StructuralNodeViewState> = {};
      for (const [nodeId, state] of entries) {
        if (
          nodeId === NONE_ID ||
          !reader.exists(nodeId) ||
          isEmptyState(state)
        ) {
          continue;
        }
        const pointer = computeJsonPointer(reader, nodeId);
        const pruned = pruneEmpty(state);
        Object.defineProperty(snapshot, pointer, {
          value: pruned,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return snapshot;
    },

    importByPointer(
      reader: DocReader,
      snapshot: Readonly<Record<string, StructuralNodeViewState>>,
    ): void {
      let changed = false;
      for (const pointer of Object.keys(snapshot)) {
        const rawState: unknown = snapshot[pointer];
        if (
          rawState === null ||
          typeof rawState !== 'object' ||
          Array.isArray(rawState)
        ) {
          continue;
        }
        const stateInput = rawState as {
          lensMode?: unknown;
          matrixColumns?: unknown;
          collapsed?: unknown;
          tableConfig?: unknown;
        };
        const nodeId = resolvePointerLocal(reader, pointer);
        if (nodeId === undefined || nodeId === NONE_ID) continue;
        if (!reader.exists(nodeId)) continue;

        const sanitized: {
          -readonly [K in keyof StructuralNodeViewState]: StructuralNodeViewState[K];
        } = {};
        if (isStructuralLensMode(stateInput.lensMode)) {
          sanitized.lensMode = stateInput.lensMode;
        }
        const matrixColumns = stateInput.matrixColumns;
        if (
          typeof matrixColumns === 'number' &&
          Number.isFinite(matrixColumns)
        ) {
          sanitized.matrixColumns = Math.max(1, Math.floor(matrixColumns));
        }
        if (stateInput.collapsed === true) {
          sanitized.collapsed = true;
        }
        if (
          stateInput.tableConfig !== undefined &&
          stateInput.tableConfig !== null &&
          typeof stateInput.tableConfig === 'object'
        ) {
          const normalized = normalizeTableConfig(
            stateInput.tableConfig as StructuralTableConfig,
          );
          if (normalized !== undefined) {
            sanitized.tableConfig = normalized;
          }
        }

        const pruned = pruneEmpty(sanitized);
        const next = isEmptyState(pruned) ? undefined : pruned;
        const prev = entries.get(nodeId);
        if (nodeStatesEqual(prev, next)) continue;
        if (next === undefined) {
          entries.delete(nodeId);
        } else {
          entries.set(nodeId, next);
        }
        changed = true;
      }
      if (changed) notify();
    },

    applyViewEffect(nodeId: NodeId, key: string, value: unknown): void {
      const prev = entries.get(nodeId);
      switch (key) {
        case STRUCTURAL_VIEW_KEY_LENS_MODE:
        case 'lensMode': {
          if (value === undefined) {
            if (prev?.lensMode === undefined) return;
            writeState(nodeId, { ...(prev ?? {}), lensMode: undefined });
            notify();
            return;
          }
          if (!isStructuralLensMode(value)) return;
          if (prev?.lensMode === value) return;
          writeState(nodeId, { ...(prev ?? {}), lensMode: value });
          notify();
          return;
        }
        case STRUCTURAL_VIEW_KEY_MATRIX_COLS:
        case 'matrixColumns': {
          let normalized: number | undefined;
          if (value === undefined) {
            normalized = undefined;
          } else if (typeof value === 'number' && Number.isFinite(value)) {
            normalized = Math.max(1, Math.floor(value));
          } else {
            return;
          }
          if (prev?.matrixColumns === normalized) return;
          writeState(nodeId, { ...(prev ?? {}), matrixColumns: normalized });
          notify();
          return;
        }
        case STRUCTURAL_VIEW_KEY_TABLE_CONFIG:
        case 'tableConfig': {
          let normalized: StructuralTableConfig | undefined;
          if (value === undefined) {
            normalized = undefined;
          } else if (typeof value === 'object' && value !== null) {
            normalized = normalizeTableConfig(value as StructuralTableConfig);
          } else {
            return;
          }
          if (tableConfigsEqual(prev?.tableConfig, normalized)) return;
          writeState(nodeId, { ...(prev ?? {}), tableConfig: normalized });
          notify();
          return;
        }
        case STRUCTURAL_VIEW_KEY_COLLAPSED:
        case 'collapsed': {
          if (value === undefined) {
            if (prev?.collapsed === undefined) return;
            writeState(nodeId, { ...(prev ?? {}), collapsed: undefined });
            notify();
            return;
          }
          if (typeof value !== 'boolean') return;
          if (prev?.collapsed === value) return;
          writeState(nodeId, { ...(prev ?? {}), collapsed: value });
          notify();
          return;
        }
        default:
          return;
      }
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        listeners.delete(listener);
      };
    },
  };

  return store;
}
