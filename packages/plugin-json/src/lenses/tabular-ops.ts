import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type CellSelection,
  type DocReader,
  type DocStore,
  type MoveChildrenStep,
  type NodeId,
  type SerializedSubtree,
  type SetScalarStep,
  type SpliceChildrenStep,
  type Step,
  type Transaction,
} from '@typetree/core';
import type { DataTableMeta } from '@typetree/layout-renderer';
import {
  allocJsonContainerSubtree,
  allocJsonKeySubtree,
  allocJsonScalarSubtree,
  buildJsonSubtreeFromValue,
  childIdsOf,
  encodeJsonStringLiteral,
  isJsonArray,
  isJsonBigIntLexeme,
  isJsonObject,
  isValidJsonNumber,
  mappingPairsOf,
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
} from '../contracts.js';
import { TABLE_EXTRA_COL, TABLE_MAP_KEY_COL } from './tabular-lens.js';

export function buildGhostCellInsertTransaction(
  store: DocStore,
  rowId: NodeId,
  colKey: string,
  value: unknown,
): Transaction | null {
  if (rowId === NONE_ID || !store.reader.exists(rowId)) return null;
  if (!isJsonObject(store.reader, rowId)) return null;
  if (mappingPairsOf(store.reader, rowId).some((pair) => pair.key === colKey)) {
    return null;
  }

  const keySub = allocJsonKeySubtree(store, colKey);
  const valSub = buildJsonSubtreeFromValue(store, value);
  const step: SpliceChildrenStep = {
    type: 'SpliceChildren',
    parentId: rowId,
    index: store.reader.childCount(rowId),
    deleteCount: 0,
    insert: [keySub, valSub],
  };
  return {
    steps: [step],
    label: `Insert "${colKey}"`,
    origin: 'json.table.ghostInsert',
  };
}

export function buildDiscreteRowDeleteTransaction(
  store: DocStore,
  tableId: NodeId,
  rowIds: readonly NodeId[],
): Transaction | null {
  if (tableId === NONE_ID || !store.reader.exists(tableId)) return null;
  const reader = store.reader;
  const targetSet = new Set<NodeId>(rowIds);
  const targets: Array<{ readonly childIndex: number; readonly deleteCount: number }> = [];

  if (isJsonArray(reader, tableId)) {
    const children = childIdsOf(reader, tableId);
    for (let i = 0; i < children.length; i++) {
      const childId = children[i]!;
      if (targetSet.has(childId)) {
        targets.push({ childIndex: i, deleteCount: 1 });
      }
    }
  } else if (isJsonObject(reader, tableId)) {
    const pairs = mappingPairsOf(reader, tableId);
    for (const pair of pairs) {
      if (targetSet.has(pair.valueId) || targetSet.has(pair.keyId)) {
        targets.push({ childIndex: pair.childIndex, deleteCount: 2 });
      }
    }
  } else {
    return null;
  }

  if (targets.length === 0) return null;

  targets.sort((a, b) => b.childIndex - a.childIndex);
  const steps: Step[] = targets.map((target) => ({
    type: 'SpliceChildren',
    parentId: tableId,
    index: target.childIndex,
    deleteCount: target.deleteCount,
    insert: [],
  }));

  return {
    steps,
    label: `Delete ${targets.length} row${targets.length === 1 ? '' : 's'}`,
    origin: 'json.table.deleteRows',
  };
}

export function buildWriteBackSortOrderTransaction(
  store: DocStore,
  tableId: NodeId,
  orderedRowIds: readonly NodeId[],
): Transaction | null {
  if (tableId === NONE_ID || !store.reader.exists(tableId)) return null;
  const reader = store.reader;
  const steps: MoveChildrenStep[] = [];

  if (isJsonArray(reader, tableId)) {
    const current = childIdsOf(reader, tableId);
    const currentSet = new Set<NodeId>(current);
    const seen = new Set<NodeId>();
    const desired: NodeId[] = [];
    for (const id of orderedRowIds) {
      if (currentSet.has(id) && !seen.has(id)) {
        seen.add(id);
        desired.push(id);
      }
    }
    for (const id of current) {
      if (!seen.has(id)) {
        seen.add(id);
        desired.push(id);
      }
    }

    let same = desired.length === current.length;
    if (same) {
      for (let i = 0; i < desired.length; i++) {
        if (desired[i] !== current[i]) {
          same = false;
          break;
        }
      }
    }
    if (same) return null;

    const working = current.slice();
    for (let targetIdx = 0; targetIdx < desired.length; targetIdx++) {
      const id = desired[targetIdx]!;
      const curIdx = working.indexOf(id, targetIdx);
      if (curIdx > targetIdx) {
        steps.push({
          type: 'MoveChildren',
          parentId: tableId,
          fromIndex: curIdx,
          count: 1,
          toIndex: targetIdx,
        });
        working.splice(curIdx, 1);
        working.splice(targetIdx, 0, id);
      }
    }
  } else if (isJsonObject(reader, tableId)) {
    const pairs = mappingPairsOf(reader, tableId);
    const selected = new Set<number>();
    const desiredPairs: typeof pairs = [];

    for (const id of orderedRowIds) {
      for (let i = 0; i < pairs.length; i++) {
        if (selected.has(i)) continue;
        const pair = pairs[i]!;
        if (pair.valueId === id || pair.keyId === id) {
          selected.add(i);
          desiredPairs.push(pair);
          break;
        }
      }
    }
    for (let i = 0; i < pairs.length; i++) {
      if (!selected.has(i)) {
        selected.add(i);
        desiredPairs.push(pairs[i]!);
      }
    }

    let same = desiredPairs.length === pairs.length;
    if (same) {
      for (let i = 0; i < desiredPairs.length; i++) {
        if (desiredPairs[i] !== pairs[i]) {
          same = false;
          break;
        }
      }
    }
    if (same) return null;

    const working = pairs.slice();
    for (let targetPairIdx = 0; targetPairIdx < desiredPairs.length; targetPairIdx++) {
      const targetPair = desiredPairs[targetPairIdx]!;
      const curPairIdx = working.indexOf(targetPair, targetPairIdx);
      if (curPairIdx > targetPairIdx) {
        steps.push({
          type: 'MoveChildren',
          parentId: tableId,
          fromIndex: curPairIdx * 2,
          count: 2,
          toIndex: targetPairIdx * 2,
        });
        working.splice(curPairIdx, 1);
        working.splice(targetPairIdx, 0, targetPair);
      }
    }
  } else {
    return null;
  }

  if (steps.length === 0) return null;
  return {
    steps,
    label: 'Write back table sort order',
    origin: 'json.table.writeBackSort',
  };
}

export function getTableRowObjectIds(
  reader: DocReader,
  tableId: NodeId,
): NodeId[] {
  if (tableId === NONE_ID || !reader.exists(tableId)) return [];
  if (isJsonArray(reader, tableId)) {
    return childIdsOf(reader, tableId).filter((id) =>
      isJsonObject(reader, id),
    );
  }
  if (isJsonObject(reader, tableId)) {
    return mappingPairsOf(reader, tableId)
      .map((pair) => pair.valueId)
      .filter((id) => isJsonObject(reader, id));
  }
  return [];
}

export function detectColumnRenameConflicts(
  reader: DocReader,
  tableId: NodeId,
  oldKey: string,
  newKey: string,
): readonly NodeId[] {
  if (oldKey === newKey || !reader.exists(tableId)) return [];
  const conflicts: NodeId[] = [];
  for (const rowId of getTableRowObjectIds(reader, tableId)) {
    const pairs = mappingPairsOf(reader, rowId);
    const hasOld = pairs.some((pair) => pair.key === oldKey);
    const hasNew = pairs.some((pair) => pair.key === newKey);
    if (hasOld && hasNew) conflicts.push(rowId);
  }
  return conflicts;
}

export type ColumnRenameStrategy = 'skip' | 'overwrite' | 'keep-both';

export function buildRenameColumnTransaction(
  store: DocStore,
  tableId: NodeId,
  oldKey: string,
  newKey: string,
  strategy: ColumnRenameStrategy,
): Transaction | null {
  if (
    oldKey === newKey ||
    newKey.length === 0 ||
    tableId === NONE_ID ||
    !store.reader.exists(tableId)
  ) {
    return null;
  }
  const reader = store.reader;
  const steps: Step[] = [];

  for (const rowId of getTableRowObjectIds(reader, tableId)) {
    const pairs = mappingPairsOf(reader, rowId);
    const oldPairs = pairs.filter((pair) => pair.key === oldKey);
    if (oldPairs.length === 0) continue;
    const newPairs = pairs.filter((pair) => pair.key === newKey);
    const hasConflict = newPairs.length > 0;

    if (hasConflict && strategy === 'skip') continue;

    if (hasConflict && strategy === 'overwrite') {
      const sortedNewPairs = newPairs
        .slice()
        .sort((a, b) => b.childIndex - a.childIndex);
      for (const pair of sortedNewPairs) {
        const step: SpliceChildrenStep = {
          type: 'SpliceChildren',
          parentId: rowId,
          index: pair.childIndex,
          deleteCount: 2,
          insert: [],
        };
        steps.push(step);
      }
      for (const pair of oldPairs) {
        const step: SetScalarStep = {
          type: 'SetScalar',
          nodeId: pair.keyId,
          value: newKey,
        };
        steps.push(step);
      }
    } else {
      for (const pair of oldPairs) {
        const step: SetScalarStep = {
          type: 'SetScalar',
          nodeId: pair.keyId,
          value: newKey,
        };
        steps.push(step);
      }
    }
  }

  if (steps.length === 0) return null;
  return {
    steps,
    label: `Rename column "${oldKey}" to "${newKey}"`,
    origin: 'json.table.renameColumn',
  };
}

function quoteTsvField(value: string): string {
  if (/[\t\n\r"]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeTableSelectionToTsv(
  reader: DocReader,
  tableId: NodeId,
  selection: CellSelection | null,
  tableMeta: DataTableMeta,
): string {
  const dataCols = tableMeta.columns.filter(
    (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
  );
  const rows = tableMeta.rowIds;
  if (dataCols.length === 0 || rows.length === 0) return '';

  let rStart: number;
  let rEnd: number;
  let cStart: number;
  let cEnd: number;

  if (selection === null) {
    rStart = 0;
    rEnd = rows.length - 1;
    cStart = 0;
    cEnd = dataCols.length - 1;
  } else {
    if (selection.containerId !== tableId) return '';
    const anchorRow = rows.indexOf(selection.anchor.rowId);
    const focusRow = rows.indexOf(selection.focus.rowId);
    const anchorCol = dataCols.findIndex(
      (col) => col.key === selection.anchor.colKey,
    );
    const focusCol = dataCols.findIndex(
      (col) => col.key === selection.focus.colKey,
    );
    if (anchorRow < 0 || focusRow < 0 || anchorCol < 0 || focusCol < 0) {
      return '';
    }
    rStart = Math.min(anchorRow, focusRow);
    rEnd = Math.max(anchorRow, focusRow);
    cStart = Math.min(anchorCol, focusCol);
    cEnd = Math.max(anchorCol, focusCol);
  }

  const lines: string[] = [];
  for (let r = rStart; r <= rEnd; r++) {
    const rowId = rows[r]!;
    const fields: string[] = [];
    for (let c = cStart; c <= cEnd; c++) {
      const col = dataCols[c]!;
      const colKey = col.key;
      const cellNodeId = tableMeta.getCellNodeId?.(rowId, colKey);
      const isGhost =
        tableMeta.isGhostCell !== undefined
          ? tableMeta.isGhostCell(rowId, colKey)
          : tableMeta.getCellNodeId !== undefined && cellNodeId === undefined;
      if (isGhost) {
        fields.push('');
        continue;
      }

      let value: string;
      if (
        cellNodeId !== undefined &&
        cellNodeId !== NONE_ID &&
        reader.exists(cellNodeId)
      ) {
        if ((reader.flags(cellNodeId) & FLAG_IS_KEY) !== 0) {
          value = readJsonKey(reader, cellNodeId);
        } else if (reader.kind(cellNodeId) === NodeKind.Scalar) {
          const sub = reader.subKind(cellNodeId);
          switch (sub) {
            case ScalarSubKind.Null:
              value = 'null';
              break;
            case ScalarSubKind.BoolFalse:
              value = 'false';
              break;
            case ScalarSubKind.BoolTrue:
              value = 'true';
              break;
            case ScalarSubKind.Number:
            case ScalarSubKind.BigInt:
              value = readJsonNumberRaw(reader, cellNodeId);
              break;
            case ScalarSubKind.String:
              value = readJsonString(reader, cellNodeId);
              break;
            default:
              value = reader.rawText(cellNodeId);
              break;
          }
        } else if (
          isJsonObject(reader, cellNodeId) ||
          isJsonArray(reader, cellNodeId)
        ) {
          value = JSON.stringify(materializeJsonValue(reader, cellNodeId)) ?? '';
        } else {
          value = reader.rawText(cellNodeId);
        }
      } else {
        value = tableMeta.getCellText?.(rowId, colKey) ?? '';
      }
      fields.push(quoteTsvField(value));
    }
    lines.push(fields.join('\t'));
  }

  return lines.join('\n');
}

export function parseTsvGrid(text: string): string[][] {
  if (text.length === 0) return [];

  let src = text;
  if (src.endsWith('\r\n')) {
    src = src.slice(0, -2);
  } else if (src.endsWith('\n')) {
    src = src.slice(0, -1);
  }
  if (src.length === 0) return [['']];

  const grid: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < src.length && src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === '\t') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < src.length && src[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      row.push(field);
      field = '';
      grid.push(row);
      row = [];
      continue;
    }

    field += ch;
    i += 1;
  }

  row.push(field);
  grid.push(row);
  return grid;
}

interface ParsedPastedScalar {
  readonly subKind: ScalarSubKind;
  readonly raw: string;
}

function parsePastedScalar(raw: string): ParsedPastedScalar {
  const trimmed = raw.trim();
  if (trimmed === 'null') {
    return { subKind: ScalarSubKind.Null, raw: 'null' };
  }
  if (trimmed === 'true') {
    return { subKind: ScalarSubKind.BoolTrue, raw: 'true' };
  }
  if (trimmed === 'false') {
    return { subKind: ScalarSubKind.BoolFalse, raw: 'false' };
  }
  if (isValidJsonNumber(trimmed)) {
    return {
      subKind: isJsonBigIntLexeme(trimmed)
        ? ScalarSubKind.BigInt
        : ScalarSubKind.Number,
      raw: trimmed,
    };
  }
  return {
    subKind: ScalarSubKind.String,
    raw: encodeJsonStringLiteral(raw),
  };
}

export function buildPasteTsvTransaction(
  store: DocStore,
  tableId: NodeId,
  startRowIndex: number,
  startColIndex: number,
  tsvText: string,
  tableMeta: DataTableMeta,
): Transaction | null {
  const grid = parseTsvGrid(tsvText);
  if (grid.length === 0) return null;

  const reader = store.reader;
  if (tableId === NONE_ID || !reader.exists(tableId)) return null;
  const isMap = isJsonObject(reader, tableId);
  const isArr = isJsonArray(reader, tableId);
  if (!isMap && !isArr) return null;

  const dataCols = tableMeta.columns.filter(
    (col) => !col.isExtra && col.key !== TABLE_EXTRA_COL,
  );
  if (
    startRowIndex < 0 ||
    startColIndex < 0 ||
    startColIndex >= dataCols.length
  ) {
    return null;
  }

  const steps: Step[] = [];
  const appendedSubtrees: SerializedSubtree[] = [];
  const usedMapKeys = isMap
    ? new Set(mappingPairsOf(reader, tableId).map((pair) => pair.key))
    : undefined;
  let newRowOffset = 0;

  for (let dr = 0; dr < grid.length; dr++) {
    const rowCells = grid[dr]!;
    const targetRowIdx = startRowIndex + dr;

    if (targetRowIdx < tableMeta.rowIds.length) {
      const rowId = tableMeta.rowIds[targetRowIdx]!;
      const ghostInsertSubtrees: SerializedSubtree[] = [];

      for (let dc = 0; dc < rowCells.length; dc++) {
        const c = startColIndex + dc;
        if (c >= dataCols.length) break;
        const col = dataCols[c]!;
        const cellText = rowCells[dc]!;

        if (isMap && col.key === TABLE_MAP_KEY_COL) {
          const keyNodeId = tableMeta.getCellNodeId?.(
            rowId,
            TABLE_MAP_KEY_COL,
          );
          if (
            keyNodeId !== undefined &&
            keyNodeId !== NONE_ID &&
            reader.exists(keyNodeId) &&
            cellText.length > 0
          ) {
            const step: SetScalarStep = {
              type: 'SetScalar',
              nodeId: keyNodeId,
              value: cellText,
            };
            steps.push(step);
          }
          continue;
        }

        const cellNodeId = tableMeta.getCellNodeId?.(rowId, col.key);
        const isGhost =
          tableMeta.isGhostCell?.(rowId, col.key) ??
          (cellNodeId === undefined);

        if (
          !isGhost &&
          cellNodeId !== undefined &&
          reader.exists(cellNodeId)
        ) {
          const parsed = parsePastedScalar(cellText);
          if (reader.kind(cellNodeId) === NodeKind.Scalar) {
            const step: SetScalarStep = {
              type: 'SetScalar',
              nodeId: cellNodeId,
              value: parsed.raw,
              subKind: parsed.subKind,
            };
            steps.push(step);
          } else if (isJsonObject(reader, rowId)) {
            const pair = mappingPairsOf(reader, rowId).find(
              (candidate) => candidate.valueId === cellNodeId,
            );
            if (pair !== undefined) {
              const step: SpliceChildrenStep = {
                type: 'SpliceChildren',
                parentId: rowId,
                index: pair.childIndex + 1,
                deleteCount: 1,
                insert: [
                  allocJsonScalarSubtree(
                    store,
                    parsed.subKind,
                    parsed.raw,
                    true,
                  ),
                ],
              };
              steps.push(step);
            }
          }
        } else if (isGhost && isJsonObject(reader, rowId)) {
          if (cellText === '') continue;
          const parsed = parsePastedScalar(cellText);
          ghostInsertSubtrees.push(
            allocJsonKeySubtree(store, col.key),
            allocJsonScalarSubtree(store, parsed.subKind, parsed.raw, true),
          );
        }
      }

      if (ghostInsertSubtrees.length > 0) {
        const step: SpliceChildrenStep = {
          type: 'SpliceChildren',
          parentId: rowId,
          index: reader.childCount(rowId),
          deleteCount: 0,
          insert: ghostInsertSubtrees,
        };
        steps.push(step);
      }
    } else {
      let mapKey: string | undefined;
      const objChildren: SerializedSubtree[] = [];

      for (let dc = 0; dc < rowCells.length; dc++) {
        const c = startColIndex + dc;
        if (c >= dataCols.length) break;
        const col = dataCols[c]!;
        const cellText = rowCells[dc]!;

        if (isMap && col.key === TABLE_MAP_KEY_COL) {
          if (cellText.length > 0) mapKey = cellText;
          continue;
        }
        if (cellText === '') continue;
        const parsed = parsePastedScalar(cellText);
        objChildren.push(
          allocJsonKeySubtree(store, col.key),
          allocJsonScalarSubtree(store, parsed.subKind, parsed.raw, true),
        );
      }

      if (isArr) {
        appendedSubtrees.push(
          allocJsonContainerSubtree(store, NodeKind.Mapping, objChildren),
        );
      } else {
        let key = mapKey;
        if (key === undefined) {
          let idx = tableMeta.rowIds.length + newRowOffset;
          key = `row_${idx}`;
          while (usedMapKeys !== undefined && usedMapKeys.has(key)) {
            idx++;
            key = `row_${idx}`;
          }
        }
        usedMapKeys?.add(key);
        appendedSubtrees.push(
          allocJsonKeySubtree(store, key),
          allocJsonContainerSubtree(store, NodeKind.Mapping, objChildren),
        );
      }
      newRowOffset++;
    }
  }

  if (appendedSubtrees.length > 0) {
    const step: SpliceChildrenStep = {
      type: 'SpliceChildren',
      parentId: tableId,
      index: reader.childCount(tableId),
      deleteCount: 0,
      insert: appendedSubtrees,
    };
    steps.push(step);
  }

  if (steps.length === 0) return null;
  return {
    steps,
    label: 'Paste TSV into table',
    origin: 'json.table.pasteTsv',
  };
}
