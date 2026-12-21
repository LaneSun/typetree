import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { CodecDiagnostic } from '@typetree/plugin-sdk';

export type CsvDelimiter = ',' | '\t' | ';';

export interface CsvByteSpan {
  readonly start: number;
  readonly end: number;
}

export interface CsvParseRowsResult {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly delimiter: string;
  readonly diagnostics: readonly CodecDiagnostic[];
  readonly headerSpans: readonly CsvByteSpan[];
  readonly rowSpans: readonly CsvByteSpan[];
  readonly cellSpans: readonly (readonly CsvByteSpan[])[];
}

export interface InferredCsvCell {
  readonly subKind: ScalarSubKind;
  readonly raw: string;
}

export interface CsvSerializeOptions {
  readonly delimiter?: ',' | '\t' | ';';
  readonly lineEnding?: '\n' | '\r\n';
  readonly getCellNodeId?: (rowId: NodeId, colKey: string) => NodeId | undefined;
  readonly getCellText?: (rowId: NodeId, colKey: string) => string;
  readonly isGhostCell?: (rowId: NodeId, colKey: string) => boolean;
}

const CANDIDATE_DELIMITERS: readonly CsvDelimiter[] = [',', '\t', ';'];
const RFC8259_NUMBER_RE =
  /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const RFC8259_INTEGER_RE = /^-?(?:0|[1-9]\d*)$/;

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function utf8CodePointBytes(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

export function detectDelimiter(text: string): ',' | '\t' | ';' {
  const cleaned = stripBom(text);
  const lineCounts: Array<readonly [number, number, number]> = [];
  let counts: [number, number, number] = [0, 0, 0];
  let lineHasContent = false;
  let inQuotes = false;
  let i = 0;
  const len = cleaned.length;

  const pushLine = (): void => {
    if (lineHasContent) {
      lineCounts.push([counts[0], counts[1], counts[2]]);
    }
    counts = [0, 0, 0];
    lineHasContent = false;
  };

  while (i < len && lineCounts.length < 10) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      lineHasContent = true;
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          i += 2;
          continue;
        }
        inQuotes = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      lineHasContent = true;
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      pushLine();
      if (ch === '\r' && cleaned[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === ',') {
      counts[0] += 1;
      lineHasContent = true;
    } else if (ch === '\t') {
      counts[1] += 1;
    } else if (ch === ';') {
      counts[2] += 1;
      lineHasContent = true;
    } else if (ch !== ' ') {
      lineHasContent = true;
    }
    i += 1;
  }

  if (i >= len && lineHasContent) {
    pushLine();
  }

  let bestIndex = 0;
  let bestScore = 0;
  if (lineCounts.length > 0) {
    for (let ci = 0; ci < CANDIDATE_DELIMITERS.length; ci++) {
      const firstLine = lineCounts[0]!;
      const firstCount = firstLine[ci]!;
      if (firstCount <= 0) continue;
      let total = 0;
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const entry of lineCounts) {
        const count = entry[ci]!;
        total += count;
        if (count < min) min = count;
        if (count > max) max = count;
      }
      let score = total;
      if (lineCounts.length >= 2 && min === max && min > 0) {
        score += 1000;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIndex = ci;
      }
    }
  }
  if (bestScore <= 0) return ',';
  return CANDIDATE_DELIMITERS[bestIndex]!;
}

interface FieldSpan {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

interface ParsedRecord {
  readonly fields: readonly string[];
  readonly fieldSpans: readonly FieldSpan[];
  readonly start: number;
  readonly end: number;
}

function uniqueHeaderName(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}

export function parseCsvRows(
  input: string,
  delimiter?: string,
): CsvParseRowsResult {
  const hasBom = input.charCodeAt(0) === 0xfeff;
  const text = hasBom ? input.slice(1) : input;
  const len = text.length;
  let i = 0;
  let bytePos = hasBom ? 3 : 0;

  const unitBytes = (index: number): number => {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < len ? text.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) return 4;
      return 3;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      const prev = index > 0 ? text.charCodeAt(index - 1) : 0;
      if (prev >= 0xd800 && prev <= 0xdbff) return 0;
      return 3;
    }
    return utf8CodePointBytes(code);
  };

  const advance = (count: number): void => {
    const target = i + count;
    while (i < target) {
      bytePos += unitBytes(i);
      i += 1;
    }
  };

  const resolvedDelimiter =
    delimiter !== undefined && delimiter.length === 1
      ? delimiter
      : detectDelimiter(text);
  const diagnostics: CodecDiagnostic[] = [];

  if (text.trim().length === 0) {
    return {
      headers: [],
      rows: [],
      delimiter: resolvedDelimiter,
      diagnostics,
      headerSpans: [],
      rowSpans: [],
      cellSpans: [],
    };
  }

  const records: ParsedRecord[] = [];

  let fields: string[] = [];
  let fieldSpans: FieldSpan[] = [];
  let fieldChars: string[] = [];
  let fieldStartByte = bytePos;
  let fieldStarted = false;
  let inQuotes = false;
  let afterClosingQuote = false;
  let quoteOpenByte = -1;
  let trailingStartByte = -1;
  let recordStartByte = bytePos;
  let recordHasContent = false;

  const emitTrailingWarning = (endByte: number): void => {
    if (trailingStartByte < 0) return;
    diagnostics.push({
      severity: 'warning',
      message: 'Unexpected characters after closing quote',
      spanStart: trailingStartByte,
      spanEnd: endByte,
      code: 'csv.trailing-chars',
    });
    trailingStartByte = -1;
  };

  const finalizeField = (): void => {
    const endByte = bytePos;
    emitTrailingWarning(endByte);
    const value = fieldChars.join('');
    fields.push(value);
    fieldSpans.push({
      value,
      start: fieldStartByte,
      end: endByte,
    });
    fieldChars = [];
    fieldStarted = false;
    afterClosingQuote = false;
    inQuotes = false;
    quoteOpenByte = -1;
    trailingStartByte = -1;
  };

  const finalizeRecord = (endByte: number): void => {
    records.push({
      fields,
      fieldSpans,
      start: recordStartByte,
      end: endByte,
    });
    fields = [];
    fieldSpans = [];
    fieldChars = [];
    fieldStarted = false;
    afterClosingQuote = false;
    inQuotes = false;
    quoteOpenByte = -1;
    trailingStartByte = -1;
    recordHasContent = false;
    recordStartByte = bytePos;
  };

  while (i < len) {
    const ch = text[i]!;

    if (inQuotes) {
      recordHasContent = true;
      fieldStarted = true;
      if (ch === '"') {
        if (text[i + 1] === '"') {
          fieldChars.push('"');
          advance(2);
          continue;
        }
        inQuotes = false;
        afterClosingQuote = true;
        trailingStartByte = -1;
        advance(1);
        continue;
      }
      fieldChars.push(ch);
      advance(1);
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && !afterClosingQuote) {
        inQuotes = true;
        fieldStarted = true;
        recordHasContent = true;
        quoteOpenByte = bytePos;
        advance(1);
        continue;
      }
      recordHasContent = true;
      fieldStarted = true;
      if (afterClosingQuote && trailingStartByte < 0) {
        trailingStartByte = bytePos;
      }
      fieldChars.push('"');
      advance(1);
      continue;
    }

    if (ch === resolvedDelimiter) {
      recordHasContent = true;
      finalizeField();
      advance(1);
      fieldStartByte = bytePos;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (recordHasContent || fields.length > 0 || fieldStarted) {
        finalizeField();
        finalizeRecord(bytePos);
      }
      if (ch === '\r' && text[i + 1] === '\n') {
        advance(2);
      } else {
        advance(1);
      }
      recordStartByte = bytePos;
      fieldStartByte = bytePos;
      continue;
    }

    recordHasContent = true;
    fieldStarted = true;
    if (afterClosingQuote && trailingStartByte < 0) {
      trailingStartByte = bytePos;
    }
    fieldChars.push(ch);
    advance(1);
  }

  if (inQuotes) {
    diagnostics.push({
      severity: 'warning',
      message: 'Unclosed quoted field at end of input',
      spanStart: quoteOpenByte,
      spanEnd: bytePos,
      code: 'csv.unclosed-quote',
    });
    finalizeField();
    finalizeRecord(bytePos);
  } else if (recordHasContent || fields.length > 0 || fieldStarted) {
    finalizeField();
    finalizeRecord(bytePos);
  }

  if (records.length === 0) {
    return {
      headers: [],
      rows: [],
      delimiter: resolvedDelimiter,
      diagnostics,
      headerSpans: [],
      rowSpans: [],
      cellSpans: [],
    };
  }

  const used = new Set<string>();
  const headers: string[] = [];
  const headerSpans: CsvByteSpan[] = [];
  const headerRecord = records[0]!;
  for (let col = 0; col < headerRecord.fields.length; col++) {
    const raw = headerRecord.fields[col]!;
    const span = headerRecord.fieldSpans[col]!;
    const isBlank = raw.trim().length === 0;
    const base = isBlank ? `col_${col + 1}` : raw;
    const duplicate = used.has(base);
    const name = uniqueHeaderName(base, used);
    if (duplicate) {
      diagnostics.push({
        severity: 'warning',
        message: `Duplicate header "${base}" disambiguated to "${name}"`,
        spanStart: span.start,
        spanEnd: span.end,
        code: 'csv.duplicate-header',
      });
    }
    used.add(name);
    headers.push(name);
    headerSpans.push({ start: span.start, end: span.end });
  }

  const rows: string[][] = [];
  const rowSpans: CsvByteSpan[] = [];
  const cellSpans: CsvByteSpan[][] = [];
  for (let ri = 1; ri < records.length; ri++) {
    const record = records[ri]!;
    const row = record.fields.slice();
    const spans: CsvByteSpan[] = record.fieldSpans.map((span) => ({
      start: span.start,
      end: span.end,
    }));
    rowSpans.push({ start: record.start, end: record.end });
    if (row.length < headers.length) {
      diagnostics.push({
        severity: 'warning',
        message: `Short row ${ri}: expected ${headers.length} cells, found ${row.length}`,
        spanStart: record.start,
        spanEnd: record.end,
        code: 'csv.short-row',
      });
      while (row.length < headers.length) {
        row.push('');
        spans.push({ start: 0, end: 0 });
      }
    } else if (row.length > headers.length) {
      diagnostics.push({
        severity: 'warning',
        message: `Long row ${ri}: expected ${headers.length} cells, found ${row.length}`,
        spanStart: record.start,
        spanEnd: record.end,
        code: 'csv.long-row',
      });
      for (let col = headers.length; col < row.length; col++) {
        const base = `col_${col + 1}`;
        const name = uniqueHeaderName(base, used);
        used.add(name);
        headers.push(name);
        headerSpans.push({ start: 0, end: 0 });
      }
      for (const previous of rows) {
        while (previous.length < headers.length) previous.push('');
      }
      for (const previousSpans of cellSpans) {
        while (previousSpans.length < headers.length) {
          previousSpans.push({ start: 0, end: 0 });
        }
      }
    }
    rows.push(row);
    cellSpans.push(spans);
  }

  return {
    headers,
    rows,
    delimiter: resolvedDelimiter,
    diagnostics,
    headerSpans,
    rowSpans,
    cellSpans,
  };
}

export function inferCsvCellValue(raw: string): InferredCsvCell {
  if (raw === '') {
    return { subKind: ScalarSubKind.String, raw: '""' };
  }
  if (raw === 'true') {
    return { subKind: ScalarSubKind.BoolTrue, raw: 'true' };
  }
  if (raw === 'false') {
    return { subKind: ScalarSubKind.BoolFalse, raw: 'false' };
  }
  if (RFC8259_NUMBER_RE.test(raw)) {
    if (RFC8259_INTEGER_RE.test(raw)) {
      try {
        const big = BigInt(raw);
        if (
          big > BigInt(Number.MAX_SAFE_INTEGER) ||
          big < BigInt(Number.MIN_SAFE_INTEGER)
        ) {
          return { subKind: ScalarSubKind.BigInt, raw };
        }
      } catch {
        // Fall through to standard Number handling.
      }
    }
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber)) {
      return { subKind: ScalarSubKind.Number, raw };
    }
  }
  return { subKind: ScalarSubKind.String, raw: JSON.stringify(raw) };
}

export function escapeCsvField(value: string, delimiter: string): string {
  if (
    (delimiter.length > 0 && value.includes(delimiter)) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function unquoteCsvString(raw: string): string {
  if (
    raw.length >= 2 &&
    raw.charCodeAt(0) === 0x22 &&
    raw.charCodeAt(raw.length - 1) === 0x22
  ) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

function readMappingPairs(
  reader: DocReader,
  mappingId: NodeId,
): Array<{ readonly key: string; readonly valueId: NodeId }> {
  const children: NodeId[] = [];
  for (const child of reader.childrenOf(mappingId)) {
    children.push(child);
  }
  const pairs: Array<{ readonly key: string; readonly valueId: NodeId }> = [];
  for (let i = 0; i + 1 < children.length; i += 2) {
    const keyId = children[i]!;
    const valueId = children[i + 1]!;
    const interned = reader.keyOf(keyId);
    const key =
      interned !== undefined
        ? interned
        : unquoteCsvString(reader.rawText(keyId));
    pairs.push({ key, valueId });
  }
  return pairs;
}

function scalarCellText(reader: DocReader, nodeId: NodeId): string {
  const subKind = reader.subKind(nodeId);
  const raw = reader.rawText(nodeId);
  switch (subKind) {
    case ScalarSubKind.Null:
      return '';
    case ScalarSubKind.BoolTrue:
      return 'true';
    case ScalarSubKind.BoolFalse:
      return 'false';
    case ScalarSubKind.Number:
    case ScalarSubKind.BigInt:
      return raw.trim();
    case ScalarSubKind.String:
      return unquoteCsvString(raw);
    default:
      return raw;
  }
}

function nodeToCompactJson(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return 'null';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const subKind = reader.subKind(nodeId);
    const raw = reader.rawText(nodeId);
    switch (subKind) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolTrue:
        return 'true';
      case ScalarSubKind.BoolFalse:
        return 'false';
      case ScalarSubKind.Number:
      case ScalarSubKind.BigInt: {
        const trimmed = raw.trim();
        return trimmed.length > 0 ? trimmed : '0';
      }
      case ScalarSubKind.String:
      default:
        return JSON.stringify(unquoteCsvString(raw));
    }
  }
  if (kind === NodeKind.Sequence) {
    const items: string[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      items.push(nodeToCompactJson(reader, child));
    }
    return `[${items.join(',')}]`;
  }
  if (kind === NodeKind.Mapping) {
    const parts: string[] = [];
    for (const pair of readMappingPairs(reader, nodeId)) {
      parts.push(
        `${JSON.stringify(pair.key)}:${nodeToCompactJson(reader, pair.valueId)}`,
      );
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

function cellText(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '';
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) return scalarCellText(reader, nodeId);
  if (kind === NodeKind.Error) return reader.rawText(nodeId);
  return nodeToCompactJson(reader, nodeId);
}

export function serializeNodeToCsv(
  reader: DocReader,
  nodeId: NodeId,
  options?: CsvSerializeOptions,
): string {
  const delimiter = options?.delimiter ?? ',';
  const lineEnding = options?.lineEnding ?? '\n';
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '';

  const kind = reader.kind(nodeId);

  if (kind === NodeKind.Sequence) {
    const rowIds: NodeId[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      rowIds.push(child);
    }
    if (rowIds.length === 0) return '';
    const rowPairs: Array<Array<{ readonly key: string; readonly valueId: NodeId }>> = [];
    for (const id of rowIds) {
      if (reader.kind(id) !== NodeKind.Mapping) return '';
      rowPairs.push(readMappingPairs(reader, id));
    }

    const columns: string[] = [];
    const seenColumns = new Set<string>();
    for (const pairs of rowPairs) {
      for (const pair of pairs) {
        if (!seenColumns.has(pair.key)) {
          seenColumns.add(pair.key);
          columns.push(pair.key);
        }
      }
    }
    if (columns.length === 0) return '';
    const lines: string[] = [
      columns.map((column) => escapeCsvField(column, delimiter)).join(delimiter),
    ];
    for (const pairs of rowPairs) {
      const byKey = new Map<string, NodeId>();
      for (const pair of pairs) byKey.set(pair.key, pair.valueId);
      const cells: string[] = [];
      for (const column of columns) {
        const valueId = byKey.get(column);
        cells.push(
          escapeCsvField(
            valueId === undefined ? '' : cellText(reader, valueId),
            delimiter,
          ),
        );
      }
      lines.push(cells.join(delimiter));
    }
    return lines.join(lineEnding);
  }

  if (kind === NodeKind.Mapping) {
    const pairs = readMappingPairs(reader, nodeId);
    if (pairs.length === 0) return '';
    const allMappings = pairs.every(
      (pair) => reader.kind(pair.valueId) === NodeKind.Mapping,
    );
    if (allMappings) {
      const innerKeyOrder: string[] = [];
      const innerSeen = new Set<string>();
      const innerPairsList: Array<
        Array<{ readonly key: string; readonly valueId: NodeId }>
      > = [];
      for (const pair of pairs) {
        const innerPairs = readMappingPairs(reader, pair.valueId);
        innerPairsList.push(innerPairs);
        for (const inner of innerPairs) {
          if (!innerSeen.has(inner.key)) {
            innerSeen.add(inner.key);
            innerKeyOrder.push(inner.key);
          }
        }
      }
      let keyColumn = '__key';
      let suffix = 2;
      while (innerSeen.has(keyColumn)) {
        keyColumn = `__key_${suffix}`;
        suffix += 1;
      }
      const columns = [keyColumn, ...innerKeyOrder];
      const lines: string[] = [
        columns.map((column) => escapeCsvField(column, delimiter)).join(delimiter),
      ];
      for (let i = 0; i < pairs.length; i++) {
        const outer = pairs[i]!;
        const innerPairs = innerPairsList[i]!;
        const innerMap = new Map<string, NodeId>();
        for (const inner of innerPairs) innerMap.set(inner.key, inner.valueId);
        const cells: string[] = [escapeCsvField(outer.key, delimiter)];
        for (const innerKey of innerKeyOrder) {
          const valueId = innerMap.get(innerKey);
          cells.push(
            escapeCsvField(
              valueId === undefined ? '' : cellText(reader, valueId),
              delimiter,
            ),
          );
        }
        lines.push(cells.join(delimiter));
      }
      return lines.join(lineEnding);
    }

    const lines: string[] = [
      pairs.map((pair) => escapeCsvField(pair.key, delimiter)).join(delimiter),
    ];
    lines.push(
      pairs
        .map((pair) =>
          escapeCsvField(cellText(reader, pair.valueId), delimiter),
        )
        .join(delimiter),
    );
    return lines.join(lineEnding);
  }

  if (kind === NodeKind.Scalar) {
    return escapeCsvField(cellText(reader, nodeId), delimiter);
  }

  return '';
}

export interface CsvTableColumn {
  readonly key: string;
  readonly title: string;
}

export function serializeTableToCsv(
  reader: DocReader,
  tableId: NodeId,
  columns: readonly CsvTableColumn[],
  rowIds: readonly NodeId[],
  options?: CsvSerializeOptions,
): string {
  const delimiter = options?.delimiter ?? ',';
  const lineEnding = options?.lineEnding ?? '\n';
  if (columns.length === 0) {
    return serializeNodeToCsv(reader, tableId, options);
  }

  let parentKeyByRow: Map<NodeId, string> | undefined;
  const needsParentKey = columns.some((col) => col.key === '$key');
  if (needsParentKey && tableId !== NONE_ID && reader.exists(tableId) && reader.kind(tableId) === NodeKind.Mapping) {
    parentKeyByRow = new Map<NodeId, string>();
    for (const pair of readMappingPairs(reader, tableId)) {
      parentKeyByRow.set(pair.valueId, pair.key);
    }
  }

  const lines: string[] = [
    columns
      .map((col) =>
        escapeCsvField(col.title.length > 0 ? col.title : col.key, delimiter),
      )
      .join(delimiter),
  ];

  for (const rowId of rowIds) {
    if (rowId === NONE_ID || !reader.exists(rowId)) {
      lines.push(columns.map(() => '').join(delimiter));
      continue;
    }
    const rowKind = reader.kind(rowId);
    let rowMap: Map<string, NodeId> | undefined;
    if (rowKind === NodeKind.Mapping) {
      rowMap = new Map<string, NodeId>();
      for (const pair of readMappingPairs(reader, rowId)) {
        if (!rowMap.has(pair.key)) {
          rowMap.set(pair.key, pair.valueId);
        }
      }
    }

    const cells: string[] = [];
    for (const col of columns) {
      let text = '';
      if (options?.isGhostCell?.(rowId, col.key) === true) {
        text = '';
      } else if (options?.getCellNodeId !== undefined) {
        const cellId = options.getCellNodeId(rowId, col.key);
        if (
          cellId !== undefined &&
          cellId !== NONE_ID &&
          reader.exists(cellId)
        ) {
          if ((reader.flags(cellId) & FLAG_IS_KEY) !== 0) {
            const interned = reader.keyOf(cellId);
            text =
              interned !== undefined
                ? interned
                : unquoteCsvString(reader.rawText(cellId));
          } else {
            text = cellText(reader, cellId);
          }
        } else if (options.getCellText !== undefined) {
          text = options.getCellText(rowId, col.key);
        }
      } else if (col.key === '$key') {
        const direct = parentKeyByRow?.get(rowId);
        if (direct !== undefined) {
          text = direct;
        } else {
          const parentId = reader.parent(rowId);
          if (
            parentId !== NONE_ID &&
            reader.exists(parentId) &&
            reader.kind(parentId) === NodeKind.Mapping
          ) {
            for (const pair of readMappingPairs(reader, parentId)) {
              if (pair.valueId === rowId) {
                text = pair.key;
                break;
              }
            }
          }
        }
      } else if (rowMap !== undefined) {
        let valueId = rowMap.get(col.key);
        if (valueId === undefined && col.key.includes('.')) {
          let current: NodeId = rowId;
          let resolved = true;
          for (const segment of col.key.split('.')) {
            if (
              current === NONE_ID ||
              !reader.exists(current) ||
              reader.kind(current) !== NodeKind.Mapping
            ) {
              resolved = false;
              break;
            }
            let nextId: NodeId | undefined;
            for (const pair of readMappingPairs(reader, current)) {
              if (pair.key === segment) {
                nextId = pair.valueId;
                break;
              }
            }
            if (nextId === undefined) {
              resolved = false;
              break;
            }
            current = nextId;
          }
          if (resolved) valueId = current;
        }
        if (valueId !== undefined) {
          text = cellText(reader, valueId);
        }
      } else if (rowKind === NodeKind.Sequence) {
        const idx = Number(col.key);
        if (Number.isInteger(idx) && idx >= 0) {
          const cellId = reader.childAt(rowId, idx);
          if (cellId !== NONE_ID) {
            text = cellText(reader, cellId);
          }
        }
      } else if (col.key === 'value' || col.key === '$value') {
        text = cellText(reader, rowId);
      }
      cells.push(escapeCsvField(text, delimiter));
    }
    lines.push(cells.join(delimiter));
  }

  return lines.join(lineEnding);
}

export function serializeCsv(
  reader: DocReader,
  options?: CsvSerializeOptions,
): string {
  return serializeNodeToCsv(reader, reader.rootId, options);
}
