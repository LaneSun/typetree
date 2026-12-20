import type { DocStore, NodeId } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import {
  VIEW_KEY_LENS_MODE,
  VIEW_KEY_MATRIX_COLS,
  VIEW_KEY_TABLE_CONFIG,
  type JsonLensMode,
  type JsonNodeViewState,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';

export const VIEW_KEY_COLLAPSED = 'json.collapsed' as const;

function isJsonLensMode(value: unknown): value is JsonLensMode {
  return (
    value === 'auto' ||
    value === 'block' ||
    value === 'table' ||
    value === 'matrix' ||
    value === 'raw'
  );
}

function pruneEmpty(state: JsonNodeViewState): JsonNodeViewState {
  const out: {
    -readonly [K in keyof JsonNodeViewState]: JsonNodeViewState[K];
  } = {};
  if (state.lensMode !== undefined) out.lensMode = state.lensMode;
  if (state.matrixColumns !== undefined) {
    out.matrixColumns = state.matrixColumns;
  }
  if (state.collapsed !== undefined) out.collapsed = state.collapsed;
  if (state.tableConfig !== undefined) out.tableConfig = state.tableConfig;
  return out;
}

function isEmptyState(state: JsonNodeViewState): boolean {
  return (
    state.lensMode === undefined &&
    state.matrixColumns === undefined &&
    state.collapsed === undefined &&
    state.tableConfig === undefined
  );
}

function normalizeTableConfig(
  config: JsonTableConfig,
): JsonTableConfig | undefined {
  const hasPromotedColumns = config.promotedColumns !== undefined;
  const hasHiddenColumns = config.hiddenColumns !== undefined;
  const hasColumnOrder = config.columnOrder !== undefined;
  const hasColumnWidths = config.columnWidths !== undefined;
  const hasSort = config.sort !== undefined;
  const hasFilter = config.filter !== undefined;
  const hasMaxPreviewRows = config.maxPreviewRows !== undefined;

  if (
    !hasPromotedColumns &&
    !hasHiddenColumns &&
    !hasColumnOrder &&
    !hasColumnWidths &&
    !hasSort &&
    !hasFilter &&
    !hasMaxPreviewRows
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
    ...(hasSort ? { sort: config.sort } : {}),
    ...(hasFilter ? { filter: config.filter } : {}),
    ...(hasMaxPreviewRows ? { maxPreviewRows: config.maxPreviewRows } : {}),
  };
}

function tableConfigsEqual(
  a: JsonTableConfig | undefined,
  b: JsonTableConfig | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const aRecord = a as Readonly<Record<string, unknown>>;
  const bRecord = b as Readonly<Record<string, unknown>>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bRecord, key)) return false;
    if (aRecord[key] !== bRecord[key]) return false;
  }
  return true;
}

export function createJsonViewStateStore(): JsonViewStateStore {
  const entries = new Map<NodeId, JsonNodeViewState>();
  const listeners = new Set<() => void>();
  let version = 0;

  const writeState = (nodeId: NodeId, state: JsonNodeViewState): void => {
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

  return {
    get version(): number {
      return version;
    },

    get(nodeId: NodeId): JsonNodeViewState | undefined {
      return entries.get(nodeId);
    },

    setLensMode(nodeId: NodeId, mode: JsonLensMode): void {
      if (!isJsonLensMode(mode)) return;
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

    getTableConfig(nodeId: NodeId): JsonTableConfig | undefined {
      return entries.get(nodeId)?.tableConfig;
    },

    updateTableConfig(
      nodeId: NodeId,
      updater: (prev: JsonTableConfig) => JsonTableConfig,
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

    applyViewEffect(nodeId: NodeId, key: string, value: unknown): void {
      const prev = entries.get(nodeId);
      switch (key) {
        case VIEW_KEY_LENS_MODE: {
          if (value === undefined) {
            if (prev?.lensMode === undefined) return;
            writeState(nodeId, { ...(prev ?? {}), lensMode: undefined });
            notify();
            return;
          }
          if (!isJsonLensMode(value)) return;
          if (prev?.lensMode === value) return;
          writeState(nodeId, { ...(prev ?? {}), lensMode: value });
          notify();
          return;
        }
        case VIEW_KEY_MATRIX_COLS: {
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
        case VIEW_KEY_TABLE_CONFIG: {
          let normalized: JsonTableConfig | undefined;
          if (value === undefined) {
            normalized = undefined;
          } else if (typeof value === 'object' && value !== null) {
            normalized = normalizeTableConfig(value as JsonTableConfig);
          } else {
            return;
          }
          if (tableConfigsEqual(prev?.tableConfig, normalized)) return;
          writeState(nodeId, { ...(prev ?? {}), tableConfig: normalized });
          notify();
          return;
        }
        case VIEW_KEY_COLLAPSED: {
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
}

export function attachViewStateToStore(
  store: DocStore,
  viewState: JsonViewStateStore,
): Disposer {
  return store.subscribe((ev) => {
    const effects = ev.transaction.viewEffects;
    if (effects === undefined) return;
    for (const effect of effects) {
      viewState.applyViewEffect(effect.nodeId, effect.key, effect.next);
    }
  });
}
