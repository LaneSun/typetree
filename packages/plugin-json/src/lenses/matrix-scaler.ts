import {
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type Transaction,
  type ViewStateEffect,
} from '@typetree/core';
import {
  VIEW_KEY_MATRIX_COLS,
  isJsonArray,
  readJsonString,
  type JsonViewStateStore,
} from '../contracts.js';

export interface NumericMatrixDetection {
  readonly is2DMatrix: boolean;
  readonly maxRowCols: number;
}

export function detectNumericMatrix(
  reader: DocReader,
  seqId: NodeId,
): NumericMatrixDetection {
  if (seqId === NONE_ID || !reader.exists(seqId) || !isJsonArray(reader, seqId)) {
    return { is2DMatrix: false, maxRowCols: 0 };
  }

  const rows: NodeId[] = [];
  for (const rowId of reader.childrenOf(seqId)) {
    rows.push(rowId);
    if (rows.length >= 64) break;
  }
  if (rows.length < 2) {
    return { is2DMatrix: false, maxRowCols: 0 };
  }

  let maxRowCols = 0;
  for (const rowId of rows) {
    if (!isJsonArray(reader, rowId)) {
      return { is2DMatrix: false, maxRowCols: 0 };
    }
    const colCount = reader.childCount(rowId);
    if (colCount > maxRowCols) maxRowCols = colCount;

    let sampledCells = 0;
    for (const cellId of reader.childrenOf(rowId)) {
      if (sampledCells >= 64) break;
      sampledCells++;
      if (reader.kind(cellId) !== NodeKind.Scalar) {
        return { is2DMatrix: false, maxRowCols: 0 };
      }
      const sub = reader.subKind(cellId);
      if (sub !== ScalarSubKind.Number && sub !== ScalarSubKind.BigInt) {
        return { is2DMatrix: false, maxRowCols: 0 };
      }
    }
  }

  if (maxRowCols === 0) {
    return { is2DMatrix: false, maxRowCols: 0 };
  }
  return { is2DMatrix: true, maxRowCols };
}

export function computeAutoMatrixColumns(
  reader: DocReader,
  seqId: NodeId,
): number {
  if (seqId === NONE_ID || !reader.exists(seqId) || !isJsonArray(reader, seqId)) {
    return 1;
  }
  const count = reader.childCount(seqId);
  if (count === 0) return 1;

  if (detectNumericMatrix(reader, seqId).is2DMatrix) {
    return 1;
  }

  const parent = reader.parent(seqId);
  if (parent !== NONE_ID) {
    const parentMatrix = detectNumericMatrix(reader, parent);
    if (parentMatrix.is2DMatrix) {
      return Math.max(1, parentMatrix.maxRowCols);
    }
  }

  const sampled: NodeId[] = [];
  for (const childId of reader.childrenOf(seqId)) {
    sampled.push(childId);
    if (sampled.length >= 32) break;
  }

  let allCompactNonString = true;
  for (const childId of sampled) {
    if (reader.kind(childId) !== NodeKind.Scalar) {
      return 1;
    }
    const sub = reader.subKind(childId);
    if (
      sub !== ScalarSubKind.Null &&
      sub !== ScalarSubKind.BoolFalse &&
      sub !== ScalarSubKind.BoolTrue &&
      sub !== ScalarSubKind.Number &&
      sub !== ScalarSubKind.BigInt
    ) {
      allCompactNonString = false;
    }
  }

  if (allCompactNonString) {
    return Math.min(count, 8);
  }

  for (const childId of sampled) {
    if (reader.subKind(childId) === ScalarSubKind.String) {
      const decoded = readJsonString(reader, childId);
      if (decoded.length > 16 || decoded.includes('\n')) {
        return 1;
      }
    }
  }
  return Math.min(count, 4);
}

export function buildMatrixScaleTransaction(
  store: DocStore,
  viewState: JsonViewStateStore,
  arrayIds: readonly NodeId[],
  targetCols: number,
  label?: string,
): Transaction | null {
  const clamped = Math.max(
    1,
    Number.isFinite(targetCols) ? Math.floor(targetCols) : 1,
  );
  const seen = new Set<NodeId>();
  const viewEffects: ViewStateEffect[] = [];

  for (const arrId of arrayIds) {
    if (arrId === NONE_ID || seen.has(arrId)) continue;
    seen.add(arrId);
    if (!store.reader.exists(arrId) || !isJsonArray(store.reader, arrId)) {
      continue;
    }
    const prev = viewState.getMatrixColumns(arrId);
    if (prev === clamped) continue;
    if (store.getViewState(arrId, VIEW_KEY_MATRIX_COLS) !== prev) {
      store.setViewStateDirect(arrId, VIEW_KEY_MATRIX_COLS, prev);
    }
    viewEffects.push({
      nodeId: arrId,
      key: VIEW_KEY_MATRIX_COLS,
      prev,
      next: clamped,
    });
  }

  if (viewEffects.length === 0) return null;

  return {
    steps: [],
    viewEffects,
    label: label ?? `Set matrix columns to ${clamped}`,
    origin: 'json.matrixScale',
  };
}

export function buildMatrixStepColumnsTransaction(
  store: DocStore,
  viewState: JsonViewStateStore,
  arrayIds: readonly NodeId[],
  delta: 1 | -1,
): Transaction | null {
  const seen = new Set<NodeId>();
  const viewEffects: ViewStateEffect[] = [];

  for (const arrId of arrayIds) {
    if (arrId === NONE_ID || seen.has(arrId)) continue;
    seen.add(arrId);
    if (!store.reader.exists(arrId) || !isJsonArray(store.reader, arrId)) {
      continue;
    }
    const prev = viewState.getMatrixColumns(arrId);
    const current = prev ?? computeAutoMatrixColumns(store.reader, arrId);
    const next = Math.max(1, current + delta);
    if (next === current) continue;
    if (store.getViewState(arrId, VIEW_KEY_MATRIX_COLS) !== prev) {
      store.setViewStateDirect(arrId, VIEW_KEY_MATRIX_COLS, prev);
    }
    viewEffects.push({
      nodeId: arrId,
      key: VIEW_KEY_MATRIX_COLS,
      prev,
      next,
    });
  }

  if (viewEffects.length === 0) return null;

  return {
    steps: [],
    viewEffects,
    label: delta > 0 ? 'Increase matrix columns' : 'Decrease matrix columns',
    origin: 'json.matrixScale',
  };
}
