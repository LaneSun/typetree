import {
  FLAG_AUX_RAW,
  KeyInternTable,
  NodeKind,
  TapeBuilder,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import type {
  CodecFileInfo,
  CodecFormatOptions,
  CodecParseResult,
  CodecPlugin,
} from '@typetree/plugin-sdk';
import {
  inferCsvCellValue,
  parseCsvRows,
  serializeCsv,
  serializeNodeToCsv,
  type CsvDelimiter,
  type CsvSerializeOptions,
} from './csv-parser.js';

export interface CsvParseOptions {
  readonly delimiter?: ',' | '\t' | ';';
}

export interface CsvCodecPlugin extends CodecPlugin {
  parse(bytes: Uint8Array, options?: CsvParseOptions): CodecParseResult;
  serialize(reader: DocReader, options?: CsvSerializeOptions): Uint8Array;
  encode(reader: DocReader, options?: CodecFormatOptions): Uint8Array;
  resolveFileInfo(fileName: string): CodecFileInfo;
}

export interface CsvDocumentMeta {
  delimiter: CsvDelimiter;
  readonly rawCsvText?: string;
}

let fallbackCsvDelimiter: CsvDelimiter = ',';
const csvDocumentMetaBySourceBytes = new WeakMap<Uint8Array, CsvDocumentMeta>();
const csvDocumentMetaByReader = new WeakMap<DocReader, CsvDocumentMeta>();
const stagedRawCsvTextByBytes = new WeakMap<Uint8Array, string>();

function normalizeCsvDelimiter(delimiter: string | undefined): CsvDelimiter {
  return delimiter === '\t' || delimiter === ';' ? delimiter : ',';
}

export function getStoredCsvDelimiterForReader(
  reader?: DocReader,
): CsvDelimiter | undefined {
  if (reader === undefined) return undefined;
  const direct = csvDocumentMetaByReader.get(reader);
  if (direct !== undefined) return direct.delimiter;
  const sourceMeta = csvDocumentMetaBySourceBytes.get(reader.sourceBytes);
  if (sourceMeta === undefined) return undefined;
  csvDocumentMetaByReader.set(reader, sourceMeta);
  return sourceMeta.delimiter;
}

export function getCsvDelimiterForReader(reader?: DocReader): CsvDelimiter {
  return getStoredCsvDelimiterForReader(reader) ?? fallbackCsvDelimiter;
}

export function setCsvDelimiterForReader(
  reader: DocReader | undefined,
  delimiter: CsvDelimiter,
): void {
  if (reader === undefined) {
    fallbackCsvDelimiter = delimiter;
    return;
  }
  let meta = csvDocumentMetaByReader.get(reader);
  if (meta === undefined) {
    meta = csvDocumentMetaBySourceBytes.get(reader.sourceBytes);
  }
  if (meta === undefined) {
    meta = { delimiter };
  } else {
    meta.delimiter = delimiter;
  }
  csvDocumentMetaByReader.set(reader, meta);
  csvDocumentMetaBySourceBytes.set(reader.sourceBytes, meta);
}

export function getActiveCsvDelimiter(): CsvDelimiter {
  return fallbackCsvDelimiter;
}

export function setActiveCsvDelimiter(delimiter: CsvDelimiter): void {
  fallbackCsvDelimiter = delimiter;
}

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder('utf-8');

export function getRawCsvSourceText(
  sourceBytes: Uint8Array | undefined,
): string | undefined {
  if (sourceBytes === undefined) return undefined;
  const staged = csvDocumentMetaBySourceBytes.get(sourceBytes)?.rawCsvText;
  if (staged !== undefined) return staged;
  return sharedDecoder.decode(sourceBytes);
}

export function stageRawCsvSourceTextForBytes(
  bytes: Uint8Array,
  rawText: string | undefined,
): void {
  if (rawText === undefined) {
    stagedRawCsvTextByBytes.delete(bytes);
  } else {
    stagedRawCsvTextByBytes.set(bytes, rawText);
  }
}

export function parseCsvToTape(
  bytes: Uint8Array,
  options?: CsvParseOptions,
): CodecParseResult {
  const text = sharedDecoder.decode(bytes);
  const parsed = parseCsvRows(text, options?.delimiter);
  const delimiter = normalizeCsvDelimiter(options?.delimiter ?? parsed.delimiter);
  const stagedRawCsvText = stagedRawCsvTextByBytes.get(bytes);
  stagedRawCsvTextByBytes.delete(bytes);

  const builder = new TapeBuilder(
    Math.max(64, parsed.rows.length * (parsed.headers.length * 2 + 1) + 8),
  );
  const keys = new KeyInternTable();

  const rootId = builder.addContainer(
    NodeKind.Sequence,
    0,
    bytes.byteLength,
  );

  for (let r = 0; r < parsed.rows.length; r += 1) {
    const row = parsed.rows[r]!;
    const rowSpan = parsed.rowSpans[r];
    const rowId = builder.addContainer(
      NodeKind.Mapping,
      rowSpan?.start ?? 0,
      rowSpan?.end ?? 0,
    );
    const cellSpans = parsed.cellSpans[r];
    for (let c = 0; c < parsed.headers.length; c += 1) {
      const header = parsed.headers[c]!;
      const headerSpan = parsed.headerSpans[c];
      const keyNode = builder.addKey(
        keys.intern(header),
        headerSpan?.start ?? 0,
        headerSpan?.end ?? 0,
      );
      builder.appendChild(rowId, keyNode);
      const cell = row[c] ?? '';
      const inferred = inferCsvCellValue(cell);
      const cellSpan = cellSpans?.[c];
      const auxIdx = builder.appendAuxString(inferred.raw);
      const valueNode = builder.addScalar(
        inferred.subKind,
        cellSpan?.start ?? 0,
        cellSpan?.end ?? 0,
        FLAG_AUX_RAW,
        0,
        auxIdx,
      );
      builder.appendChild(rowId, valueNode);
    }
    builder.appendChild(rootId, rowId);
  }

  const finished = builder.finish(rootId);
  csvDocumentMetaBySourceBytes.set(bytes, {
    delimiter,
    rawCsvText: stagedRawCsvText ?? text,
  });
  return {
    tape: finished.tape,
    rootId: finished.rootId,
    keys,
    sourceBytes: bytes,
    auxBytes: finished.auxBytes,
    diagnostics: parsed.diagnostics,
  };
}

function containsNulByte(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function detect(
  bytes: Uint8Array,
  fileName?: string,
): number {
  const sampleLen = Math.min(bytes.byteLength, 8192);
  const sample = bytes.subarray(0, sampleLen);
  if (containsNulByte(sample)) return 0;
  let text = sharedDecoder.decode(sample);
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*')
  ) {
    return 0;
  }

  if (fileName !== undefined) {
    const lower = fileName.toLowerCase();
    if (
      lower.endsWith('.json') ||
      lower.endsWith('.jsonc') ||
      lower.endsWith('.json5')
    ) {
      return 0;
    }
    if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
      return 1.0;
    }
  }

  if (trimmed.length === 0) return 0;
  if (bytes.byteLength > sampleLen) {
    const lastNewline = text.lastIndexOf('\n');
    if (lastNewline > 0) {
      text = text.slice(0, lastNewline);
    }
  }
  const parsed = parseCsvRows(text);
  if (parsed.headers.length < 2) return 0;
  const consistent = !parsed.diagnostics.some(
    (diagnostic) =>
      diagnostic.code === 'csv.short-row' ||
      diagnostic.code === 'csv.long-row',
  );
  if (parsed.rows.length >= 1 && consistent) return 0.7;
  if (parsed.rows.length >= 1) return 0.65;
  return 0.55;
}

export const csvCodecPlugin: CsvCodecPlugin = {
  id: 'typetree.csv.codec',
  name: 'CSV / TSV',
  extensions: ['.csv', '.tsv'],
  mimeTypes: ['text/csv', 'text/tab-separated-values'],
  badgeLabel: 'CSV',
  editorLanguage: 'csv',
  binary: false,
  defaultViewMode: 'table',
  detect,
  resolveFileInfo(fileName: string): CodecFileInfo {
    if (fileName.toLowerCase().endsWith('.tsv')) {
      return {
        formatLabel: 'TSV',
        editorLanguage: 'tsv',
        mimeType: 'text/tab-separated-values',
      };
    }
    return {
      formatLabel: 'CSV',
      editorLanguage: 'csv',
      mimeType: 'text/csv',
    };
  },
  parse(bytes: Uint8Array, options?: CsvParseOptions): CodecParseResult {
    return parseCsvToTape(bytes, options);
  },
  encode(
    reader: DocReader,
    options?: CodecFormatOptions,
  ): Uint8Array {
    return csvCodecPlugin.serialize(
      reader,
      options as CsvSerializeOptions | undefined,
    );
  },
  serialize(reader: DocReader, options?: CsvSerializeOptions): Uint8Array {
    return sharedEncoder.encode(
      serializeCsv(reader, {
        ...options,
        delimiter: options?.delimiter ?? getCsvDelimiterForReader(reader),
      }),
    );
  },
  formatDocument(
    reader: DocReader,
    options?: CodecFormatOptions,
  ): Uint8Array {
    const delimiterOption = (options as { readonly delimiter?: CsvDelimiter } | undefined)
      ?.delimiter;
    return sharedEncoder.encode(
      serializeCsv(reader, {
        delimiter: delimiterOption ?? getCsvDelimiterForReader(reader),
      }),
    );
  },
  printSubtree(
    reader: DocReader,
    nodeId: NodeId,
    options?: CodecFormatOptions,
  ): Uint8Array {
    const delimiterOption = (options as { readonly delimiter?: CsvDelimiter } | undefined)
      ?.delimiter;
    return sharedEncoder.encode(
      serializeNodeToCsv(reader, nodeId, {
        delimiter: delimiterOption ?? getCsvDelimiterForReader(reader),
      }),
    );
  },
};
