import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { DataTableMeta, TableColumnDef } from '@typetree/layout-renderer';
import {
  materializeJsonValue,
  readJsonKey,
  readJsonNumberRaw,
  readJsonString,
  stringifyJsonValueLossless,
} from '../contracts.js';
import { TABLE_EXTRA_COL, TABLE_MAP_KEY_COL } from './tabular-lens.js';

function getVisibleColumns(tableMeta: DataTableMeta): TableColumnDef[] {
  const columns: TableColumnDef[] = [];
  for (const col of tableMeta.columns) {
    if (col.isExtra === true || col.key === TABLE_EXTRA_COL) continue;
    columns.push(col);
  }
  return columns;
}

export function readExportCellString(
  reader: DocReader,
  tableMeta: DataTableMeta,
  rowId: NodeId,
  colKey: string,
): string {
  if (tableMeta.isGhostCell?.(rowId, colKey) === true) return '';

  const cellNodeId = tableMeta.getCellNodeId?.(rowId, colKey);
  if (
    cellNodeId === undefined ||
    cellNodeId === NONE_ID ||
    !reader.exists(cellNodeId)
  ) {
    return tableMeta.getCellText?.(rowId, colKey) ?? '';
  }

  if ((reader.flags(cellNodeId) & FLAG_IS_KEY) !== 0) {
    return readJsonKey(reader, cellNodeId);
  }

  const kind = reader.kind(cellNodeId);
  if (kind === NodeKind.Scalar) {
    switch (reader.subKind(cellNodeId)) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolTrue:
        return 'true';
      case ScalarSubKind.BoolFalse:
        return 'false';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt:
        return readJsonNumberRaw(reader, cellNodeId);
      case ScalarSubKind.String:
        return readJsonString(reader, cellNodeId);
      default:
        return reader.rawText(cellNodeId);
    }
  }

  if (kind === NodeKind.Error) {
    return reader.rawText(cellNodeId);
  }

  try {
    return stringifyJsonValueLossless(materializeJsonValue(reader, cellNodeId));
  } catch {
    return reader.rawText(cellNodeId);
  }
}

function csvEscape(field: string): string {
  if (!/[",\r\n]/.test(field)) return field;
  return `"${field.replace(/"/g, '""')}"`;
}

export function exportTableToCsv(
  reader: DocReader,
  tableMeta: DataTableMeta,
): string {
  const columns = getVisibleColumns(tableMeta);
  if (columns.length === 0) return '';

  const lines: string[] = [
    columns.map((col) => csvEscape(col.title)).join(','),
  ];
  for (const rowId of tableMeta.rowIds) {
    const cells: string[] = [];
    for (const col of columns) {
      cells.push(
        csvEscape(readExportCellString(reader, tableMeta, rowId, col.key)),
      );
    }
    lines.push(cells.join(','));
  }
  return lines.join('\n');
}

function sanitizeTsv(value: string): string {
  return value.replace(/\r\n|\r|\n|\t/g, ' ');
}

export function exportTableToTsv(
  reader: DocReader,
  tableMeta: DataTableMeta,
): string {
  const columns = getVisibleColumns(tableMeta);
  if (columns.length === 0) return '';

  const lines: string[] = [
    columns.map((col) => sanitizeTsv(col.title)).join('\t'),
  ];
  for (const rowId of tableMeta.rowIds) {
    const cells: string[] = [];
    for (const col of columns) {
      cells.push(
        sanitizeTsv(
          readExportCellString(reader, tableMeta, rowId, col.key),
        ),
      );
    }
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

function markdownEscape(value: string): string {
  return value.replace(/\r\n|\r|\n/g, '<br>').replace(/\|/g, '\\|');
}

function markdownAlignSeparator(
  align: TableColumnDef['align'],
): string {
  if (align === 'right') return '---:';
  if (align === 'center') return ':---:';
  return '---';
}

export function exportTableToMarkdown(
  reader: DocReader,
  tableMeta: DataTableMeta,
): string {
  const columns = getVisibleColumns(tableMeta);
  if (columns.length === 0) return '';

  const lines: string[] = [];
  lines.push(
    `| ${columns.map((col) => markdownEscape(col.title)).join(' | ')} |`,
  );
  lines.push(
    `| ${columns
      .map((col) => markdownAlignSeparator(col.align))
      .join(' | ')} |`,
  );
  for (const rowId of tableMeta.rowIds) {
    const cells: string[] = [];
    for (const col of columns) {
      cells.push(
        markdownEscape(
          readExportCellString(reader, tableMeta, rowId, col.key),
        ),
      );
    }
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

function defineRowProperty(
  row: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(row, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function collectExportRows(
  reader: DocReader,
  tableMeta: DataTableMeta,
): Record<string, unknown>[] {
  const columns = getVisibleColumns(tableMeta);
  const rows: Record<string, unknown>[] = [];

  for (const rowId of tableMeta.rowIds) {
    const row: Record<string, unknown> = {};
    for (const col of columns) {
      if (tableMeta.isGhostCell?.(rowId, col.key) === true) continue;

      if (col.key === TABLE_MAP_KEY_COL) {
        const keyNodeId = tableMeta.getCellNodeId?.(rowId, col.key);
        let keyValue: string | undefined;
        if (
          keyNodeId !== undefined &&
          keyNodeId !== NONE_ID &&
          reader.exists(keyNodeId)
        ) {
          keyValue = readJsonKey(reader, keyNodeId);
        } else {
          keyValue = tableMeta.getCellText?.(rowId, col.key);
        }
        if (keyValue !== undefined) {
          defineRowProperty(row, col.key, keyValue);
        }
        continue;
      }

      const cellNodeId = tableMeta.getCellNodeId?.(rowId, col.key);
      if (
        cellNodeId === undefined ||
        cellNodeId === NONE_ID ||
        !reader.exists(cellNodeId)
      ) {
        continue;
      }
      defineRowProperty(
        row,
        col.key,
        materializeJsonValue(reader, cellNodeId),
      );
    }
    rows.push(row);
  }
  return rows;
}

export function exportTableToJson(
  reader: DocReader,
  tableMeta: DataTableMeta,
): string {
  return stringifyJsonValueLossless(
    collectExportRows(reader, tableMeta),
    2,
  );
}

export function exportTableToNdjson(
  reader: DocReader,
  tableMeta: DataTableMeta,
): string {
  return collectExportRows(reader, tableMeta)
    .map((row) => stringifyJsonValueLossless(row))
    .join('\n');
}
