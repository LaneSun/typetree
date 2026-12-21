import {
  FLAG_IS_KEY,
  type I18nRegistry,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
  type ReadonlySignal,
} from '@typetree/core';
import {
  buildAddTableColumnTransaction,
  buildCommitTableSortTransaction,
  buildDeleteTableColumnTransaction,
  buildDiscreteRowDeleteTransaction,
  buildDuplicateTableRowsTransaction,
  buildInsertTableRowTransaction,
  buildJsonDataTableMeta,
  buildProjectedTableModel,
  childIdsOf,
  computeJsonPath,
  cycleTableAggMode,
  defaultColumnAggMode,
  detectAnyTabularKind,
  hideTableColumn,
  inferTableColumnsFromSchema,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  promoteExtraColumn,
  reorderTableColumns,
  type JsonViewStateStore,
  type TableAggMode,
} from '@typetree/plugin-json';
import type { DocStore } from '@typetree/core';
import type {
  TableExporterContribution,
  ViewBadgeState,
} from '@typetree/plugin-sdk';
import type {
  ThemeService,
} from '@typetree/ui-shell';
import {
  downloadBytesFile,
  downloadTextFile,
  type WorkbenchSettings,
} from '../workspace/index.js';
import { defineRecordValue } from './helpers.js';
import type { ActiveTableColumnInfo, ActiveTableInfo } from './types.js';

export interface TableControllerDeps {
  readonly storeSignal: ReadonlySignal<DocStore>;
  readonly delegatingViewState: JsonViewStateStore;
  readonly settingsSignal: ReadonlySignal<WorkbenchSettings>;
  readonly activeTableIdSignal: ReadonlySignal<NodeId | null>;
  readonly tableExportersSignal: ReadonlySignal<
    readonly TableExporterContribution[]
  >;
  readonly ui: {
    notify(message: string, opts?: { hue?: string }): void;
  };
  readonly i18n: I18nRegistry;
  readonly getActiveTab: () => {
    readonly session: { readonly fileName: string };
  } | null;
  inferSchemaColumns(
    reader: DocReader,
    tableId: NodeId,
  ): readonly string[] | undefined;
  resolveSelectedNodeId(selection: unknown): NodeId | null;
  markInteracted(): void;
  revealNode(nodeId: NodeId): void;
  appendOutputLog(
    source: string,
    level: 'info' | 'warn' | 'error',
    message: string,
  ): void;
  getActiveTableInfo(): ActiveTableInfo | null;
}

export interface TableController {
  buildTableInfo(tableId: NodeId): ActiveTableInfo | null;
  getActiveTableInfo(): ActiveTableInfo | null;
  setTableFilter(tableId: NodeId, query: string): void;
  setTableColumnFilter(
    tableId: NodeId,
    colKey: string | undefined,
    query: string,
  ): void;
  toggleTableColumnHidden(tableId: NodeId, colKey: string): void;
  toggleTableFlattenNestedPaths(tableId: NodeId): void;
  reorderTableColumn(tableId: NodeId, colKey: string, toIndex: number): void;
  moveTableColumn(tableId: NodeId, colKey: string, dir: -1 | 1): void;
  resetTableColumnWidths(tableId: NodeId): void;
  setTableColumnWidth(tableId: NodeId, colKey: string, width: number): void;
  autoFitTableColumn(tableId: NodeId, colKey: string): void;
  cycleTableColumnAgg(tableId: NodeId, colKey: string): void;
  toggleTableSummaryRow(tableId: NodeId): void;
  setTableSort(tableId: NodeId, colKey: string, dir: 'asc' | 'desc'): void;
  commitTableSort(tableId: NodeId): void;
  clearTableSort(tableId: NodeId): void;
  insertTableRow(tableId: NodeId): void;
  getTableRowIds(reader: DocReader, tableId: NodeId): NodeId[];
  getSelectedTableRowIds(tableId: NodeId): NodeId[];
  insertTableRowRelative(
    tableId: NodeId,
    rowId: NodeId | undefined,
    mode: 'above' | 'below',
  ): void;
  insertTableRowAbove(tableId: NodeId, rowId?: NodeId): void;
  insertTableRowBelow(tableId: NodeId, rowId?: NodeId): void;
  duplicateSelectedTableRows(tableId: NodeId): void;
  deleteSelectedTableRows(tableId: NodeId): void;
  addTableColumn(
    tableId: NodeId,
    colKey: string,
    defaultValue?: unknown,
  ): boolean;
  deleteTableColumn(tableId: NodeId, colKey: string): boolean;
  exportActiveTable(formatOrId: string): void;
}

export function createTableController(
  deps: TableControllerDeps,
): TableController {
  const {
    storeSignal,
    delegatingViewState,
    settingsSignal,
    activeTableIdSignal,
    tableExportersSignal,
    ui,
    i18n,
    appendOutputLog,
  } = deps;
  const inferSchemaColumns = deps.inferSchemaColumns;
  const resolveSelectedNodeId = deps.resolveSelectedNodeId;
  const markInteracted = deps.markInteracted;
  const revealNode = deps.revealNode;
  const getActiveTab = deps.getActiveTab;

  function buildTableInfo(tableId: NodeId): ActiveTableInfo | null {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return null;
    const config = delegatingViewState.getTableConfig(tableId) ?? {};
    const kind = detectAnyTabularKind(reader, tableId);
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const showSummaryRow =
      config.showSummaryRow ?? settingsSignal.peek().showTableSummaryRow;
    const meta = buildJsonDataTableMeta(reader, tableId, {
      config,
      viewState: delegatingViewState,
      includeSummaryRow: showSummaryRow,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const hiddenSet = new Set(config.hiddenColumns ?? []);
    const widths = config.columnWidths;
    const columns: ActiveTableColumnInfo[] = [];
    const seen = new Set<string>();
    const addColumn = (key: string, title: string, hidden: boolean): void => {
      if (seen.has(key)) return;
      seen.add(key);
      const rawWidth =
        widths !== undefined &&
        Object.prototype.hasOwnProperty.call(widths, key)
          ? widths[key]
          : undefined;
      const width =
        typeof rawWidth === 'number' && Number.isFinite(rawWidth)
          ? rawWidth
          : undefined;
      columns.push({
        key,
        title,
        hidden,
        ...(width !== undefined ? { width } : {}),
      });
    };
    for (const column of meta.columns) {
      if (column.key === '_extra' || column.isExtra === true) continue;
      addColumn(
        column.key,
        column.title,
        hiddenSet.has(column.key),
      );
    }
    for (const hiddenKey of config.hiddenColumns ?? []) {
      if (hiddenKey === '_extra' || seen.has(hiddenKey)) continue;
      const hiddenTitle =
        hiddenKey === '$key'
          ? 'Key'
          : hiddenKey === '$index'
            ? '#'
            : hiddenKey === '$type'
              ? 'Type'
              : hiddenKey === '$value'
                ? 'Value'
                : hiddenKey === '$comment'
                  ? 'Comment'
                  : hiddenKey;
      addColumn(hiddenKey, hiddenTitle, true);
    }
    const rawTotal = isJsonArray(reader, tableId)
      ? reader.childCount(tableId)
      : isJsonObject(reader, tableId)
        ? Math.floor(reader.childCount(tableId) / 2)
        : meta.totalRows;
    return {
      tableId,
      tableLabel: computeJsonPath(reader, tableId),
      visibleRows: meta.rowIds.length,
      totalRows: rawTotal,
      filterQuery: config.filter?.query ?? '',
      ...(config.filter?.colKey !== undefined
        ? { filterColKey: config.filter.colKey }
        : {}),
      sort:
        config.sort !== undefined
          ? { colKey: config.sort.colKey, dir: config.sort.dir }
          : null,
      columns,
      showSummaryRow,
      flattenNestedPaths: config.flattenNestedPaths === true,
      supportsFlatten: kind === 'object-array' || kind === 'homogeneous-map',
    };
  }

  function getActiveTableInfo(): ActiveTableInfo | null {
    return deps.getActiveTableInfo();
  }

  function setTableFilter(tableId: NodeId, query: string): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        const { filter: _removed, ...rest } = prev;
        return rest;
      }
      const previousFilter = prev.filter;
      return {
        ...prev,
        filter: {
          ...(previousFilter?.colKey !== undefined
            ? { colKey: previousFilter.colKey }
            : {}),
          query,
          ...(previousFilter?.isJsonPath !== undefined
            ? { isJsonPath: previousFilter.isJsonPath }
            : {}),
        },
      };
    });
  }

  function setTableColumnFilter(
    tableId: NodeId,
    colKey: string | undefined,
    query: string,
  ): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      if (colKey === undefined && query.trim().length === 0) {
        const { filter: _removed, ...rest } = prev;
        return rest;
      }
      const previousFilter = prev.filter;
      return {
        ...prev,
        filter: {
          ...(colKey !== undefined ? { colKey } : {}),
          query,
          ...(previousFilter?.isJsonPath !== undefined
            ? { isJsonPath: previousFilter.isJsonPath }
            : {}),
        },
      };
    });
  }

  function toggleTableColumnHidden(tableId: NodeId, colKey: string): void {
    const config = delegatingViewState.getTableConfig(tableId);
    const hidden =
      config?.hiddenColumns !== undefined &&
      config.hiddenColumns.includes(colKey);
    if (hidden) {
      promoteExtraColumn(delegatingViewState, tableId, colKey);
    } else {
      hideTableColumn(delegatingViewState, tableId, colKey);
    }
  }

  function toggleTableFlattenNestedPaths(tableId: NodeId): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      if (prev.flattenNestedPaths === true) {
        const { flattenNestedPaths: _removed, ...rest } = prev;
        return rest;
      }
      return { ...prev, flattenNestedPaths: true };
    });
  }

  function reorderTableColumn(
    tableId: NodeId,
    colKey: string,
    toIndex: number,
  ): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    if (!Number.isInteger(toIndex)) return;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const visibleCols = meta.columns.filter(
      (column) => column.key !== '_extra' && column.isExtra !== true,
    );
    let pinnedCount = 0;
    for (const column of visibleCols) {
      if (column.pinned === 'left') pinnedCount += 1;
      else break;
    }
    const visibleKeys = visibleCols.map((column) => column.key);
    const fromIndex = visibleKeys.indexOf(colKey);
    if (
      fromIndex < pinnedCount ||
      fromIndex < 0 ||
      toIndex < pinnedCount ||
      toIndex >= visibleKeys.length ||
      toIndex === fromIndex
    ) {
      return;
    }
    const nextVisible = visibleKeys.slice();
    const [moved] = nextVisible.splice(fromIndex, 1);
    if (moved === undefined) return;
    nextVisible.splice(toIndex, 0, moved);
    const config = delegatingViewState.getTableConfig(tableId);
    const hiddenKeys: string[] = [];
    const seen = new Set<string>(nextVisible);
    const appendHidden = (key: string): void => {
      if (key === '_extra' || seen.has(key)) return;
      seen.add(key);
      hiddenKeys.push(key);
    };
    if (config?.columnOrder !== undefined) {
      for (const key of config.columnOrder) appendHidden(key);
    }
    if (config?.hiddenColumns !== undefined) {
      for (const key of config.hiddenColumns) appendHidden(key);
    }
    reorderTableColumns(delegatingViewState, tableId, [
      ...nextVisible,
      ...hiddenKeys,
    ]);
  }

  function moveTableColumn(tableId: NodeId, colKey: string, dir: -1 | 1): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const visibleCols = meta.columns.filter(
      (column) => column.key !== '_extra' && column.isExtra !== true,
    );
    let pinnedCount = 0;
    for (const column of visibleCols) {
      if (column.pinned === 'left') pinnedCount += 1;
      else break;
    }
    const keys = visibleCols.map((column) => column.key);
    const index = keys.indexOf(colKey);
    if (index < 0 || index < pinnedCount) return;
    const targetIndex = index + dir;
    if (targetIndex < pinnedCount || targetIndex >= keys.length) return;
    reorderTableColumn(tableId, colKey, targetIndex);
  }

  function resetTableColumnWidths(tableId: NodeId): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const { columnWidths: _removed, ...rest } = prev;
      return rest;
    });
  }

  function setTableColumnWidth(
    tableId: NodeId,
    colKey: string,
    width: number,
  ): void {
    if (!Number.isFinite(width) || width <= 0) return;
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const nextWidths: Record<string, number> = {};
      const previous = prev.columnWidths;
      if (previous !== undefined) {
        for (const key of Object.keys(previous)) {
          const value = previous[key];
          if (typeof value === 'number' && Number.isFinite(value)) {
            defineRecordValue(nextWidths, key, value);
          }
        }
      }
      defineRecordValue(nextWidths, colKey, width);
      return { ...prev, columnWidths: nextWidths };
    });
  }

  function autoFitTableColumn(tableId: NodeId, colKey: string): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const column = meta.columns.find((entry) => entry.key === colKey);
    let maxChars = (column?.title ?? colKey).length;
    const rowLimit = Math.min(meta.rowIds.length, 200);
    for (let i = 0; i < rowLimit; i++) {
      const rowId = meta.rowIds[i];
      if (rowId === undefined) continue;
      const text = meta.getCellText?.(rowId, colKey) ?? '';
      if (text.length > maxChars) maxChars = text.length;
    }
    const width = Math.max(64, Math.min(420, Math.ceil(maxChars * 7.2 + 18)));
    setTableColumnWidth(tableId, colKey, width);
  }

  function cycleTableColumnAgg(tableId: NodeId, colKey: string): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const config = delegatingViewState.getTableConfig(tableId);
    const aggregations = config?.columnAggregations;
    const configured =
      aggregations !== undefined &&
      Object.prototype.hasOwnProperty.call(aggregations, colKey)
        ? aggregations[colKey]
        : undefined;
    const defaultMode = defaultColumnAggMode(
      reader,
      meta.rowIds,
      colKey,
      isJsonObject(reader, tableId),
    );
    const currentMode: TableAggMode = configured ?? defaultMode;
    let nonEmpty = 0;
    let numeric = 0;
    const sampleRows = Math.min(meta.rowIds.length, 32);
    for (let i = 0; i < sampleRows; i++) {
      const rowId = meta.rowIds[i];
      if (rowId === undefined) continue;
      const cellId = meta.getCellNodeId?.(rowId, colKey);
      if (cellId === undefined || cellId === NONE_ID || !reader.exists(cellId)) {
        continue;
      }
      if (reader.kind(cellId) !== NodeKind.Scalar) {
        nonEmpty++;
        continue;
      }
      const sub = reader.subKind(cellId);
      if (sub === ScalarSubKind.Null) continue;
      if (sub === ScalarSubKind.String && reader.rawText(cellId) === '""') {
        continue;
      }
      nonEmpty++;
      if (sub === ScalarSubKind.Number || sub === ScalarSubKind.BigInt) {
        numeric++;
      }
    }
    const numericColumn = nonEmpty > 0 && numeric / nonEmpty >= 0.7;
    const nextMode = cycleTableAggMode(currentMode, numericColumn);
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const nextAgg: Record<string, TableAggMode> = {};
      const previous = prev.columnAggregations;
      if (previous !== undefined) {
        for (const key of Object.keys(previous)) {
          const value = previous[key];
          if (value !== undefined) defineRecordValue(nextAgg, key, value);
        }
      }
      defineRecordValue(nextAgg, colKey, nextMode);
      return { ...prev, columnAggregations: nextAgg };
    });
  }

  function toggleTableSummaryRow(tableId: NodeId): void {
    const defaultShow = settingsSignal.peek().showTableSummaryRow;
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const current = prev.showSummaryRow ?? defaultShow;
      return { ...prev, showSummaryRow: !current };
    });
  }

  function setTableSort(
    tableId: NodeId,
    colKey: string,
    dir: 'asc' | 'desc',
  ): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => ({
      ...prev,
      sort: { colKey, dir },
    }));
  }

  function commitTableSort(tableId: NodeId): void {
    const store = storeSignal.peek();
    const schemaColumns = inferSchemaColumns(store.reader, tableId);
    const tx = buildCommitTableSortTransaction(store, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    if (tx !== null) store.dispatch(tx);
  }

  function clearTableSort(tableId: NodeId): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const { sort: _removed, ...rest } = prev;
      return rest;
    });
  }

  function insertTableRow(tableId: NodeId): void {
    markInteracted();
    const store = storeSignal.peek();
    const result = buildInsertTableRowTransaction(store, tableId);
    if (result === null) return;
    store.dispatch(result.tx);
    revealNode(result.firstCellId);
  }

  function getTableRowIds(reader: DocReader, tableId: NodeId): NodeId[] {
    if (isJsonArray(reader, tableId)) return childIdsOf(reader, tableId);
    if (isJsonObject(reader, tableId)) {
      return mappingPairsOf(reader, tableId).map((pair) => pair.valueId);
    }
    return [];
  }

  function getSelectedTableRowIds(tableId: NodeId): NodeId[] {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (
      tableId === NONE_ID ||
      !reader.exists(tableId) ||
      (!isJsonArray(reader, tableId) && !isJsonObject(reader, tableId))
    ) {
      return [];
    }
    const selection = store.selection.peek();
    const result: NodeId[] = [];
    const seen = new Set<NodeId>();
    const add = (id: NodeId): void => {
      if (id === NONE_ID || !reader.exists(id) || seen.has(id)) return;
      seen.add(id);
      result.push(id);
    };
    if (selection?.type === 'cells' && selection.containerId === tableId) {
      const schemaColumns = inferSchemaColumns(reader, tableId);
      const projected = buildProjectedTableModel(
        reader,
        tableId,
        undefined,
        {
          viewState: delegatingViewState,
          ...(schemaColumns !== undefined ? { schemaColumns } : {}),
        },
      );
      const projectedRows = projected.rowIds;
      const anchorIdx = projectedRows.indexOf(selection.anchor.rowId);
      const focusIdx = projectedRows.indexOf(selection.focus.rowId);
      if (anchorIdx >= 0 && focusIdx >= 0) {
        const min = Math.min(anchorIdx, focusIdx);
        const max = Math.max(anchorIdx, focusIdx);
        for (let i = min; i <= max; i++) {
          const rowId = projectedRows[i];
          if (rowId !== undefined) add(rowId);
        }
      } else {
        add(selection.anchor.rowId);
        add(selection.focus.rowId);
      }
      return result;
    }
    const candidates: readonly NodeId[] =
      selection?.type === 'nodes'
        ? selection.nodeIds
        : (() => {
            const single = resolveSelectedNodeId(selection);
            return single !== null ? [single] : [];
          })();
    for (const candidate of candidates) {
      if (candidate === NONE_ID || !reader.exists(candidate)) continue;
      let current = candidate;
      let guard = 0;
      while (
        current !== NONE_ID &&
        current !== tableId &&
        guard++ < 64
      ) {
        const parent = reader.parent(current);
        if (parent === tableId) {
          if (
            isJsonObject(reader, tableId) &&
            (reader.flags(current) & FLAG_IS_KEY) !== 0
          ) {
            const val = reader.nextSibling(current);
            if (val !== NONE_ID) add(val);
          } else {
            add(current);
          }
          break;
        }
        current = parent;
      }
    }
    return result;
  }

  function insertTableRowRelative(
    tableId: NodeId,
    rowId: NodeId | undefined,
    mode: 'above' | 'below',
  ): void {
    markInteracted();
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    const rows = getTableRowIds(reader, tableId);
    let targetRowId: NodeId | undefined = rowId;
    if (targetRowId === undefined) {
      targetRowId = getSelectedTableRowIds(tableId)[0];
    }
    let afterRowId: NodeId | undefined;
    let insertAtStart = false;
    if (
      targetRowId !== undefined &&
      targetRowId !== NONE_ID &&
      reader.exists(targetRowId)
    ) {
      if (mode === 'below') {
        afterRowId = targetRowId;
      } else {
        const idx = rows.indexOf(targetRowId);
        if (idx > 0) {
          afterRowId = rows[idx - 1];
        } else {
          insertAtStart = true;
        }
      }
    }
    const result = buildInsertTableRowTransaction(
      store,
      tableId,
      afterRowId !== undefined ? { afterRowId } : undefined,
    );
    if (result === null) return;
    let tx = result.tx;
    if (insertAtStart) {
      tx = {
        ...tx,
        steps: tx.steps.map((step) =>
          step.type === 'SpliceChildren' ? { ...step, index: 0 } : step,
        ),
      };
    }
    store.dispatch(tx);
    revealNode(result.firstCellId);
  }

  function insertTableRowAbove(tableId: NodeId, rowId?: NodeId): void {
    insertTableRowRelative(tableId, rowId, 'above');
  }

  function insertTableRowBelow(tableId: NodeId, rowId?: NodeId): void {
    insertTableRowRelative(tableId, rowId, 'below');
  }

  function duplicateSelectedTableRows(tableId: NodeId): void {
    markInteracted();
    const store = storeSignal.peek();
    const rowIds = getSelectedTableRowIds(tableId);
    if (rowIds.length === 0) return;
    const tx = buildDuplicateTableRowsTransaction(store, tableId, rowIds);
    if (tx !== null) store.dispatch(tx);
  }

  function deleteSelectedTableRows(tableId: NodeId): void {
    markInteracted();
    const store = storeSignal.peek();
    const rowIds = getSelectedTableRowIds(tableId);
    if (rowIds.length === 0) return;
    const tx = buildDiscreteRowDeleteTransaction(store, tableId, rowIds);
    if (tx !== null) store.dispatch(tx);
  }

  function addTableColumn(
    tableId: NodeId,
    colKey: string,
    defaultValue?: unknown,
  ): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const tx = buildAddTableColumnTransaction(
      store,
      tableId,
      colKey,
      { defaultValue: defaultValue ?? null, viewState: delegatingViewState },
    );
    if (tx === null) return false;
    store.dispatch(tx);
    return true;
  }

  function deleteTableColumn(tableId: NodeId, colKey: string): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const tx = buildDeleteTableColumnTransaction(
      store,
      tableId,
      colKey,
      { viewState: delegatingViewState },
    );
    if (tx === null) return false;
    store.dispatch(tx);
    return true;
  }

  function exportActiveTable(formatOrId: string): void {
    const tableId = activeTableIdSignal.peek();
    if (tableId === null) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? 'No active table to export'
          : '没有可导出的表格',
        { hue: 'amber' },
      );
      return;
    }
    const needle = formatOrId.trim().toLowerCase();
    const exporters = tableExportersSignal.peek();
    const exporter =
      exporters.find((entry) => entry.id === formatOrId) ??
      exporters.find((entry) => {
        const idLower = entry.id.toLowerCase();
        const extLower = entry.extension.toLowerCase();
        return (
          idLower.endsWith(`.${needle}`) ||
          extLower.replace(/^\./, '') === needle ||
          (needle === 'markdown' && extLower === '.md')
        );
      });
    if (exporter === undefined) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? `Table exporter "${formatOrId}" is unavailable`
          : `表格导出器 "${formatOrId}" 不可用`,
        { hue: 'amber' },
      );
      return;
    }
    const store = storeSignal.peek();
    const schemaColumns = inferSchemaColumns(store.reader, tableId);
    const meta = buildJsonDataTableMeta(store.reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const output = exporter.exportTable({
      reader: store.reader,
      tableId,
      columns: meta.columns.map((column) => ({
        key: column.key,
        title: column.title,
      })),
      rowIds: meta.rowIds,
      ...(meta.getCellNodeId !== undefined
        ? { getCellNodeId: meta.getCellNodeId }
        : {}),
      ...(meta.getCellText !== undefined
        ? { getCellText: meta.getCellText }
        : {}),
      ...(meta.isGhostCell !== undefined
        ? { isGhostCell: meta.isGhostCell }
        : {}),
    });
    const extension = exporter.extension.replace(/^\./, '');
    const activeName =
      getActiveTab()?.session.fileName.replace(/\.[^.]+$/, '') || 'table';
    const fileName =
      extension.length > 0 ? `${activeName}.${extension}` : activeName;
    if (output instanceof Uint8Array) {
      downloadBytesFile(fileName, output, exporter.mimeType);
    } else {
      downloadTextFile(fileName, output, exporter.mimeType);
    }
    const label =
      typeof exporter.label === 'function' ? exporter.label() : exporter.label;
    const notifyMessage =
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Exported ${label}: ${fileName}`
        : `已导出 ${label}: ${fileName}`;
    ui.notify(notifyMessage, { hue: 'green' });
    appendOutputLog('export', 'info', notifyMessage);
  }

  return {
    buildTableInfo,
    getActiveTableInfo,
    setTableFilter,
    setTableColumnFilter,
    toggleTableColumnHidden,
    toggleTableFlattenNestedPaths,
    reorderTableColumn,
    moveTableColumn,
    resetTableColumnWidths,
    setTableColumnWidth,
    autoFitTableColumn,
    cycleTableColumnAgg,
    toggleTableSummaryRow,
    setTableSort,
    commitTableSort,
    clearTableSort,
    insertTableRow,
    getTableRowIds,
    getSelectedTableRowIds,
    insertTableRowRelative,
    insertTableRowAbove,
    insertTableRowBelow,
    duplicateSelectedTableRows,
    deleteSelectedTableRows,
    addTableColumn,
    deleteTableColumn,
    exportActiveTable,
  };
}
