import type { NodeId } from '@typetree/core';
import type {
  DataTableMeta,
  HueRef,
  Rect,
  Size,
  TableColumnDef,
  TextAlign,
} from '../contracts.js';
import type { TextMeasurer } from './measure.js';
import { CELL_PAD_X, DEFAULT_LINE_HEIGHT, MICRO_GUTTER } from './measure.js';

// ---------------------------------------------------------------------------
// DataTable constants
// ---------------------------------------------------------------------------

export const TABLE_HEADER_HEIGHT = 20;
export const TABLE_ROW_HEIGHT = DEFAULT_LINE_HEIGHT; // 18
export const TABLE_DRILLDOWN_HEIGHT = 20;
export const TABLE_MIN_COL_WIDTH = 48;
export const TABLE_MAX_COL_WIDTH = 260;
export const TABLE_MANUAL_MAX_COL_WIDTH = 640;
export const TABLE_EXTRA_COL_WIDTH = 42;
export const TABLE_EXTRA_COL_KEY = '_extra';
export const TABLE_DEFAULT_MAX_PREVIEW_ROWS = 50;
export const TABLE_FOOTER_HEIGHT = DEFAULT_LINE_HEIGHT;
export const TABLE_VIRTUALIZE_ROW_THRESHOLD = 120;
export const TABLE_AUTO_WIDTH_SAMPLE_ROWS = 64;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function shiftRect(rect: Rect, dx: number, dy: number): Rect {
  return { x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height };
}

// ---------------------------------------------------------------------------
// Virtual sticky helper
// ---------------------------------------------------------------------------

export function computeVirtualStickyY(
  camY: number,
  rowTop: number,
  rowBottom: number,
  labelHeight: number,
  topInset = 0,
): number {
  const desired = camY + topInset;
  const min = rowTop;
  const max = Math.max(rowTop, rowBottom - labelHeight);
  if (desired < min) return min;
  if (desired > max) return max;
  return desired;
}

export function computeVirtualStickyX(
  camX: number,
  colLeft: number,
  colRight: number,
  stickyWidth: number,
  leftInset = 0,
): number {
  const desired = camX + leftInset;
  const min = colLeft;
  const max = Math.max(colLeft, colRight - stickyWidth);
  if (desired < min) return min;
  if (desired > max) return max;
  return desired;
}

// ---------------------------------------------------------------------------
// KV Grid
// ---------------------------------------------------------------------------

export interface KvPairInput {
  readonly keyId: NodeId;
  readonly keySize: Size;
  readonly valueId?: NodeId;
  readonly valueSize?: Size;
}

export interface KvGridOptions {
  readonly originX?: number;
  readonly originY?: number;
  readonly gutterX?: number; // default MICRO_GUTTER (1)
  readonly gutterY?: number; // default MICRO_GUTTER (1)
  readonly minKeyWidth?: number; // default 0
}

export interface KvGridRowLayout {
  readonly rowIndex: number;
  readonly keyId: NodeId;
  readonly keyRect: Rect; // width = keyColWidth, height = rowHeight (spans full value height!)
  readonly keyLabelHeight: number; // intrinsic key height for virtual sticky
  readonly valueId?: NodeId;
  readonly valueRect?: Rect;
  readonly rowTop: number;
  readonly rowBottom: number;
}

export interface KvGridResult {
  readonly width: number;
  readonly height: number;
  readonly keyColWidth: number;
  readonly valueColWidth: number;
  readonly rows: readonly KvGridRowLayout[];
}

export function layoutKvGrid(
  pairs: readonly KvPairInput[],
  options?: KvGridOptions,
): KvGridResult {
  if (pairs.length === 0) {
    return { width: 0, height: 0, keyColWidth: 0, valueColWidth: 0, rows: [] };
  }

  const originX = options?.originX ?? 0;
  const originY = options?.originY ?? 0;
  const gutterX = options?.gutterX ?? MICRO_GUTTER;
  const gutterY = options?.gutterY ?? MICRO_GUTTER;
  const minKeyWidth = options?.minKeyWidth ?? 0;

  let keyColWidth = minKeyWidth;
  let valueColWidth = 0;
  let hasAnyValue = false;
  for (const pair of pairs) {
    if (pair.keySize.width > keyColWidth) keyColWidth = pair.keySize.width;
    const valueWidth = pair.valueSize?.width ?? 0;
    if (valueWidth > valueColWidth) valueColWidth = valueWidth;
    if (pair.valueId !== undefined && pair.valueSize !== undefined) {
      hasAnyValue = true;
    }
  }

  const rows: KvGridRowLayout[] = [];
  let y = originY;
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    if (pair === undefined) continue;
    const rowHeight = Math.max(pair.keySize.height, pair.valueSize?.height ?? 0);
    const keyRect: Rect = {
      x: originX,
      y,
      width: keyColWidth,
      height: rowHeight,
    };

    let valueRect: Rect | undefined;
    if (pair.valueId !== undefined && pair.valueSize !== undefined) {
      valueRect = {
        x: originX + keyColWidth + gutterX,
        y,
        width: pair.valueSize.width,
        height: pair.valueSize.height,
      };
    }

    const rowTop = y;
    const rowBottom = y + rowHeight;

    const row: KvGridRowLayout = {
      rowIndex: i,
      keyId: pair.keyId,
      keyRect,
      keyLabelHeight: pair.keySize.height,
      ...(pair.valueId !== undefined ? { valueId: pair.valueId } : {}),
      ...(valueRect !== undefined ? { valueRect } : {}),
      rowTop,
      rowBottom,
    };
    rows.push(row);

    y += rowHeight + gutterY;
  }

  const width = hasAnyValue ? keyColWidth + gutterX + valueColWidth : keyColWidth;
  const height = rows.length > 0 ? y - originY - gutterY : 0;

  return {
    width,
    height,
    keyColWidth,
    valueColWidth,
    rows,
  };
}

// ---------------------------------------------------------------------------
// Matrix Grid
// ---------------------------------------------------------------------------

export interface LayoutChildInput {
  readonly nodeId: NodeId;
  readonly size: Size;
  readonly isError?: boolean;
}

export interface MatrixGridOptions {
  readonly columns: number;
  readonly originX?: number;
  readonly originY?: number;
  readonly gutterX?: number; // default MICRO_GUTTER (1)
  readonly gutterY?: number; // default MICRO_GUTTER (1)
  readonly minColWidths?: readonly number[];
}

export interface MatrixCellPlacement {
  readonly nodeId: NodeId;
  readonly index: number;
  readonly row: number;
  readonly col: number;
  readonly rect: Rect; // { x: colX[col], y: rowY[row], width: colWidths[col], height: rowHeights[row] }
  readonly intrinsicSize: Size;
}

export interface MatrixGridResult {
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly rows: number;
  readonly colWidths: readonly number[];
  readonly colX: readonly number[];
  readonly rowHeights: readonly number[];
  readonly rowY: readonly number[];
  readonly cells: readonly MatrixCellPlacement[];
}

export function layoutMatrixGrid(
  items: readonly LayoutChildInput[],
  options: MatrixGridOptions,
): MatrixGridResult {
  const cols = Math.max(
    1,
    Math.floor(Number.isFinite(options.columns) ? options.columns : 1),
  );

  if (items.length === 0) {
    return {
      width: 0,
      height: 0,
      columns: cols,
      rows: 0,
      colWidths: [],
      colX: [],
      rowHeights: [],
      rowY: [],
      cells: [],
    };
  }

  const originX = options.originX ?? 0;
  const originY = options.originY ?? 0;
  const gutterX = options.gutterX ?? MICRO_GUTTER;
  const gutterY = options.gutterY ?? MICRO_GUTTER;

  const activeCols = Math.min(cols, items.length);
  const rowCount = Math.ceil(items.length / cols);

  const colWidths: number[] = new Array<number>(activeCols).fill(0);
  const rowHeights: number[] = new Array<number>(rowCount).fill(0);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const row = Math.floor(i / cols);
    const col = i % cols;
    const currentColWidth = colWidths[col] ?? 0;
    if (item.size.width > currentColWidth) colWidths[col] = item.size.width;
    const currentRowHeight = rowHeights[row] ?? 0;
    if (item.size.height > currentRowHeight) rowHeights[row] = item.size.height;
  }

  if (options.minColWidths !== undefined) {
    for (let c = 0; c < activeCols; c++) {
      const minW = options.minColWidths[c];
      if (minW !== undefined && Number.isFinite(minW) && minW > (colWidths[c] ?? 0)) {
        colWidths[c] = minW;
      }
    }
  }

  const colX: number[] = new Array<number>(activeCols);
  let cursorX = originX;
  for (let c = 0; c < activeCols; c++) {
    colX[c] = cursorX;
    cursorX += (colWidths[c] ?? 0) + gutterX;
  }

  const rowY: number[] = new Array<number>(rowCount);
  let cursorY = originY;
  for (let r = 0; r < rowCount; r++) {
    rowY[r] = cursorY;
    cursorY += (rowHeights[r] ?? 0) + gutterY;
  }

  let sumColWidths = 0;
  for (let c = 0; c < activeCols; c++) sumColWidths += colWidths[c] ?? 0;
  let sumRowHeights = 0;
  for (let r = 0; r < rowCount; r++) sumRowHeights += rowHeights[r] ?? 0;

  const width = sumColWidths + (activeCols - 1) * gutterX;
  const height = sumRowHeights + (rowCount - 1) * gutterY;

  const cells: MatrixCellPlacement[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const row = Math.floor(i / cols);
    const col = i % cols;
    const cellWidth = colWidths[col] ?? 0;
    const cellHeight = rowHeights[row] ?? 0;
    const rect: Rect = {
      x: colX[col] ?? originX,
      y: rowY[row] ?? originY,
      width: cellWidth,
      height: cellHeight,
    };
    cells.push({
      nodeId: item.nodeId,
      index: i,
      row,
      col,
      rect,
      intrinsicSize: item.size,
    });
  }

  return {
    width,
    height,
    columns: activeCols,
    rows: rowCount,
    colWidths,
    colX,
    rowHeights,
    rowY,
    cells,
  };
}

// ---------------------------------------------------------------------------
// Data Table
// ---------------------------------------------------------------------------

export interface DataTableOptions {
  readonly originX?: number;
  readonly originY?: number;
  readonly gutterX?: number; // default MICRO_GUTTER (1)
  readonly gutterY?: number; // default MICRO_GUTTER (1)
  readonly headerHeight?: number; // default TABLE_HEADER_HEIGHT (20)
  readonly rowHeight?: number; // default TABLE_ROW_HEIGHT (18)
  readonly drillDownHeight?: number; // default TABLE_DRILLDOWN_HEIGHT (20)
  readonly footerHeight?: number; // default TABLE_FOOTER_HEIGHT (18)
}

export interface TableHeaderLayout {
  readonly colIndex: number;
  readonly colKey: string;
  readonly title: string;
  readonly rect: Rect;
  readonly align: TextAlign;
  readonly isExtra: boolean;
  readonly sortDir?: 'asc' | 'desc';
}

export interface TableCellLayout {
  readonly rowIndex: number;
  readonly colIndex: number;
  readonly rowId: NodeId;
  readonly colKey: string;
  readonly cellNodeId?: NodeId;
  readonly text: string;
  readonly align: TextAlign;
  readonly isGhost: boolean;
  readonly isExtra: boolean;
  readonly extraCount?: number;
  readonly rect: Rect;
}

export interface TableExtraBadgeLayout {
  readonly rowId: NodeId;
  readonly rowIndex: number;
  readonly count: number;
  readonly label: string;
  readonly rect: Rect;
}

export interface TableFooterCellLayout {
  readonly colIndex: number;
  readonly colKey: string;
  readonly text: string;
  readonly align: TextAlign;
  readonly hue?: HueRef;
  readonly tooltip?: string;
  readonly rect: Rect;
}

export interface DataTableLayoutResult {
  readonly tableId: NodeId;
  readonly rect: Rect;
  readonly width: number;
  readonly height: number;
  readonly columns: readonly TableColumnDef[];
  readonly colWidths: readonly number[];
  readonly colX: readonly number[];
  readonly headerHeight: number;
  readonly rowHeight: number;
  readonly gutterX: number;
  readonly gutterY: number;
  readonly headers: readonly TableHeaderLayout[];
  readonly rows: readonly NodeId[];
  readonly rowY: readonly number[];
  readonly cells: readonly TableCellLayout[];
  readonly cellRects: ReadonlyMap<NodeId, ReadonlyMap<string, Rect>>;
  readonly cellIndex: ReadonlyMap<NodeId, ReadonlyMap<string, TableCellLayout>>;
  readonly extraBadges: readonly TableExtraBadgeLayout[];
  readonly drillDownRect?: Rect;
  readonly drillDownLabel?: string;
  readonly totalRows: number;
  readonly visibleRowCount: number;
  readonly rowsStartY: number;
  readonly rowStepY: number;
  readonly rowIndexMap: ReadonlyMap<NodeId, number>;
  readonly colIndexMap: ReadonlyMap<string, number>;
  readonly meta: DataTableMeta;
  readonly virtualized: boolean;
  readonly footerRect?: Rect;
  readonly footerCells?: readonly TableFooterCellLayout[];
  getCellRect(rowId: NodeId, colKey: string): Rect | undefined;
}

function isExtraColumn(col: TableColumnDef): boolean {
  return col.isExtra === true || col.key === TABLE_EXTRA_COL_KEY;
}

export function resolveTableExtraCount(
  meta: DataTableMeta,
  rowId: NodeId,
): number {
  return meta.getExtraCount !== undefined
    ? meta.getExtraCount(rowId)
    : (meta.extraCounts?.get(rowId) ?? 0);
}

export function layoutDataTable(
  tableId: NodeId,
  meta: DataTableMeta,
  measurer: TextMeasurer,
  options?: DataTableOptions,
): DataTableLayoutResult {
  const originX = options?.originX ?? 0;
  const originY = options?.originY ?? 0;
  const gutterX = options?.gutterX ?? MICRO_GUTTER;
  const gutterY = options?.gutterY ?? MICRO_GUTTER;
  const headerHeight = options?.headerHeight ?? measurer.lineHeight + 2;
  const rowHeight = options?.rowHeight ?? measurer.lineHeight;
  const drillDownHeight = options?.drillDownHeight ?? measurer.lineHeight + 2;
  const footerHeight =
    options?.footerHeight ?? meta.footerHeight ?? measurer.lineHeight;

  const requestedPreview = meta.maxPreviewRows ?? TABLE_DEFAULT_MAX_PREVIEW_ROWS;
  const maxPreview =
    requestedPreview === Infinity
      ? meta.rowIds.length
      : Number.isFinite(requestedPreview)
        ? Math.max(0, Math.floor(requestedPreview))
        : 0;
  const visibleRows = meta.rowIds.slice(0, Math.min(meta.rowIds.length, maxPreview));

  // Columns: ensure extra column is present when needed and always rightmost.
  const rawColumns: TableColumnDef[] = [...meta.columns];
  const hasExistingExtra = rawColumns.some((col) => isExtraColumn(col));
  let hasExtraData = false;
  if (meta.hasExtraData === true) {
    hasExtraData = true;
  } else if (meta.hasExtraData === false) {
    hasExtraData = false;
  } else {
    if (meta.extraCounts !== undefined) {
      for (const count of meta.extraCounts.values()) {
        if (count > 0) {
          hasExtraData = true;
          break;
        }
      }
    }
    if (!hasExtraData && meta.getExtraCount !== undefined) {
      for (const rowId of visibleRows) {
        if (meta.getExtraCount(rowId) > 0) {
          hasExtraData = true;
          break;
        }
      }
    }
  }

  if (!hasExistingExtra && hasExtraData) {
    rawColumns.push({
      key: TABLE_EXTRA_COL_KEY,
      title: '+…',
      width: TABLE_EXTRA_COL_WIDTH,
      align: 'center',
      isExtra: true,
    });
  }

  const normalColumns: TableColumnDef[] = [];
  const extraColumns: TableColumnDef[] = [];
  for (const col of rawColumns) {
    if (isExtraColumn(col)) extraColumns.push(col);
    else normalColumns.push(col);
  }
  const columns: TableColumnDef[] = [...normalColumns, ...extraColumns];

  // Column widths.
  const colWidths: number[] = [];
  for (const col of columns) {
    if (isExtraColumn(col)) {
      colWidths.push(col.width ?? TABLE_EXTRA_COL_WIDTH);
      continue;
    }
    const minW = col.minWidth ?? TABLE_MIN_COL_WIDTH;
    if (col.width !== undefined) {
      const manualMaxW = Math.max(
        minW,
        col.maxWidth ?? TABLE_MANUAL_MAX_COL_WIDTH,
      );
      colWidths.push(clamp(col.width, minW, manualMaxW));
      continue;
    }
    const maxW = Math.max(minW, col.maxWidth ?? TABLE_MAX_COL_WIDTH);
    let measuredWidth =
      measurer.measure(col.title, true).width +
      CELL_PAD_X * 2 +
      (meta.sortKey === col.key ? 14 : 0);
    const footerCell = meta.footerSummary?.[col.key];
    if (footerCell !== undefined) {
      const footerWidth =
        measurer.measure(footerCell.text, true).width + CELL_PAD_X * 2;
      if (footerWidth > measuredWidth) measuredWidth = footerWidth;
    }
    const sampleCount = Math.min(
      visibleRows.length,
      TABLE_AUTO_WIDTH_SAMPLE_ROWS,
    );
    for (let i = 0; i < sampleCount; i++) {
      const rowId = visibleRows[i];
      if (rowId === undefined) continue;
      const text = meta.getCellText ? meta.getCellText(rowId, col.key) : '';
      const cellWidth = measurer.measure(text, true).width + CELL_PAD_X * 2;
      if (cellWidth > measuredWidth) measuredWidth = cellWidth;
    }
    colWidths.push(clamp(measuredWidth, minW, maxW));
  }

  // Column x coordinates.
  const colX: number[] = [];
  let cursorX = originX;
  for (let i = 0; i < columns.length; i++) {
    colX.push(cursorX);
    cursorX += (colWidths[i] ?? 0) + gutterX;
  }

  let sumColWidths = 0;
  for (const w of colWidths) sumColWidths += w;
  const totalWidth =
    columns.length > 0 ? sumColWidths + (columns.length - 1) * gutterX : 0;

  // Headers.
  const headers: TableHeaderLayout[] = [];
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col === undefined) continue;
    const sortDir = meta.sortKey === col.key ? meta.sortDir : undefined;
    const extraCol = isExtraColumn(col);
    headers.push({
      colIndex: i,
      colKey: col.key,
      title: col.title,
      rect: {
        x: colX[i] ?? originX,
        y: originY,
        width: colWidths[i] ?? 0,
        height: headerHeight,
      },
      align: col.align ?? (extraCol ? 'center' : 'left'),
      isExtra: extraCol,
      ...(sortDir !== undefined ? { sortDir } : {}),
    });
  }

  const colIndexMap = new Map<string, number>();
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col !== undefined) colIndexMap.set(col.key, i);
  }
  const rowIndexMap = new Map<NodeId, number>();
  for (let r = 0; r < visibleRows.length; r++) {
    const rowId = visibleRows[r];
    if (rowId !== undefined) rowIndexMap.set(rowId, r);
  }

  // Rows & cells.
  const rowStepY = rowHeight + gutterY;
  const rowsStartY = originY + headerHeight + gutterY;
  const virtualized = visibleRows.length > TABLE_VIRTUALIZE_ROW_THRESHOLD;
  const rowY: number[] = [];
  const cells: TableCellLayout[] = [];
  const cellRects = new Map<NodeId, ReadonlyMap<string, Rect>>();
  const cellIndex = new Map<NodeId, ReadonlyMap<string, TableCellLayout>>();
  const extraBadges: TableExtraBadgeLayout[] = [];
  let rows: readonly NodeId[];

  if (virtualized) {
    rows = visibleRows;
  } else {
    const materializedRows: NodeId[] = [];
    for (let r = 0; r < visibleRows.length; r++) {
      const rowId = visibleRows[r];
      if (rowId === undefined) continue;
      materializedRows.push(rowId);
      const y = rowsStartY + r * rowStepY;
      rowY.push(y);

      const rowRects = new Map<string, Rect>();
      const rowCells = new Map<string, TableCellLayout>();

      for (let c = 0; c < columns.length; c++) {
        const col = columns[c];
        if (col === undefined) continue;
        const rect: Rect = {
          x: colX[c] ?? originX,
          y,
          width: colWidths[c] ?? 0,
          height: rowHeight,
        };
        const extra = isExtraColumn(col);

        if (extra) {
          const count = resolveTableExtraCount(meta, rowId);
          const text = count > 0 ? `+${count}` : '';
          const cell: TableCellLayout = {
            rowIndex: r,
            colIndex: c,
            rowId,
            colKey: col.key,
            text,
            align: col.align ?? 'center',
            isGhost: false,
            isExtra: true,
            ...(count > 0 ? { extraCount: count } : {}),
            rect,
          };
          cells.push(cell);
          rowRects.set(col.key, rect);
          rowCells.set(col.key, cell);
          if (count > 0) {
            extraBadges.push({
              rowId,
              rowIndex: r,
              count,
              label: `+${count}`,
              rect,
            });
          }
        } else {
          const cellNodeId = meta.getCellNodeId?.(rowId, col.key);
          const isGhost =
            meta.isGhostCell !== undefined
              ? meta.isGhostCell(rowId, col.key)
              : meta.getCellNodeId !== undefined
                ? cellNodeId === undefined
                : false;
          const text = meta.getCellText ? meta.getCellText(rowId, col.key) : '';
          const cell: TableCellLayout = {
            rowIndex: r,
            colIndex: c,
            rowId,
            colKey: col.key,
            ...(cellNodeId !== undefined ? { cellNodeId } : {}),
            text,
            align: col.align ?? 'left',
            isGhost,
            isExtra: false,
            rect,
          };
          cells.push(cell);
          rowRects.set(col.key, rect);
          rowCells.set(col.key, cell);
        }
      }

      if (rowCells.size > 0) {
        cellRects.set(rowId, rowRects);
        cellIndex.set(rowId, rowCells);
      }
    }
    rows = materializedRows;
  }

  const getCellRect = (rowId: NodeId, colKey: string): Rect | undefined => {
    const r = rowIndexMap.get(rowId);
    const c = colIndexMap.get(colKey);
    if (r === undefined || c === undefined) return undefined;
    const x = colX[c];
    const width = colWidths[c];
    if (x === undefined || width === undefined) return undefined;
    return {
      x,
      y: rowsStartY + r * rowStepY,
      width,
      height: rowHeight,
    };
  };

  const lastDataBottom =
    visibleRows.length > 0
      ? rowsStartY + (visibleRows.length - 1) * rowStepY + rowHeight
      : originY + headerHeight;

  // Footer summary row.
  const hasFooterSummary =
    meta.footerSummary !== undefined &&
    Object.keys(meta.footerSummary).length > 0 &&
    columns.length > 0;
  let footerRect: Rect | undefined;
  let footerCells: TableFooterCellLayout[] | undefined;
  if (hasFooterSummary) {
    const footerY = lastDataBottom + gutterY;
    footerRect = {
      x: originX,
      y: footerY,
      width: totalWidth,
      height: footerHeight,
    };
    footerCells = [];
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i];
      if (col === undefined) continue;
      const entry = meta.footerSummary?.[col.key];
      const extraCol = isExtraColumn(col);
      footerCells.push({
        colIndex: i,
        colKey: col.key,
        text: entry?.text ?? '',
        align: entry?.align ?? col.align ?? (extraCol ? 'center' : 'left'),
        ...(entry?.hue !== undefined ? { hue: entry.hue } : {}),
        ...(entry?.tooltip !== undefined ? { tooltip: entry.tooltip } : {}),
        rect: {
          x: colX[i] ?? originX,
          y: footerY,
          width: colWidths[i] ?? 0,
          height: footerHeight,
        },
      });
    }
  }

  // Drill-down bar.
  const hasDrillDown =
    meta.totalRows > maxPreview || meta.totalRows > visibleRows.length;
  let drillDownRect: Rect | undefined;
  let drillDownLabel: string | undefined;
  if (hasDrillDown) {
    const drillY =
      footerRect !== undefined
        ? footerRect.y + footerRect.height + gutterY
        : lastDataBottom + gutterY;
    drillDownRect = {
      x: originX,
      y: drillY,
      width: totalWidth,
      height: drillDownHeight,
    };
    const moreCount = Math.max(0, meta.totalRows - visibleRows.length);
    drillDownLabel = `▸ Focus (${meta.totalRows} rows, +${moreCount} more)`;
  }

  let totalHeight: number;
  if (drillDownRect !== undefined) {
    totalHeight = drillDownRect.y + drillDownRect.height - originY;
  } else if (footerRect !== undefined) {
    totalHeight = footerRect.y + footerRect.height - originY;
  } else if (visibleRows.length > 0) {
    totalHeight = lastDataBottom - originY;
  } else {
    totalHeight = columns.length > 0 ? headerHeight : 0;
  }

  return {
    tableId,
    rect: { x: originX, y: originY, width: totalWidth, height: totalHeight },
    width: totalWidth,
    height: totalHeight,
    columns,
    colWidths,
    colX,
    headerHeight,
    rowHeight,
    gutterX,
    gutterY,
    headers,
    rows,
    rowY,
    cells,
    cellRects,
    cellIndex,
    extraBadges,
    ...(drillDownRect !== undefined ? { drillDownRect } : {}),
    ...(drillDownLabel !== undefined ? { drillDownLabel } : {}),
    totalRows: meta.totalRows,
    visibleRowCount: visibleRows.length,
    rowsStartY,
    rowStepY,
    rowIndexMap,
    colIndexMap,
    meta,
    virtualized,
    ...(footerRect !== undefined ? { footerRect } : {}),
    ...(footerCells !== undefined ? { footerCells } : {}),
    getCellRect,
  };
}

export function translateDataTableLayout(
  table: DataTableLayoutResult,
  dx: number,
  dy: number,
): DataTableLayoutResult {
  if (dx === 0 && dy === 0) return table;

  const headers = table.headers.map((header) => ({
    ...header,
    rect: shiftRect(header.rect, dx, dy),
  }));
  const colX = table.colX.map((x) => x + dx);
  const rowsStartY = table.rowsStartY + dy;

  const footerRect =
    table.footerRect !== undefined
      ? shiftRect(table.footerRect, dx, dy)
      : undefined;
  const footerCells = table.footerCells?.map((cell) => ({
    ...cell,
    rect: shiftRect(cell.rect, dx, dy),
  }));

  const getCellRect = (rowId: NodeId, colKey: string): Rect | undefined => {
    const r = table.rowIndexMap.get(rowId);
    const c = table.colIndexMap.get(colKey);
    if (r === undefined || c === undefined) return undefined;
    const x = colX[c];
    const width = table.colWidths[c];
    if (x === undefined || width === undefined) return undefined;
    return {
      x,
      y: rowsStartY + r * table.rowStepY,
      width,
      height: table.rowHeight,
    };
  };

  let rowY: readonly number[];
  let cells: readonly TableCellLayout[];
  let cellRects: ReadonlyMap<NodeId, ReadonlyMap<string, Rect>>;
  let cellIndex: ReadonlyMap<NodeId, ReadonlyMap<string, TableCellLayout>>;
  let extraBadges: readonly TableExtraBadgeLayout[];

  if (table.virtualized || table.cells.length === 0) {
    rowY =
      table.rowY.length > 0 ? table.rowY.map((y) => y + dy) : table.rowY;
    cells = table.cells;
    cellRects = table.cellRects;
    cellIndex = table.cellIndex;
    extraBadges = table.extraBadges;
  } else {
    rowY = table.rowY.map((y) => y + dy);
    cells = table.cells.map((cell) => ({
      ...cell,
      rect: shiftRect(cell.rect, dx, dy),
    }));
    extraBadges = table.extraBadges.map((badge) => ({
      ...badge,
      rect: shiftRect(badge.rect, dx, dy),
    }));

    const shiftedCellRects = new Map<NodeId, Map<string, Rect>>();
    const shiftedCellIndex = new Map<NodeId, Map<string, TableCellLayout>>();
    for (const cell of cells) {
      let rowRects = shiftedCellRects.get(cell.rowId);
      if (rowRects === undefined) {
        rowRects = new Map<string, Rect>();
        shiftedCellRects.set(cell.rowId, rowRects);
      }
      rowRects.set(cell.colKey, cell.rect);

      let rowCells = shiftedCellIndex.get(cell.rowId);
      if (rowCells === undefined) {
        rowCells = new Map<string, TableCellLayout>();
        shiftedCellIndex.set(cell.rowId, rowCells);
      }
      rowCells.set(cell.colKey, cell);
    }
    cellRects = shiftedCellRects;
    cellIndex = shiftedCellIndex;
  }

  return {
    ...table,
    rect: shiftRect(table.rect, dx, dy),
    colX,
    rowsStartY,
    headers,
    rowY,
    cells,
    cellRects,
    cellIndex,
    extraBadges,
    ...(footerRect !== undefined ? { footerRect } : {}),
    ...(footerCells !== undefined ? { footerCells } : {}),
    ...(table.drillDownRect !== undefined
      ? { drillDownRect: shiftRect(table.drillDownRect, dx, dy) }
      : {}),
    getCellRect,
  };
}

// ---------------------------------------------------------------------------
// Inline Flow
// ---------------------------------------------------------------------------

export interface FlowChildPlacement {
  readonly nodeId: NodeId;
  readonly index: number;
  readonly line: number;
  readonly rect: Rect;
  readonly isError?: boolean;
}

export interface InlineFlowOptions {
  readonly originX?: number;
  readonly originY?: number;
  readonly gapX?: number; // default MICRO_GUTTER (1)
  readonly gapY?: number; // default MICRO_GUTTER (1)
  readonly maxWidth?: number;
}

export interface InlineFlowResult {
  readonly width: number;
  readonly height: number;
  readonly lineCount: number;
  readonly items: readonly FlowChildPlacement[];
}

export interface StackLayoutOptions {
  readonly originX?: number;
  readonly originY?: number;
  readonly gapY?: number; // default MICRO_GUTTER (1)
  readonly stretchWidth?: boolean;
}

export interface StackChildPlacement {
  readonly nodeId: NodeId;
  readonly index: number;
  readonly rect: Rect;
  readonly isError?: boolean;
}

export interface StackLayoutResult {
  readonly width: number;
  readonly height: number;
  readonly items: readonly StackChildPlacement[];
}

export function layoutInlineFlow(
  items: readonly LayoutChildInput[],
  options?: InlineFlowOptions,
): InlineFlowResult {
  if (items.length === 0) {
    return { width: 0, height: 0, lineCount: 0, items: [] };
  }

  const originX = options?.originX ?? 0;
  const originY = options?.originY ?? 0;
  const gapX = options?.gapX ?? MICRO_GUTTER;
  const gapY = options?.gapY ?? MICRO_GUTTER;
  const rawMaxWidth = options?.maxWidth;
  const maxWidth =
    rawMaxWidth !== undefined && Number.isFinite(rawMaxWidth) && rawMaxWidth > 0
      ? rawMaxWidth
      : undefined;

  const placements: FlowChildPlacement[] = [];
  let line = 0;
  let lineWidth = 0;
  let lineHeight = 0;
  let lineHasItems = false;
  let maxLineWidth = 0;
  let y = originY;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const itemWidth = item.size.width;
    const itemHeight = item.size.height;

    if (
      maxWidth !== undefined &&
      lineWidth > 0 &&
      lineWidth + gapX + itemWidth > maxWidth
    ) {
      if (lineWidth > maxLineWidth) maxLineWidth = lineWidth;
      y += lineHeight + gapY;
      line++;
      lineWidth = 0;
      lineHeight = 0;
      lineHasItems = false;
    }

    const x = originX + (lineHasItems ? lineWidth + gapX : 0);
    if (lineHasItems) lineWidth += gapX;
    lineWidth += itemWidth;
    lineHasItems = true;
    if (itemHeight > lineHeight) lineHeight = itemHeight;

    placements.push({
      nodeId: item.nodeId,
      index: i,
      line,
      rect: { x, y, width: itemWidth, height: itemHeight },
      ...(item.isError !== undefined ? { isError: item.isError } : {}),
    });
  }

  if (lineWidth > maxLineWidth) maxLineWidth = lineWidth;
  const height = y + lineHeight - originY;

  return {
    width: maxLineWidth,
    height,
    lineCount: line + 1,
    items: placements,
  };
}

export function layoutStack(
  items: readonly LayoutChildInput[],
  options?: StackLayoutOptions,
): StackLayoutResult {
  if (items.length === 0) {
    return { width: 0, height: 0, items: [] };
  }

  const originX = options?.originX ?? 0;
  const originY = options?.originY ?? 0;
  const gapY = options?.gapY ?? MICRO_GUTTER;
  const stretchWidth = options?.stretchWidth === true;

  let maxWidth = 0;
  for (const item of items) {
    if (item.size.width > maxWidth) maxWidth = item.size.width;
  }

  const placements: StackChildPlacement[] = [];
  let y = originY;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const width = stretchWidth ? maxWidth : item.size.width;
    placements.push({
      nodeId: item.nodeId,
      index: i,
      rect: { x: originX, y, width, height: item.size.height },
      ...(item.isError !== undefined ? { isError: item.isError } : {}),
    });
    y += item.size.height + gapY;
  }

  const height = y - originY - gapY;

  return {
    width: maxWidth,
    height,
    items: placements,
  };
}
