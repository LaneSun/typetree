import {
  FLAG_IS_KEY,
  NodeKind,
  ScalarSubKind,
  effect,
  signal,
  type DocReader,
  type DocStore,
  type SerializedSubtree,
} from '@typetree/core';
import {
  DocStoreKey,
  I18nRegistryKey,
  WorkbenchServiceKey,
  defineExtension,
  type CommandContext,
  type CommandDefinition,
  type Disposer,
  type ExtensionAPI,
  type ExtensionDefinition,
  type ExtensionStatusBarItem,
  type TableExportContext,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import {
  escapeCsvField,
  inferCsvCellValue,
  parseCsvRows,
  serializeCsv,
  serializeTableToCsv,
  type CsvParseRowsResult,
} from './csv-parser.js';
import {
  csvCodecPlugin,
  getCsvDelimiterForReader,
  getRawCsvSourceText,
  getStoredCsvDelimiterForReader,
  setCsvDelimiterForReader,
  stageRawCsvSourceTextForBytes,
} from './codec.js';

export * from './csv-parser.js';
export * from './codec.js';

export const CSV_I18N_EN: Readonly<Record<string, string>> = Object.freeze({
  'csv.category': 'CSV',
  'csv.command.exportCsv': 'Export Document as CSV',
  'csv.command.exportTsv': 'Export Document as TSV',
  'csv.command.importCsv': 'Import CSV…',
  'csv.menu.importCsv': 'Import CSV…',
  'csv.menu.exportCsv': 'Export as CSV…',
  'csv.delimiter.comma': 'Comma',
  'csv.delimiter.tab': 'Tab',
  'csv.delimiter.semicolon': 'Semicolon',
  'csv.status.delimiterTitle': 'CSV Delimiter: {delimiter} — Click to cycle',
  'csv.label.table': 'Table',
  'csv.label.rows': 'Rows',
  'csv.label.columns': 'Columns',
  'csv.label.delimiter': 'Delimiter',
  'csv.notify.loaded': 'Loaded {rows} rows × {cols} columns from CSV',
  'csv.notify.exportedCsv': 'Exported {rows} rows ({bytes} bytes) as CSV',
  'csv.notify.exportedTsv': 'Exported {rows} rows ({bytes} bytes) as TSV',
  'csv.notify.delimiterChanged': 'CSV delimiter changed to {delimiter}',
  'csv.notify.pickerUnavailable':
    'CSV file picker is unavailable in this environment',
  'csv.notify.importFailed': 'CSV import failed',
});

export const CSV_I18N_ZH: Readonly<Record<string, string>> = Object.freeze({
  'csv.category': 'CSV',
  'csv.command.exportCsv': '导出为 CSV',
  'csv.command.exportTsv': '导出为 TSV',
  'csv.command.importCsv': '导入 CSV…',
  'csv.menu.importCsv': '导入 CSV…',
  'csv.menu.exportCsv': '导出为 CSV…',
  'csv.delimiter.comma': '逗号',
  'csv.delimiter.tab': '制表符',
  'csv.delimiter.semicolon': '分号',
  'csv.status.delimiterTitle': 'CSV 分隔符：{delimiter} — 点击切换',
  'csv.label.table': '表格',
  'csv.label.rows': '行',
  'csv.label.columns': '列',
  'csv.label.delimiter': '分隔符',
  'csv.notify.loaded': '已从 CSV 加载 {rows} 行 × {cols} 列',
  'csv.notify.exportedCsv': '已导出 {rows} 行（{bytes} 字节）为 CSV',
  'csv.notify.exportedTsv': '已导出 {rows} 行（{bytes} 字节）为 TSV',
  'csv.notify.delimiterChanged': 'CSV 分隔符已切换为 {delimiter}',
  'csv.notify.pickerUnavailable': '当前环境无法打开 CSV 文件选择器',
  'csv.notify.importFailed': 'CSV 导入失败',
});

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder('utf-8');

type CsvDelimiter = ',' | '\t' | ';';
type TranslateParams = Readonly<Record<string, string | number>>;
type SyncImportedDelimiter = (
  fileName: string,
  delimiter: CsvDelimiter,
) => void;

function interpolate(template: string, params: TranslateParams): string {
  return template.replace(/\{(\w+)\}/g, (match, token: string) =>
    Object.prototype.hasOwnProperty.call(params, token)
      ? String(params[token])
      : match,
  );
}

function translate(
  api: ExtensionAPI,
  key: string,
  fallback: string,
  params?: TranslateParams,
): string {
  const registry = api.ctx.getService(I18nRegistryKey);
  let template = fallback;
  if (registry !== undefined) {
    const value = registry.t(key);
    if (value !== key && value.length > 0) {
      template = value;
    }
  }
  return params === undefined ? template : interpolate(template, params);
}

function normalizeDelimiter(value: string): CsvDelimiter {
  return value === '\t' || value === ';' ? value : ',';
}

function createCsvMonarchLanguage(
  delimiter: ',' | '\t',
): Record<string, unknown> {
  const delimiterRe = delimiter === '\t' ? /\t/ : /,/;
  const unquotedRe =
    delimiter === '\t' ? /[^\t;"\r\n]+/ : /[^,;"\r\n]+/;
  const numberRe =
    delimiter === '\t'
      ? /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?=\t|;|\r?\n|$)/
      : /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?=[,;\t\r\n]|$)/;
  const booleanRe =
    delimiter === '\t'
      ? /\b(?:true|false)\b(?=\t|;|\r?\n|$)/
      : /\b(?:true|false)\b(?=[,;\t\r\n]|$)/;
  const nullRe =
    delimiter === '\t'
      ? /\bnull\b(?=\t|;|\r?\n|$)/
      : /\bnull\b(?=[,;\t\r\n]|$)/;
  const tokenPostfix = delimiter === '\t' ? '.tsv' : '.csv';
  return {
    defaultToken: '',
    tokenPostfix,
    ignoreCase: false,
    tokenizer: {
      root: [
        [/[^\r\n]+/, { token: `header${tokenPostfix}`, next: '@body' }],
        [/\r?\n/, ''],
      ],
      body: [
        [/"(?:[^"]|"")*"/, `string.quoted${tokenPostfix}`],
        [delimiterRe, `delimiter${tokenPostfix}`],
        [numberRe, `number${tokenPostfix}`],
        [booleanRe, `keyword.boolean${tokenPostfix}`],
        [nullRe, `constant.language.null${tokenPostfix}`],
        [unquotedRe, `string.unquoted${tokenPostfix}`],
        [/"/, `string.quoted.invalid${tokenPostfix}`],
      ],
    },
  };
}

function tableDelimiter(
  context: TableExportContext,
  fallback: CsvDelimiter,
): CsvDelimiter {
  const requested = context.delimiter;
  return requested === ',' || requested === '\t' || requested === ';'
    ? requested
    : fallback;
}

type LocalizedCategory = (() => string) & {
  trim(): string;
  toLowerCase(): string;
  toString(): string;
  valueOf(): string;
};

function localizedCategory(api: ExtensionAPI): string {
  const resolve = (): string => translate(api, 'csv.category', 'CSV');
  const category = (() => resolve()) as LocalizedCategory;
  category.trim = () => resolve().trim();
  category.toLowerCase = () => resolve().toLowerCase();
  category.toString = () => resolve();
  category.valueOf = () => resolve();
  return category as unknown as string;
}

function serializeParsedRows(
  parsed: CsvParseRowsResult,
  delimiter: CsvDelimiter,
): string {
  const lines: string[] = [];
  if (parsed.headers.length > 0) {
    lines.push(
      parsed.headers
        .map((header) => escapeCsvField(header, delimiter))
        .join(delimiter),
    );
  }
  for (const row of parsed.rows) {
    lines.push(
      row.map((cell) => escapeCsvField(cell, delimiter)).join(delimiter),
    );
  }
  return lines.join('\n');
}

function delimiterLabel(api: ExtensionAPI, delimiter: CsvDelimiter): string {
  switch (delimiter) {
    case ',':
      return translate(api, 'csv.delimiter.comma', 'Comma');
    case '\t':
      return translate(api, 'csv.delimiter.tab', 'Tab');
    case ';':
      return translate(api, 'csv.delimiter.semicolon', 'Semicolon');
  }
}

function statusTextForDelimiter(delimiter: CsvDelimiter): string {
  switch (delimiter) {
    case ',':
      return 'CSV (,)';
    case '\t':
      return 'TSV (\\t)';
    case ';':
      return 'CSV (;)';
  }
}

function nextDelimiter(delimiter: CsvDelimiter): CsvDelimiter {
  switch (delimiter) {
    case ',':
      return '\t';
    case '\t':
      return ';';
    case ';':
      return ',';
  }
}

function allocCsvKeySubtree(store: DocStore, key: string): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind: ScalarSubKind.String,
    flags: FLAG_IS_KEY,
    typeExt: 0,
    raw: key,
    keyId: store.reader.keys.intern(key),
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

function allocCsvScalarSubtree(
  store: DocStore,
  subKind: ScalarSubKind,
  raw: string,
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind,
    flags: 0,
    typeExt: 0,
    raw,
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

function allocCsvContainerSubtree(
  store: DocStore,
  kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping,
  children: readonly SerializedSubtree[],
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind,
    subKind: 0,
    flags: 0,
    typeExt: 0,
    spanStart: 0,
    spanEnd: 0,
    children,
  };
}

function allocCsvRowSubtree(
  store: DocStore,
  headers: readonly string[],
  row: readonly string[],
): SerializedSubtree {
  const children: SerializedSubtree[] = [];
  for (let col = 0; col < headers.length; col += 1) {
    const header = headers[col]!;
    children.push(allocCsvKeySubtree(store, header));
    const inferred = inferCsvCellValue(row[col] ?? '');
    children.push(
      allocCsvScalarSubtree(store, inferred.subKind, inferred.raw),
    );
  }
  return allocCsvContainerSubtree(store, NodeKind.Mapping, children);
}

function spliceParsedCsvRows(
  store: DocStore,
  parsed: CsvParseRowsResult,
  label: string,
): boolean {
  const rootId = store.reader.rootId;
  const rootKind = store.reader.kind(rootId);
  if (rootKind !== NodeKind.Sequence && rootKind !== NodeKind.Mapping) {
    return false;
  }

  const rowSubtrees = parsed.rows.map((row) =>
    allocCsvRowSubtree(store, parsed.headers, row),
  );
  let insert: SerializedSubtree[];
  if (rootKind === NodeKind.Sequence) {
    insert = rowSubtrees;
  } else {
    insert = [
      allocCsvKeySubtree(store, 'rows'),
      allocCsvContainerSubtree(store, NodeKind.Sequence, rowSubtrees),
    ];
  }

  store.dispatch({
    steps: [
      {
        type: 'SpliceChildren',
        parentId: rootId,
        index: 0,
        deleteCount: store.reader.childCount(rootId),
        insert,
      },
    ],
    label,
    origin: '@typetree/plugin-csv',
  });
  return true;
}

function loadCsvBytes(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  bytes: Uint8Array,
  fileName: string,
  delimiter?: CsvDelimiter,
  syncImportedDelimiter?: SyncImportedDelimiter,
): void {
  const text = sharedDecoder.decode(bytes);
  const parsed = parseCsvRows(text, delimiter);
  const normalizedDelimiter = normalizeDelimiter(parsed.delimiter);
  const rowCount = parsed.rows.length;
  const colCount = parsed.headers.length;
  const message = translate(
    api,
    'csv.notify.loaded',
    'Loaded {rows} rows × {cols} columns from CSV',
    { rows: rowCount, cols: colCount },
  );

  const workbench = api.ctx.getService(WorkbenchServiceKey);
  if (workbench !== undefined) {
    workbench.loadDocumentBytes(bytes, fileName, csvCodecPlugin.id);
    workbench.setViewMode?.('table');
    syncImportedDelimiter?.(fileName, normalizedDelimiter);
    api.notify(message);
    return;
  }

  const store = cmdCtx?.store ?? api.ctx.getService(DocStoreKey);
  if (store === undefined) return;
  if (!spliceParsedCsvRows(store, parsed, 'Import CSV')) return;
  setCsvDelimiterForReader(store.reader, normalizedDelimiter);
  syncImportedDelimiter?.(fileName, normalizedDelimiter);
  api.notify(message);
}

interface ParsedImportRequest {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly delimiter?: CsvDelimiter;
}

function isCsvDelimiter(value: unknown): value is CsvDelimiter {
  return value === ',' || value === '\t' || value === ';';
}

function parseImportRequest(args: unknown): ParsedImportRequest | undefined {
  if (typeof args === 'string') {
    return { bytes: sharedEncoder.encode(args), fileName: 'import.csv' };
  }
  if (typeof args !== 'object' || args === null) return undefined;
  const record = args as Record<string, unknown>;
  const rawBytes = record.bytes;
  const rawText = record.text;
  let bytes: Uint8Array | undefined;
  if (rawBytes instanceof Uint8Array) {
    bytes = rawBytes;
  } else if (typeof rawText === 'string') {
    bytes = sharedEncoder.encode(rawText);
  }
  if (bytes === undefined) return undefined;
  const delimiter = isCsvDelimiter(record.delimiter)
    ? record.delimiter
    : undefined;
  const rawName = record.fileName;
  const fileName =
    typeof rawName === 'string' && rawName.length > 0
      ? rawName
      : delimiter === '\t'
        ? 'import.tsv'
        : 'import.csv';
  return {
    bytes,
    fileName,
    ...(delimiter !== undefined ? { delimiter } : {}),
  };
}

interface BrowserFileLike {
  readonly name?: string;
  arrayBuffer?: () => Promise<ArrayBuffer> | ArrayBuffer;
  text?: () => Promise<string> | string;
}

interface BrowserFileHandleLike {
  readonly name?: string;
  getFile: () => Promise<BrowserFileLike> | BrowserFileLike;
}

interface PickerWindowLike {
  showOpenFilePicker?: (
    options?: unknown,
  ) => Promise<readonly BrowserFileHandleLike[]>;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function readBrowserFileBytes(file: BrowserFileLike): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return Promise.resolve(file.arrayBuffer()).then(
      (buffer) => new Uint8Array(buffer),
    );
  }
  if (typeof file.text === 'function') {
    return Promise.resolve(file.text()).then((text) =>
      sharedEncoder.encode(text),
    );
  }
  return Promise.resolve(new Uint8Array(0));
}

function browserFileName(
  file: BrowserFileLike,
  handle?: BrowserFileHandleLike,
): string {
  if (typeof file.name === 'string' && file.name.length > 0) return file.name;
  if (
    handle !== undefined &&
    typeof handle.name === 'string' &&
    handle.name.length > 0
  ) {
    return handle.name;
  }
  return 'import.csv';
}

function executeInputImport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  syncImportedDelimiter: SyncImportedDelimiter,
): Promise<void> | void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.csv,.tsv,text/csv,text/tab-separated-values';
  const stylable = input as unknown as {
    style?: { display?: string };
  };
  if (stylable.style !== undefined) {
    stylable.style.display = 'none';
  }

  const eventTarget = input as unknown as {
    onchange?: (() => void) | null;
    oncancel?: (() => void) | null;
  };
  let pending: Promise<void> | undefined;
  let settled = false;

  function detach(): void {
    if (typeof input.removeEventListener === 'function') {
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
    }
    if (eventTarget.onchange === onChange) eventTarget.onchange = null;
    if (eventTarget.oncancel === onCancel) eventTarget.oncancel = null;
    const parent = input.parentNode;
    if (
      parent !== null &&
      parent !== undefined &&
      typeof parent.removeChild === 'function'
    ) {
      try {
        parent.removeChild(input);
      } catch {
        // Ignore DOM cleanup errors for detached or synthetic inputs.
      }
    }
  }

  function onChange(): void {
    if (settled) return;
    settled = true;
    const files = input.files;
    const file =
      files !== null && files !== undefined && files.length > 0
        ? files[0]
        : undefined;
    detach();
    if (file === undefined) return;
    pending = readBrowserFileBytes(file)
      .then((bytes) => {
        loadCsvBytes(
          api,
          cmdCtx,
          bytes,
          browserFileName(file),
          undefined,
          syncImportedDelimiter,
        );
      })
      .catch(() => {
        api.notify(
          translate(api, 'csv.notify.importFailed', 'CSV import failed'),
          { hue: 'red' },
        );
      });
  }

  function onCancel(): void {
    if (settled) return;
    settled = true;
    detach();
  }

  if (typeof input.addEventListener === 'function') {
    input.addEventListener('change', onChange);
    input.addEventListener('cancel', onCancel);
  }
  eventTarget.onchange = onChange;
  eventTarget.oncancel = onCancel;

  const body = document.body as HTMLElement | null | undefined;
  if (
    body !== null &&
    body !== undefined &&
    typeof body.appendChild === 'function'
  ) {
    body.appendChild(input);
  }
  if (typeof input.click === 'function') {
    input.click();
  }
  return pending;
}

async function handlePickerFailure(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  error: unknown,
  syncImportedDelimiter: SyncImportedDelimiter,
): Promise<void> {
  if (isAbortError(error)) return;
  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    await executeInputImport(api, cmdCtx, syncImportedDelimiter);
    return;
  }
  api.notify(
    translate(api, 'csv.notify.importFailed', 'CSV import failed'),
    { hue: 'red' },
  );
}

async function executePickerImport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  pickerWindow: PickerWindowLike,
  syncImportedDelimiter: SyncImportedDelimiter,
): Promise<void> {
  let handles: readonly BrowserFileHandleLike[];
  try {
    const openPicker = pickerWindow.showOpenFilePicker;
    if (openPicker === undefined) return;
    handles = await Promise.resolve(
      openPicker.call(pickerWindow, {
        multiple: false,
        types: [
          {
            description: 'CSV / TSV',
            accept: {
              'text/csv': ['.csv'],
              'text/tab-separated-values': ['.tsv'],
            },
          },
        ],
      }),
    );
  } catch (error) {
    await handlePickerFailure(api, cmdCtx, error, syncImportedDelimiter);
    return;
  }
  if (!Array.isArray(handles) || handles.length === 0) return;
  const handle = handles[0];
  if (handle === undefined) return;
  try {
    const file = await Promise.resolve(handle.getFile());
    const bytes = await readBrowserFileBytes(file);
    loadCsvBytes(
      api,
      cmdCtx,
      bytes,
      browserFileName(file, handle),
      undefined,
      syncImportedDelimiter,
    );
  } catch (error) {
    if (isAbortError(error)) return;
    await handlePickerFailure(api, cmdCtx, error, syncImportedDelimiter);
  }
}

async function executeIoImport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  io: NonNullable<WorkbenchService['io']>,
  syncImportedDelimiter: SyncImportedDelimiter,
): Promise<void> {
  if (typeof io.openFiles !== 'function') return;
  try {
    const picked = await Promise.resolve(
      io.openFiles({
        accept: '.csv,.tsv,text/csv,text/tab-separated-values',
        multiple: false,
        title: translate(api, 'csv.menu.importCsv', 'Import CSV…'),
      }),
    );
    if (!Array.isArray(picked) || picked.length === 0) return;
    const file = picked[0];
    if (file === undefined) return;
    const fileName =
      typeof file.fileName === 'string' && file.fileName.length > 0
        ? file.fileName
        : 'import.csv';
    loadCsvBytes(
      api,
      cmdCtx,
      file.bytes,
      fileName,
      undefined,
      syncImportedDelimiter,
    );
  } catch (error) {
    if (isAbortError(error)) return;
    api.notify(
      translate(api, 'csv.notify.importFailed', 'CSV import failed'),
      { hue: 'red' },
    );
  }
}

function executeImportCsv(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  syncImportedDelimiter: SyncImportedDelimiter,
): void | Promise<void> {
  const request = parseImportRequest(cmdCtx?.args);
  if (request !== undefined) {
    loadCsvBytes(
      api,
      cmdCtx,
      request.bytes,
      request.fileName,
      request.delimiter,
      syncImportedDelimiter,
    );
    return;
  }

  const workbench = api.ctx.getService(WorkbenchServiceKey);
  if (
    workbench?.io !== undefined &&
    typeof workbench.io.openFiles === 'function'
  ) {
    return executeIoImport(
      api,
      cmdCtx,
      workbench.io,
      syncImportedDelimiter,
    );
  }

  const pickerWindow =
    typeof window !== 'undefined'
      ? (window as unknown as PickerWindowLike)
      : undefined;
  if (
    pickerWindow !== undefined &&
    typeof pickerWindow.showOpenFilePicker === 'function'
  ) {
    return executePickerImport(
      api,
      cmdCtx,
      pickerWindow,
      syncImportedDelimiter,
    );
  }

  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    return executeInputImport(api, cmdCtx, syncImportedDelimiter);
  }

  api.notify(
    translate(
      api,
      'csv.notify.pickerUnavailable',
      'CSV file picker is unavailable in this environment',
    ),
    { hue: 'amber' },
  );
}

function copyToClipboard(text: string): void {
  try {
    if (typeof navigator === 'undefined') return;
    const clipboard = navigator.clipboard as
      | {
          readonly writeText?: (value: string) => Promise<void>;
        }
      | undefined;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      return;
    }
    void Promise.resolve(clipboard.writeText(text)).catch(() => {
      // Clipboard permission denials and unavailable documents are non-fatal.
    });
  } catch {
    // Ignore clipboard access errors in restricted environments.
  }
}

function fileNameStem(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.length > 0 ? stem : 'export';
}

function triggerDownload(
  text: string,
  delimiter: CsvDelimiter,
  sourceFileName: string,
): void {
  if (typeof document === 'undefined') return;
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  try {
    const extension = delimiter === '\t' ? '.tsv' : '.csv';
    const downloadName = `${fileNameStem(sourceFileName)}${extension}`;
    const type =
      delimiter === '\t' ? 'text/tab-separated-values' : 'text/csv';
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = downloadName;
    const stylable = anchor as unknown as {
      style?: { display?: string };
    };
    if (stylable.style !== undefined) {
      stylable.style.display = 'none';
    }
    const body = document.body as HTMLElement | null | undefined;
    if (
      body !== null &&
      body !== undefined &&
      typeof body.appendChild === 'function'
    ) {
      body.appendChild(anchor);
    }
    if (typeof anchor.click === 'function') {
      anchor.click();
    }
    const parent = anchor.parentNode;
    if (
      parent !== null &&
      parent !== undefined &&
      typeof parent.removeChild === 'function'
    ) {
      try {
        parent.removeChild(anchor);
      } catch {
        // Ignore synthetic DOM cleanup errors.
      }
    }
    if (typeof URL.revokeObjectURL === 'function') {
      const revoke = (): void => {
        URL.revokeObjectURL(url);
      };
      if (
        typeof window !== 'undefined' &&
        typeof window.setTimeout === 'function'
      ) {
        window.setTimeout(revoke, 1000);
      } else {
        revoke();
      }
    }
  } catch {
    // Download support is best-effort in restricted environments.
  }
}

interface ExecuteExportOptions {
  readonly download?: boolean;
}

function buildExportMessage(
  api: ExtensionAPI,
  delimiter: CsvDelimiter,
  rowCount: number,
  byteCount: number,
): string {
  return delimiter === '\t'
    ? translate(
        api,
        'csv.notify.exportedTsv',
        'Exported {rows} rows ({bytes} bytes) as TSV',
        { rows: rowCount, bytes: byteCount },
      )
    : translate(
        api,
        'csv.notify.exportedCsv',
        'Exported {rows} rows ({bytes} bytes) as CSV',
        { rows: rowCount, bytes: byteCount },
      );
}

function executeExport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  delimiter: CsvDelimiter | undefined,
  options?: ExecuteExportOptions,
): void | Promise<void> {
  const workbench = api.ctx.getService(WorkbenchServiceKey);
  const store =
    cmdCtx?.store ??
    workbench?.store.peek() ??
    api.ctx.getService(DocStoreKey);
  if (store === undefined) return;

  const resolvedDelimiter = delimiter ?? getCsvDelimiterForReader(store.reader);
  const csvText = serializeCsv(store.reader, { delimiter: resolvedDelimiter });
  const exportBytes = sharedEncoder.encode(csvText);
  const byteCount = exportBytes.byteLength;
  const parsed = parseCsvRows(csvText, resolvedDelimiter);
  const rowCount = parsed.rows.length;
  const sourceFileName = workbench?.fileName.peek() ?? '';
  const extension = resolvedDelimiter === '\t' ? '.tsv' : '.csv';
  const downloadName =
    sourceFileName.trim().length > 0
      ? `${fileNameStem(sourceFileName)}${extension}`
      : `export${extension}`;
  const mimeType =
    resolvedDelimiter === '\t' ? 'text/tab-separated-values' : 'text/csv';
  const message = buildExportMessage(
    api,
    resolvedDelimiter,
    rowCount,
    byteCount,
  );

  copyToClipboard(csvText);

  if (options?.download === true) {
    const io = workbench?.io;
    if (io !== undefined && typeof io.saveFile === 'function') {
      let filePath: string | undefined;
      try {
        filePath = workbench?.filePath?.peek() ?? undefined;
      } catch {
        filePath = undefined;
      }
      let pending: Promise<{
        readonly saved: boolean;
        readonly fileName?: string;
        readonly filePath?: string;
      } | undefined>;
      try {
        pending = Promise.resolve(
          io.saveFile({
            defaultFileName: downloadName,
            bytes: exportBytes,
            mimeType,
            ...(filePath !== undefined && filePath.length > 0
              ? { filePath }
              : {}),
          }),
        );
      } catch {
        triggerDownload(csvText, resolvedDelimiter, sourceFileName);
        api.notify(message);
        return;
      }
      return pending
        .then((result) => {
          if (result === undefined || result.saved !== false) {
            api.notify(message);
          }
        })
        .catch(() => {
          triggerDownload(csvText, resolvedDelimiter, sourceFileName);
          api.notify(message);
        });
    }
    triggerDownload(csvText, resolvedDelimiter, sourceFileName);
  }
  api.notify(message);
}

function isDocStore(value: unknown): value is DocStore {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    dispatch?: unknown;
    selection?: unknown;
    reader?: unknown;
  };
  if (
    typeof candidate.dispatch !== 'function' ||
    typeof candidate.selection !== 'function' ||
    typeof candidate.reader !== 'object' ||
    candidate.reader === null
  ) {
    return false;
  }
  return (
    typeof (candidate.reader as { exists?: unknown }).exists === 'function'
  );
}

function menuCtxToCommandContext(
  api: ExtensionAPI,
  menuCtx: unknown,
): CommandContext {
  if (isDocStore(menuCtx)) {
    return { ctx: api.ctx, store: menuCtx };
  }
  if (typeof menuCtx !== 'object' || menuCtx === null) {
    return {
      ctx: api.ctx,
      ...(menuCtx !== undefined ? { args: menuCtx } : {}),
    };
  }
  const record = menuCtx as Record<string, unknown>;
  const rawStore = record.store;
  const store = isDocStore(rawStore) ? rawStore : undefined;
  const args = Object.prototype.hasOwnProperty.call(record, 'args')
    ? record.args
    : record;
  return {
    ctx: api.ctx,
    ...(store !== undefined ? { store } : {}),
    ...(args !== undefined ? { args } : {}),
  };
}

export function createCsvPluginExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-csv',
    version: '2.0.0-alpha.1',
    activate(api: ExtensionAPI): void {
      api.registerCodec(csvCodecPlugin);

      api.registerEditorLanguage({
        id: 'csv',
        aliases: ['csv'],
        extensions: ['.csv'],
        mimeTypes: ['text/csv'],
        monarchTokensProvider: createCsvMonarchLanguage(','),
      });
      api.registerEditorLanguage({
        id: 'tsv',
        aliases: ['tsv'],
        extensions: ['.tsv'],
        mimeTypes: ['text/tab-separated-values'],
        monarchTokensProvider: createCsvMonarchLanguage('\t'),
      });

      api.registerTableExporter({
        id: 'typetree.tableExporter.csv',
        label: 'CSV',
        extension: '.csv',
        mimeType: 'text/csv',
        order: 10,
        exportTable(ctx: TableExportContext): string {
          return serializeTableToCsv(
            ctx.reader,
            ctx.tableId,
            ctx.columns,
            ctx.rowIds,
            {
              delimiter: tableDelimiter(ctx, ','),
              ...(ctx.getCellNodeId
                ? { getCellNodeId: ctx.getCellNodeId }
                : {}),
              ...(ctx.getCellText ? { getCellText: ctx.getCellText } : {}),
              ...(ctx.isGhostCell ? { isGhostCell: ctx.isGhostCell } : {}),
            },
          );
        },
      });
      api.registerTableExporter({
        id: 'typetree.tableExporter.tsv',
        label: 'TSV',
        extension: '.tsv',
        mimeType: 'text/tab-separated-values',
        order: 20,
        exportTable(ctx: TableExportContext): string {
          return serializeTableToCsv(
            ctx.reader,
            ctx.tableId,
            ctx.columns,
            ctx.rowIds,
            {
              delimiter: tableDelimiter(ctx, '\t'),
              ...(ctx.getCellNodeId
                ? { getCellNodeId: ctx.getCellNodeId }
                : {}),
              ...(ctx.getCellText ? { getCellText: ctx.getCellText } : {}),
              ...(ctx.isGhostCell ? { isGhostCell: ctx.isGhostCell } : {}),
            },
          );
        },
      });

      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', CSV_I18N_EN);
        api.registerI18n('zh-CN', CSV_I18N_ZH);
      }

      const delimiterSignal = signal<CsvDelimiter>(',');
      let lastFileName: string | undefined;
      let lastReader: DocReader | undefined;
      let pendingImport:
        | { readonly fileName: string; readonly delimiter: CsvDelimiter }
        | undefined;

      const resolveActiveStore = (): DocStore | undefined => {
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        return workbench?.store.peek() ?? api.ctx.getService(DocStoreKey);
      };

      const syncImportedDelimiter: SyncImportedDelimiter = (
        importedFileName,
        delimiter,
      ) => {
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        if (workbench !== undefined) {
          const currentName = workbench.fileName.peek();
          lastFileName = currentName;
          pendingImport =
            currentName === importedFileName
              ? undefined
              : { fileName: importedFileName, delimiter };
        } else {
          pendingImport = { fileName: importedFileName, delimiter };
        }
        setCsvDelimiterForReader(resolveActiveStore()?.reader, delimiter);
        delimiterSignal.set(delimiter);
      };

      const reparseCsvDocument = (delimiter: CsvDelimiter): void => {
        if (api.scope.disposed) return;
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        const store =
          workbench?.store.peek() ?? api.ctx.getService(DocStoreKey);
        if (workbench === undefined && store === undefined) return;

        const isDirty = workbench?.dirty?.peek() === true;
        const rawOriginalCsv =
          !isDirty && store !== undefined
            ? getRawCsvSourceText(store.reader.sourceBytes)
            : undefined;
        let currentColCount = 0;
        if (store !== undefined) {
          const firstRow = store.reader.firstChild(store.reader.rootId);
          if (firstRow !== -1) {
            currentColCount = Math.floor(store.reader.childCount(firstRow) / 2);
          }
        }
        const canRescueFromRaw =
          rawOriginalCsv !== undefined &&
          currentColCount <= 1 &&
          parseCsvRows(rawOriginalCsv, delimiter).headers.length > 1;
        let sourceText: string | undefined = canRescueFromRaw
          ? rawOriginalCsv
          : undefined;
        if (sourceText === undefined && workbench !== undefined) {
          try {
            const exported = workbench.exportDocumentBytes(csvCodecPlugin.id);
            if (
              exported instanceof Uint8Array &&
              exported.byteLength > 0
            ) {
              sourceText = sharedDecoder.decode(exported);
            }
          } catch {
            sourceText = undefined;
          }
        }
        if (sourceText === undefined && store !== undefined) {
          sourceText = serializeCsv(store.reader, { delimiter });
        }
        if (sourceText === undefined) return;

        const parsed = parseCsvRows(sourceText, delimiter);
        if (workbench !== undefined) {
          const bytes = sharedEncoder.encode(
            serializeParsedRows(parsed, delimiter),
          );
          const currentName = workbench.fileName.peek();
          const fileName =
            currentName.trim().length > 0 ? currentName : 'untitled.csv';
          stageRawCsvSourceTextForBytes(
            bytes,
            canRescueFromRaw ? rawOriginalCsv : undefined,
          );
          try {
            workbench.loadDocumentBytes(
              bytes,
              fileName,
              csvCodecPlugin.id,
            );
          } finally {
            stageRawCsvSourceTextForBytes(bytes, undefined);
          }
          const loadedReader = resolveActiveStore()?.reader;
          if (loadedReader !== undefined) {
            setCsvDelimiterForReader(loadedReader, delimiter);
          }
          workbench.setViewMode?.('table');
          return;
        }
        if (store !== undefined) {
          if (spliceParsedCsvRows(store, parsed, 'Change CSV delimiter')) {
            setCsvDelimiterForReader(store.reader, delimiter);
          }
        }
      };

      const cycleDelimiter = (): void => {
        if (api.scope.disposed) return;
        const currentReader = resolveActiveStore()?.reader;
        const next = nextDelimiter(
          currentReader !== undefined
            ? getCsvDelimiterForReader(currentReader)
            : delimiterSignal.peek(),
        );
        setCsvDelimiterForReader(currentReader, next);
        delimiterSignal.set(next);
        reparseCsvDocument(next);
        api.notify(
          translate(
            api,
            'csv.notify.delimiterChanged',
            'CSV delimiter changed to {delimiter}',
            { delimiter: delimiterLabel(api, next) },
          ),
        );
      };

      const category = localizedCategory(api);
      const exportCsvCommand: CommandDefinition = {
        id: 'csv.exportCsv',
        titleKey: 'csv.command.exportCsv',
        category,
        execute(cmdCtx: CommandContext): void | Promise<void> {
          return executeExport(api, cmdCtx, undefined);
        },
      };
      const exportTsvCommand: CommandDefinition = {
        id: 'csv.exportTsv',
        titleKey: 'csv.command.exportTsv',
        category,
        execute(cmdCtx: CommandContext): void | Promise<void> {
          return executeExport(api, cmdCtx, '\t');
        },
      };
      const importCsvCommand: CommandDefinition = {
        id: 'csv.importCsv',
        titleKey: 'csv.command.importCsv',
        category,
        execute(cmdCtx: CommandContext): void | Promise<void> {
          return executeImportCsv(api, cmdCtx, syncImportedDelimiter);
        },
      };

      api.registerCommand(exportCsvCommand);
      api.registerCommand(exportTsvCommand);
      api.registerCommand(importCsvCommand);

      if (typeof api.registerMenuItem === 'function') {
        api.registerMenuItem({
          id: 'csv.menu.file.import',
          location: 'menubar/file',
          group: '3_import_export',
          order: 10,
          icon: 'upload',
          label: () => translate(api, 'csv.menu.importCsv', 'Import CSV…'),
          run: (menuCtx) =>
            executeImportCsv(
              api,
              menuCtxToCommandContext(api, menuCtx),
              syncImportedDelimiter,
            ),
        });
        api.registerMenuItem({
          id: 'csv.menu.file.export',
          location: 'menubar/file',
          group: '3_import_export',
          order: 20,
          icon: 'download',
          label: () => translate(api, 'csv.menu.exportCsv', 'Export as CSV…'),
          run: (menuCtx) =>
            executeExport(
              api,
              menuCtxToCommandContext(api, menuCtx),
              undefined,
              { download: true },
            ),
        });
      }

      const serviceTick = signal(0);
      let statusDisposer: Disposer | undefined;
      let statusRegistered = false;
      let lastRenderedText: string | undefined;
      let lastRenderedTitle: string | undefined;

      const disposeStatusItem = (): void => {
        statusRegistered = false;
        lastRenderedText = undefined;
        lastRenderedTitle = undefined;
        const disposer = statusDisposer;
        statusDisposer = undefined;
        disposer?.();
      };

      const offWorkbench = api.ctx.onServiceChange(
        WorkbenchServiceKey,
        () => {
          serviceTick.set(serviceTick.peek() + 1);
        },
      );
      const offI18n = api.ctx.onServiceChange(I18nRegistryKey, () => {
        serviceTick.set(serviceTick.peek() + 1);
      });

      const stopReactive = effect(() => {
        serviceTick();
        const i18n = api.ctx.getService(I18nRegistryKey);
        i18n?.locale();
        const workbench = api.ctx.getService(WorkbenchServiceKey);
        delimiterSignal();

        let isCsv = false;
        let activeStore: DocStore | undefined;
        if (workbench !== undefined) {
          activeStore = workbench.store();
          const activeCodecId = workbench.activeCodecId();
          const fileName = workbench.fileName();
          const lower = fileName.toLowerCase();
          const isTsv = lower.endsWith('.tsv');
          isCsv =
            activeCodecId === csvCodecPlugin.id ||
            lower.endsWith('.csv') ||
            isTsv;
          if (isCsv) {
            const reader = activeStore?.reader;
            const readerChanged = reader !== lastReader;
            if (fileName !== lastFileName || readerChanged) {
              const pending =
                pendingImport !== undefined &&
                pendingImport.fileName === fileName
                  ? pendingImport
                  : undefined;
              pendingImport = undefined;
              if (pending !== undefined) {
                if (delimiterSignal.peek() !== pending.delimiter) {
                  delimiterSignal.set(pending.delimiter);
                }
              } else if (readerChanged) {
                const stored =
                  reader !== undefined
                    ? getStoredCsvDelimiterForReader(reader)
                    : undefined;
                if (stored !== undefined) {
                  if (delimiterSignal.peek() !== stored) {
                    delimiterSignal.set(stored);
                  }
                } else if (isTsv) {
                  if (delimiterSignal.peek() !== '\t') {
                    delimiterSignal.set('\t');
                  }
                } else if (
                  lower.endsWith('.csv') &&
                  delimiterSignal.peek() !== ','
                ) {
                  delimiterSignal.set(',');
                }
              } else if (isTsv) {
                if (delimiterSignal.peek() !== '\t') {
                  delimiterSignal.set('\t');
                }
              } else if (
                lower.endsWith('.csv') &&
                delimiterSignal.peek() === '\t'
              ) {
                delimiterSignal.set(',');
              }
              lastFileName = fileName;
              lastReader = reader;
            }
          } else {
            lastFileName = undefined;
            lastReader = undefined;
            pendingImport = undefined;
          }
        } else {
          activeStore = api.ctx.getService(DocStoreKey);
          lastFileName = undefined;
          lastReader = undefined;
          pendingImport = undefined;
        }

        if (!isCsv) {
          disposeStatusItem();
          return;
        }

        const delimiter = delimiterSignal.peek();
        if (activeStore !== undefined) {
          setCsvDelimiterForReader(activeStore.reader, delimiter);
        }
        const text = statusTextForDelimiter(delimiter);
        const title = translate(
          api,
          'csv.status.delimiterTitle',
          'CSV Delimiter: {delimiter} — Click to cycle',
          { delimiter: delimiterLabel(api, delimiter) },
        );
        if (!statusRegistered) {
          const statusItem: ExtensionStatusBarItem = {
            id: 'csv.delimiter',
            align: 'right',
            order: 35,
            icon: 'table',
            text,
            title,
            hue: 'cyan',
            onClick: cycleDelimiter,
          };
          statusDisposer = api.registerStatusItem(statusItem);
          statusRegistered = true;
          lastRenderedText = text;
          lastRenderedTitle = title;
        } else if (text !== lastRenderedText || title !== lastRenderedTitle) {
          lastRenderedText = text;
          lastRenderedTitle = title;
          api.updateStatusItem('csv.delimiter', { text, title });
        }
      });

      api.effect(() => {
        stopReactive();
        disposeStatusItem();
        offWorkbench();
        offI18n();
      });
    },
  });
}

export const csvPluginExtension: ExtensionDefinition =
  createCsvPluginExtension();

export default csvPluginExtension;
