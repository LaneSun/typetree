import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type SemanticSelection,
  type SerializedSubtree,
} from '@typetree/core';
import {
  DocStoreKey,
  I18nRegistryKey,
  WorkbenchServiceKey,
  defineExtension,
  type CommandContext,
  type CommandDefinition,
  type ExtensionAPI,
  type ExtensionDefinition,
  type ExtensionStatusBarItem,
} from '@typetree/plugin-sdk';
import {
  inferCsvCellValue,
  parseCsvRows,
  serializeCsv,
  serializeNodeToCsv,
  type CsvParseRowsResult,
} from './csv-parser.js';
import { csvCodecPlugin } from './codec.js';

export * from './csv-parser.js';
export * from './codec.js';

export const SAMPLE_CSV_DATA: string = [
  'service,region,requests,p95_ms,error_rate,billable,zip_code,recorded_at,notes',
  'gateway,us-east-1,18420,42.5,0.0012,true,02138,2026-12-01T00:00:00Z,"Primary edge ingress, healthy"',
  'auth,us-west-2,9321,18.75,0.0004,true,07030,2026-12-01T00:01:00Z,"Token exchange ""fast path"" under 20ms"',
  'billing,eu-west-1,4120,128.4,0.0041,true,00142,2026-12-01T00:02:00Z,"Invoice settlement, retries enabled"',
  'search,us-east-1,27504,63.2,0.0020,false,01001,2026-12-01T00:03:00Z,"Full-text index ""hot"" shard, ranked"',
  'ledger,eu-central-1,2870,211.9,0.0085,true,08030,2026-12-01T00:04:00Z,"Double-entry commits, fsync on"',
  'notify,ap-southeast-1,15600,37.4,0.0018,true,04107,2026-12-01T00:05:00Z,"Push fanout, batching enabled"',
  'analytics,us-west-2,1240,640.25,0.012,false,03031,2026-12-01T00:06:00Z,"Columnar rollups, cold tier"',
  'ml-ranking,eu-west-1,7892,89.6,0.0034,true,02139,2026-12-01T00:07:00Z,"Embedding lookup, ""v2"" model, shaded"',
  'support,ap-northeast-1,3390,55.1,0.0022,true,06103,2026-12-01T00:08:00Z,"Ticket routing, SLA guarded"',
  'audit,us-east-1,890,310.0,0.0009,true,02001,2026-12-01T00:09:00Z,"Compliance trail, immutable"',
  'export,eu-central-1,640,415.7,0.0064,false,00142,2026-12-01T00:10:00Z,"CSV batch export, compressed"',
  'health-check,global,52000,12.5,0.0001,true,07030,2026-12-01T00:11:00Z,"Synthetic probes, ""global"" anycast"',
].join('\n');

export const CSV_I18N_EN: Readonly<Record<string, string>> = {
  'csv.category': 'CSV',
  'csv.command.loadSample': 'Load Sample Metrics Table',
  'csv.command.exportCsv': 'Export Document as CSV',
  'csv.command.exportTsv': 'Export Document as TSV',
  'csv.command.importCsv': 'Import CSV…',
  'csv.menu.importCsv': 'Import CSV…',
  'csv.menu.exportCsv': 'Export as CSV…',
  'csv.menu.tableExportCsv': 'CSV · Plugin (.csv)',
  'csv.menu.tableExportDetail': 'RFC 4180 · plugin',
  'csv.status.ready': 'CSV · Ready',
  'csv.status.title': 'CSV: Load Sample Metrics Table',
  'csv.label.table': 'Table',
  'csv.label.rows': 'Rows',
  'csv.label.columns': 'Columns',
  'csv.label.delimiter': 'Delimiter',
  'csv.notify.loaded': 'Loaded {rows} rows × {cols} columns from CSV',
  'csv.notify.exportedCsv': 'Exported {rows} rows ({bytes} bytes) as CSV',
  'csv.notify.exportedTsv': 'Exported {rows} rows ({bytes} bytes) as TSV',
};

export const CSV_I18N_ZH: Readonly<Record<string, string>> = {
  'csv.category': 'CSV',
  'csv.command.loadSample': '加载示例指标表',
  'csv.command.exportCsv': '导出为 CSV',
  'csv.command.exportTsv': '导出为 TSV',
  'csv.command.importCsv': '导入 CSV…',
  'csv.menu.importCsv': '导入 CSV…',
  'csv.menu.exportCsv': '导出为 CSV…',
  'csv.menu.tableExportCsv': 'CSV · 插件 (.csv)',
  'csv.menu.tableExportDetail': 'RFC 4180 · 插件',
  'csv.status.ready': 'CSV · 就绪',
  'csv.status.title': 'CSV：加载示例指标表',
  'csv.label.table': '表格',
  'csv.label.rows': '行',
  'csv.label.columns': '列',
  'csv.label.delimiter': '分隔符',
  'csv.notify.loaded': '已从 CSV 加载 {rows} 行 × {cols} 列',
  'csv.notify.exportedCsv': '已导出 {rows} 行（{bytes} 字节）为 CSV',
  'csv.notify.exportedTsv': '已导出 {rows} 行（{bytes} 字节）为 TSV',
};

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder('utf-8');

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

function executeLoadSample(api: ExtensionAPI, cmdCtx?: CommandContext): void {
  const parsed = parseCsvRows(SAMPLE_CSV_DATA);
  const rowCount = parsed.rows.length;
  const colCount = parsed.headers.length;
  const workbench = api.ctx.getService(WorkbenchServiceKey);

  if (workbench !== undefined) {
    workbench.loadDocumentBytes(
      sharedEncoder.encode(SAMPLE_CSV_DATA),
      'api-metrics-sample.csv',
      csvCodecPlugin.id,
    );
    workbench.setViewMode?.('table');
    api.notify(
      `Loaded CSV sample: ${rowCount} rows × ${colCount} columns`,
    );
    return;
  }

  const store = cmdCtx?.store ?? api.ctx.getService(DocStoreKey);
  if (store === undefined) return;
  if (!spliceParsedCsvRows(store, parsed, 'Load CSV sample')) return;

  api.notify(
    `Loaded CSV sample: ${rowCount} rows × ${colCount} columns`,
  );
}

function translate(
  api: ExtensionAPI,
  key: string,
  fallback: string,
): string {
  const registry = api.ctx.getService(I18nRegistryKey);
  if (registry === undefined) return fallback;
  const value = registry.t(key);
  return value === key || value.length === 0 ? fallback : value;
}

function loadCsvBytes(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  bytes: Uint8Array,
  fileName: string,
  delimiter?: ',' | '\t' | ';',
): void {
  const text = sharedDecoder.decode(bytes);
  const parsed = parseCsvRows(text, delimiter);
  const rowCount = parsed.rows.length;
  const colCount = parsed.headers.length;
  const message = `Loaded CSV: ${rowCount} rows × ${colCount} columns`;

  const workbench = api.ctx.getService(WorkbenchServiceKey);
  if (workbench !== undefined) {
    workbench.loadDocumentBytes(bytes, fileName, csvCodecPlugin.id);
    workbench.setViewMode?.('table');
    api.notify(message);
    return;
  }

  const store = cmdCtx?.store ?? api.ctx.getService(DocStoreKey);
  if (store === undefined) return;
  if (!spliceParsedCsvRows(store, parsed, 'Import CSV')) return;
  api.notify(message);
}

type CsvDelimiter = ',' | '\t' | ';';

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
        loadCsvBytes(api, cmdCtx, bytes, browserFileName(file));
      })
      .catch(() => {
        // File read failures leave the current document unchanged.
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
): Promise<void> {
  if (isAbortError(error)) return;
  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    await executeInputImport(api, cmdCtx);
    return;
  }
  executeLoadSample(api, cmdCtx);
}

async function executePickerImport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  pickerWindow: PickerWindowLike,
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
    await handlePickerFailure(api, cmdCtx, error);
    return;
  }
  if (!Array.isArray(handles) || handles.length === 0) return;
  const handle = handles[0];
  if (handle === undefined) return;
  try {
    const file = await Promise.resolve(handle.getFile());
    const bytes = await readBrowserFileBytes(file);
    loadCsvBytes(api, cmdCtx, bytes, browserFileName(file, handle));
  } catch (error) {
    if (isAbortError(error)) return;
    await handlePickerFailure(api, cmdCtx, error);
  }
}

function executeImportCsv(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
): void | Promise<void> {
  const request = parseImportRequest(cmdCtx?.args);
  if (request !== undefined) {
    loadCsvBytes(
      api,
      cmdCtx,
      request.bytes,
      request.fileName,
      request.delimiter,
    );
    return;
  }

  const pickerWindow =
    typeof window !== 'undefined'
      ? (window as unknown as PickerWindowLike)
      : undefined;
  if (
    pickerWindow !== undefined &&
    typeof pickerWindow.showOpenFilePicker === 'function'
  ) {
    return executePickerImport(api, cmdCtx, pickerWindow);
  }

  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    return executeInputImport(api, cmdCtx);
  }

  executeLoadSample(api, cmdCtx);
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
  delimiter: ',' | '\t',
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
  readonly nodeId?: NodeId;
  readonly download?: boolean;
}

function executeExport(
  api: ExtensionAPI,
  cmdCtx: CommandContext | undefined,
  delimiter: ',' | '\t',
  options?: ExecuteExportOptions,
): void {
  const workbench = api.ctx.getService(WorkbenchServiceKey);
  const store =
    cmdCtx?.store ??
    workbench?.store.peek() ??
    api.ctx.getService(DocStoreKey);
  if (store === undefined) return;

  const nodeId = options?.nodeId;
  const csvText =
    nodeId !== undefined &&
    nodeId !== NONE_ID &&
    store.reader.exists(nodeId)
      ? serializeNodeToCsv(store.reader, nodeId, { delimiter })
      : serializeCsv(store.reader, { delimiter });
  const byteCount = sharedEncoder.encode(csvText).byteLength;
  const parsed = parseCsvRows(csvText, delimiter);
  const rowCount = parsed.rows.length;
  copyToClipboard(csvText);
  if (options?.download === true) {
    triggerDownload(csvText, delimiter, workbench?.fileName.peek() ?? '');
  }
  const formatLabel = delimiter === '\t' ? 'TSV' : 'CSV';
  api.notify(
    `Exported ${rowCount} rows (${byteCount} bytes) as ${formatLabel}`,
  );
}

function isNodeIdValue(value: unknown): value is NodeId {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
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

function resolveExplicitTableNodeId(
  reader: DocReader,
  menuCtx: unknown,
): NodeId | undefined {
  if (isNodeIdValue(menuCtx)) {
    return reader.exists(menuCtx) ? menuCtx : undefined;
  }
  if (typeof menuCtx !== 'object' || menuCtx === null) return undefined;
  const record = menuCtx as Record<string, unknown>;
  const candidates: readonly unknown[] = [
    record.tableId,
    record.containerId,
    record.nodeId,
  ];
  for (const candidate of candidates) {
    if (isNodeIdValue(candidate) && reader.exists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function isContainerKind(kind: NodeKind): boolean {
  return kind === NodeKind.Sequence || kind === NodeKind.Mapping;
}

function allMappingValuesAreMappings(
  reader: DocReader,
  mappingId: NodeId,
): boolean {
  let valueCount = 0;
  for (const childId of reader.childrenOf(mappingId)) {
    if ((reader.flags(childId) & FLAG_IS_KEY) !== 0) continue;
    valueCount += 1;
    if (reader.kind(childId) !== NodeKind.Mapping) return false;
  }
  return valueCount > 0;
}

function resolveTableNodeFromNode(
  reader: DocReader,
  nodeId: NodeId,
): NodeId | undefined {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return undefined;
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Sequence) return nodeId;
  if (kind === NodeKind.Mapping) {
    const parent = reader.parent(nodeId);
    if (
      parent !== NONE_ID &&
      reader.exists(parent) &&
      reader.kind(parent) === NodeKind.Sequence
    ) {
      return parent;
    }
    return nodeId;
  }
  if (kind !== NodeKind.Scalar) return undefined;

  const parent = reader.parent(nodeId);
  if (parent === NONE_ID || !reader.exists(parent)) return undefined;
  const grandparent = reader.parent(parent);
  if (grandparent !== NONE_ID && reader.exists(grandparent)) {
    if (reader.kind(grandparent) === NodeKind.Sequence) return grandparent;
    if (
      reader.kind(parent) === NodeKind.Mapping &&
      reader.kind(grandparent) === NodeKind.Mapping &&
      allMappingValuesAreMappings(reader, grandparent)
    ) {
      return grandparent;
    }
  }
  return isContainerKind(reader.kind(parent)) ? parent : undefined;
}

function resolveSelectionTableNodeId(
  reader: DocReader,
  selection: SemanticSelection | null,
): NodeId | undefined {
  if (selection === null) return undefined;
  switch (selection.type) {
    case 'cells':
      return selection.containerId !== NONE_ID &&
        reader.exists(selection.containerId)
        ? selection.containerId
        : undefined;
    case 'nodes': {
      const focusId =
        selection.focusId !== NONE_ID
          ? selection.focusId
          : (selection.nodeIds[0] ?? NONE_ID);
      return resolveTableNodeFromNode(reader, focusId);
    }
    case 'text':
      return resolveTableNodeFromNode(reader, selection.nodeId);
    case 'slot': {
      const parentId = selection.parentId;
      if (parentId === NONE_ID || !reader.exists(parentId)) return undefined;
      return isContainerKind(reader.kind(parentId)) ? parentId : undefined;
    }
  }
}

function resolveActiveTableNodeId(
  api: ExtensionAPI,
  store: DocStore,
  menuCtx: unknown,
): NodeId {
  const explicit = resolveExplicitTableNodeId(store.reader, menuCtx);
  if (explicit !== undefined) return explicit;

  const workbench = api.ctx.getService(WorkbenchServiceKey);
  const wbStore = workbench?.store.peek();
  const selection =
    workbench !== undefined && store === wbStore
      ? workbench.selection.peek()
      : store.selection.peek();
  const fromSelection = resolveSelectionTableNodeId(
    store.reader,
    selection,
  );
  if (fromSelection !== undefined) return fromSelection;
  return store.reader.rootId;
}

function executeTableExportCsv(
  api: ExtensionAPI,
  menuCtx: unknown,
): void {
  const cmdCtx = menuCtxToCommandContext(api, menuCtx);
  const workbench = api.ctx.getService(WorkbenchServiceKey);
  const store =
    cmdCtx.store ??
    workbench?.store.peek() ??
    api.ctx.getService(DocStoreKey);
  if (store === undefined) return;
  const nodeId = resolveActiveTableNodeId(api, store, menuCtx);
  executeExport(api, cmdCtx, ',', { nodeId, download: true });
}

export function createCsvPluginExtension(): ExtensionDefinition {
  return defineExtension({
    id: '@typetree/plugin-csv',
    version: '2.0.0-alpha.0',
    activate(api: ExtensionAPI): void {
      api.registerCodec(csvCodecPlugin);

      if (api.ctx.getService(I18nRegistryKey) !== undefined) {
        api.registerI18n('en-US', CSV_I18N_EN);
        api.registerI18n('zh-CN', CSV_I18N_ZH);
      }

      const loadSampleCommand: CommandDefinition = {
        id: 'csv.loadSample',
        titleKey: 'csv.command.loadSample',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void {
          executeLoadSample(api, cmdCtx);
        },
      };
      const exportCsvCommand: CommandDefinition = {
        id: 'csv.exportCsv',
        titleKey: 'csv.command.exportCsv',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void {
          executeExport(api, cmdCtx, ',');
        },
      };
      const exportTsvCommand: CommandDefinition = {
        id: 'csv.exportTsv',
        titleKey: 'csv.command.exportTsv',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void {
          executeExport(api, cmdCtx, '\t');
        },
      };
      const importCsvCommand: CommandDefinition = {
        id: 'csv.importCsv',
        titleKey: 'csv.command.importCsv',
        category: 'CSV',
        execute(cmdCtx: CommandContext): void | Promise<void> {
          return executeImportCsv(api, cmdCtx);
        },
      };

      api.registerCommand(loadSampleCommand);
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
            executeImportCsv(api, menuCtxToCommandContext(api, menuCtx)),
        });
        api.registerMenuItem({
          id: 'csv.menu.file.export',
          location: 'menubar/file',
          group: '3_import_export',
          order: 20,
          icon: 'download',
          label: () => translate(api, 'csv.menu.exportCsv', 'Export as CSV…'),
          run: (menuCtx) =>
            executeExport(api, menuCtxToCommandContext(api, menuCtx), ',', {
              download: true,
            }),
        });
        api.registerMenuItem({
          id: 'csv.menu.table.exportCsv',
          location: 'table/toolbar',
          group: '2_plugin_export',
          order: 10,
          icon: 'table',
          label: () =>
            translate(api, 'csv.menu.tableExportCsv', 'CSV · Plugin (.csv)'),
          detail: () =>
            translate(
              api,
              'csv.menu.tableExportDetail',
              'RFC 4180 · plugin',
            ),
          run: (menuCtx) => executeTableExportCsv(api, menuCtx),
        });
      }

      const statusItem: ExtensionStatusBarItem = {
        id: 'csv.delimiter',
        align: 'right',
        order: 35,
        icon: 'table',
        text: 'CSV · Ready',
        title: 'CSV: Load Sample Metrics Table',
        hue: 'cyan',
        onClick(): void {
          executeLoadSample(api);
        },
      };
      api.registerStatusItem(statusItem);
    },
  });
}

export const csvPluginExtension: ExtensionDefinition =
  createCsvPluginExtension();

export default csvPluginExtension;
