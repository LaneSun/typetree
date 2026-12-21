import {
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { DataTableMeta, TableFooterCell } from '@typetree/layout-renderer';
import {
  isJsonObject,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  type JsonTableConfig,
  type TableAggMode,
} from '../contracts.js';

const MAP_KEY_COL = '$key';
const EXTRA_COL = '_extra';
const EXACT_INT_RE = /^-?(?:0|[1-9]\d*)$/;
const COUNT_KEY_RE = /^(?:_?id|uuid|guid)$/i;

export const NEXT_AGG_CYCLE: readonly TableAggMode[] = [
  'none',
  'count',
  'non-empty',
  'sum',
  'avg',
  'min',
  'max',
];

const NUMERIC_AGG_CYCLE: readonly TableAggMode[] = [
  'none',
  ...NEXT_AGG_CYCLE.filter(
    (mode) =>
      mode === 'sum' ||
      mode === 'avg' ||
      mode === 'min' ||
      mode === 'max',
  ),
  ...NEXT_AGG_CYCLE.filter(
    (mode) => mode === 'count' || mode === 'non-empty',
  ),
];

const NON_NUMERIC_AGG_CYCLE: readonly TableAggMode[] = [
  'none',
  ...NEXT_AGG_CYCLE.filter((mode) => mode === 'non-empty'),
  ...NEXT_AGG_CYCLE.filter((mode) => mode === 'count'),
];

export function cycleTableAggMode(
  current: TableAggMode | undefined,
  numericColumn: boolean,
): TableAggMode {
  const cycle = numericColumn ? NUMERIC_AGG_CYCLE : NON_NUMERIC_AGG_CYCLE;
  const base: TableAggMode = current ?? 'none';
  const idx = cycle.indexOf(base);
  if (idx < 0) return numericColumn ? 'sum' : 'non-empty';
  const next = cycle[(idx + 1) % cycle.length];
  return next ?? 'none';
}

function findRowCellId(
  reader: DocReader,
  rowId: NodeId,
  colKey: string,
): NodeId | undefined {
  if (rowId === NONE_ID || !reader.exists(rowId)) return undefined;
  if (!isJsonObject(reader, rowId)) return undefined;
  let keyId = reader.firstChild(rowId);
  while (keyId !== NONE_ID) {
    const valueId = reader.nextSibling(keyId);
    if (valueId === NONE_ID) break;
    if (readJsonKey(reader, keyId) === colKey) return valueId;
    keyId = reader.nextSibling(valueId);
  }
  return undefined;
}

function isNonEmptyCell(reader: DocReader, cellId: NodeId): boolean {
  if (cellId === NONE_ID || !reader.exists(cellId)) return false;
  const kind = reader.kind(cellId);
  if (kind !== NodeKind.Scalar) return true;
  const sub = reader.subKind(cellId);
  if (sub === ScalarSubKind.Null) return false;
  if (sub === ScalarSubKind.String) {
    return readJsonString(reader, cellId) !== '';
  }
  return true;
}

function isNumericCell(reader: DocReader, cellId: NodeId): boolean {
  if (reader.kind(cellId) !== NodeKind.Scalar) return false;
  const sub = reader.subKind(cellId);
  return sub === ScalarSubKind.Number || sub === ScalarSubKind.BigInt;
}

export function defaultColumnAggMode(
  reader: DocReader,
  rowIds: readonly NodeId[],
  colKey: string,
  mapKeyMode: boolean,
  getCellNodeId?: (rowId: NodeId, colKey: string) => NodeId | undefined,
): TableAggMode {
  if (
    (mapKeyMode && colKey === MAP_KEY_COL) ||
    colKey === MAP_KEY_COL ||
    colKey === '$index' ||
    COUNT_KEY_RE.test(colKey)
  ) {
    return 'count';
  }

  const sampleCount = Math.min(rowIds.length, 32);
  let nonEmpty = 0;
  let numeric = 0;
  for (let i = 0; i < sampleCount; i++) {
    const rowId = rowIds[i];
    if (rowId === undefined) continue;
    const cellId =
      getCellNodeId !== undefined
        ? getCellNodeId(rowId, colKey)
        : findRowCellId(reader, rowId, colKey);
    if (cellId === undefined) continue;
    if (!isNonEmptyCell(reader, cellId)) continue;
    nonEmpty++;
    if (isNumericCell(reader, cellId)) numeric++;
  }

  return nonEmpty > 0 && numeric / nonEmpty >= 0.7 ? 'sum' : 'non-empty';
}

interface AggAccum {
  nonEmpty: number;
  numericCount: number;
  readonly needsNumeric: boolean;
  allInts: boolean;
  useBigInt: boolean;
  numSum: number;
  numMin: number;
  numMax: number;
  biSum: bigint;
  biMin: bigint | null;
  biMax: bigint | null;
}

function createAccum(needsNumeric: boolean): AggAccum {
  return {
    nonEmpty: 0,
    numericCount: 0,
    needsNumeric,
    allInts: true,
    useBigInt: false,
    numSum: 0,
    numMin: Infinity,
    numMax: -Infinity,
    biSum: 0n,
    biMin: null,
    biMax: null,
  };
}

function accumulateIntoBigInt(acc: AggAccum, value: bigint): void {
  acc.biSum += value;
  if (acc.biMin === null || value < acc.biMin) acc.biMin = value;
  if (acc.biMax === null || value > acc.biMax) acc.biMax = value;
  acc.numericCount++;
}

function promoteNumberStatsToBigInt(acc: AggAccum): void {
  if (acc.numericCount > 0 && acc.allInts) {
    acc.biSum = BigInt(acc.numSum);
    acc.biMin = Number.isFinite(acc.numMin) ? BigInt(acc.numMin) : null;
    acc.biMax = Number.isFinite(acc.numMax) ? BigInt(acc.numMax) : null;
  } else if (acc.numericCount === 0) {
    acc.biSum = 0n;
    acc.biMin = null;
    acc.biMax = null;
  }
  acc.useBigInt = true;
}

function fallbackBigIntToFloat(acc: AggAccum): void {
  if (acc.numericCount > 0) {
    acc.numSum = Number(acc.biSum);
    acc.numMin = acc.biMin !== null ? Number(acc.biMin) : Infinity;
    acc.numMax = acc.biMax !== null ? Number(acc.biMax) : -Infinity;
  } else {
    acc.numSum = 0;
    acc.numMin = Infinity;
    acc.numMax = -Infinity;
  }
  acc.useBigInt = false;
  acc.allInts = false;
}

function accumulateNumberCell(
  reader: DocReader,
  cellId: NodeId,
  acc: AggAccum,
): void {
  const raw = readJsonNumberRaw(reader, cellId);

  if (acc.useBigInt) {
    if (EXACT_INT_RE.test(raw)) {
      try {
        accumulateIntoBigInt(acc, BigInt(raw));
        return;
      } catch {
        // Fall through to float handling.
      }
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    fallbackBigIntToFloat(acc);
    acc.numSum += n;
    if (n < acc.numMin) acc.numMin = n;
    if (n > acc.numMax) acc.numMax = n;
    acc.numericCount++;
    return;
  }

  const n = Number(raw);
  if (!Number.isFinite(n)) return;

  if (acc.allInts && Number.isSafeInteger(n)) {
    if (Math.abs(acc.numSum) + Math.abs(n) <= Number.MAX_SAFE_INTEGER) {
      acc.numSum += n;
      if (n < acc.numMin) acc.numMin = n;
      if (n > acc.numMax) acc.numMax = n;
      acc.numericCount++;
      return;
    }
    promoteNumberStatsToBigInt(acc);
    const big = EXACT_INT_RE.test(raw) ? BigInt(raw) : BigInt(n);
    accumulateIntoBigInt(acc, big);
    return;
  }

  acc.allInts = false;
  acc.numSum += n;
  if (n < acc.numMin) acc.numMin = n;
  if (n > acc.numMax) acc.numMax = n;
  acc.numericCount++;
}

function accumulateBigIntCell(
  reader: DocReader,
  cellId: NodeId,
  acc: AggAccum,
): void {
  const raw = readJsonNumberRaw(reader, cellId);

  if (!acc.useBigInt) {
    if (acc.numericCount > 0 && acc.allInts) {
      promoteNumberStatsToBigInt(acc);
    } else if (acc.numericCount === 0) {
      promoteNumberStatsToBigInt(acc);
    } else {
      // Float lane is already active; stay in float lane gracefully.
      const n = Number(raw);
      if (!Number.isFinite(n)) return;
      acc.allInts = false;
      acc.numSum += n;
      if (n < acc.numMin) acc.numMin = n;
      if (n > acc.numMax) acc.numMax = n;
      acc.numericCount++;
      return;
    }
  }

  if (EXACT_INT_RE.test(raw)) {
    try {
      accumulateIntoBigInt(acc, BigInt(raw));
      return;
    } catch {
      // Fall through to float handling.
    }
  }

  const n = Number(raw);
  if (!Number.isFinite(n)) return;
  if (acc.useBigInt) {
    fallbackBigIntToFloat(acc);
  } else {
    acc.allInts = false;
  }
  acc.numSum += n;
  if (n < acc.numMin) acc.numMin = n;
  if (n > acc.numMax) acc.numMax = n;
  acc.numericCount++;
}

function accumulateCell(
  reader: DocReader,
  cellId: NodeId,
  acc: AggAccum,
): void {
  if (cellId === NONE_ID || !reader.exists(cellId)) return;
  const kind = reader.kind(cellId);
  if (kind !== NodeKind.Scalar) {
    acc.nonEmpty++;
    return;
  }
  const sub = reader.subKind(cellId);
  if (sub === ScalarSubKind.Null) return;
  if (sub === ScalarSubKind.String) {
    const raw = reader.rawText(cellId);
    if (raw.length === 0 || raw === '""') return;
    acc.nonEmpty++;
    return;
  }
  acc.nonEmpty++;
  if (!acc.needsNumeric) return;
  if (sub === ScalarSubKind.Number) {
    accumulateNumberCell(reader, cellId, acc);
  } else if (sub === ScalarSubKind.BigInt) {
    accumulateBigIntCell(reader, cellId, acc);
  }
}

function formatNumberValue(n: number, isAvg: boolean): string {
  if (Number.isNaN(n)) return '—';
  if (!Number.isFinite(n)) return n > 0 ? '∞' : '-∞';
  if (n === 0) return '0';
  if (Math.abs(n) < 1e-6) return String(n);
  const rounded = Number(n.toFixed(isAvg ? 2 : 6));
  if (rounded === 0) return '0';
  return String(rounded);
}

function formatBigIntAverage(sum: bigint, count: number): string {
  if (count <= 0) return '0';
  const isNeg = sum < 0n;
  const absSum = isNeg ? -sum : sum;
  const countBi = BigInt(count);
  const scaled = (absSum * 100n + countBi / 2n) / countBi;
  if (scaled === 0n) return '0';
  const whole = scaled / 100n;
  const frac = Number(scaled % 100n);
  const sign = isNeg ? '-' : '';
  if (frac === 0) return `${sign}${whole.toString()}`;
  const fracText = String(frac).padStart(2, '0').replace(/0+$/, '');
  if (fracText.length === 0) return `${sign}${whole.toString()}`;
  return `${sign}${whole.toString()}.${fracText}`;
}

interface ColumnMeta {
  readonly col: DataTableMeta['columns'][number];
  readonly mode: TableAggMode;
  readonly isKey: boolean;
  readonly accum: AggAccum | undefined;
}

function isNumericAggMode(mode: TableAggMode): boolean {
  return mode === 'sum' || mode === 'avg' || mode === 'min' || mode === 'max';
}

function readMapKeyText(
  reader: DocReader,
  tableMeta: DataTableMeta,
  rowId: NodeId,
): string {
  const keyNodeId = tableMeta.getCellNodeId?.(rowId, MAP_KEY_COL);
  if (
    keyNodeId !== undefined &&
    keyNodeId !== NONE_ID &&
    reader.exists(keyNodeId)
  ) {
    return readJsonKey(reader, keyNodeId);
  }
  return tableMeta.getCellText?.(rowId, MAP_KEY_COL) ?? '';
}

export function computeTableFooterSummary(
  reader: DocReader,
  tableMeta: DataTableMeta,
  config?: JsonTableConfig,
): Readonly<Record<string, TableFooterCell>> {
  const totalRows = tableMeta.rowIds.length;
  const isMapMode = tableMeta.columns.some(
    (c) => c.key === MAP_KEY_COL,
  );

  const columnMetas: ColumnMeta[] = [];
  const activeDataCols: ColumnMeta[] = [];
  const activeIndexByKey = new Map<string, number>();
  let needKeyNonEmpty = false;

  for (const col of tableMeta.columns) {
    if (col.isExtra === true || col.key === EXTRA_COL) continue;
    const isKey = col.key === MAP_KEY_COL;
    const aggConfig = config?.columnAggregations;
    let configured: TableAggMode | undefined;
    if (
      aggConfig !== undefined &&
      Object.prototype.hasOwnProperty.call(aggConfig, col.key)
    ) {
      configured = aggConfig[col.key];
    }
    const mode: TableAggMode =
      configured ??
      defaultColumnAggMode(
        reader,
        tableMeta.rowIds,
        col.key,
        isMapMode,
        tableMeta.getCellNodeId,
      );

    let accum: AggAccum | undefined;
    if (!isKey) {
      if (mode === 'non-empty') {
        accum = createAccum(false);
      } else if (isNumericAggMode(mode)) {
        accum = createAccum(true);
      }
    }
    const meta: ColumnMeta = { col, mode, isKey, accum };
    columnMetas.push(meta);
    if (!isKey && accum !== undefined) {
      activeIndexByKey.set(col.key, activeDataCols.length);
      activeDataCols.push(meta);
    }
    if (isKey && mode === 'non-empty') needKeyNonEmpty = true;
  }

  const seenStamp = new Uint32Array(activeDataCols.length);
  let keyNonEmpty = 0;

  if (activeDataCols.length > 0 || needKeyNonEmpty) {
    for (let r = 0; r < tableMeta.rowIds.length; r++) {
      const rowId = tableMeta.rowIds[r];
      if (rowId === undefined || rowId === NONE_ID) continue;
      const stamp = r + 1;

      if (needKeyNonEmpty) {
        if (readMapKeyText(reader, tableMeta, rowId).length > 0) {
          keyNonEmpty++;
        }
      }

      if (activeDataCols.length === 0) continue;
      if (!reader.exists(rowId)) continue;

      if (tableMeta.getCellNodeId !== undefined) {
        for (const meta of activeDataCols) {
          if (tableMeta.isGhostCell?.(rowId, meta.col.key) === true) continue;
          const cellId = tableMeta.getCellNodeId(rowId, meta.col.key);
          if (
            cellId !== undefined &&
            cellId !== NONE_ID &&
            reader.exists(cellId)
          ) {
            accumulateCell(reader, cellId, meta.accum!);
          } else if (
            !meta.accum!.needsNumeric &&
            tableMeta.getCellText !== undefined
          ) {
            const text = tableMeta.getCellText(rowId, meta.col.key);
            if (text.length > 0) meta.accum!.nonEmpty++;
          }
        }
        continue;
      }

      if (!isJsonObject(reader, rowId)) continue;

      let keyId = reader.firstChild(rowId);
      while (keyId !== NONE_ID) {
        const valueId = reader.nextSibling(keyId);
        if (valueId === NONE_ID) break;
        const key = readJsonKey(reader, keyId);
        const activeIdx = activeIndexByKey.get(key);
        if (activeIdx !== undefined) {
          if (seenStamp[activeIdx] !== stamp) {
            seenStamp[activeIdx] = stamp;
            const accum = activeDataCols[activeIdx]?.accum;
            if (accum !== undefined) {
              accumulateCell(reader, valueId, accum);
            }
          }
        }
        keyId = reader.nextSibling(valueId);
      }
    }
  }

  const summary: Record<string, TableFooterCell> = {};

  for (const meta of columnMetas) {
    const col = meta.col;
    const title = col.title;
    const mode = meta.mode;
    let cell: TableFooterCell;

    if (meta.isKey) {
      if (mode === 'count') {
        cell = {
          text: `${totalRows} rows`,
          align: col.align ?? 'left',
          hue: 'neutral',
          tooltip: `Count: ${totalRows} rows`,
        };
      } else if (mode === 'non-empty') {
        cell = {
          text: `${keyNonEmpty}/${totalRows}`,
          align: col.align ?? 'left',
          hue: 'neutral',
          tooltip: `Non-empty: ${keyNonEmpty} of ${totalRows}`,
        };
      } else if (mode === 'none') {
        cell = {
          text: '—',
          align: col.align ?? 'left',
          hue: 'neutral',
          tooltip: `${title}: none`,
        };
      } else {
        cell = {
          text: '—',
          align: 'right',
          hue: 'neutral',
          tooltip: `${title}: no numeric values`,
        };
      }
    } else if (mode === 'none') {
      cell = {
        text: '—',
        align: col.align ?? 'left',
        hue: 'neutral',
        tooltip: `${title}: none`,
      };
    } else if (mode === 'count') {
      cell = {
        text: `${totalRows} rows`,
        align: col.align ?? 'left',
        hue: 'neutral',
        tooltip: `Count: ${totalRows} rows`,
      };
    } else if (mode === 'non-empty') {
      const nonEmpty = meta.accum?.nonEmpty ?? 0;
      cell = {
        text: `${nonEmpty}/${totalRows}`,
        align: col.align ?? 'left',
        hue: 'neutral',
        tooltip: `Non-empty: ${nonEmpty} of ${totalRows}`,
      };
    } else if (isNumericAggMode(mode)) {
      const acc = meta.accum;
      const numericCount = acc?.numericCount ?? 0;
      const hasNumeric = acc !== undefined && numericCount > 0;
      let formatted = '—';
      if (hasNumeric) {
        switch (mode) {
          case 'sum':
            formatted = acc.useBigInt
              ? acc.biSum.toString()
              : formatNumberValue(acc.numSum, false);
            break;
          case 'avg':
            formatted = acc.useBigInt
              ? formatBigIntAverage(acc.biSum, numericCount)
              : formatNumberValue(acc.numSum / numericCount, true);
            break;
          case 'min':
            if (acc.useBigInt) {
              formatted = acc.biMin !== null ? acc.biMin.toString() : '—';
            } else {
              formatted = formatNumberValue(acc.numMin, false);
            }
            break;
          case 'max':
            if (acc.useBigInt) {
              formatted = acc.biMax !== null ? acc.biMax.toString() : '—';
            } else {
              formatted = formatNumberValue(acc.numMax, false);
            }
            break;
          default:
            formatted = '—';
            break;
        }
      }
      const prefix =
        mode === 'sum'
          ? 'Σ '
          : mode === 'avg'
            ? 'μ '
            : mode === 'min'
              ? '↓ '
              : '↑ ';
      cell = {
        text: hasNumeric ? `${prefix}${formatted}` : '—',
        align: 'right',
        hue: hasNumeric ? 'green' : 'neutral',
        tooltip: hasNumeric
          ? `${title}: ${prefix}${formatted} (${numericCount} numeric)`
          : `${title}: no numeric values`,
      };
    } else {
      cell = {
        text: '—',
        align: col.align ?? 'left',
        hue: 'neutral',
        tooltip: `${title}: none`,
      };
    }

    Object.defineProperty(summary, col.key, {
      value: cell,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return summary;
}
