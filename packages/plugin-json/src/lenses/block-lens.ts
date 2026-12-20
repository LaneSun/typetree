import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  Prec,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  NodeDescriber,
  PrimitiveDescriptor,
} from '@typetree/layout-renderer';
import type { LensPlugin } from '@typetree/plugin-sdk';
import {
  hasDuplicateKeyFlag,
  isJsonArray,
  isJsonError,
  isJsonObject,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonLensMode,
  type JsonViewStateStore,
} from '../contracts.js';
import { createJsonViewStateStore } from './view-state.js';
import { computeAutoMatrixColumns } from './matrix-scaler.js';
import {
  buildJsonDataTableMeta,
  detectTabularKind,
  shouldRecommendTable,
} from './tabular-lens.js';
import { projectNodeToByteSpan } from './raw-split-lens.js';

export interface JsonDescriberOptions {
  readonly viewState?: JsonViewStateStore;
  readonly diagnosticsByNode?: ReadonlyMap<NodeId, 'error' | 'warning'>;
  readonly widgetResolver?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => string | undefined;
  readonly schemaColumnsResolver?: (
    reader: DocReader,
    nodeId: NodeId,
  ) => readonly string[] | undefined;
  readonly rootViewMode?: JsonLensMode;
  readonly tableFilterMatcher?: (tableId: NodeId, rowId: NodeId) => boolean;
  readonly showTableSummaryRow?: boolean;
}

export function createJsonNodeDescriber(
  options?: JsonDescriberOptions,
): NodeDescriber {
  return (
    reader: DocReader,
    nodeId: NodeId,
  ): PrimitiveDescriptor => {
    const diagnosticSeverity = options?.diagnosticsByNode?.get(nodeId);
    const diagProp =
      diagnosticSeverity !== undefined ? { diagnosticSeverity } : {};

    if (nodeId === NONE_ID || !reader.exists(nodeId)) {
      return {
        nodeId,
        surface: 'placeholder',
        decor: 'none',
        hue: 'neutral',
        placeholderText: '∅',
        text: '∅',
        mono: true,
        ...diagProp,
      };
    }

    if (isJsonError(reader, nodeId)) {
      return {
        nodeId,
        surface: 'error',
        decor: 'tag-pill',
        hue: 'red',
        tagText: 'ERR',
        text: reader.rawText(nodeId) || 'Invalid JSON',
        mono: true,
        editable: true,
        diagnosticSeverity: diagnosticSeverity ?? 'error',
      };
    }

    if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) {
      const isDup = hasDuplicateKeyFlag(reader, nodeId);
      return {
        nodeId,
        surface: 'fill',
        decor: 'arrow',
        hue: 'cyan',
        text: readJsonKey(reader, nodeId),
        mono: true,
        stickyHeader: true,
        showArrow: true,
        editable: true,
        ...(isDup
          ? {
              badgeText: 'DUP',
              diagnosticSeverity: diagnosticSeverity ?? 'warning',
            }
          : diagProp),
      };
    }

    if (reader.kind(nodeId) === NodeKind.Scalar) {
      const domSlotId = options?.widgetResolver?.(reader, nodeId);
      const slotProp = domSlotId !== undefined ? { domSlotId } : {};
      const sub = reader.subKind(nodeId);
      switch (sub) {
        case ScalarSubKind.Null:
          return {
            nodeId,
            surface: 'fill',
            decor: 'none',
            hue: 'neutral',
            text: 'null',
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
          };
        case ScalarSubKind.BoolTrue:
        case ScalarSubKind.BoolFalse:
          return {
            nodeId,
            surface: 'fill',
            decor: 'none',
            hue: 'blue',
            text: sub === ScalarSubKind.BoolTrue ? 'true' : 'false',
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
            ...(domSlotId === undefined ? { booleanPill: true } : {}),
          };
        case ScalarSubKind.Number:
        case ScalarSubKind.BigInt:
          return {
            nodeId,
            surface: 'bg',
            decor: 'none',
            hue: 'green',
            align: 'right',
            text: readJsonNumberRaw(reader, nodeId),
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
          };
        case ScalarSubKind.String:
        default: {
          const decoded = readJsonString(reader, nodeId);
          return {
            nodeId,
            surface: 'bg',
            decor: domSlotId !== undefined ? 'none' : 'quotes',
            hue: 'amber',
            text: decoded,
            multiline: decoded.includes('\n'),
            mono: true,
            editable: true,
            ...diagProp,
            ...slotProp,
          };
        }
      }
    }

    const resolveMode = (targetId: NodeId): JsonLensMode =>
      options?.viewState?.get(targetId)?.lensMode ??
      (targetId === reader.rootId && options?.rootViewMode !== undefined
        ? options.rootViewMode
        : 'auto');

    const tableFilterMatcher = options?.tableFilterMatcher;
    const buildTableMeta = (collapsed: boolean) => {
      const schemaCols = options?.schemaColumnsResolver?.(reader, nodeId);
      const includeSummaryRow = collapsed
        ? false
        : options?.showTableSummaryRow;
      return buildJsonDataTableMeta(reader, nodeId, {
        ...(options?.viewState !== undefined
          ? { viewState: options.viewState }
          : {}),
        ...(schemaCols !== undefined ? { schemaColumns: schemaCols } : {}),
        ...(tableFilterMatcher !== undefined
          ? {
              filterMatcher: (rowId: NodeId) =>
                tableFilterMatcher(nodeId, rowId),
            }
          : {}),
        ...(includeSummaryRow !== undefined ? { includeSummaryRow } : {}),
      });
    };

    if (isJsonObject(reader, nodeId)) {
      const childCount = reader.childCount(nodeId);
      if (childCount === 0) {
        return {
          nodeId,
          surface: 'placeholder',
          decor: 'none',
          hue: 'neutral',
          placeholderText: '{}',
          text: '{}',
          mono: true,
          editable: false,
          ...diagProp,
        };
      }
      const collapsed = options?.viewState?.isCollapsed(nodeId) === true;
      const mode = resolveMode(nodeId);
      const useTable =
        mode === 'table' ||
        (mode === 'auto' &&
          detectTabularKind(reader, nodeId) === 'homogeneous-map');
      if (useTable) {
        const tableMeta = buildTableMeta(collapsed);
        if (collapsed) {
          const dataColCount = tableMeta.columns.filter(
            (c) => !c.isExtra,
          ).length;
          return {
            nodeId,
            surface: 'none',
            decor: 'hint-bar',
            hue: 'cyan',
            container: 'data-table',
            tableMeta,
            collapsible: true,
            collapsed: true,
            collapsedSummary: `[ ${tableMeta.totalRows} rows · ${dataColCount} cols ]`,
            ...diagProp,
          };
        }
        return {
          nodeId,
          surface: 'none',
          decor: 'hint-bar',
          hue: 'cyan',
          container: 'data-table',
          tableMeta,
          collapsible: true,
          ...diagProp,
        };
      }
      if (collapsed) {
        return {
          nodeId,
          surface: 'none',
          decor: 'hint-bar',
          hue: 'cyan',
          container: 'kv-grid',
          collapsible: true,
          collapsed: true,
          collapsedSummary: `{ ${Math.floor(childCount / 2)} keys }`,
          ...diagProp,
        };
      }
      return {
        nodeId,
        surface: 'none',
        decor: 'hint-bar',
        hue: 'cyan',
        container: 'kv-grid',
        collapsible: true,
        ...diagProp,
      };
    }

    if (isJsonArray(reader, nodeId)) {
      const childCount = reader.childCount(nodeId);
      if (childCount === 0) {
        return {
          nodeId,
          surface: 'placeholder',
          decor: 'none',
          hue: 'neutral',
          placeholderText: '[]',
          text: '[]',
          mono: true,
          editable: false,
          ...diagProp,
        };
      }
      const collapsed = options?.viewState?.isCollapsed(nodeId) === true;
      const mode = resolveMode(nodeId);
      const useTable =
        mode === 'table' ||
        (mode === 'auto' && detectTabularKind(reader, nodeId) === 'object-array');
      if (useTable) {
        const tableMeta = buildTableMeta(collapsed);
        if (collapsed) {
          const dataColCount = tableMeta.columns.filter(
            (c) => !c.isExtra,
          ).length;
          return {
            nodeId,
            surface: 'none',
            decor: 'sbracket',
            hue: 'purple',
            container: 'data-table',
            tableMeta,
            collapsible: true,
            collapsed: true,
            collapsedSummary: `[ ${tableMeta.totalRows} rows · ${dataColCount} cols ]`,
            ...diagProp,
          };
        }
        return {
          nodeId,
          surface: 'none',
          decor: 'sbracket',
          hue: 'purple',
          container: 'data-table',
          tableMeta,
          collapsible: true,
          ...diagProp,
        };
      }
      const columns =
        options?.viewState?.getMatrixColumns(nodeId) ??
        computeAutoMatrixColumns(reader, nodeId);
      if (collapsed) {
        return {
          nodeId,
          surface: 'none',
          decor: 'sbracket',
          hue: 'purple',
          container: 'matrix-grid',
          columns,
          scalableRight: true,
          collapsible: true,
          collapsed: true,
          collapsedSummary: `[ ${childCount} items ]`,
          ...diagProp,
        };
      }
      return {
        nodeId,
        surface: 'none',
        decor: 'sbracket',
        hue: 'purple',
        container: 'matrix-grid',
        columns,
        scalableRight: true,
        collapsible: true,
        ...diagProp,
      };
    }

    return {
      nodeId,
      surface: 'placeholder',
      decor: 'none',
      hue: 'neutral',
      placeholderText: '∅',
      text: '∅',
      mono: true,
      ...diagProp,
    };
  };
}

function singleNodeModeViewState(
  nodeId: NodeId,
  mode: JsonLensMode,
): JsonViewStateStore {
  const viewState = createJsonViewStateStore();
  viewState.setLensMode(nodeId, mode);
  return viewState;
}

export const jsonBlockLens: LensPlugin<PrimitiveDescriptor> = {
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
  canRender: (ctx) => ctx.reader.exists(ctx.nodeId),
  render: (ctx) =>
    createJsonNodeDescriber({
      viewState: singleNodeModeViewState(ctx.nodeId, 'block'),
    })(ctx.reader, ctx.nodeId, ctx.store),
};

export const jsonMatrixLens: LensPlugin<PrimitiveDescriptor> = {
  id: 'json.matrix',
  labelKey: 'json.lens.matrix',
  icon: 'grid',
  priority: Prec.Format,
  supportedKinds: [NodeKind.Sequence],
  capabilities: {
    supportsInlineEdit: true,
    supportsVirtualScroll: true,
  },
  canRender: (ctx) =>
    ctx.reader.exists(ctx.nodeId) && isJsonArray(ctx.reader, ctx.nodeId),
  render: (ctx) =>
    createJsonNodeDescriber({
      viewState: singleNodeModeViewState(ctx.nodeId, 'matrix'),
    })(ctx.reader, ctx.nodeId, ctx.store),
};

export const jsonTableLens: LensPlugin<PrimitiveDescriptor> = {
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
  canRender: (ctx) =>
    ctx.reader.exists(ctx.nodeId) && shouldRecommendTable(ctx.reader, ctx.nodeId),
  render: (ctx) =>
    createJsonNodeDescriber({
      viewState: singleNodeModeViewState(ctx.nodeId, 'table'),
    })(ctx.reader, ctx.nodeId, ctx.store),
};

export const jsonRawLens: LensPlugin<{
  readonly start: number;
  readonly end: number;
} | null> = {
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
  canRender: (ctx) => ctx.reader.exists(ctx.nodeId),
  render: (ctx) => projectNodeToByteSpan(ctx.reader, ctx.nodeId),
};

export const ALL_JSON_LENSES: readonly LensPlugin[] = [
  jsonBlockLens,
  jsonMatrixLens,
  jsonTableLens,
  jsonRawLens,
] as const;
