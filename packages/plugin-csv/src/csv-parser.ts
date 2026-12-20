import {
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type { CodecDiagnostic } from '@typetree/plugin-sdk';

export type CsvDelimiter = ',' | '\t' | ';';

export interface CsvParseRowsResult {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly delimiter: string;
  readonly diagnostics: readonly CodecDiagnostic[];
}

export interface InferredCsvCell {
  readonly subKind: ScalarSubKind;
  readonly raw: string;
}

export interface CsvSerializeOptions {
  readonly delimiter?: ',' | '\t' | ';';
  readonly lineEnding?: '\n' | '\r\n';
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

/** Maps every UTF-16 index of `text` to its UTF-8 byte offset. */
function buildByteOffsets(text: string): Uint32Array {
  const offsets = new Uint32Array(text.length + 1);
  let byteOffset = 0;
  let i = 0;
  while (i < text.length) {
    offsets[i] = byteOffset;
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        offsets[i + 1] = byteOffset;
        byteOffset += 4;
        i += 2;
        continue;
      }
    }
    byteOffset += utf8CodePointBytes(code);
    i += 1;
  }
  offsets[text.length] = byteOffset;
  return offsets;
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
  const text = stripBom(input);
  const offsets = buildByteOffsets(text);
  const byteAt = (index: number): number => {
    if (index <= 0) return 0;
    if (index >= text.length) return offsets[text.length]!;
    return offsets[index]!;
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
    };
  }

  const records: ParsedRecord[] = [];
  let i = 0;
  const len = text.length;

  let fields: string[] = [];
  let fieldSpans: FieldSpan[] = [];
  let fieldChars: string[] = [];
  let fieldStart = 0;
  let fieldStarted = false;
  let inQuotes = false;
  let afterClosingQuote = false;
  let quoteOpenIndex = -1;
  let trailingStart = -1;
  let recordStart = 0;
  let recordHasContent = false;

  const emitTrailingWarning = (endIndex: number): void => {
    if (trailingStart < 0) return;
    diagnostics.push({
      severity: 'warning',
      message: 'Unexpected characters after closing quote',
      spanStart: byteAt(trailingStart),
      spanEnd: byteAt(endIndex),
      code: 'csv.trailing-chars',
    });
    trailingStart = -1;
  };

  const finalizeField = (endIndex: number): void => {
    emitTrailingWarning(endIndex);
    const value = fieldChars.join('');
    fields.push(value);
    fieldSpans.push({
      value,
      start: fieldStart,
      end: endIndex,
    });
    fieldChars = [];
    fieldStarted = false;
    afterClosingQuote = false;
    inQuotes = false;
    quoteOpenIndex = -1;
    trailingStart = -1;
  };

  const finalizeRecord = (endIndex: number): void => {
    records.push({
      fields,
      fieldSpans,
      start: recordStart,
      end: endIndex,
    });
    fields = [];
    fieldSpans = [];
    fieldChars = [];
    fieldStarted = false;
    afterClosingQuote = false;
    inQuotes = false;
    quoteOpenIndex = -1;
    trailingStart = -1;
    recordHasContent = false;
    recordStart = endIndex;
  };

  while (i < len) {
    const ch = text[i]!;

    if (inQuotes) {
      recordHasContent = true;
      fieldStarted = true;
      if (ch === '"') {
        if (text[i + 1] === '"') {
          fieldChars.push('"');
          i += 2;
          continue;
        }
        inQuotes = false;
        afterClosingQuote = true;
        trailingStart = -1;
        i += 1;
        continue;
      }
      fieldChars.push(ch);
      i += 1;
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && !afterClosingQuote) {
        inQuotes = true;
        fieldStarted = true;
        recordHasContent = true;
        quoteOpenIndex = i;
        i += 1;
        continue;
      }
      recordHasContent = true;
      fieldStarted = true;
      if (afterClosingQuote && trailingStart < 0) {
        trailingStart = i;
      }
      fieldChars.push('"');
      i += 1;
      continue;
    }

    if (ch === resolvedDelimiter) {
      recordHasContent = true;
      finalizeField(i);
      fieldStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (recordHasContent || fields.length > 0 || fieldStarted) {
        finalizeField(i);
        finalizeRecord(i);
      } else {
        recordStart = i;
        fieldStart = i;
      }
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      recordStart = i;
      fieldStart = i;
      continue;
    }

    recordHasContent = true;
    fieldStarted = true;
    if (afterClosingQuote && trailingStart < 0) {
      trailingStart = i;
    }
    fieldChars.push(ch);
    i += 1;
  }

  if (inQuotes) {
    diagnostics.push({
      severity: 'warning',
      message: 'Unclosed quoted field at end of input',
      spanStart: byteAt(quoteOpenIndex),
      spanEnd: byteAt(len),
      code: 'csv.unclosed-quote',
    });
    finalizeField(len);
    finalizeRecord(len);
  } else if (recordHasContent || fields.length > 0 || fieldStarted) {
    finalizeField(len);
    finalizeRecord(len);
  }

  if (records.length === 0) {
    return {
      headers: [],
      rows: [],
      delimiter: resolvedDelimiter,
      diagnostics,
    };
  }

  const used = new Set<string>();
  const headers: string[] = [];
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
        spanStart: byteAt(span.start),
        spanEnd: byteAt(span.end),
        code: 'csv.duplicate-header',
      });
    }
    used.add(name);
    headers.push(name);
  }

  const rows: string[][] = [];
  for (let ri = 1; ri < records.length; ri++) {
    const record = records[ri]!;
    const row = record.fields.slice();
    if (row.length < headers.length) {
      diagnostics.push({
        severity: 'warning',
        message: `Short row ${ri}: expected ${headers.length} cells, found ${row.length}`,
        spanStart: byteAt(record.start),
        spanEnd: byteAt(record.end),
        code: 'csv.short-row',
      });
      while (row.length < headers.length) row.push('');
    } else if (row.length > headers.length) {
      diagnostics.push({
        severity: 'warning',
        message: `Long row ${ri}: expected ${headers.length} cells, found ${row.length}`,
        spanStart: byteAt(record.start),
        spanEnd: byteAt(record.end),
        code: 'csv.long-row',
      });
      for (let col = headers.length; col < row.length; col++) {
        const base = `col_${col + 1}`;
        const name = uniqueHeaderName(base, used);
        used.add(name);
        headers.push(name);
      }
      for (const previous of rows) {
        while (previous.length < headers.length) previous.push('');
      }
    }
    rows.push(row);
  }

  return {
    headers,
    rows,
    delimiter: resolvedDelimiter,
    diagnostics,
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

export function serializeCsv(
  reader: DocReader,
  options?: CsvSerializeOptions,
): string {
  return serializeNodeToCsv(reader, reader.rootId, options);
}
