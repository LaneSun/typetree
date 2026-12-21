import {
  NONE_ID,
  NodeKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type TriviaSlot,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import {
  VIEW_KEY_COLLAPSED,
  VIEW_KEY_LENS_MODE,
  VIEW_KEY_MATRIX_COLS,
  VIEW_KEY_TABLE_CONFIG,
  childIdsOf,
  computeJsonPointer,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  type JsonLensMode,
  type JsonNodeViewState,
  type JsonTableConfig,
  type JsonViewStateStore,
} from '../contracts.js';

export { VIEW_KEY_COLLAPSED } from '../contracts.js';

function isJsonLensMode(value: unknown): value is JsonLensMode {
  if (
    value === 'auto' ||
    value === 'block' ||
    value === 'table' ||
    value === 'matrix' ||
    value === 'raw'
  ) {
    return true;
  }
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9@_/-]+[.:][A-Za-z0-9._:/-]+$/.test(value)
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

function nodeStatesEqual(
  a: JsonNodeViewState | undefined,
  b: JsonNodeViewState | undefined,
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

function isContainerKind(kind: number): boolean {
  return (
    kind === NodeKind.Mapping ||
    kind === NodeKind.Sequence ||
    kind === NodeKind.Construct
  );
}

const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

function resolveJsonPointerLocal(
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

    if (isJsonObject(reader, current)) {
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
    } else if (isJsonArray(reader, current)) {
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

export function createJsonViewStateStore(): JsonViewStateStore {
  const entries = new Map<NodeId, JsonNodeViewState>();
  const expandedComments = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;

  const commentKey = (nodeId: NodeId, placement: TriviaSlot): string =>
    `${nodeId}:${placement}`;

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

    isCommentExpanded(nodeId: NodeId, placement: TriviaSlot): boolean {
      return expandedComments.has(commentKey(nodeId, placement));
    },

    setCommentExpanded(
      nodeId: NodeId,
      placement: TriviaSlot,
      expanded: boolean,
    ): void {
      const key = commentKey(nodeId, placement);
      if (expandedComments.has(key) === expanded) return;
      if (expanded) {
        expandedComments.add(key);
      } else {
        expandedComments.delete(key);
      }
      notify();
    },

    toggleCommentExpanded(nodeId: NodeId, placement: TriviaSlot): boolean {
      const key = commentKey(nodeId, placement);
      const next = !expandedComments.has(key);
      if (next) {
        expandedComments.add(key);
      } else {
        expandedComments.delete(key);
      }
      notify();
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
        if (!isContainerKind(reader.kind(nodeId))) continue;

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
          if (reader.exists(childId)) {
            if (isContainerKind(reader.kind(childId))) {
              stack.push({ nodeId: childId, depth: depth + 1 });
            }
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
      if (entries.size === 0 && expandedComments.size === 0) return;
      entries.clear();
      expandedComments.clear();
      notify();
    },

    exportByPointer(
      reader: DocReader,
    ): Readonly<Record<string, JsonNodeViewState>> {
      const snapshot: Record<string, JsonNodeViewState> = {};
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
      snapshot: Readonly<Record<string, JsonNodeViewState>>,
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
        const nodeId = resolveJsonPointerLocal(reader, pointer);
        if (nodeId === undefined || nodeId === NONE_ID) continue;
        if (!reader.exists(nodeId)) continue;

        const sanitized: {
          -readonly [K in keyof JsonNodeViewState]: JsonNodeViewState[K];
        } = {};
        if (isJsonLensMode(stateInput.lensMode)) {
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
            stateInput.tableConfig as JsonTableConfig,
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
