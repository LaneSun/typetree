import { Context, type Disposer } from '@typetree/kernel';
import {
  DocStore,
  FLAG_HAS_DUP_KEY,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  FacetRegistry,
  FocusStack,
  I18nRegistry,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  computed,
  effect,
  signal,
  type DocChangeEvent,
  type DocReader,
  type NodeId,
  type ReadonlySignal,
  type SemanticSelection,
  type SerializedSubtree,
  type SetScalarStep,
  type SpliceChildrenStep,
  type Step,
  type Transaction,
  type ViewStateEffect,
  type WritableSignal,
} from '@typetree/core';
import {
  CodecFacet,
  CommandFacet,
  DocStoreKey,
  FacetRegistryKey,
  FocusStackKey,
  I18nRegistryKey,
  KeymapFacet,
  LensFacet,
  SchemaFacet,
  WorkbenchServiceKey,
  ensureWorkbenchExtensionHost,
  onRevealView,
  type CodecPlugin,
  type CommandContext,
  type CommandDefinition,
  type ExtensionMenuItemDescriptor,
  type ExtensionViewDescriptor,
  type MountedExtension,
  type SchemaValidationIssue,
  type ViewBadgeState,
  type ViewContainerDescriptor,
  type WorkbenchExtensionHost,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import {
  BUILTIN_SCHEMA_CATALOG,
  JSON_I18N_EN,
  JSON_I18N_ZH,
  TYPE_SELECTOR_ITEMS,
  TableDrillStack,
  attachViewStateToStore,
  buildClearTransaction,
  buildClipboardPayload,
  buildDefaultSkeletonFromSchema,
  buildDeleteSelectionTransaction,
  buildDiscreteRowDeleteTransaction,
  buildDuplicateSelectionTransaction,
  buildEditScalarTransaction,
  buildExtractTransaction,
  buildGhostCellInsertTransaction,
  buildInsertTableRowTransaction,
  buildJsTransformTransaction,
  buildJsonDataTableMeta,
  buildJsonSubtreeFromValue,
  buildMatrixStepColumnsTransaction,
  buildPasteTransaction,
  buildPasteTsvTransaction,
  buildQuickInsertTransaction,
  buildRenameColumnTransaction,
  buildRepairErrorNodeTransaction,
  buildReplaceMatchesTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  buildSwitchTypeTransaction,
  buildToggleBooleanTransaction,
  buildVariantSwitchTransaction,
  buildWriteBackSortOrderTransaction,
  childIdsOf,
  computeJsonPath,
  computeJsonPointer,
  createJsonPluginExtension,
  createJsonViewStateStore,
  createSchemaResolutionCache,
  cycleTableAggMode,
  defaultColumnAggMode,
  describeSchemaVariants,
  detectColumnRenameConflicts,
  detectDocumentSchemaUri,
  detectTabularKind,
  dryRunJsTransform,
  exportTableToCsv,
  exportTableToJson,
  exportTableToMarkdown,
  exportTableToTsv,
  formatJsonDocument,
  getExtraRowEntries,
  getMissingRequiredKeys,
  hideTableColumn,
  inferTableColumnsFromSchema,
  isJsonArray,
  isJsonError,
  isJsonObject,
  mappingPairsOf,
  matchCatalogSchemaByFilename,
  minifyJsonDocument,
  parseJsoncWithMeta,
  patchJsonDocument,
  promoteExtraColumn,
  queryJsonPath,
  readJsonKey,
  reorderTableColumns,
  resolveSchemaAtNode,
  schemaHasWidgets,
  searchJsonDocument,
  serializeClipboardPayload,
  serializeTableSelectionToTsv,
  shouldRecommendTable,
  sniffJsonStyle,
  type ColumnRenameStrategy,
  type EvaluatedJsonType,
  type JsonCodecMetadata,
  type JsonCommandDeps,
  type JsonFormatStyle,
  type JsonLensMode,
  type JsonMappingPair,
  type JsonNodeViewState,
  type JsonQuickInsertKind,
  type JsonSchemaBinding,
  type JsonSearchMatch,
  type JsonTableConfig,
  type JsonViewStateStore,
  type JsTransformDryRunResult,
  type SchemaVariantInfo,
  type TableAggMode,
} from '@typetree/plugin-json';
import {
  PluginManager,
  PluginManagerKey,
  createWebPluginHostAdapter,
} from '@typetree/plugin-manager';
import {
  createUiShellService,
  ThemeServiceKey,
  UiShellServiceKey,
  type AnchorRect,
  type BreadcrumbSegmentView,
  type CommanderItem,
  type ContextMenuItem,
  type FileMenuAction,
  type ResolvedMenuEntry,
  type ThemeService,
  type TimelineItemView,
  type UiShellServiceWithState,
  type WorkbenchTabPreset,
  type WorkbenchTabView,
} from '@typetree/ui-shell';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  WORKBENCH_PRESETS,
  applySettingsToDocument,
  createWorkspaceSessionStore,
  downloadTextFile,
  getWorkbenchPresetById,
  getWorkbenchShortcuts,
  indentStringFromSetting,
  loadWorkbenchLayout,
  loadWorkbenchSettings,
  openFileWithPicker,
  saveFileWithPicker,
  saveWorkbenchLayout,
  saveWorkbenchSettings,
  type PersistedTabSnapshot,
  type PersistedWorkbenchLayout,
  type PersistedWorkspaceSnapshot,
  type PickedFile,
  type ShortcutEntry,
  type WorkbenchSettings,
} from './workspace/index.js';
import { DEMO_JSONC_SOURCE } from './demo-jsonc.js';

export type WorkbenchViewMode = 'tree' | 'table' | 'split' | 'raw';
export type SearchMode = 'text' | 'regex' | 'jsonpath';
export type SearchScope = 'all' | 'keys' | 'values';
export type TableExportFormat = 'csv' | 'tsv' | 'markdown' | 'json' | 'ndjson';

export interface UnifiedDiagnostic {
  readonly nodeId: NodeId;
  readonly severity: 'error' | 'warning' | 'hint';
  readonly source: 'syntax' | 'duplicate' | 'schema';
  readonly message: string;
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly code?: string;
  readonly missingKey?: string;
  readonly additionalKey?: string;
  readonly allowedValues?: readonly unknown[];
  readonly expectedType?: string;
}

export interface WorkbenchOutputEntry {
  readonly id: number;
  readonly time: string;
  readonly source: string;
  readonly level: 'info' | 'warn' | 'error';
  readonly message: string;
}

export interface ContainerLensOption {
  readonly id: JsonLensMode;
  readonly lensId: string;
  readonly label: string;
  readonly icon: string;
}

export interface EditorContextMenuContext {
  readonly store: DocStore;
  readonly reader: DocReader;
  readonly selection: SemanticSelection | null;
  readonly nodeId: NodeId;
  readonly targetNodeId: NodeId;
  readonly exists: boolean;
  readonly kind: NodeKind;
  readonly subKind: ScalarSubKind | number;
  readonly isRoot: boolean;
  readonly isKey: boolean;
  readonly isError: boolean;
  readonly isScalar: boolean;
  readonly isString: boolean;
  readonly isNumber: boolean;
  readonly isBoolean: boolean;
  readonly isNull: boolean;
  readonly isObject: boolean;
  readonly isArray: boolean;
  readonly isContainer: boolean;
  readonly isCollapsible: boolean;
  readonly isCollapsed: boolean;
  readonly isDataTable: boolean;
  readonly isMatrix: boolean;
  readonly canRestructureMatrix: boolean;
  readonly matrixTargetId: NodeId | null;
  readonly isTableHeader: boolean;
  readonly isTableCell: boolean;
  readonly tableId: NodeId | null;
  readonly rowId: NodeId | null;
  readonly colKey: string | null;
  readonly hasTableSort: boolean;
  readonly canExtract: boolean;
  readonly canDelete: boolean;
  readonly canDuplicate: boolean;
  readonly canSwitchType: boolean;
}

export interface ExtraRowPropertyEntry {
  readonly key: string;
  readonly keyId: NodeId;
  readonly valueId: NodeId;
  readonly rawValue: string;
}

export interface BuiltinViewBinding {
  readonly mount?: (el: HTMLElement) => void | Disposer;
  readonly badge?: () => ViewBadgeState | undefined;
}

export interface DocumentTabSession {
  readonly id: string;
  fileName: string;
  formatLabel: string;
  store: DocStore;
  readonly viewState: JsonViewStateStore;
  baselineText: string;
  rawSourceText: string;
  formatStyle: JsonFormatStyle;
  codecMeta: JsonCodecMetadata;
  activeSchemaUri: string | null;
  viewMode: WorkbenchViewMode;
  readonly drillStack: TableDrillStack;
  savedRev: number;
  fileHandle?: FileSystemFileHandle;
  presetId?: string;
  codecId?: string;
  updatedAt: number;
}

export interface ActiveTableColumnInfo {
  readonly key: string;
  readonly title: string;
  readonly hidden: boolean;
  readonly width?: number;
}

export interface ActiveTableInfo {
  readonly tableId: NodeId;
  readonly tableLabel: string;
  readonly visibleRows: number;
  readonly totalRows: number;
  readonly filterQuery: string;
  readonly sort: { readonly colKey: string; readonly dir: 'asc' | 'desc' } | null;
  readonly columns: readonly ActiveTableColumnInfo[];
  readonly showSummaryRow: boolean;
}

export interface SelectedNodeStats {
  readonly nodeId: number;
  readonly path: string;
  readonly pointer: string;
  readonly kindLabel: string;
  readonly scalarSubKind?: string;
  readonly byteSpan?: { readonly start: number; readonly end: number };
  readonly childCount?: number;
  readonly subtreeNodes?: number;
  readonly rawPreview?: string;
  readonly isKey: boolean;
  readonly canSwitchType: boolean;
  readonly currentTypeKind?:
    | 'string'
    | 'number'
    | 'boolean'
    | 'null'
    | 'object'
    | 'array';
}

export interface ViewportActions {
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly zoomReset: () => void;
  readonly zoomFit: () => void;
  readonly scrollToNode: (nodeId: NodeId) => void;
  readonly resetMeasurer: () => void;
  readonly openNodeEditor?: (
    nodeId: NodeId,
    opts?: {
      readonly forceMultiline?: boolean;
      readonly tableCellCtx?: {
        readonly tableId: NodeId;
        readonly rowId: NodeId;
        readonly colKey: string;
      };
    },
  ) => void;
}

export interface RenameColumnModalState {
  readonly tableId: NodeId;
  readonly oldKey: string;
}

const APP_ZH_DICT: Readonly<Record<string, string>> = {
  ...JSON_I18N_ZH,
  'view.tree': '树视图',
  'view.table': '表格视图',
  'view.split': '分屏源码',
  'view.raw': '源码视图',
  'toolbar.undo': '撤销',
  'toolbar.redo': '重做',
  'toolbar.search': '搜索 / JSONPath',
  'toolbar.transform': 'JS 变换',
  'toolbar.format': '格式化',
  'toolbar.save': '保存 (Dirty-Span)',
  'toolbar.command': '命令面板',
  'file.new': '新建',
  'file.open': '打开',
  'file.paste': '粘贴 JSONC',
  'file.save': '保存 (最小 Diff)',
  'file.format': '格式化 JSON',
  'file.minify': '压缩 JSON',
  'file.demo': '示例 JSONC',
  'timeline.empty': '暂无历史记录',
  'selection.none': '未选择',
};

const APP_EN_DICT: Readonly<Record<string, string>> = {
  ...JSON_I18N_EN,
  'view.tree': 'Tree',
  'view.table': 'Table',
  'view.split': 'Split Raw',
  'view.raw': 'Raw',
  'toolbar.undo': 'Undo',
  'toolbar.redo': 'Redo',
  'toolbar.search': 'Search / JSONPath',
  'toolbar.transform': 'JS Transform',
  'toolbar.format': 'Format',
  'toolbar.save': 'Save (Dirty-Span)',
  'toolbar.command': 'Command Palette',
  'file.new': 'New',
  'file.open': 'Open',
  'file.paste': 'Paste JSONC',
  'file.save': 'Save (Minimal Diff)',
  'file.format': 'Format JSON',
  'file.minify': 'Minify JSON',
  'file.demo': 'Sample JSONC',
  'timeline.empty': 'No history yet',
  'selection.none': 'No selection',
};

interface TimelineRecord {
  readonly rev: number;
  readonly label: string;
  readonly timeText: string;
}

function formatClock(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
}

function normalizeShortcut(value: string): string {
  return value
    .replace(/→/g, 'Right')
    .replace(/←/g, 'Left')
    .replace(/↑/g, 'Up')
    .replace(/↓/g, 'Down')
    .replace(/\bArrowRight\b/g, 'Right')
    .replace(/\bArrowLeft\b/g, 'Left')
    .replace(/\bArrowUp\b/g, 'Up')
    .replace(/\bArrowDown\b/g, 'Down')
    .replace(/\bDelete\b/g, 'Del');
}

const SUPERSEDED_PLUGIN_COMMAND_IDS: ReadonlySet<string> = new Set([
  'json.ui.jsTransform',
  'json.ui.search',
  'json.edit.restructArray',
  'json.edit.extract',
  'json.matrix.increaseCols',
  'json.matrix.decreaseCols',
]);

function normalizeCommanderCategory(
  category: string | undefined,
  commandId: string,
): string {
  const trimmed = (category ?? '').trim();
  const lower = trimmed.toLowerCase();
  if (trimmed.length === 0) return 'Plugins';
  if (lower === 'json') {
    if (commandId.startsWith('json.nav.')) return 'Navigation';
    if (
      commandId.startsWith('json.matrix.') ||
      commandId === 'json.edit.restructRows'
    ) {
      return 'Table';
    }
    if (commandId === 'json.ui.jsTransform') return 'Transform';
    if (
      commandId.startsWith('json.edit.') ||
      commandId.startsWith('json.insert.') ||
      commandId.startsWith('json.clipboard.') ||
      commandId.startsWith('json.history.')
    ) {
      return 'Edit';
    }
    return 'JSON';
  }
  switch (lower) {
    case 'search':
      return 'Navigation';
    case 'workspace':
      return 'View';
    case 'schema':
      return 'View';
    case 'presets':
    case '预设':
      return 'File';
    case 'matrix':
      return 'Table';
    case 'plugin':
    case 'plugins':
      return 'Plugins';
    /* c8 ignore next 2 */
    default:
      break;
  }
  if (/^[a-z]/.test(trimmed)) {
    return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
  }
  return trimmed;
}

class TimelineTracker {
  private readonly undoStack: TimelineRecord[] = [];
  private readonly redoStack: TimelineRecord[] = [];
  private readonly unsubscribe: Disposer;

  constructor(
    store: DocStore,
    private readonly onUpdate: (
      items: readonly TimelineItemView[],
      signature: string,
    ) => void,
    private readonly onMutate: () => void,
  ) {
    this.unsubscribe = store.subscribe((ev: DocChangeEvent) => {
      if (ev.type === 'dispatch') {
        if (ev.transaction.addToHistory === false) return;
        this.undoStack.push({
          rev: ev.rev,
          label: ev.label,
          timeText: formatClock(),
        });
        this.redoStack.length = 0;
        this.onMutate();
        this.emit();
      } else if (ev.type === 'undo') {
        const popped = this.undoStack.pop();
        if (popped !== undefined) this.redoStack.push(popped);
        this.onMutate();
        this.emit();
      } else if (ev.type === 'redo') {
        const popped = this.redoStack.pop();
        if (popped !== undefined) this.undoStack.push(popped);
        this.onMutate();
        this.emit();
      }
    });
    this.emit();
  }

  private emit(): void {
    const items: TimelineItemView[] = [];
    const activeIndex = this.undoStack.length - 1;
    for (let i = 0; i < this.undoStack.length; i++) {
      const rec = this.undoStack[i]!;
      items.push({
        rev: rec.rev,
        label: rec.label,
        detail: rec.timeText,
        isCurrent: i === activeIndex,
        isRedo: false,
      });
    }
    for (let i = this.redoStack.length - 1; i >= 0; i--) {
      const rec = this.redoStack[i]!;
      items.push({
        rev: rec.rev,
        label: rec.label,
        detail: rec.timeText,
        isCurrent: false,
        isRedo: true,
      });
    }
    this.onUpdate(items, this.getHistorySignature());
  }

  getHistorySignature(): string {
    const top = this.undoStack[this.undoStack.length - 1];
    return `${this.undoStack.length}:${top?.rev ?? 0}`;
  }

  dispose(): void {
    this.unsubscribe();
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const JSON_CODEC_ID = 'typetree.codec.json';
const DANGEROUS_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface TabRuntime {
  readonly session: DocumentTabSession;
  readonly savedRevSignal: WritableSignal<number>;
  readonly savedSignatureSignal: WritableSignal<string>;
  readonly historySignatureSignal: WritableSignal<string>;
  timelineItems: readonly TimelineItemView[];
  timelineTracker: TimelineTracker | null;
  storeViewLink: Disposer | null;
  viewStateUnsub: Disposer | null;
  storeUnsub: Disposer | null;
  diagnosticCount: number;
  overrideText: string | null;
}

interface CreateTabInit {
  readonly id?: string;
  readonly fileName: string;
  readonly formatLabel: string;
  readonly store: DocStore;
  readonly baselineText: string;
  readonly rawSourceText: string;
  readonly formatStyle: JsonFormatStyle;
  readonly codecMeta: JsonCodecMetadata;
  readonly activeSchemaUri: string | null;
  readonly viewMode: WorkbenchViewMode;
  readonly presetId?: string;
  readonly codecId?: string;
  readonly fileHandle?: FileSystemFileHandle;
  readonly savedRev?: number;
  readonly dirty?: boolean;
  readonly importViewState?: Readonly<Record<string, JsonNodeViewState>>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneCollapsedPanes(
  source: Readonly<Record<string, boolean>>,
): Readonly<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (typeof value === 'boolean') defineRecordValue(result, key, value);
  }
  return result;
}

function defineRecordValue<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  if (DANGEROUS_RECORD_KEYS.has(key)) return;
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isJsonFormatStyleValue(value: unknown): value is JsonFormatStyle {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value['indent'] === 'string' &&
    (value['eol'] === '\n' || value['eol'] === '\r\n') &&
    typeof value['trailingNewline'] === 'boolean' &&
    typeof value['hasComments'] === 'boolean' &&
    typeof value['hasTrailingCommas'] === 'boolean' &&
    typeof value['isMinified'] === 'boolean'
  );
}

function isCommandDefinition(value: unknown): value is CommandDefinition {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    typeof value['titleKey'] === 'string' &&
    typeof value['execute'] === 'function'
  );
}

function isSwitchTargetValue(
  value: string,
): value is 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array' {
  return (
    value === 'string' ||
    value === 'number' ||
    value === 'boolean' ||
    value === 'null' ||
    value === 'object' ||
    value === 'array'
  );
}

function parseSwitchTarget(
  expectedType: string,
): 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array' | null {
  const tokens = expectedType.split(/[\s|,()]+/).filter((token) => token.length > 0);
  for (const rawToken of tokens) {
    const token = rawToken.toLowerCase();
    const mapped =
      token === 'integer' || token === 'int'
        ? 'number'
        : token === 'bool'
          ? 'boolean'
          : token;
    if (isSwitchTargetValue(mapped)) return mapped;
  }
  return null;
}

function isContainerJsonNode(reader: DocReader, nodeId: NodeId): boolean {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
  return isJsonObject(reader, nodeId) || isJsonArray(reader, nodeId);
}

function isNodeAncestorOf(
  reader: DocReader,
  ancestorId: NodeId,
  nodeId: NodeId,
): boolean {
  if (
    ancestorId === NONE_ID ||
    nodeId === NONE_ID ||
    !reader.exists(ancestorId) ||
    !reader.exists(nodeId)
  ) {
    return false;
  }
  let current = nodeId;
  let guard = 0;
  while (current !== NONE_ID && guard++ < 100_000) {
    if (current === ancestorId) return true;
    const parent = reader.parent(current);
    if (parent === NONE_ID || parent === current) break;
    current = parent;
  }
  return false;
}

function cloneReaderSubtree(
  reader: DocReader,
  sourceId: NodeId,
  allocId: () => NodeId,
  internKey?: (key: string) => number,
): SerializedSubtree {
  interface Built {
    readonly node: SerializedSubtree;
    readonly children: SerializedSubtree[];
  }
  const build = (id: NodeId): Built => {
    const kind = reader.kind(id);
    const flags = reader.flags(id);
    const children: SerializedSubtree[] = [];
    const node: {
      -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
    } = {
      id: allocId(),
      kind,
      subKind: reader.subKind(id),
      flags,
      typeExt: reader.typeExt(id),
      spanStart: 0,
      spanEnd: 0,
      children,
    };
    if ((flags & FLAG_IS_KEY) !== 0) {
      const key = readJsonKey(reader, id);
      node.raw = key;
      if (internKey !== undefined) node.keyId = internKey(key);
    } else if (kind === NodeKind.Scalar || kind === NodeKind.Error) {
      node.raw = reader.rawText(id);
    }
    const attrs = reader.attrsOf(id);
    if (attrs !== undefined) {
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(attrs)) {
        defineRecordValue(copy, key, attrs[key]);
      }
      node.attrs = copy;
    }
    const trivia = reader.triviaOf(id);
    if (trivia !== undefined) {
      node.trivia = {
        ...(trivia.leading !== undefined ? { leading: trivia.leading } : {}),
        ...(trivia.trailing !== undefined ? { trailing: trivia.trailing } : {}),
      };
    }
    return { node, children };
  };

  const root = build(sourceId);
  const stack: Array<{ readonly source: NodeId; readonly children: SerializedSubtree[] }> = [
    { source: sourceId, children: root.children },
  ];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;
    let childId = reader.firstChild(frame.source);
    while (childId !== NONE_ID) {
      const built = build(childId);
      frame.children.push(built.node);
      stack.push({ source: childId, children: built.children });
      childId = reader.nextSibling(childId);
    }
  }
  return root.node;
}

function readIssueField(issue: SchemaValidationIssue, key: string): unknown {
  const record = issue as unknown as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  return record[key];
}

export function computeLineColForOffset(
  sourceBytes: Uint8Array,
  byteOffset: number,
): { readonly line: number; readonly column: number } | undefined {
  if (!Number.isFinite(byteOffset)) return undefined;
  const limit = Math.min(Math.max(0, Math.trunc(byteOffset)), sourceBytes.length);
  let line = 1;
  let column = 1;
  for (let i = 0; i < limit; i++) {
    const byte = sourceBytes[i];
    if (byte === undefined) break;
    if (byte === 0x0a) {
      line++;
      column = 1;
    } else if ((byte & 0xc0) !== 0x80) {
      column++;
    }
  }
  return { line, column };
}

function isEditorContextMenuContext(
  value: unknown,
): value is EditorContextMenuContext {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['store'] === 'object' &&
    record['store'] !== null &&
    typeof record['nodeId'] === 'number' &&
    typeof record['isError'] === 'boolean' &&
    typeof record['isScalar'] === 'boolean' &&
    typeof record['canDelete'] === 'boolean'
  );
}

function readEditorContext(raw: unknown): EditorContextMenuContext | null {
  return isEditorContextMenuContext(raw) ? raw : null;
}

function attachLineColForNode(
  reader: DocReader,
  nodeId: NodeId,
  diagnostic: UnifiedDiagnostic,
): UnifiedDiagnostic {
  if (!reader.exists(nodeId) || reader.sourceBytes.length === 0) {
    return diagnostic;
  }
  const spanStart = reader.spanStart(nodeId);
  const spanEnd = reader.spanEnd(nodeId);
  if (!(spanStart > 0 || spanEnd > 0 || nodeId === reader.rootId)) {
    return diagnostic;
  }
  const position = computeLineColForOffset(reader.sourceBytes, spanStart);
  if (position === undefined) return diagnostic;
  return {
    ...diagnostic,
    line: position.line,
    column: position.column,
  };
}

function convertSchemaIssue(
  reader: DocReader,
  issue: SchemaValidationIssue,
): UnifiedDiagnostic {
  const codeRaw = readIssueField(issue, 'code');
  const missingRaw = readIssueField(issue, 'missingKey');
  const additionalRaw = readIssueField(issue, 'additionalKey');
  const allowedRaw = readIssueField(issue, 'allowedValues');
  const expectedRaw = readIssueField(issue, 'expectedType');
  const code = typeof codeRaw === 'string' ? codeRaw : undefined;
  const missingKey = typeof missingRaw === 'string' ? missingRaw : undefined;
  const additionalKey =
    typeof additionalRaw === 'string' ? additionalRaw : undefined;
  const allowedValues = Array.isArray(allowedRaw)
    ? (allowedRaw as readonly unknown[]).slice()
    : undefined;
  const expectedType = typeof expectedRaw === 'string' ? expectedRaw : undefined;
  const diagnostic: UnifiedDiagnostic = {
    nodeId: issue.nodeId,
    severity: issue.severity,
    source: 'schema',
    message: issue.message,
    path: computeJsonPath(reader, issue.nodeId),
    ...(code !== undefined ? { code } : {}),
    ...(missingKey !== undefined ? { missingKey } : {}),
    ...(additionalKey !== undefined ? { additionalKey } : {}),
    ...(allowedValues !== undefined ? { allowedValues } : {}),
    ...(expectedType !== undefined ? { expectedType } : {}),
  };
  return attachLineColForNode(reader, issue.nodeId, diagnostic);
}

function serializeCodecToText(
  codec: CodecPlugin,
  reader: DocReader,
): string | null {
  if (!('serialize' in codec)) return null;
  const candidate = codec as CodecPlugin & {
    readonly serialize?: (input: DocReader) => unknown;
  };
  if (typeof candidate.serialize !== 'function') return null;
  const result: unknown = candidate.serialize(reader);
  if (result instanceof Uint8Array) return decoder.decode(result);
  if (typeof result === 'string') return result;
  return null;
}

function codecSniffScore(codec: CodecPlugin, bytes: Uint8Array): number {
  if ('sniff' in codec) {
    const candidate = codec as CodecPlugin & {
      readonly sniff?: (input: Uint8Array) => unknown;
    };
    if (typeof candidate.sniff === 'function') {
      const score = candidate.sniff(bytes);
      if (typeof score === 'number' && Number.isFinite(score)) return score;
    }
  }
  if (typeof codec.detect === 'function') {
    const score = codec.detect(bytes);
    if (typeof score === 'number' && Number.isFinite(score)) return score;
  }
  return 0;
}

function countChangedLines(beforeText: string, afterText: string): number {
  const a = beforeText.split(/\r?\n/);
  const b = afterText.split(/\r?\n/);
  const maxLen = Math.max(a.length, b.length);
  let changed = 0;
  for (let i = 0; i < maxLen; i++) {
    if (a[i] !== b[i]) changed++;
  }
  return changed;
}

export interface JsonWorkbenchState {
  readonly kernelCtx: Context;
  readonly facets: FacetRegistry;
  readonly focusStack: FocusStack;
  readonly i18n: I18nRegistry;
  readonly ui: UiShellServiceWithState;
  readonly theme: ThemeService;
  readonly viewState: JsonViewStateStore;
  readonly drillStack: TableDrillStack;
  readonly pluginManager: PluginManager;
  readonly extensionHost: WorkbenchExtensionHost;
  readonly outputLog: ReadonlySignal<readonly WorkbenchOutputEntry[]>;
  readonly availableContainerLenses: ReadonlySignal<
    readonly ContainerLensOption[]
  >;
  readonly collapsedPanes: ReadonlySignal<Readonly<Record<string, boolean>>>;

  readonly store: ReadonlySignal<DocStore>;
  readonly rev: ReadonlySignal<number>;
  readonly viewStateVersion: ReadonlySignal<number>;
  readonly selection: ReadonlySignal<SemanticSelection | null>;
  readonly fileName: ReadonlySignal<string>;
  readonly dirty: ReadonlySignal<boolean>;
  readonly viewMode: ReadonlySignal<WorkbenchViewMode>;
  readonly frameMs: ReadonlySignal<number>;
  readonly locale: ReadonlySignal<string>;
  readonly timeline: ReadonlySignal<readonly TimelineItemView[]>;
  readonly codecMeta: ReadonlySignal<JsonCodecMetadata>;
  readonly activeSchemaUri: ReadonlySignal<string | null>;
  readonly activeSchema: ReadonlySignal<Record<string, unknown> | null>;
  readonly diagnostics: ReadonlySignal<readonly UnifiedDiagnostic[]>;
  readonly fastDiagnostics: ReadonlySignal<readonly UnifiedDiagnostic[]>;
  readonly schemaDiagnostics: ReadonlySignal<readonly UnifiedDiagnostic[]>;
  readonly diagnosticMap: ReadonlySignal<ReadonlyMap<NodeId, 'error' | 'warning'>>;
  readonly selectedPath: ReadonlySignal<string>;
  readonly selectionSummary: ReadonlySignal<string>;
  readonly selectedSchemaType: ReadonlySignal<EvaluatedJsonType | null>;
  readonly missingRequiredKeys: ReadonlySignal<readonly string[]>;
  readonly drillBreadcrumbs: ReadonlySignal<
    readonly { readonly nodeId: NodeId; readonly label: string }[]
  >;

  readonly tabs: ReadonlySignal<readonly WorkbenchTabView[]>;
  readonly tabPresets: ReadonlySignal<readonly WorkbenchTabPreset[]>;
  readonly activeTabId: ReadonlySignal<string>;
  readonly formatLabel: ReadonlySignal<string>;
  readonly drillRootId: ReadonlySignal<NodeId>;
  readonly drillLabel: ReadonlySignal<string | null>;
  readonly breadcrumbs: ReadonlySignal<readonly BreadcrumbSegmentView[]>;
  readonly activeContainerId: ReadonlySignal<NodeId | null>;
  readonly activeContainerLensMode: ReadonlySignal<JsonLensMode>;
  readonly activeTableId: ReadonlySignal<NodeId | null>;
  readonly activeTableInfo: ReadonlySignal<ActiveTableInfo | null>;
  readonly slowPlugin: ReadonlySignal<{
    readonly id: string;
    readonly ms: number;
  } | null>;

  // Search / JSONPath state
  readonly searchOpen: ReadonlySignal<boolean>;
  readonly searchQuery: ReadonlySignal<string>;
  readonly searchMode: ReadonlySignal<SearchMode>;
  readonly searchMatches: ReadonlySignal<readonly JsonSearchMatch[]>;
  readonly searchActiveIndex: ReadonlySignal<number>;
  readonly searchError: ReadonlySignal<string | null>;
  readonly searchMatchIds: ReadonlySignal<ReadonlySet<NodeId>>;
  readonly searchActiveNodeId: ReadonlySignal<NodeId | null>;
  readonly replaceOpen: ReadonlySignal<boolean>;
  readonly replaceText: ReadonlySignal<string>;
  readonly replacePreserveType: ReadonlySignal<boolean>;
  readonly searchScope: ReadonlySignal<SearchScope>;
  readonly searchCaseSensitive: ReadonlySignal<boolean>;

  readonly selectedNodeStats: ReadonlySignal<SelectedNodeStats | null>;
  readonly selectedNodeVariants: ReadonlySignal<readonly SchemaVariantInfo[]>;

  // Modal and workspace state
  readonly diffModalOpen: ReadonlySignal<boolean>;
  readonly diffBaselineText: ReadonlySignal<string>;
  readonly diffCurrentText: ReadonlySignal<string>;
  readonly settings: ReadonlySignal<WorkbenchSettings>;
  readonly settingsModalOpen: ReadonlySignal<boolean>;
  readonly pluginManagerModalOpen: ReadonlySignal<boolean>;
  readonly jsTransformModalOpen: ReadonlySignal<boolean>;
  readonly jsTransformExpression: ReadonlySignal<string>;
  readonly jsTransformPreview: ReadonlySignal<JsTransformDryRunResult | null>;
  readonly renameColumnModalState: ReadonlySignal<RenameColumnModalState | null>;
  readonly renameColumnConflictCount: ReadonlySignal<number>;
  readonly shortcuts: ReadonlySignal<readonly ShortcutEntry[]>;
  readonly zoomPercent: ReadonlySignal<number>;

  // Last Dirty-Span save output (inspectable)
  readonly lastSavedText: ReadonlySignal<string>;
  readonly lastDiffLines: ReadonlySignal<number>;

  // Actions
  setViewMode(mode: WorkbenchViewMode): void;
  setActiveSchemaUri(uri: string | null): void;
  toggleLocale(): void;
  setFrameMs(ms: number): void;
  selectNode(nodeId: NodeId | null): void;
  setSelection(sel: SemanticSelection | null): void;
  loadJsoncText(text: string, name?: string): void;
  resetDemo(): void;
  newDocument(): void;
  exportPatchedText(): string;
  savePatchedDocument(): { readonly text: string; readonly changedLines: number };
  saveFile(saveAs?: boolean): Promise<boolean>;
  formatDocument(): void;
  minifyDocument(): void;
  applyRawSourceText(nextText: string): boolean;
  formatCurrentDocument(): void;
  minifyCurrentDocument(): void;
  jumpHistory(rev: number, isRedo: boolean, steps: number): void;
  jumpToNode(nodeId: NodeId): void;
  jumpToFirstDiagnostic(): void;
  revealNode(nodeId: NodeId): void;
  drillInto(nodeId: NodeId, label: string): void;
  jumpDrill(index: number): void;
  exitDrill(): void;
  selectBreadcrumb(segmentId: string): void;
  toggleFold(nodeId: NodeId, recursive?: boolean): void;
  foldAll(minDepth?: number): void;
  unfoldAll(): void;

  // Multi-tab and file actions
  selectTab(tabId: string): void;
  closeTab(tabId: string): void;
  closeOtherTabs(tabId: string): void;
  closeAllTabs(): void;
  duplicateTab(tabId: string): void;
  copyTabPath(tabId: string): void;
  newTab(): void;
  openPresetInTab(presetId: string): void;
  loadDocumentBytes(name: string, bytes: Uint8Array, codecId?: string): void;
  loadDocumentBytes(bytes: Uint8Array, name?: string, codecId?: string): void;
  openFile(): Promise<void>;
  openDroppedFiles(files: readonly PickedFile[]): void;

  // Search / JSONPath / Replace
  openSearch(mode?: SearchMode): void;
  closeSearch(): void;
  setSearchQuery(q: string): void;
  setSearchMode(mode: SearchMode): void;
  stepSearchMatch(delta: 1 | -1): void;
  openReplace(): void;
  setReplaceOpen(open: boolean): void;
  toggleReplaceOpen(): void;
  setReplaceText(text: string): void;
  setReplacePreserveType(preserve: boolean): void;
  setSearchScope(scope: SearchScope): void;
  setSearchCaseSensitive(sensitive: boolean): void;
  replaceCurrentMatch(): number;
  replaceAllMatches(): number;

  // Container lens and table actions
  setSelectedContainerLensMode(mode: JsonLensMode): void;
  getActiveTableInfo(): ActiveTableInfo | null;
  setTableFilter(tableId: NodeId, query: string): void;
  toggleTableColumnHidden(tableId: NodeId, colKey: string): void;
  moveTableColumn(tableId: NodeId, colKey: string, dir: -1 | 1): void;
  resetTableColumnWidths(tableId: NodeId): void;
  setTableColumnWidth(tableId: NodeId, colKey: string, width: number): void;
  autoFitTableColumn(tableId: NodeId, colKey: string): void;
  cycleTableColumnAgg(tableId: NodeId, colKey: string): void;
  toggleTableSummaryRow(tableId: NodeId): void;
  setTableSort(tableId: NodeId, colKey: string, dir: 'asc' | 'desc'): void;
  commitTableSort(tableId: NodeId): void;
  clearTableSort(tableId: NodeId): void;
  insertTableRow(tableId: NodeId): void;
  exportActiveTable(format: TableExportFormat): void;
  getExtraRowProperties(
    tableId: NodeId,
    rowId: NodeId,
  ): readonly ExtraRowPropertyEntry[];
  promoteExtraProperty(tableId: NodeId, key: string): void;

  // Inspector, schema, diagnostics, colors
  resolveSchemaForNode(reader: DocReader, nodeId: NodeId): EvaluatedJsonType | null;
  activeSchemaHasWidgets(): boolean;
  inferSchemaColumns(
    reader: DocReader,
    tableId: NodeId,
  ): readonly string[] | undefined;
  switchSelectedNodeType(
    target: 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array',
  ): void;
  switchSelectedVariant(
    variantOrSchema: SchemaVariantInfo | Record<string, unknown>,
  ): void;
  applyDiagnosticQuickFix(diag: UnifiedDiagnostic): boolean;
  getDocumentColors(): readonly string[];

  // Editing & Overlays
  editScalar(nodeId: NodeId, nextText: string): string | null;
  commitWidgetScalar(nodeId: NodeId, nextValue: unknown): void;
  repairErrorNode(nodeId: NodeId, replacementJson: string): boolean;
  openRepairErrorModal(nodeId: NodeId): void;
  insertMissingRequiredKey(mappingId: NodeId, key: string): void;
  openTypeSelector(anchor?: AnchorRect | null): void;
  openPasteModal(): void;
  openJsTransformModal(): void;
  closeJsTransformModal(): void;
  setJsTransformExpression(expr: string): void;
  runJsTransformDryRun(expr: string): JsTransformDryRunResult;
  applyJsTransform(expr: string): boolean;
  openRenameColumnModal(tableId: NodeId, oldKey: string): void;
  closeRenameColumnModal(): void;
  previewRenameColumnKey(candidateKey: string): number;
  applyRenameColumn(newKey: string, strategy: ColumnRenameStrategy): boolean;
  openExtraPopoverMenu(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void;
  openCommandPalette(anchor?: AnchorRect | null): void;
  getFileMenuActions(): readonly FileMenuAction[];
  getCommanderItems(): readonly CommanderItem[];
  buildEditorContextMenuContext(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
      readonly isTableHeader?: boolean;
      readonly isTableCell?: boolean;
    },
  ): EditorContextMenuContext;
  resolveEditorContextMenu(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
      readonly isTableHeader?: boolean;
      readonly isTableCell?: boolean;
    },
  ): {
    readonly entries: readonly ResolvedMenuEntry[];
    readonly context: EditorContextMenuContext;
  };
  getNodeContextMenu(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
      readonly isTableHeader?: boolean;
      readonly isTableCell?: boolean;
    },
  ): readonly ContextMenuItem[];

  // Output log and built-in view bindings
  appendOutputLog(
    source: string,
    level: 'info' | 'warn' | 'error',
    message: string,
  ): void;
  clearOutputLog(): void;
  setPaneCollapsed(viewId: string, collapsed: boolean): void;
  setBuiltinViewBinding(
    viewId: string,
    binding: BuiltinViewBinding | null,
  ): void;
  setBuiltinContainerBadge(
    containerId: string,
    badge: (() => ViewBadgeState | undefined) | null,
  ): void;

  // Modal and settings actions
  openDiffModal(): void;
  closeDiffModal(): void;
  revertToBaseline(): void;
  openSettingsModal(): void;
  closeSettingsModal(): void;
  updateSettings(patch: Partial<WorkbenchSettings>): void;
  resetSettings(): void;
  openPluginManagerModal(): void;
  closePluginManagerModal(): void;
  openShortcutsModal(): void;

  // Zoom and viewport registration
  setZoomPercent(pct: number): void;
  registerViewportActions(actions: ViewportActions | null): Disposer;
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
  zoomFit(): void;

  // Clipboard helpers
  copySelection(): boolean;
  pasteFromText(text: string): boolean;
  copyTableTsv(tableId: NodeId): boolean;
  pasteTableTsv(
    tableId: NodeId,
    startRowIdx: number,
    startColIdx: number,
    tsvText: string,
  ): boolean;

  dispose(): void;
}

export function createJsonWorkbenchState(
  theme: ThemeService,
): JsonWorkbenchState {
  const kernelCtx = new Context('typetree-web');
  const facets = new FacetRegistry(kernelCtx);
  const focusStack = new FocusStack();
  const i18n = new I18nRegistry('zh-CN');
  const i18nAppDisposers = [
    i18n.register('zh-CN', APP_ZH_DICT),
    i18n.register('en-US', APP_EN_DICT),
  ];
  const settingsSignal = signal<WorkbenchSettings>(loadWorkbenchSettings());
  const initialSettings = settingsSignal.peek();
  i18n.setLocale(initialSettings.locale);
  theme.setMode(initialSettings.themeMode);
  if (typeof document !== 'undefined') {
    applySettingsToDocument(document, initialSettings);
  }
  const ui = createUiShellService(focusStack, theme);
  const persistedLayout = loadWorkbenchLayout();
  const collapsedPanesSignal = signal<Readonly<Record<string, boolean>>>(
    cloneCollapsedPanes(persistedLayout.collapsedPanes),
  );

  const initialBytes = encoder.encode(DEMO_JSONC_SOURCE);
  const initialParsed = parseJsoncWithMeta(initialBytes);
  const initialStore = DocStore.fromTape(
    initialParsed.tape,
    initialParsed.rootId,
    initialParsed.sourceBytes,
    initialParsed.keys,
  );
  const initialSchemaUri =
    detectDocumentSchemaUri(initialStore.reader) ??
    BUILTIN_SCHEMA_CATALOG[0]?.uri ??
    null;

  const storeSignal = signal<DocStore>(initialStore);
  const codecMetaSignal = signal<JsonCodecMetadata>(initialParsed.meta);
  const fileNameSignal = signal<string>('services-workbench.jsonc');
  const viewModeSignal = signal<WorkbenchViewMode>('tree');
  const frameMsSignal = signal<number>(0);
  const timelineSignal = signal<readonly TimelineItemView[]>([]);
  const viewStateVersionSignal = signal<number>(0);
  const drillVersionSignal = signal<number>(0);
  const tabStateVersionSignal = signal<number>(0);
  const activeTabIdSignal = signal<string>('');
  const activeSchemaUriSignal = signal<string | null>(initialSchemaUri);
  const drillBreadcrumbsSignal = signal<
    readonly { readonly nodeId: NodeId; readonly label: string }[]
  >([]);

  const searchOpenSignal = signal<boolean>(false);
  const searchQuerySignal = signal<string>('');
  const searchModeSignal = signal<SearchMode>('text');
  const searchActiveIndexSignal = signal<number>(0);
  const replaceOpenSignal = signal<boolean>(false);
  const replaceTextSignal = signal<string>('');
  const replacePreserveTypeSignal = signal<boolean>(true);
  const searchScopeSignal = signal<SearchScope>('all');
  const searchCaseSensitiveSignal = signal<boolean>(false);
  const lastSavedTextSignal = signal<string>(DEMO_JSONC_SOURCE);
  const lastDiffLinesSignal = signal<number>(0);

  const outputLogSignal = signal<readonly WorkbenchOutputEntry[]>([]);
  let outputLogSeq = 0;
  const diffModalOpenSignal = computed<boolean>(
    () => ui.internal.modal()?.id === 'dirty-span-diff',
  );
  const diffBaselineTextSignal = signal<string>(DEMO_JSONC_SOURCE);
  const diffCurrentTextSignal = signal<string>(DEMO_JSONC_SOURCE);
  const settingsModalOpenSignal = signal<boolean>(false);
  const pluginManagerModalOpenSignal = signal<boolean>(false);
  const jsTransformModalOpenSignal = signal<boolean>(false);
  const jsTransformExpressionSignal = signal<string>(
    'typeof v === "number" ? v * 2 : v',
  );
  const jsTransformPreviewSignal = signal<JsTransformDryRunResult | null>(null);
  const renameColumnModalStateSignal = signal<RenameColumnModalState | null>(null);
  const renameColumnConflictCountSignal = signal<number>(0);
  const zoomPercentSignal = signal<number>(100);

  const activeSchemaSignal = computed<Record<string, unknown> | null>(() => {
    const uri = activeSchemaUriSignal();
    if (uri === null) return null;
    const found: JsonSchemaBinding | undefined = BUILTIN_SCHEMA_CATALOG.find(
      (entry) => entry.uri === uri,
    );
    return found?.schema ?? null;
  });

  const activeSchemaCacheSignal = computed(() => {
    const schema = activeSchemaSignal();
    return schema !== null ? createSchemaResolutionCache(schema) : null;
  });

  const activeSchemaHasWidgetsSignal = computed<boolean>(() => {
    const schema = activeSchemaSignal();
    return schema !== null && schemaHasWidgets(schema);
  });

  const facadeListeners = new Set<() => void>();
  const tabRuntimes: TabRuntime[] = [];
  let tabCounter = 0;
  let activeTabRuntime: TabRuntime | null = null;
  let disposed = false;
  let restoreInProgress = false;
  let userInteracted = false;
  let validationTimer: ReturnType<typeof setTimeout> | null = null;
  let validationToken = 0;
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let autoSaveInitialized = false;
  let docStoreDisposer: Disposer | null = null;
  let viewportActions: ViewportActions | null = null;
  let viewportActionsToken = 0;
  let internalClipboardText = '';

  let schemaColumnsCacheSchema: Record<string, unknown> | null = null;
  let schemaColumnsCacheReader: DocReader | null = null;
  let schemaColumnsCacheRev = -1;
  const schemaColumnsCache = new Map<NodeId, readonly string[] | undefined>();

  const sessionStore = createWorkspaceSessionStore();

  const delegatingViewState: JsonViewStateStore = {
    get version(): number {
      const tab = activeTabRuntime;
      return tab !== null ? tab.session.viewState.version : 0;
    },
    get(nodeId: NodeId): JsonNodeViewState | undefined {
      return activeTabRuntime?.session.viewState.get(nodeId);
    },
    setLensMode(nodeId: NodeId, mode: JsonLensMode): void {
      activeTabRuntime?.session.viewState.setLensMode(nodeId, mode);
    },
    getMatrixColumns(nodeId: NodeId): number | undefined {
      return activeTabRuntime?.session.viewState.getMatrixColumns(nodeId);
    },
    setMatrixColumns(nodeId: NodeId, cols: number | undefined): void {
      activeTabRuntime?.session.viewState.setMatrixColumns(nodeId, cols);
    },
    getTableConfig(nodeId: NodeId): JsonTableConfig | undefined {
      return activeTabRuntime?.session.viewState.getTableConfig(nodeId);
    },
    updateTableConfig(
      nodeId: NodeId,
      updater: (prev: JsonTableConfig) => JsonTableConfig,
    ): void {
      activeTabRuntime?.session.viewState.updateTableConfig(nodeId, updater);
    },
    isCollapsed(nodeId: NodeId): boolean {
      return (
        activeTabRuntime?.session.viewState.isCollapsed(nodeId) ?? false
      );
    },
    setCollapsed(nodeId: NodeId, collapsed: boolean): void {
      activeTabRuntime?.session.viewState.setCollapsed(nodeId, collapsed);
    },
    toggleCollapsed(nodeId: NodeId): boolean {
      return (
        activeTabRuntime?.session.viewState.toggleCollapsed(nodeId) ?? false
      );
    },
    foldAll(reader: DocReader, minDepth?: number): void {
      activeTabRuntime?.session.viewState.foldAll(reader, minDepth);
    },
    unfoldAll(): void {
      activeTabRuntime?.session.viewState.unfoldAll();
    },
    clear(): void {
      activeTabRuntime?.session.viewState.clear();
    },
    exportByPointer(
      reader: DocReader,
    ): Readonly<Record<string, JsonNodeViewState>> {
      return (
        activeTabRuntime?.session.viewState.exportByPointer(reader) ?? {}
      );
    },
    importByPointer(
      reader: DocReader,
      snapshot: Readonly<Record<string, JsonNodeViewState>>,
    ): void {
      activeTabRuntime?.session.viewState.importByPointer(reader, snapshot);
    },
    applyViewEffect(nodeId: NodeId, key: string, value: unknown): void {
      activeTabRuntime?.session.viewState.applyViewEffect(nodeId, key, value);
    },
    subscribe(listener: () => void): () => void {
      facadeListeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        facadeListeners.delete(listener);
      };
    },
  };

  function getActiveTab(): TabRuntime {
    if (activeTabRuntime === null) {
      throw new Error('JsonWorkbenchState has no active tab');
    }
    return activeTabRuntime;
  }

  function appendOutputLog(
    source: string,
    level: 'info' | 'warn' | 'error',
    message: string,
  ): void {
    const entry: WorkbenchOutputEntry = {
      id: ++outputLogSeq,
      time: formatClock(),
      source,
      level,
      message,
    };
    const next = [...outputLogSignal.peek(), entry];
    if (next.length > 500) next.splice(0, next.length - 500);
    outputLogSignal.set(next);
  }

  function clearOutputLog(): void {
    outputLogSignal.set([]);
  }

  function setPaneCollapsed(viewId: string, collapsed: boolean): void {
    if (viewId.length === 0) return;
    const previous = collapsedPanesSignal.peek();
    const next: Record<string, boolean> = {};
    for (const key of Object.keys(previous)) {
      const value = previous[key];
      if (typeof value === 'boolean') defineRecordValue(next, key, value);
    }
    defineRecordValue(next, viewId, collapsed);
    collapsedPanesSignal.set(next);
  }

  function markInteracted(): void {
    userInteracted = true;
  }

  function notifyFacadeListeners(): void {
    for (const listener of Array.from(facadeListeners)) {
      listener();
    }
  }

  function parseJsonText(text: string): {
    readonly store: DocStore;
    readonly meta: JsonCodecMetadata;
    readonly style: JsonFormatStyle;
  } {
    const bytes = encoder.encode(text);
    const parsed = parseJsoncWithMeta(bytes);
    const store = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    );
    return { store, meta: parsed.meta, style: parsed.meta.style };
  }

  function resolveAutoSchemaUri(
    reader: DocReader,
    fileName: string,
  ): string | null {
    const docUri = detectDocumentSchemaUri(reader);
    if (
      docUri !== undefined &&
      BUILTIN_SCHEMA_CATALOG.some((entry) => entry.uri === docUri)
    ) {
      return docUri;
    }
    const matched = matchCatalogSchemaByFilename(fileName);
    return matched?.uri ?? null;
  }

  function formatLabelForJsonText(
    fileName: string,
    meta: JsonCodecMetadata,
  ): string {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.jsonc') || meta.style.hasComments) return 'JSONC';
    return 'JSON';
  }

  function markTabSaved(tab: TabRuntime): void {
    const rev = tab.session.store.rev;
    tab.session.savedRev = rev;
    tab.savedRevSignal.set(rev);
    tab.savedSignatureSignal.set(tab.historySignatureSignal.peek());
  }

  function isTabDirty(tab: TabRuntime): boolean {
    return tab.historySignatureSignal() !== tab.savedSignatureSignal();
  }

  function advanceTabCounterFromId(id: string): void {
    const match = /^tab-(\d+)$/.exec(id);
    if (match !== null) {
      const num = Number.parseInt(match[1] ?? '0', 10);
      if (Number.isFinite(num) && num > tabCounter) {
        tabCounter = num;
      }
    }
  }

  function allocUniqueTabId(
    preferredId?: string,
    reservedIds?: ReadonlySet<string>,
  ): string {
    const isTaken = (id: string): boolean =>
      reservedIds !== undefined
        ? reservedIds.has(id)
        : tabRuntimes.some((entry) => entry.session.id === id);

    if (
      preferredId !== undefined &&
      preferredId.length > 0 &&
      !isTaken(preferredId)
    ) {
      advanceTabCounterFromId(preferredId);
      return preferredId;
    }

    let candidate = `tab-${++tabCounter}`;
    while (isTaken(candidate)) {
      candidate = `tab-${++tabCounter}`;
    }
    return candidate;
  }

  function syncDrillBreadcrumbs(tab?: TabRuntime): void {
    const target = tab ?? activeTabRuntime;
    if (target === null) {
      drillBreadcrumbsSignal.set([]);
      return;
    }
    const stack = target.session.drillStack;
    drillBreadcrumbsSignal.set(
      stack.canPop
        ? stack.breadcrumbs.slice(1).map((entry) => ({
            nodeId: entry.nodeId,
            label: entry.label,
          }))
        : [],
    );
  }

  function switchDocStoreService(nextStore: DocStore): void {
    kernelCtx.batch(() => {
      if (docStoreDisposer !== null) {
        const previous = docStoreDisposer;
        docStoreDisposer = null;
        previous();
      }
      docStoreDisposer = kernelCtx.provideService(DocStoreKey, nextStore);
    });
  }

  function handleTabStoreEvent(tab: TabRuntime, ev: DocChangeEvent): void {
    const effects = ev.transaction.viewEffects;
    let overrideEffectSeen = false;
    let formatEffectSeen = false;
    if (effects !== undefined) {
      for (const viewEffect of effects) {
        if (viewEffect.key === 'workbench.overrideText') {
          overrideEffectSeen = true;
          tab.overrideText =
            typeof viewEffect.next === 'string' ? viewEffect.next : null;
        } else if (
          viewEffect.key === 'workbench.formatStyle' &&
          isJsonFormatStyleValue(viewEffect.next)
        ) {
          formatEffectSeen = true;
          tab.session.formatStyle = viewEffect.next;
        }
      }
    }
    if (!overrideEffectSeen) tab.overrideText = null;
    if (formatEffectSeen) {
      tab.session.codecMeta = {
        ...tab.session.codecMeta,
        style: tab.session.formatStyle,
      };
      if (activeTabRuntime === tab) {
        codecMetaSignal.set(tab.session.codecMeta);
      }
    }
    tab.session.updatedAt = Date.now();
    if (!restoreInProgress) userInteracted = true;
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function bindTabRuntime(tab: TabRuntime): void {
    if (tab.storeViewLink !== null) {
      const previous = tab.storeViewLink;
      tab.storeViewLink = null;
      previous();
    }
    if (tab.storeUnsub !== null) {
      const previous = tab.storeUnsub;
      tab.storeUnsub = null;
      previous();
    }
    if (tab.timelineTracker !== null) {
      const previous = tab.timelineTracker;
      tab.timelineTracker = null;
      previous.dispose();
    }
    if (tab.viewStateUnsub !== null) {
      const previous = tab.viewStateUnsub;
      tab.viewStateUnsub = null;
      previous();
    }
    const session = tab.session;
    tab.storeViewLink = attachViewStateToStore(session.store, session.viewState);
    tab.viewStateUnsub = session.viewState.subscribe(() => {
      if (activeTabRuntime === tab) {
        viewStateVersionSignal.set(session.viewState.version);
        notifyFacadeListeners();
        scheduleSessionSave();
      }
    });
    tab.storeUnsub = session.store.subscribe((ev) => {
      handleTabStoreEvent(tab, ev);
    });
    tab.timelineTracker = new TimelineTracker(
      session.store,
      (items, signature) => {
        tab.timelineItems = items;
        tab.historySignatureSignal.set(signature);
        if (activeTabRuntime === tab) timelineSignal.set(items);
      },
      () => {
        if (!restoreInProgress) userInteracted = true;
      },
    );
  }

  function disposeTabRuntime(tab: TabRuntime): void {
    if (tab.timelineTracker !== null) {
      const tracker = tab.timelineTracker;
      tab.timelineTracker = null;
      tracker.dispose();
    }
    if (tab.storeViewLink !== null) {
      const link = tab.storeViewLink;
      tab.storeViewLink = null;
      link();
    }
    if (tab.viewStateUnsub !== null) {
      const unsubscribe = tab.viewStateUnsub;
      tab.viewStateUnsub = null;
      unsubscribe();
    }
    if (tab.storeUnsub !== null) {
      const unsubscribe = tab.storeUnsub;
      tab.storeUnsub = null;
      unsubscribe();
    }
  }

  function createTabRuntime(
    init: CreateTabInit,
    reservedIds?: Set<string>,
  ): TabRuntime {
    const viewState = createJsonViewStateStore();
    const drillStack = new TableDrillStack(init.store.reader.rootId, '$');
    const savedRevValue =
      init.dirty === true ? -1 : (init.savedRev ?? init.store.rev);
    const id = allocUniqueTabId(init.id, reservedIds);
    reservedIds?.add(id);
    const session: DocumentTabSession = {
      id,
      fileName: init.fileName,
      formatLabel: init.formatLabel,
      store: init.store,
      viewState,
      baselineText: init.baselineText,
      rawSourceText: init.rawSourceText,
      formatStyle: init.formatStyle,
      codecMeta: init.codecMeta,
      activeSchemaUri: init.activeSchemaUri,
      viewMode: init.viewMode,
      drillStack,
      savedRev: savedRevValue,
      ...(init.fileHandle !== undefined
        ? { fileHandle: init.fileHandle }
        : {}),
      ...(init.presetId !== undefined ? { presetId: init.presetId } : {}),
      ...(init.codecId !== undefined ? { codecId: init.codecId } : {}),
      updatedAt: Date.now(),
    };
    if (init.importViewState !== undefined) {
      viewState.importByPointer(init.store.reader, init.importViewState);
    }
    const tab: TabRuntime = {
      session,
      savedRevSignal: signal(savedRevValue),
      savedSignatureSignal: signal(init.dirty === true ? '__dirty__' : '0:0'),
      historySignatureSignal: signal('0:0'),
      timelineItems: [],
      timelineTracker: null,
      storeViewLink: null,
      viewStateUnsub: null,
      storeUnsub: null,
      diagnosticCount: 0,
      overrideText: null,
    };
    bindTabRuntime(tab);
    return tab;
  }

  function createJsonTabFromText(
    sourceText: string,
    opts: {
      readonly id?: string;
      readonly fileName: string;
      readonly formatLabel?: string;
      readonly schemaUri: string | null;
      readonly viewMode: WorkbenchViewMode;
      readonly presetId?: string;
      readonly codecId?: string;
      readonly fileHandle?: FileSystemFileHandle;
      readonly savedRev?: number;
      readonly dirty?: boolean;
      readonly importViewState?: Readonly<Record<string, JsonNodeViewState>>;
    },
  ): TabRuntime {
    const parsed = parseJsonText(sourceText);
    return createTabRuntime({
      ...(opts.id !== undefined ? { id: opts.id } : {}),
      fileName: opts.fileName,
      formatLabel:
        opts.formatLabel ??
        formatLabelForJsonText(opts.fileName, parsed.meta),
      store: parsed.store,
      baselineText: sourceText,
      rawSourceText: sourceText,
      formatStyle: parsed.style,
      codecMeta: parsed.meta,
      activeSchemaUri: opts.schemaUri,
      viewMode: opts.viewMode,
      ...(opts.presetId !== undefined ? { presetId: opts.presetId } : {}),
      codecId: opts.codecId ?? JSON_CODEC_ID,
      ...(opts.fileHandle !== undefined
        ? { fileHandle: opts.fileHandle }
        : {}),
      ...(opts.savedRev !== undefined ? { savedRev: opts.savedRev } : {}),
      ...(opts.dirty !== undefined ? { dirty: opts.dirty } : {}),
      ...(opts.importViewState !== undefined
        ? { importViewState: opts.importViewState }
        : {}),
    });
  }

  function syncActiveTabMirrors(tab: TabRuntime): void {
    storeSignal.set(tab.session.store);
    codecMetaSignal.set(tab.session.codecMeta);
    activeSchemaUriSignal.set(tab.session.activeSchemaUri);
    viewModeSignal.set(tab.session.viewMode);
    fileNameSignal.set(tab.session.fileName);
    timelineSignal.set(tab.timelineItems);
    viewStateVersionSignal.set(tab.session.viewState.version);
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function activateTabRuntime(
    tab: TabRuntime,
    options?: { readonly fromRestore?: boolean },
  ): void {
    activeTabRuntime = tab;
    activeTabIdSignal.set(tab.session.id);
    syncActiveTabMirrors(tab);
    switchDocStoreService(tab.session.store);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    notifyFacadeListeners();
    if (options?.fromRestore !== true) markInteracted();
    scheduleSessionSave();
  }

  function selectTab(tabId: string): void {
    const tab = tabRuntimes.find((entry) => entry.session.id === tabId);
    if (tab === undefined) return;
    markInteracted();
    if (activeTabRuntime === tab) return;
    activateTabRuntime(tab);
  }

  function createFreshUntitledTab(): TabRuntime {
    const parsed = parseJsonText('{\n  \n}\n');
    return createTabRuntime({
      fileName: 'untitled.json',
      formatLabel: 'JSON',
      store: parsed.store,
      baselineText: '{\n  \n}\n',
      rawSourceText: '{\n  \n}\n',
      formatStyle: parsed.style,
      codecMeta: parsed.meta,
      activeSchemaUri: null,
      viewMode: 'tree',
      codecId: JSON_CODEC_ID,
    });
  }

  function newTab(): void {
    markInteracted();
    const tab = createFreshUntitledTab();
    tabRuntimes.push(tab);
    activateTabRuntime(tab);
  }

  function closeTab(tabId: string): void {
    const index = tabRuntimes.findIndex((entry) => entry.session.id === tabId);
    if (index < 0) return;
    markInteracted();
    const tab = tabRuntimes[index]!;
    const wasActive = activeTabRuntime === tab;
    disposeTabRuntime(tab);
    tabRuntimes.splice(index, 1);
    if (tabRuntimes.length === 0) {
      const fresh = createFreshUntitledTab();
      tabRuntimes.push(fresh);
      activateTabRuntime(fresh);
      return;
    }
    if (wasActive) {
      const next = tabRuntimes[Math.min(index, tabRuntimes.length - 1)]!;
      activateTabRuntime(next);
      return;
    }
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function closeOtherTabs(tabId: string): void {
    const target = tabRuntimes.find((entry) => entry.session.id === tabId);
    if (target === undefined) return;
    markInteracted();
    for (const entry of tabRuntimes.slice()) {
      if (entry !== target) disposeTabRuntime(entry);
    }
    tabRuntimes.length = 0;
    tabRuntimes.push(target);
    activateTabRuntime(target);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function closeAllTabs(): void {
    markInteracted();
    for (const entry of tabRuntimes.slice()) {
      disposeTabRuntime(entry);
    }
    tabRuntimes.length = 0;
    const fresh = createFreshUntitledTab();
    tabRuntimes.push(fresh);
    activateTabRuntime(fresh);
  }

  function makeDuplicateFileName(fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    if (dot > 0) {
      return `${fileName.slice(0, dot)}-copy${fileName.slice(dot)}`;
    }
    return `${fileName}-copy`;
  }

  function duplicateTab(tabId: string): void {
    const index = tabRuntimes.findIndex((entry) => entry.session.id === tabId);
    if (index < 0) return;
    const original = tabRuntimes[index]!;
    markInteracted();
    const session = original.session;
    const text = exportTabText(original);
    const copyName = makeDuplicateFileName(session.fileName);
    const importViewState = session.viewState.exportByPointer(
      session.store.reader,
    );
    let copy: TabRuntime | null = null;
    const codecId = session.codecId;
    if (codecId !== undefined && codecId !== JSON_CODEC_ID) {
      const codec = facets
        .query(CodecFacet, NodeKind.Mapping)
        .find((entry) => entry.id === codecId);
      if (codec !== undefined) {
        try {
          const bytes = encoder.encode(text);
          const parsedCodec = codec.parse(bytes);
          const store = DocStore.fromTape(
            parsedCodec.tape,
            parsedCodec.rootId,
            parsedCodec.sourceBytes,
            parsedCodec.keys,
          );
          const style = sniffJsonStyle(text);
          copy = createTabRuntime({
            fileName: copyName,
            formatLabel: session.formatLabel,
            store,
            baselineText: text,
            rawSourceText: text,
            formatStyle: style,
            codecMeta: {
              style,
              diagnostics: parsedCodec.diagnostics,
              duplicateKeys: [],
              errorNodeIds: [],
            },
            activeSchemaUri: session.activeSchemaUri,
            viewMode: session.viewMode,
            codecId,
            ...(session.presetId !== undefined
              ? { presetId: session.presetId }
              : {}),
            importViewState,
          });
        } catch {
          copy = null;
        }
      }
    }
    if (copy === null) {
      copy = createJsonTabFromText(text, {
        fileName: copyName,
        formatLabel: session.formatLabel,
        schemaUri: session.activeSchemaUri,
        viewMode: session.viewMode,
        ...(codecId !== undefined ? { codecId } : {}),
        ...(session.presetId !== undefined
          ? { presetId: session.presetId }
          : {}),
        importViewState,
      });
    }
    tabRuntimes.splice(index + 1, 0, copy);
    activateTabRuntime(copy);
  }

  function copyTabPath(tabId: string): void {
    const tab = tabRuntimes.find((entry) => entry.session.id === tabId);
    if (tab === undefined) return;
    const fileName = tab.session.fileName;
    internalClipboardText = fileName;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(fileName).catch(() => {});
    }
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.notify(isEn ? `Copied ${fileName}` : `已复制 ${fileName}`, {
      hue: 'cyan',
    });
  }

  function openPresetInTab(presetId: string): void {
    const preset = getWorkbenchPresetById(presetId);
    if (preset === undefined) return;
    markInteracted();
    const existing = tabRuntimes.find(
      (entry) =>
        entry.session.presetId === presetId && !isTabDirty(entry),
    );
    if (existing !== undefined) {
      selectTab(existing.session.id);
      return;
    }
    const source = preset.getSource();
    const tab = createJsonTabFromText(source, {
      fileName: preset.fileName,
      formatLabel: preset.formatLabel,
      schemaUri: preset.schemaUri,
      viewMode: preset.isStressTest === true ? 'table' : 'tree',
      presetId: preset.id,
      codecId: JSON_CODEC_ID,
    });
    tabRuntimes.push(tab);
    activateTabRuntime(tab);
    appendOutputLog(
      'document',
      'info',
      `Loaded ${preset.fileName}${
        preset.isStressTest === true ? ' (stress test)' : ''
      }`,
    );
  }

  function isReusableEmptyTab(tab: TabRuntime): boolean {
    return (
      tab.session.fileName === 'untitled.json' &&
      !isTabDirty(tab) &&
      tab.session.baselineText.trim() === '{}'
    );
  }

  function isJsonCodecFile(
    codecs: readonly CodecPlugin[],
    name: string,
  ): CodecPlugin | undefined {
    const lower = name.toLowerCase();
    return codecs.find(
      (codec) =>
        codec.id !== JSON_CODEC_ID &&
        codec.extensions.some((ext) => lower.endsWith(ext.toLowerCase())),
    );
  }

  function loadBytesIntoWorkbench(
    name: string,
    bytes: Uint8Array,
    codecId?: string,
    options?: {
      readonly handle?: FileSystemFileHandle;
      readonly fromRestore?: boolean;
    },
  ): TabRuntime | null {
    const codecs = facets.query(CodecFacet, NodeKind.Mapping);
    let matched: CodecPlugin | undefined;
    if (codecId !== undefined) {
      matched = codecs.find((codec) => codec.id === codecId);
    } else {
      matched = isJsonCodecFile(codecs, name);
      if (matched === undefined) {
        matched = codecs.find(
          (codec) =>
            codec.id !== JSON_CODEC_ID &&
            codecSniffScore(codec, bytes) >= 0.5,
        );
      }
    }

    const lower = name.toLowerCase();
    let init: CreateTabInit;
    if (matched !== undefined && matched.id !== JSON_CODEC_ID) {
      let parsed;
      try {
        parsed = matched.parse(bytes);
      } catch {
        return null;
      }
      const nextStore = DocStore.fromTape(
        parsed.tape,
        parsed.rootId,
        parsed.sourceBytes,
        parsed.keys,
      );
      const rawText = decoder.decode(bytes);
      const style = sniffJsonStyle(rawText);
      const meta: JsonCodecMetadata = {
        style,
        diagnostics: parsed.diagnostics,
        duplicateKeys: [],
        errorNodeIds: [],
      };
      const firstExt = matched.extensions[0]?.replace(/^\./, '').toUpperCase();
      init = {
        fileName: name,
        formatLabel:
          lower.endsWith('.tsv') ? 'TSV' : firstExt || 'DATA',
        store: nextStore,
        baselineText: rawText,
        rawSourceText: rawText,
        formatStyle: style,
        codecMeta: meta,
        activeSchemaUri: null,
        viewMode:
          lower.endsWith('.csv') || lower.endsWith('.tsv') ? 'table' : 'tree',
        codecId: matched.id,
      };
    } else {
      const parsed = parseJsoncWithMeta(bytes);
      const nextStore = DocStore.fromTape(
        parsed.tape,
        parsed.rootId,
        parsed.sourceBytes,
        parsed.keys,
      );
      const rawText = decoder.decode(bytes);
      const formatLabel =
        lower.endsWith('.jsonc') || parsed.meta.style.hasComments
          ? 'JSONC'
          : 'JSON';
      init = {
        fileName: name,
        formatLabel,
        store: nextStore,
        baselineText: rawText,
        rawSourceText: rawText,
        formatStyle: parsed.meta.style,
        codecMeta: parsed.meta,
        activeSchemaUri: resolveAutoSchemaUri(nextStore.reader, name),
        viewMode: viewModeSignal.peek(),
        codecId: JSON_CODEC_ID,
      };
    }

    const active = activeTabRuntime;
    if (active !== null && isReusableEmptyTab(active)) {
      const index = tabRuntimes.indexOf(active);
      const replacement = createTabRuntime({
        ...init,
        id: active.session.id,
        ...(options?.handle !== undefined
          ? { fileHandle: options.handle }
          : {}),
      });
      disposeTabRuntime(active);
      if (index >= 0) {
        tabRuntimes[index] = replacement;
      } else {
        tabRuntimes.push(replacement);
      }
      activateTabRuntime(replacement, {
        fromRestore: options?.fromRestore === true,
      });
      appendOutputLog(
        'document',
        'info',
        `Loaded ${replacement.session.fileName} (${replacement.session.formatLabel})`,
      );
      return replacement;
    }

    const created = createTabRuntime({
      ...init,
      ...(options?.handle !== undefined ? { fileHandle: options.handle } : {}),
    });
    tabRuntimes.push(created);
    activateTabRuntime(created, {
      fromRestore: options?.fromRestore === true,
    });
    appendOutputLog(
      'document',
      'info',
      `Loaded ${created.session.fileName} (${created.session.formatLabel})`,
    );
    return created;
  }

  function loadDocumentBytes(
    name: string,
    bytes: Uint8Array,
    codecId?: string,
  ): void;
  function loadDocumentBytes(
    bytes: Uint8Array,
    name?: string,
    codecId?: string,
  ): void;
  function loadDocumentBytes(
    arg1: string | Uint8Array,
    arg2?: Uint8Array | string,
    arg3?: string,
  ): void {
    let name: string;
    let bytes: Uint8Array;
    let codecId: string | undefined;
    if (typeof arg1 === 'string') {
      name = arg1;
      bytes = arg2 as Uint8Array;
      codecId = arg3;
    } else {
      bytes = arg1;
      name = (arg2 as string | undefined) ?? 'untitled.json';
      codecId = arg3;
    }
    markInteracted();
    userInteracted = true;
    loadBytesIntoWorkbench(name, bytes, codecId);
  }

  async function openFile(): Promise<void> {
    markInteracted();
    const picked = await openFileWithPicker();
    if (picked === null || disposed) return;
    const bytes =
      picked.bytes.byteLength > 0 || picked.text.length === 0
        ? picked.bytes
        : encoder.encode(picked.text);
    loadBytesIntoWorkbench(
      picked.name,
      bytes,
      undefined,
      picked.handle !== undefined ? { handle: picked.handle } : undefined,
    );
  }

  function openDroppedFiles(files: readonly PickedFile[]): void {
    if (files.length === 0) return;
    markInteracted();
    let last: TabRuntime | null = null;
    for (const file of files) {
      const bytes =
        file.bytes.byteLength > 0 || file.text.length === 0
          ? file.bytes
          : encoder.encode(file.text);
      const opened = loadBytesIntoWorkbench(
        file.name,
        bytes,
        undefined,
        file.handle !== undefined ? { handle: file.handle } : undefined,
      );
      if (opened !== null) last = opened;
    }
    if (last !== null && activeTabRuntime !== last) {
      activateTabRuntime(last);
    }
    const count = files.length;
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Opened ${count} file${count === 1 ? '' : 's'}`
        : `已打开 ${count} 个文件`,
      { hue: 'cyan' },
    );
  }

  function resetDrillForTab(tab: TabRuntime): void {
    const reader = tab.session.store.reader;
    tab.session.drillStack.reset(
      reader.exists(reader.rootId) ? reader.rootId : NONE_ID,
      '$',
    );
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function loadJsoncText(text: string, name?: string): void {
    markInteracted();
    const tab = getActiveTab();
    const session = tab.session;
    const parsed = parseJsonText(text);
    const previousSchema = session.activeSchemaUri;
    session.store = parsed.store;
    session.baselineText = text;
    session.rawSourceText = text;
    session.formatStyle = parsed.style;
    session.codecMeta = parsed.meta;
    session.savedRev = parsed.store.rev;
    session.codecId = JSON_CODEC_ID;
    delete session.presetId;
    if (name !== undefined) {
      session.fileName = name;
      session.formatLabel = formatLabelForJsonText(name, parsed.meta);
    }
    session.updatedAt = Date.now();
    tab.overrideText = null;
    session.viewState.clear();
    resetDrillForTab(tab);
    const detected = resolveAutoSchemaUri(session.store.reader, session.fileName);
    session.activeSchemaUri =
      detected !== null ? detected : name === undefined ? previousSchema : null;
    bindTabRuntime(tab);
    markTabSaved(tab);
    syncActiveTabMirrors(tab);
    switchDocStoreService(session.store);
    viewStateVersionSignal.set(session.viewState.version);
    notifyFacadeListeners();
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
    appendOutputLog(
      'document',
      'info',
      `Loaded ${session.fileName} (${session.formatLabel})`,
    );
  }

  function exportTabText(tab: TabRuntime): string {
    const session = tab.session;
    if (
      session.codecId !== undefined &&
      session.codecId !== JSON_CODEC_ID
    ) {
      const codec = facets
        .query(CodecFacet, NodeKind.Mapping)
        .find((entry) => entry.id === session.codecId);
      if (codec !== undefined) {
        const serialized = serializeCodecToText(codec, session.store.reader);
        if (serialized !== null) return serialized;
      }
    }
    if (tab.overrideText !== null) return tab.overrideText;
    return decoder.decode(
      patchJsonDocument(session.store.reader, session.formatStyle),
    );
  }

  function exportPatchedText(): string {
    return exportTabText(getActiveTab());
  }

  function savePatchedDocument(): {
    readonly text: string;
    readonly changedLines: number;
  } {
    markInteracted();
    const tab = getActiveTab();
    const text = exportTabText(tab);
    const before = tab.session.baselineText;
    const changedLines = countChangedLines(before, text);
    tab.session.baselineText = text;
    markTabSaved(tab);
    tab.session.updatedAt = Date.now();
    lastSavedTextSignal.set(text);
    lastDiffLinesSignal.set(changedLines);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Saved ${tab.session.fileName} · Dirty-Span diff: ${changedLines} line(s)`
        : `已保存 ${tab.session.fileName} · Dirty-Span 最小改动: ${changedLines} 行`,
      { hue: 'green' },
    );
    appendOutputLog(
      'document',
      'info',
      `Saved ${tab.session.fileName} (${changedLines} line(s) changed)`,
    );
    scheduleSessionSave();
    return { text, changedLines };
  }

  async function saveFile(saveAs?: boolean): Promise<boolean> {
    markInteracted();
    const tab = getActiveTab();
    const text = exportTabText(tab);
    const result = await saveFileWithPicker(text, {
      suggestedName: tab.session.fileName,
      ...(tab.session.fileHandle !== undefined
        ? { existingHandle: tab.session.fileHandle }
        : {}),
      forcePicker: saveAs === true,
    });
    if (!result.saved) return false;
    const handle = result.handle ?? tab.session.fileHandle;
    if (handle !== undefined) tab.session.fileHandle = handle;
    tab.session.fileName = result.name;
    if (activeTabRuntime === tab) fileNameSignal.set(result.name);
    const changedLines = countChangedLines(tab.session.baselineText, text);
    tab.session.baselineText = text;
    markTabSaved(tab);
    tab.session.updatedAt = Date.now();
    lastSavedTextSignal.set(text);
    lastDiffLinesSignal.set(changedLines);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Saved ${result.name} · Dirty-Span diff: ${changedLines} line(s)`
        : `已保存 ${result.name} · Dirty-Span 最小改动: ${changedLines} 行`,
      { hue: 'green' },
    );
    appendOutputLog(
      'document',
      'info',
      `Saved ${result.name} (${changedLines} line(s) changed)`,
    );
    scheduleSessionSave();
    return true;
  }

  function applyRawSourceTextInternal(
    nextText: string,
    label: string,
  ): boolean {
    const tab = getActiveTab();
    if (nextText === exportTabText(tab)) return true;
    markInteracted();
    const session = tab.session;
    const currentStore = session.store;
    const currentReader = currentStore.reader;
    const currentRoot = currentReader.rootId;
    const parsed = parseJsonText(nextText);
    const parsedStore = parsed.store;
    const parsedReader = parsedStore.reader;
    const nextRoot = parsedReader.rootId;
    if (
      nextRoot === NONE_ID ||
      !parsedReader.exists(nextRoot)
    ) {
      return false;
    }

    const sameKind =
      currentRoot !== NONE_ID &&
      currentReader.exists(currentRoot) &&
      currentReader.kind(currentRoot) === parsedReader.kind(nextRoot);
    const currentKind = sameKind ? currentReader.kind(currentRoot) : NodeKind.None;
    if (
      sameKind &&
      (currentKind === NodeKind.Mapping ||
        currentKind === NodeKind.Sequence ||
        currentKind === NodeKind.Construct ||
        currentKind === NodeKind.Scalar)
    ) {
      let step: Step;
      if (currentKind === NodeKind.Scalar) {
        const scalarStep: SetScalarStep = {
          type: 'SetScalar',
          nodeId: currentRoot,
          value: parsedReader.rawText(nextRoot),
          subKind: parsedReader.subKind(nextRoot) as ScalarSubKind,
        };
        step = scalarStep;
      } else {
        const insert: SerializedSubtree[] = [];
        for (const childId of parsedReader.childrenOf(nextRoot)) {
          insert.push(
            cloneReaderSubtree(
              parsedReader,
              childId,
              () => currentStore.allocId(),
              (key) => currentStore.reader.keys.intern(key),
            ),
          );
        }
        const spliceStep: SpliceChildrenStep = {
          type: 'SpliceChildren',
          parentId: currentRoot,
          index: 0,
          deleteCount: currentReader.childCount(currentRoot),
          insert,
        };
        step = spliceStep;
      }
      const previousOverride = exportTabText(tab);
      const nextStyle = parsed.style;
      currentStore.setViewStateDirect(
        currentRoot,
        'workbench.overrideText',
        previousOverride,
      );
      currentStore.setViewStateDirect(
        currentRoot,
        'workbench.formatStyle',
        session.formatStyle,
      );
      const viewEffects: ViewStateEffect[] = [
        {
          nodeId: currentRoot,
          key: 'workbench.overrideText',
          prev: previousOverride,
          next: nextText,
        },
        {
          nodeId: currentRoot,
          key: 'workbench.formatStyle',
          prev: session.formatStyle,
          next: nextStyle,
        },
      ];
      const tx: Transaction = {
        steps: [step],
        viewEffects,
        selectionBefore: currentStore.selection.peek(),
        selectionAfter: {
          type: 'nodes',
          anchorId: currentRoot,
          focusId: currentRoot,
          nodeIds: [currentRoot],
        },
        label,
        origin: 'workbench.rawSource',
        addToHistory: true,
      };
      try {
        currentStore.dispatch(tx);
      } catch {
        return false;
      }
      return true;
    }

    session.store = parsedStore;
    session.rawSourceText = nextText;
    session.codecMeta = parsed.meta;
    session.formatStyle = parsed.style;
    session.savedRev = -1;
    session.updatedAt = Date.now();
    tab.overrideText = nextText;
    tab.savedRevSignal.set(-1);
    tab.savedSignatureSignal.set('__dirty__');
    session.viewState.clear();
    resetDrillForTab(tab);
    bindTabRuntime(tab);
    syncActiveTabMirrors(tab);
    switchDocStoreService(session.store);
    viewStateVersionSignal.set(session.viewState.version);
    notifyFacadeListeners();
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
    return true;
  }

  function applyRawSourceText(nextText: string): boolean {
    return applyRawSourceTextInternal(nextText, 'Apply raw source');
  }

  function formatDocument(): void {
    const tab = getActiveTab();
    const indent = indentStringFromSetting(settingsSignal.peek().defaultIndent);
    const formatted = decoder.decode(
      formatJsonDocument(tab.session.store.reader, { indent }),
    );
    applyRawSourceTextInternal(formatted, 'Format JSON');
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? 'Formatted JSON'
        : '已格式化 JSON',
      { hue: 'cyan' },
    );
  }

  function minifyDocument(): void {
    const tab = getActiveTab();
    const minified = decoder.decode(
      minifyJsonDocument(tab.session.store.reader),
    );
    applyRawSourceTextInternal(minified, 'Minify JSON');
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? 'Minified JSON'
        : '已压缩 JSON',
      { hue: 'cyan' },
    );
  }

  function selectNode(nodeId: NodeId | null): void {
    const store = storeSignal.peek();
    if (nodeId === null || nodeId === NONE_ID || !store.reader.exists(nodeId)) {
      store.setSelection(null);
      return;
    }
    store.setSelection({
      type: 'nodes',
      anchorId: nodeId,
      focusId: nodeId,
      nodeIds: [nodeId],
    });
  }

  function setSelection(sel: SemanticSelection | null): void {
    storeSignal.peek().setSelection(sel);
  }

  function jumpHistory(_rev: number, isRedo: boolean, steps: number): void {
    markInteracted();
    const store = storeSignal.peek();
    const count = Math.max(0, steps);
    for (let i = 0; i < count; i++) {
      if (isRedo) {
        if (!store.history.redo()) break;
      } else {
        if (!store.history.undo()) break;
      }
    }
  }

  function revealNode(nodeId: NodeId): void {
    const store = getActiveTab().session.store;
    const reader = store.reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return;
    const tab = getActiveTab();
    let unfolded = false;
    let current = reader.parent(nodeId);
    let guard = 0;
    while (current !== NONE_ID && guard++ < 100_000) {
      if (tab.session.viewState.isCollapsed(current)) {
        tab.session.viewState.setCollapsed(current, false);
        unfolded = true;
      }
      if (current === reader.rootId) break;
      const parent = reader.parent(current);
      if (parent === NONE_ID || parent === current) break;
      current = parent;
    }
    const drillRoot = tab.session.drillStack.activeRootId;
    if (
      drillRoot !== reader.rootId &&
      !isNodeAncestorOf(reader, drillRoot, nodeId)
    ) {
      tab.session.drillStack.reset(reader.rootId, '$');
      drillVersionSignal.set(drillVersionSignal.peek() + 1);
      syncDrillBreadcrumbs(tab);
    }
    selectNode(nodeId);
    if (viewportActions !== null) {
      if (unfolded) {
        queueMicrotask(() => {
          if (!disposed) viewportActions?.scrollToNode(nodeId);
        });
      } else {
        viewportActions.scrollToNode(nodeId);
      }
    }
  }

  function jumpToNode(nodeId: NodeId): void {
    revealNode(nodeId);
  }

  function jumpToFirstDiagnostic(): void {
    const list = diagnosticsSignal.peek();
    if (list.length === 0) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? 'No diagnostics'
          : '无错误或警告',
        { hue: 'green' },
      );
      return;
    }
    const first = list[0]!;
    jumpToNode(first.nodeId);
    ui.notify(`${first.path} — ${first.message}`, {
      hue: first.severity === 'error' ? 'red' : 'amber',
    });
  }

  function toggleFold(nodeId: NodeId, recursive?: boolean): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return;
    const viewState = getActiveTab().session.viewState;
    if (recursive !== true) {
      viewState.toggleCollapsed(nodeId);
      return;
    }
    const collapse = !viewState.isCollapsed(nodeId);
    const stack: NodeId[] = [nodeId];
    const visited = new Set<NodeId>();
    let visitedCount = 0;
    while (stack.length > 0 && visitedCount < 50_000) {
      const current = stack.pop();
      if (current === undefined) break;
      if (visited.has(current)) continue;
      visited.add(current);
      visitedCount++;
      if (!reader.exists(current)) continue;
      if (current === nodeId || isContainerJsonNode(reader, current)) {
        viewState.setCollapsed(current, collapse);
      }
      let child = reader.firstChild(current);
      while (child !== NONE_ID) {
        if (isContainerJsonNode(reader, child)) stack.push(child);
        child = reader.nextSibling(child);
      }
    }
  }

  function foldAll(minDepth?: number): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    getActiveTab().session.viewState.foldAll(reader, minDepth);
  }

  function unfoldAll(): void {
    getActiveTab().session.viewState.unfoldAll();
  }

  function drillInto(nodeId: NodeId, label: string): void {
    const tab = getActiveTab();
    tab.session.drillStack.push(nodeId, label);
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function jumpDrill(index: number): void {
    const tab = getActiveTab();
    if (index < 0) tab.session.drillStack.jumpTo(0);
    else tab.session.drillStack.jumpTo(index + 1);
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function exitDrill(): void {
    const tab = getActiveTab();
    tab.session.drillStack.pop();
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function selectBreadcrumb(segmentId: string): void {
    const nodeId = Number(segmentId);
    if (!Number.isInteger(nodeId) || nodeId < 0) return;
    const tab = getActiveTab();
    const reader = tab.session.store.reader;
    if (!reader.exists(nodeId)) return;
    const entries = tab.session.drillStack.breadcrumbs;
    const drillIndex = entries.findIndex((entry) => entry.nodeId === nodeId);
    if (drillIndex >= 0) {
      tab.session.drillStack.jumpTo(drillIndex);
      drillVersionSignal.set(drillVersionSignal.peek() + 1);
      syncDrillBreadcrumbs(tab);
    }
    revealNode(nodeId);
  }

  function editScalar(nodeId: NodeId, nextText: string): string | null {
    const store = storeSignal.peek();
    const res = buildEditScalarTransaction(store, nodeId, nextText);
    if (res.error !== undefined) return res.error;
    if (res.tx !== null) store.dispatch(res.tx);
    return null;
  }

  function commitWidgetScalar(nodeId: NodeId, nextValue: unknown): void {
    markInteracted();
    const store = storeSignal.peek();
    const nextText =
      typeof nextValue === 'string' ? nextValue : String(nextValue);
    const res = buildEditScalarTransaction(store, nodeId, nextText);
    if (res.error !== undefined) {
      ui.notify(res.error, { hue: 'red' });
      return;
    }
    if (res.tx !== null) store.dispatch(res.tx);
  }

  function repairErrorNode(nodeId: NodeId, replacementJson: string): boolean {
    const store = storeSignal.peek();
    const tx = buildRepairErrorNodeTransaction(store, nodeId, replacementJson);
    if (tx === null) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? 'Invalid JSON replacement'
          : '替换文本不是合法 JSON',
        { hue: 'red' },
      );
      return false;
    }
    store.dispatch(tx);
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? 'Repaired syntax error node'
        : '已修复语法错误节点',
      { hue: 'green' },
    );
    return true;
  }

  function openRepairErrorModal(nodeId: NodeId): void {
    const store = storeSignal.peek();
    if (!store.reader.exists(nodeId)) return;
    const raw = store.reader.rawText(nodeId);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.openModal({
      id: `repair-error:${nodeId}`,
      kind: 'paste',
      title: isEn ? 'Repair ErrorNode Inline' : '行内修复错误节点',
      message: isEn
        ? `Enter valid JSON to replace "${raw.slice(0, 48)}":`
        : `输入合法 JSON 以替换错误片段 "${raw.slice(0, 48)}"：`,
      initialText: '3',
      confirmLabel: isEn ? 'Repair' : '修复',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (value) => {
        if (value !== undefined && value.trim().length > 0) {
          repairErrorNode(nodeId, value.trim());
        }
      },
    });
  }

  function insertMissingKeyInternal(mappingId: NodeId, key: string): boolean {
    const store = storeSignal.peek();
    const schema = activeSchemaSignal.peek();
    let defaultVal: unknown = null;
    if (schema !== null) {
      const evaluated = resolveSchemaAtNode(store.reader, schema, mappingId);
      const propSchema = evaluated?.properties?.[key];
      if (propSchema !== undefined) {
        if (propSchema['default'] !== undefined) {
          defaultVal = propSchema['default'];
        } else if (
          Array.isArray(propSchema['enum']) &&
          propSchema['enum'].length > 0
        ) {
          defaultVal = propSchema['enum'][0];
        } else {
          const skeleton = buildDefaultSkeletonFromSchema(
            store,
            propSchema,
            schema,
          );
          defaultVal =
            skeleton.subKind === ScalarSubKind.String
              ? ''
              : skeleton.subKind === ScalarSubKind.Number
                ? 0
                : null;
        }
      }
    }
    const tx = buildGhostCellInsertTransaction(store, mappingId, key, defaultVal);
    if (tx === null) return false;
    store.dispatch(tx);
    ui.notify(`+ "${key}"`, { hue: 'cyan' });
    return true;
  }

  function insertMissingRequiredKey(mappingId: NodeId, key: string): void {
    markInteracted();
    insertMissingKeyInternal(mappingId, key);
  }

  function openTypeSelector(anchor?: AnchorRect | null): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const items: CommanderItem[] = TYPE_SELECTOR_ITEMS.map((entry) => ({
      id: `insert:${entry.kind}`,
      label: isEn
        ? entry.label
        : `${i18n.t(`json.type.${entry.kind}`)} (${entry.label})`,
      category: isEn ? 'Insert Type' : '插入类型',
      shortcut: entry.shortcut,
      keywords: [entry.kind, entry.shortcut, entry.label],
    }));
    void ui
      .openCommander(items, {
        anchor: anchor ?? null,
        placeholder: isEn
          ? 'Insert JSON type (c/n/x/b/[/v/{/h)…'
          : '选择插入类型 (c/n/x/b/[/v/{/h)…',
      })
      .then((chosen) => {
        if (chosen === null) return;
        const kind = chosen.id.replace(/^insert:/, '') as JsonQuickInsertKind;
        const store = storeSignal.peek();
        const tx = buildQuickInsertTransaction(
          store,
          store.selection.peek(),
          kind,
        );
        if (tx !== null) store.dispatch(tx);
      });
  }

  function openPasteModal(): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.openModal({
      id: 'paste-jsonc',
      kind: 'paste',
      title: isEn ? 'Paste JSON / JSONC' : '粘贴 JSON / JSONC',
      message: isEn
        ? 'Comments, trailing commas, BigInt, duplicate keys, and partial syntax errors are supported.'
        : '支持注释、尾逗号、BigInt 原文保留、重复键与容错 ErrorNode 解析。',
      initialText: exportPatchedText(),
      confirmLabel: isEn ? 'Load' : '载入',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (value) => {
        if (value !== undefined && value.trim().length > 0) {
          loadJsoncText(value, 'pasted.jsonc');
          ui.notify(isEn ? 'Loaded pasted JSONC' : '已载入 JSONC', {
            hue: 'cyan',
          });
        }
      },
    });
  }

  function runJsTransformDryRun(expr: string): JsTransformDryRunResult {
    const store = storeSignal.peek();
    const result = dryRunJsTransform(
      store.reader,
      store.selection.peek(),
      expr,
      5,
    );
    jsTransformPreviewSignal.set(result);
    return result;
  }

  function setJsTransformExpression(expr: string): void {
    jsTransformExpressionSignal.set(expr);
    runJsTransformDryRun(expr);
  }

  function applyJsTransform(expr: string): boolean {
    const trimmed = expr.trim();
    if (trimmed.length === 0) return false;
    markInteracted();
    const store = storeSignal.peek();
    const res = buildJsTransformTransaction(
      store,
      store.selection.peek(),
      trimmed,
    );
    if (res.error !== undefined || res.tx === null) {
      ui.notify(res.error ?? 'Transform produced no changes', {
        hue: 'red',
      });
      return false;
    }
    store.dispatch(res.tx);
    jsTransformModalOpenSignal.set(false);
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Transformed ${res.transformedCount} node(s) — Ctrl+Z to undo`
        : `已变换 ${res.transformedCount} 个节点（可 Ctrl+Z 一步撤销）`,
      { hue: 'green' },
    );
    return true;
  }

  function openJsTransformModal(): void {
    jsTransformModalOpenSignal.set(true);
    runJsTransformDryRun(jsTransformExpressionSignal.peek());
  }

  function closeJsTransformModal(): void {
    jsTransformModalOpenSignal.set(false);
  }

  function computeRenameConflicts(
    state: RenameColumnModalState,
    candidateKey: string,
  ): number {
    const trimmed = candidateKey.trim();
    if (trimmed.length === 0 || trimmed === state.oldKey) return 0;
    const store = storeSignal.peek();
    return detectColumnRenameConflicts(
      store.reader,
      state.tableId,
      state.oldKey,
      trimmed,
    ).length;
  }

  function previewRenameColumnKey(candidateKey: string): number {
    const state = renameColumnModalStateSignal.peek();
    if (state === null) return 0;
    const count = computeRenameConflicts(state, candidateKey);
    renameColumnConflictCountSignal.set(count);
    return count;
  }

  function applyRenameColumn(
    newKey: string,
    strategy: ColumnRenameStrategy,
  ): boolean {
    const state = renameColumnModalStateSignal.peek();
    if (state === null) return false;
    const trimmed = newKey.trim();
    if (trimmed.length === 0 || trimmed === state.oldKey) return false;
    markInteracted();
    const store = storeSignal.peek();
    const tx = buildRenameColumnTransaction(
      store,
      state.tableId,
      state.oldKey,
      trimmed,
      strategy,
    );
    if (tx === null) return false;
    store.dispatch(tx);
    promoteExtraColumn(getActiveTab().session.viewState, state.tableId, trimmed);
    renameColumnModalStateSignal.set(null);
    renameColumnConflictCountSignal.set(0);
    ui.notify(
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Renamed column to "${trimmed}"`
        : `已将列重命名为 "${trimmed}"`,
      { hue: 'green' },
    );
    return true;
  }

  function closeRenameColumnModal(): void {
    renameColumnModalStateSignal.set(null);
    renameColumnConflictCountSignal.set(0);
  }

  function openRenameColumnModal(tableId: NodeId, oldKey: string): void {
    renameColumnModalStateSignal.set({ tableId, oldKey });
    renameColumnConflictCountSignal.set(0);
  }

  function getVisibleTableColumnKeys(
    reader: DocReader,
    tableId: NodeId,
  ): ReadonlySet<string> {
    const schema = activeSchemaSignal.peek();
    const schemaColumns =
      schema !== null
        ? inferTableColumnsFromSchema(schema, reader, tableId)
        : undefined;
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const visible = new Set<string>();
    for (const column of meta.columns) {
      if (column.key === '_extra' || column.isExtra === true) continue;
      visible.add(column.key);
    }
    return visible;
  }

  function getExtraRowProperties(
    tableId: NodeId,
    rowId: NodeId,
  ): readonly ExtraRowPropertyEntry[] {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (
      tableId === NONE_ID ||
      rowId === NONE_ID ||
      !reader.exists(tableId) ||
      !reader.exists(rowId)
    ) {
      return [];
    }
    const visible = getVisibleTableColumnKeys(reader, tableId);
    const extras = getExtraRowEntries(reader, rowId, visible);
    return extras.map((pair) => ({
      key: pair.key,
      keyId: pair.keyId,
      valueId: pair.valueId,
      rawValue: reader.rawText(pair.valueId),
    }));
  }

  function promoteExtraProperty(tableId: NodeId, key: string): void {
    if (key.length === 0) return;
    markInteracted();
    promoteExtraColumn(delegatingViewState, tableId, key);
  }

  function openExtraPopoverMenu(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const extras = getExtraRowProperties(tableId, rowId);
    if (extras.length === 0) return;

    const items: ContextMenuItem[] = extras.map((pair) => ({
      id: `promote:${pair.key}`,
      label: isEn
        ? `Promote "${pair.key}" to Table Column`
        : `将 "${pair.key}" 提升为表格列`,
      shortcut: pair.rawValue.slice(0, 14),
      onSelect: () => {
        promoteExtraProperty(tableId, pair.key);
        ui.notify(
          isEn
            ? `Promoted column "${pair.key}"`
            : `已提升列 "${pair.key}"`,
          { hue: 'cyan' },
        );
      },
    }));
    ui.openContextMenu({ x: clientX, y: clientY, items });
  }

  function copySelection(): boolean {
    const store = storeSignal.peek();
    const payload = buildClipboardPayload(store.reader, store.selection.peek());
    if (payload === null) return false;
    const text = serializeClipboardPayload(payload);
    internalClipboardText = text;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(payload.jsonText).catch(() => {});
    }
    ui.notify('Copied selection', { hue: 'cyan' });
    return true;
  }

  function pasteFromText(text: string): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const source = text.length > 0 ? text : internalClipboardText;
    if (source.length === 0) return false;
    const tx = buildPasteTransaction(store, store.selection.peek(), source);
    if (tx === null) return false;
    store.dispatch(tx);
    return true;
  }

  function copyTableTsv(tableId: NodeId): boolean {
    const store = storeSignal.peek();
    const meta = buildJsonDataTableMeta(store.reader, tableId, {
      viewState: delegatingViewState,
    });
    const sel = store.selection.peek();
    const tsv = serializeTableSelectionToTsv(
      store.reader,
      tableId,
      sel?.type === 'cells' && sel.containerId === tableId ? sel : null,
      meta,
    );
    internalClipboardText = tsv;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv).catch(() => {});
    }
    ui.notify('Copied TSV', { hue: 'cyan' });
    return true;
  }

  function pasteTableTsv(
    tableId: NodeId,
    startRowIdx: number,
    startColIdx: number,
    tsvText: string,
  ): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const meta = buildJsonDataTableMeta(store.reader, tableId, {
      viewState: delegatingViewState,
    });
    const tx = buildPasteTsvTransaction(
      store,
      tableId,
      startRowIdx,
      startColIdx,
      tsvText,
      meta,
    );
    if (tx === null) return false;
    store.dispatch(tx);
    ui.notify('Pasted TSV grid', { hue: 'green' });
    return true;
  }

  function openSearch(mode?: SearchMode): void {
    if (mode !== undefined) {
      searchModeSignal.set(mode);
      searchActiveIndexSignal.set(0);
    }
    searchOpenSignal.set(true);
  }

  function closeSearch(): void {
    searchOpenSignal.set(false);
  }

  function setSearchQuery(q: string): void {
    searchQuerySignal.set(q);
    searchActiveIndexSignal.set(0);
  }

  function setSearchMode(mode: SearchMode): void {
    searchModeSignal.set(mode);
    searchActiveIndexSignal.set(0);
  }

  function stepSearchMatch(delta: 1 | -1): void {
    const matches = searchMatchesSignal.peek();
    if (matches.length === 0) return;
    const nextIdx =
      (searchActiveIndexSignal.peek() + delta + matches.length) % matches.length;
    searchActiveIndexSignal.set(nextIdx);
    const hit = matches[nextIdx];
    if (hit !== undefined) revealNode(hit.nodeId);
  }

  function openReplace(): void {
    replaceOpenSignal.set(true);
    searchOpenSignal.set(true);
  }

  function setReplaceOpen(open: boolean): void {
    replaceOpenSignal.set(open);
  }

  function toggleReplaceOpen(): void {
    replaceOpenSignal.set(!replaceOpenSignal.peek());
  }

  function setReplaceText(text: string): void {
    replaceTextSignal.set(text);
  }

  function setReplacePreserveType(preserve: boolean): void {
    replacePreserveTypeSignal.set(preserve);
  }

  function setSearchScope(scope: SearchScope): void {
    searchScopeSignal.set(scope);
    searchActiveIndexSignal.set(0);
  }

  function setSearchCaseSensitive(sensitive: boolean): void {
    searchCaseSensitiveSignal.set(sensitive);
    searchActiveIndexSignal.set(0);
  }

  function runReplace(matches: readonly JsonSearchMatch[]): number {
    const query = searchQuerySignal.peek().trim();
    if (query.length === 0 || matches.length === 0) return 0;
    markInteracted();
    const store = storeSignal.peek();
    const scope = searchScopeSignal.peek();
    const result = buildReplaceMatchesTransaction(store, matches, {
      query,
      replacement: replaceTextSignal.peek(),
      caseSensitive: searchCaseSensitiveSignal.peek(),
      regex: searchModeSignal.peek() === 'regex',
      preserveType: replacePreserveTypeSignal.peek(),
      scope,
    });
    if (result.error !== undefined) {
      ui.notify(result.error, { hue: 'red' });
      return 0;
    }
    if (result.tx !== null) store.dispatch(result.tx);
    if (result.replacedCount > 0) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? `Replaced ${result.replacedCount} match(es)`
          : `已替换 ${result.replacedCount} 处匹配`,
        { hue: 'green' },
      );
    }
    return result.replacedCount;
  }

  function replaceCurrentMatch(): number {
    const matches = searchMatchesSignal.peek();
    if (matches.length === 0) return 0;
    const idx = Math.min(
      Math.max(searchActiveIndexSignal.peek(), 0),
      matches.length - 1,
    );
    const match = matches[idx];
    if (match === undefined) return 0;
    return runReplace([match]);
  }

  function replaceAllMatches(): number {
    return runReplace(searchMatchesSignal.peek());
  }

  function getCommanderItems(): readonly CommanderItem[] {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const rawItems: CommanderItem[] = [
      { id: 'view:tree', label: i18n.t('view.tree'), category: 'View', keywords: ['tree', 'block'] },
      { id: 'view:table', label: i18n.t('view.table'), category: 'View', keywords: ['table', 'grid'] },
      { id: 'view:split', label: i18n.t('view.split'), category: 'View', keywords: ['split', 'raw', 'jsonc'] },
      { id: 'view:raw', label: i18n.t('view.raw'), category: 'View', keywords: ['raw', 'source'] },
      {
        id: 'view:sidebar',
        label: isEn ? 'Toggle Sidebar' : '切换侧边栏',
        category: 'View',
        shortcut: 'Ctrl+B',
        keywords: ['sidebar', 'explorer', 'toggle', '侧边栏'],
      },
      {
        id: 'view:inspector',
        label: isEn ? 'Toggle Inspector' : '切换检查器',
        category: 'View',
        shortcut: 'Ctrl+I',
        keywords: ['inspector', 'panel', 'toggle', '检查器'],
      },
      {
        id: 'view:bottom-panel',
        label: isEn ? 'Toggle Bottom Panel' : '切换底部面板',
        category: 'View',
        shortcut: 'Ctrl+J',
        keywords: ['bottom', 'panel', 'terminal', 'problems', 'output', '底部面板'],
      },
      { id: 'edit:search', label: i18n.t('toolbar.search'), category: 'Search', shortcut: 'Ctrl+F', keywords: ['search', 'find', 'jsonpath'] },
      { id: 'edit:replace', label: isEn ? 'Find & Replace' : '查找并替换', category: 'Search', shortcut: 'Ctrl+H', keywords: ['replace', 'find'] },
      {
        id: 'edit:jsonpath',
        label: isEn ? 'JSONPath Filter…' : 'JSONPath 筛选…',
        category: 'Search',
        keywords: ['jsonpath', 'filter', 'query'],
      },
      { id: 'edit:transform', label: i18n.t('toolbar.transform'), category: 'Transform', shortcut: 'Ctrl+Shift+T', keywords: ['js', 'transform', 'script'] },
      { id: 'edit:restruct-array', label: i18n.t('json.cmd.restructArray'), category: 'Edit', shortcut: '(', keywords: ['restruct', 'wrap', 'array'] },
      { id: 'edit:extract', label: i18n.t('json.cmd.extract'), category: 'Edit', keywords: ['extract', 'unwrap'] },
      { id: 'edit:inc-cols', label: i18n.t('json.matrix.increaseCols'), category: 'Matrix', shortcut: 'Alt+Right', keywords: ['column', 'matrix', 'inc'] },
      { id: 'edit:dec-cols', label: i18n.t('json.matrix.decreaseCols'), category: 'Matrix', shortcut: 'Alt+Left', keywords: ['column', 'matrix', 'dec'] },
      { id: 'fold:all', label: isEn ? 'Fold All' : '全部折叠', category: 'View', keywords: ['fold', 'collapse'] },
      { id: 'unfold:all', label: isEn ? 'Unfold All' : '全部展开', category: 'View', keywords: ['unfold', 'expand'] },
      { id: 'file:open', label: i18n.t('file.open'), category: 'File', shortcut: 'Ctrl+O', keywords: ['open', 'file'] },
      { id: 'file:new-tab', label: isEn ? 'New Tab' : '新建标签页', category: 'File', shortcut: 'Ctrl+Alt+N', keywords: ['new', 'tab'] },
      { id: 'file:save', label: i18n.t('file.save'), category: 'File', shortcut: 'Ctrl+S', keywords: ['save', 'diff', 'patch'] },
      { id: 'file:save-as', label: isEn ? 'Save As…' : '另存为…', category: 'File', shortcut: 'Ctrl+Shift+S', keywords: ['save', 'as'] },
      { id: 'file:diff', label: isEn ? 'Dirty-Span Diff' : 'Dirty-Span 差异对比', category: 'File', shortcut: 'Ctrl+Shift+D', keywords: ['diff', 'dirty'] },
      { id: 'file:format', label: i18n.t('file.format'), category: 'File', keywords: ['format', 'pretty'] },
      { id: 'file:minify', label: i18n.t('file.minify'), category: 'File', keywords: ['minify', 'compact'] },
      { id: 'file:paste', label: i18n.t('file.paste'), category: 'File', shortcut: 'Ctrl+Shift+V', keywords: ['paste', 'import'] },
      { id: 'file:demo', label: i18n.t('file.demo'), category: 'File', keywords: ['demo', 'reset'] },
      { id: 'settings:open', label: isEn ? 'Settings' : '设置', category: 'Workspace', shortcut: 'Ctrl+,', keywords: ['settings', 'preferences'] },
      { id: 'plugins:open', label: isEn ? 'Plugins' : '插件管理', category: 'Workspace', shortcut: 'Ctrl+Shift+X', keywords: ['plugins', 'extensions'] },
      { id: 'shortcuts:open', label: isEn ? 'Keyboard Shortcuts' : '键盘快捷键', category: 'Workspace', shortcut: '?', keywords: ['shortcuts', 'keys'] },
      { id: 'theme:toggle', label: isEn ? 'Toggle Theme (Dark / Light)' : '切换主题（深色 / 浅色）', category: 'View', shortcut: 'T', keywords: ['theme', 'dark', 'light', '切换'] },
      { id: 'locale:toggle', label: isEn ? 'Toggle Language (ZH / EN)' : '切换语言（中 / 英）', category: 'View', keywords: ['locale', 'lang', '切换'] },
      { id: 'diag:jump', label: isEn ? 'Jump to First Diagnostic' : '跳转到首个错误/警告', category: 'Schema', keywords: ['error', 'diagnostic', 'schema'] },
    ];
    for (const preset of WORKBENCH_PRESETS) {
      rawItems.push({
        id: `preset:${preset.id}`,
        label: isEn ? preset.label : preset.labelZh,
        category: isEn ? 'Presets' : '预设',
        keywords: [preset.id, preset.fileName, preset.formatLabel],
      });
    }
    const items: CommanderItem[] = rawItems.map((item) => ({
      ...item,
      category: normalizeCommanderCategory(item.category, item.id),
      ...(item.shortcut !== undefined
        ? { shortcut: normalizeShortcut(item.shortcut) }
        : {}),
    }));
    const seen = new Set<string>(items.map((item) => item.id));
    const seenLabels = new Set<string>(
      items.map((item) => item.label.trim().toLowerCase()),
    );
    const keymapShortcuts = new Map<string, string>();
    facets.version();
    for (const binding of facets.query(KeymapFacet, NodeKind.None)) {
      if (binding.commandId.length === 0) continue;
      if (keymapShortcuts.has(binding.commandId)) continue;
      keymapShortcuts.set(
        binding.commandId,
        normalizeShortcut(binding.key),
      );
    }
    for (const command of facets.query(CommandFacet, NodeKind.Mapping)) {
      if (SUPERSEDED_PLUGIN_COMMAND_IDS.has(command.id)) continue;
      if (seen.has(command.id)) continue;
      const translated = i18n.t(command.titleKey);
      const label = translated.length > 0 ? translated : command.titleKey;
      const labelKey = label.trim().toLowerCase();
      if (seenLabels.has(labelKey)) continue;
      const id = `plugin-cmd:${command.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      seenLabels.add(labelKey);
      const shortcut = keymapShortcuts.get(command.id);
      items.push({
        id,
        label,
        category: normalizeCommanderCategory(command.category, command.id),
        ...(shortcut !== undefined
          ? { shortcut: normalizeShortcut(shortcut) }
          : {}),
        keywords: [command.id, command.titleKey],
        data: command,
      });
    }
    return items;
  }

  function openCommandPalette(anchor?: AnchorRect | null): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    void ui
      .openCommander(getCommanderItems(), {
        anchor: anchor ?? null,
        placeholder: isEn ? 'Type a command or search…' : '输入命令或搜索…',
      })
      .then((item) => {
        if (item === null) return;
        if (item.id.startsWith('plugin-cmd:') && isCommandDefinition(item.data)) {
          const command = item.data;
          const cmdCtx: CommandContext = {
            ctx: kernelCtx,
            store: storeSignal.peek(),
            focus: focusStack,
          };
          try {
            void Promise.resolve(command.execute(cmdCtx)).catch(() => {});
          } catch {
            // Command execution errors stay isolated from the palette.
          }
          return;
        }
        const store = storeSignal.peek();
        switch (item.id) {
          case 'view:tree':
            setViewMode('tree');
            break;
          case 'view:table':
            setViewMode('table');
            break;
          case 'view:split':
            setViewMode('split');
            break;
          case 'view:raw':
            setViewMode('raw');
            break;
          case 'view:sidebar':
            ui.toggleSidebar();
            break;
          case 'view:inspector':
            ui.toggleInspector();
            break;
          case 'view:bottom-panel':
            ui.toggleBottomPanel();
            break;
          case 'edit:search':
            openSearch('text');
            break;
          case 'edit:replace':
            openReplace();
            break;
          case 'edit:jsonpath':
            if (searchModeSignal.peek() !== 'jsonpath') {
              searchQuerySignal.set('');
              searchActiveIndexSignal.set(0);
            }
            openSearch('jsonpath');
            break;
          case 'edit:transform':
            openJsTransformModal();
            break;
          case 'edit:restruct-array': {
            const tx = buildRestructTransaction(
              store,
              store.selection.peek(),
              'array',
            );
            if (tx !== null) store.dispatch(tx);
            break;
          }
          case 'edit:extract': {
            const tx = buildExtractTransaction(
              store,
              store.selection.peek(),
            );
            if (tx !== null) store.dispatch(tx);
            break;
          }
          case 'edit:inc-cols':
          case 'edit:dec-cols': {
            const nid = selectedNodeId();
            if (nid !== null) {
              const targetArr = isJsonArray(store.reader, nid)
                ? nid
                : store.reader.parent(nid);
              if (targetArr !== NONE_ID && isJsonArray(store.reader, targetArr)) {
                const tx = buildMatrixStepColumnsTransaction(
                  store,
                  delegatingViewState,
                  [targetArr],
                  item.id === 'edit:inc-cols' ? 1 : -1,
                );
                if (tx !== null) store.dispatch(tx);
              }
            }
            break;
          }
          case 'fold:all':
            foldAll();
            break;
          case 'unfold:all':
            unfoldAll();
            break;
          case 'file:open':
            void openFile();
            break;
          case 'file:new-tab':
            newTab();
            break;
          case 'file:save':
            void saveFile(false);
            break;
          case 'file:save-as':
            void saveFile(true);
            break;
          case 'file:diff':
            openDiffModal();
            break;
          case 'file:format':
            formatDocument();
            break;
          case 'file:minify':
            minifyDocument();
            break;
          case 'file:paste':
            openPasteModal();
            break;
          case 'file:demo':
            loadJsoncText(DEMO_JSONC_SOURCE, 'services-workbench.jsonc');
            break;
          case 'settings:open':
            openSettingsModal();
            break;
          case 'plugins:open':
            openPluginManagerModal();
            break;
          case 'shortcuts:open':
            openShortcutsModal();
            break;
          case 'theme:toggle':
            theme.toggleMode();
            break;
          case 'locale:toggle':
            toggleLocale();
            break;
          case 'diag:jump':
            jumpToFirstDiagnostic();
            break;
          default:
            if (item.id.startsWith('preset:')) {
              openPresetInTab(item.id.slice('preset:'.length));
            }
            break;
        }
      });
  }

  function getFileMenuActions(): readonly FileMenuAction[] {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    return [
      {
        id: 'open',
        label: i18n.t('file.open'),
        icon: 'file-plus',
        shortcut: 'Ctrl+O',
        onSelect: () => {
          void openFile();
        },
      },
      {
        id: 'new-tab',
        label: isEn ? 'New Tab' : '新建标签页',
        icon: 'file-plus',
        shortcut: 'Ctrl+Alt+N',
        onSelect: () => newTab(),
      },
      {
        id: 'paste',
        label: i18n.t('file.paste'),
        icon: 'copy',
        shortcut: 'Ctrl+Shift+V',
        onSelect: () => openPasteModal(),
      },
      {
        id: 'save',
        label: i18n.t('file.save'),
        icon: 'save',
        shortcut: 'Ctrl+S',
        onSelect: () => {
          void saveFile(false);
        },
      },
      {
        id: 'save-as',
        label: isEn ? 'Save As…' : '另存为…',
        icon: 'save',
        shortcut: 'Ctrl+Shift+S',
        onSelect: () => {
          void saveFile(true);
        },
      },
      {
        id: 'diff',
        label: isEn ? 'Dirty-Span Diff' : 'Dirty-Span 差异对比',
        icon: 'code',
        shortcut: 'Ctrl+Shift+D',
        onSelect: () => openDiffModal(),
      },
      {
        id: 'format',
        label: i18n.t('file.format'),
        icon: 'code',
        onSelect: () => formatDocument(),
      },
      {
        id: 'minify',
        label: i18n.t('file.minify'),
        icon: 'code',
        onSelect: () => minifyDocument(),
      },
      {
        id: 'demo',
        label: i18n.t('file.demo'),
        icon: 'blocks',
        onSelect: () =>
          loadJsoncText(DEMO_JSONC_SOURCE, 'services-workbench.jsonc'),
      },
    ];
  }

  function writeClipboardBestEffort(text: string): void {
    internalClipboardText = text;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  function notifyCopied(text: string): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.notify(isEn ? `Copied ${text}` : `已复制 ${text}`, { hue: 'cyan' });
  }

  function selectionForContext(
    ctx: EditorContextMenuContext,
  ): SemanticSelection {
    const current = ctx.store.selection.peek();
    if (
      current !== null &&
      current.type === 'nodes' &&
      current.nodeIds.includes(ctx.nodeId)
    ) {
      return current;
    }
    return {
      type: 'nodes',
      anchorId: ctx.nodeId,
      focusId: ctx.nodeId,
      nodeIds: [ctx.nodeId],
    };
  }

  function isNodeRenderedAsDataTable(
    reader: DocReader,
    id: NodeId,
  ): boolean {
    if (id === NONE_ID || !reader.exists(id)) return false;
    if (detectTabularKind(reader, id) === null) return false;
    const lensMode = delegatingViewState.get(id)?.lensMode;
    if (lensMode === 'table') return true;
    if (lensMode === undefined || lensMode === 'auto') {
      return (
        shouldRecommendTable(reader, id) || viewModeSignal.peek() === 'table'
      );
    }
    return false;
  }

  function buildEditorContextMenuContext(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
      readonly isTableHeader?: boolean;
      readonly isTableCell?: boolean;
    },
  ): EditorContextMenuContext {
    const store = storeSignal.peek();
    const reader = store.reader;
    const selection = store.selection.peek();
    const exists = nodeId !== NONE_ID && reader.exists(nodeId);
    const flags = exists ? reader.flags(nodeId) : 0;
    const isKey = exists && (flags & FLAG_IS_KEY) !== 0;
    const kind = exists ? reader.kind(nodeId) : NodeKind.None;
    const subKind = exists ? reader.subKind(nodeId) : 0;
    const targetNodeId = exists
      ? isKey
        ? reader.nextSibling(nodeId)
        : nodeId
      : NONE_ID;
    const isRoot = exists && nodeId === reader.rootId;
    const isError =
      exists && (kind === NodeKind.Error || isJsonError(reader, nodeId));
    const isScalar = exists && !isKey && kind === NodeKind.Scalar;
    const isString =
      exists &&
      !isKey &&
      kind === NodeKind.Scalar &&
      subKind === ScalarSubKind.String;
    const isNumber =
      exists &&
      !isKey &&
      kind === NodeKind.Scalar &&
      (subKind === ScalarSubKind.Number || subKind === ScalarSubKind.BigInt);
    const isBoolean =
      exists &&
      !isKey &&
      kind === NodeKind.Scalar &&
      (subKind === ScalarSubKind.BoolTrue ||
        subKind === ScalarSubKind.BoolFalse);
    const isNull =
      exists &&
      !isKey &&
      kind === NodeKind.Scalar &&
      subKind === ScalarSubKind.Null;
    const isObject =
      exists && !isKey && kind === NodeKind.Mapping && isJsonObject(reader, nodeId);
    const isArray =
      exists && !isKey && kind === NodeKind.Sequence && isJsonArray(reader, nodeId);
    const isContainer = isObject || isArray;
    const isCollapsible =
      isContainer && reader.childCount(nodeId) > 0;
    const isCollapsed =
      isCollapsible && delegatingViewState.isCollapsed(nodeId);
    const hasExplicitTableFlags =
      tableCtx?.isTableHeader !== undefined ||
      tableCtx?.isTableCell !== undefined;
    const isTableHeader =
      tableCtx?.isTableHeader === true ||
      (tableCtx !== undefined &&
        !hasExplicitTableFlags &&
        tableCtx.rowId === undefined &&
        tableCtx.colKey !== undefined);
    const isTableCell =
      tableCtx?.isTableCell === true ||
      (tableCtx !== undefined &&
        !hasExplicitTableFlags &&
        tableCtx.rowId !== undefined);
    const lensMode = exists
      ? delegatingViewState.get(nodeId)?.lensMode
      : undefined;
    const renderedAsDataTable = isNodeRenderedAsDataTable(reader, nodeId);
    const isDataTable = tableCtx !== undefined || renderedAsDataTable;
    const isMatrix =
      !isTableHeader &&
      !isTableCell &&
      isArray &&
      !isDataTable &&
      (lensMode === 'matrix' ||
        (delegatingViewState.getMatrixColumns(nodeId) ?? 1) > 1);
    const canRestructureMatrix =
      !isTableHeader && !isTableCell && isArray && !isDataTable;
    const matrixTargetId = canRestructureMatrix ? nodeId : null;
    const tableId = tableCtx?.tableId ?? null;
    const rowId = tableCtx?.rowId ?? null;
    const colKey = tableCtx?.colKey ?? null;
    const hasTableSort =
      tableId !== null &&
      delegatingViewState.getTableConfig(tableId)?.sort !== undefined;
    const parentId = exists ? reader.parent(nodeId) : NONE_ID;
    const canExtract =
      !isRoot &&
      !isKey &&
      isContainer &&
      parentId !== NONE_ID &&
      isContainerJsonNode(reader, parentId);
    const canDelete = exists && !isRoot;
    const canDuplicate = exists && !isRoot;
    const canSwitchType = exists && !isKey && !isError;
    return {
      store,
      reader,
      selection,
      nodeId,
      targetNodeId,
      exists,
      kind,
      subKind,
      isRoot,
      isKey,
      isError,
      isScalar,
      isString,
      isNumber,
      isBoolean,
      isNull,
      isObject,
      isArray,
      isContainer,
      isCollapsible,
      isCollapsed,
      isDataTable,
      isMatrix,
      canRestructureMatrix,
      matrixTargetId,
      isTableHeader,
      isTableCell,
      tableId,
      rowId,
      colKey,
      hasTableSort,
      canExtract,
      canDelete,
      canDuplicate,
      canSwitchType,
    };
  }

  function resolveEditorContextMenu(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
      readonly isTableHeader?: boolean;
      readonly isTableCell?: boolean;
    },
  ): {
    readonly entries: readonly ResolvedMenuEntry[];
    readonly context: EditorContextMenuContext;
  } {
    const context = buildEditorContextMenuContext(nodeId, tableCtx);
    const entries = ui.menuRegistry.resolve('editor/context', context);
    return { entries, context };
  }

  function resolvedEntriesToContextItems(
    entries: readonly ResolvedMenuEntry[],
    context: EditorContextMenuContext,
  ): readonly ContextMenuItem[] {
    const items: ContextMenuItem[] = [];
    for (const entry of entries) {
      if (entry.kind === 'separator') {
        items.push({ id: entry.id, label: '', separator: true });
        continue;
      }
      items.push({
        id: entry.id,
        label: entry.label,
        ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
        ...(entry.shortcut !== undefined ? { shortcut: entry.shortcut } : {}),
        ...(entry.disabled ? { disabled: true } : {}),
        ...(entry.danger ? { danger: true } : {}),
        ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
        ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
        ...(entry.submenu !== undefined
          ? { submenu: resolvedEntriesToContextItems(entry.submenu, context) }
          : {}),
        ...(entry.run !== undefined
          ? {
              onSelect: () => {
                void entry.run?.(context);
              },
            }
          : {}),
      });
    }
    return items;
  }

  function getNodeContextMenu(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
      readonly isTableHeader?: boolean;
      readonly isTableCell?: boolean;
    },
  ): readonly ContextMenuItem[] {
    const { entries, context } = resolveEditorContextMenu(nodeId, tableCtx);
    return resolvedEntriesToContextItems(entries, context);
  }

  function registerBuiltinEditorContextMenus(): readonly Disposer[] {
    const both = (en: string, zh: string): (() => string) => () =>
      i18n.locale.peek().toLowerCase().startsWith('en') ? en : zh;
    const typeTargets: readonly {
      readonly target:
        | 'string'
        | 'number'
        | 'boolean'
        | 'null'
        | 'object'
        | 'array';
      readonly en: string;
      readonly zh: string;
      readonly icon: string;
      readonly checked: (ctx: EditorContextMenuContext) => boolean;
    }[] = [
      { target: 'string', en: 'String', zh: '字符串', icon: 'code', checked: (c) => c.isString },
      { target: 'number', en: 'Number', zh: '数字', icon: 'sliders', checked: (c) => c.isNumber },
      { target: 'boolean', en: 'Boolean', zh: '布尔值', icon: 'toggle', checked: (c) => c.isBoolean },
      { target: 'null', en: 'Null', zh: '空值', icon: 'x', checked: (c) => c.isNull },
      { target: 'object', en: 'Object', zh: '对象', icon: 'blocks', checked: (c) => c.isObject },
      { target: 'array', en: 'Array', zh: '数组', icon: 'brackets', checked: (c) => c.isArray },
    ];
    const descriptors: ExtensionMenuItemDescriptor[] = [
      {
        id: 'editor.ctx.repairError',
        location: 'editor/context',
        group: '1_edit',
        order: 10,
        icon: 'alert',
        shortcut: 'Enter',
        label: both('Repair ErrorNode…', '修复错误节点…'),
        when: (raw) => readEditorContext(raw)?.isError === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null) openRepairErrorModal(ctx.nodeId);
        },
      },
      {
        id: 'editor.ctx.editValue',
        location: 'editor/context',
        group: '1_edit',
        order: 20,
        icon: 'edit',
        shortcut: 'Enter',
        label: both('Edit Value…', '编辑值…'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            ctx.isScalar &&
            !ctx.isKey &&
            !ctx.isError &&
            !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const tableCellCtx =
            ctx.isTableCell &&
            ctx.tableId !== null &&
            ctx.rowId !== null &&
            ctx.colKey !== null
              ? {
                  tableId: ctx.tableId,
                  rowId: ctx.rowId,
                  colKey: ctx.colKey,
                }
              : undefined;
          viewportActions?.openNodeEditor?.(
            ctx.nodeId,
            tableCellCtx !== undefined ? { tableCellCtx } : undefined,
          );
        },
      },
      {
        id: 'editor.ctx.editMultiline',
        location: 'editor/context',
        group: '1_edit',
        order: 30,
        icon: 'code',
        shortcut: 'Shift+Enter',
        label: both('Edit as Multiline…', '多行编辑…'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            ctx.isString &&
            !ctx.isKey &&
            !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const tableCellCtx =
            ctx.isTableCell &&
            ctx.tableId !== null &&
            ctx.rowId !== null &&
            ctx.colKey !== null
              ? {
                  tableId: ctx.tableId,
                  rowId: ctx.rowId,
                  colKey: ctx.colKey,
                }
              : undefined;
          viewportActions?.openNodeEditor?.(ctx.nodeId, {
            forceMultiline: true,
            ...(tableCellCtx !== undefined ? { tableCellCtx } : {}),
          });
        },
      },
      {
        id: 'editor.ctx.toggleBoolean',
        location: 'editor/context',
        group: '1_edit',
        order: 40,
        icon: 'toggle',
        shortcut: 'Space',
        label: both('Toggle Boolean', '切换布尔值'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            ctx.isBoolean &&
            !ctx.isKey &&
            !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildToggleBooleanTransaction(store, {
            type: 'nodes',
            anchorId: ctx.nodeId,
            focusId: ctx.nodeId,
            nodeIds: [ctx.nodeId],
          });
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.renameKey',
        location: 'editor/context',
        group: '1_edit',
        order: 50,
        icon: 'edit',
        shortcut: 'F2',
        label: both('Rename Key…', '重命名键…'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return ctx !== null && ctx.isKey && !ctx.isTableHeader;
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const tableCellCtx =
            ctx.isTableCell &&
            ctx.tableId !== null &&
            ctx.rowId !== null &&
            ctx.colKey !== null
              ? {
                  tableId: ctx.tableId,
                  rowId: ctx.rowId,
                  colKey: ctx.colKey,
                }
              : undefined;
          viewportActions?.openNodeEditor?.(
            ctx.nodeId,
            tableCellCtx !== undefined ? { tableCellCtx } : undefined,
          );
        },
      },
      {
        id: 'editor.ctx.duplicate',
        location: 'editor/context',
        group: '2_structure',
        order: 10,
        icon: 'copy',
        shortcut: 'Ctrl+D',
        label: both('Duplicate', '创建副本'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && ctx.canDuplicate && !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildDuplicateSelectionTransaction(
            store,
            selectionForContext(ctx),
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.addProperty',
        location: 'editor/context',
        group: '2_structure',
        order: 20,
        icon: 'plus',
        label: both('Add Property', '添加属性'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && ctx.isObject && !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildQuickInsertTransaction(
            store,
            {
              type: 'slot',
              parentId: ctx.nodeId,
              index: store.reader.childCount(ctx.nodeId),
            },
            'string',
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.addItem',
        location: 'editor/context',
        group: '2_structure',
        order: 30,
        icon: 'plus',
        label: both('Add Item', '添加项'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            ctx.isArray &&
            !ctx.isDataTable &&
            !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildQuickInsertTransaction(
            store,
            {
              type: 'slot',
              parentId: ctx.nodeId,
              index: store.reader.childCount(ctx.nodeId),
            },
            'string',
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.wrapArray',
        location: 'editor/context',
        group: '2_structure',
        order: 40,
        icon: 'brackets',
        shortcut: '(',
        label: both('Wrap in Array', '转为数组'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            !ctx.isRoot &&
            !ctx.isKey &&
            !ctx.isTableHeader &&
            !ctx.isError
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildRestructTransaction(
            store,
            selectionForContext(ctx),
            'array',
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.wrapObject',
        location: 'editor/context',
        group: '2_structure',
        order: 50,
        icon: 'blocks',
        label: both('Wrap in Object', '转为对象'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            !ctx.isRoot &&
            !ctx.isKey &&
            !ctx.isTableHeader &&
            !ctx.isError
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildRestructTransaction(
            store,
            selectionForContext(ctx),
            'object',
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.extract',
        location: 'editor/context',
        group: '2_structure',
        order: 60,
        icon: 'external-link',
        shortcut: ')',
        label: both('Extract in Place', '原地展开'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return ctx !== null && ctx.canExtract && !ctx.isTableHeader;
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildExtractTransaction(
            store,
            selectionForContext(ctx),
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.matrixIncCols',
        location: 'editor/context',
        group: '2_structure',
        order: 70,
        icon: 'columns-plus',
        shortcut: 'Alt+Right',
        label: both('Increase Columns', '增加列数'),
        when: (raw) => readEditorContext(raw)?.canRestructureMatrix === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null || ctx.matrixTargetId === null) return;
          const store = storeSignal.peek();
          const tx = buildMatrixStepColumnsTransaction(
            store,
            delegatingViewState,
            [ctx.matrixTargetId],
            1,
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.matrixDecCols',
        location: 'editor/context',
        group: '2_structure',
        order: 80,
        icon: 'columns-minus',
        shortcut: 'Alt+Left',
        label: both('Decrease Columns', '减少列数'),
        when: (raw) => readEditorContext(raw)?.canRestructureMatrix === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null || ctx.matrixTargetId === null) return;
          const store = storeSignal.peek();
          const tx = buildMatrixStepColumnsTransaction(
            store,
            delegatingViewState,
            [ctx.matrixTargetId],
            -1,
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.restructureMatrixRows',
        location: 'editor/context',
        group: '2_structure',
        order: 90,
        icon: 'grid',
        label: () =>
          i18n.locale.peek().toLowerCase().startsWith('en')
            ? 'Restructure Matrix Rows (×3)'
            : '重排矩阵行 (×3 列)',
        when: (raw) => readEditorContext(raw)?.canRestructureMatrix === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null || ctx.matrixTargetId === null) return;
          const store = storeSignal.peek();
          const prev = delegatingViewState.getMatrixColumns(ctx.matrixTargetId);
          const tx = buildRestructRowsTransaction(
            store,
            ctx.matrixTargetId,
            3,
            prev,
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.toggleFold',
        location: 'editor/context',
        group: '2_structure',
        order: 100,
        icon: 'layers',
        label: (raw) => {
          const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
          const ctx = readEditorContext(raw);
          if (ctx?.isCollapsed === true) {
            return isEn ? 'Unfold' : '展开';
          }
          return isEn ? 'Fold' : '折叠';
        },
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && ctx.isCollapsible && !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null) toggleFold(ctx.nodeId);
        },
      },
      {
        id: 'editor.ctx.convertType',
        location: 'editor/context',
        group: '2_structure',
        order: 110,
        icon: 'switch',
        label: both('Convert Type', '转换类型'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && ctx.canSwitchType && !ctx.isTableHeader
          );
        },
        submenu: typeTargets.map(
          (entry, index): ExtensionMenuItemDescriptor => ({
            id: `editor.ctx.convertType.${entry.target}`,
            location: 'editor/context',
            group: '1_types',
            order: (index + 1) * 10,
            icon: entry.icon,
            label: both(entry.en, entry.zh),
            checked: (raw) => {
              const ctx = readEditorContext(raw);
              return ctx !== null && entry.checked(ctx);
            },
            run: (raw) => {
              const ctx = readEditorContext(raw);
              if (ctx === null) return;
              const store = storeSignal.peek();
              const tx = buildSwitchTypeTransaction(
                store,
                [ctx.nodeId],
                entry.target,
              );
              if (tx !== null) store.dispatch(tx);
            },
          }),
        ),
      },
      {
        id: 'editor.ctx.jsTransform',
        location: 'editor/context',
        group: '2_structure',
        order: 120,
        icon: 'sparkles',
        shortcut: 'Ctrl+Shift+T',
        label: both('JS Transform', 'JS 变换'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && !ctx.isTableHeader && !ctx.isError
          );
        },
        run: () => openJsTransformModal(),
      },
      {
        id: 'editor.ctx.tableSortAsc',
        location: 'editor/context',
        group: '3_table',
        order: 10,
        icon: 'sort-asc',
        label: both('Sort Ascending', '升序排序'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            (ctx.isTableHeader || ctx.isTableCell) &&
            ctx.colKey !== null &&
            ctx.colKey !== '_extra'
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null && ctx.colKey !== null) {
            setTableSort(ctx.tableId, ctx.colKey, 'asc');
          }
        },
      },
      {
        id: 'editor.ctx.tableSortDesc',
        location: 'editor/context',
        group: '3_table',
        order: 20,
        icon: 'sort-desc',
        label: both('Sort Descending', '降序排序'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            (ctx.isTableHeader || ctx.isTableCell) &&
            ctx.colKey !== null &&
            ctx.colKey !== '_extra'
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null && ctx.colKey !== null) {
            setTableSort(ctx.tableId, ctx.colKey, 'desc');
          }
        },
      },
      {
        id: 'editor.ctx.tableClearSort',
        location: 'editor/context',
        group: '3_table',
        order: 30,
        icon: 'x',
        label: both('Clear Sort', '清除排序'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            (ctx.isTableHeader || ctx.isTableCell) &&
            ctx.hasTableSort
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null) {
            clearTableSort(ctx.tableId);
          }
        },
      },
      {
        id: 'editor.ctx.tableCommitSort',
        location: 'editor/context',
        group: '3_table',
        order: 40,
        icon: 'check',
        label: both('Commit Sort Order to Document', '将当前排序写回文档'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            (ctx.isTableHeader || ctx.isTableCell) &&
            ctx.hasTableSort
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null) {
            commitTableSort(ctx.tableId);
          }
        },
      },
      {
        id: 'editor.ctx.tableRenameCol',
        location: 'editor/context',
        group: '3_table',
        order: 50,
        icon: 'edit',
        label: (raw) => {
          const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
          const ctx = readEditorContext(raw);
          const key = ctx?.colKey ?? '';
          return isEn
            ? `Rename Column "${key}"…`
            : `重命名列 "${key}"…`;
        },
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            (ctx.isTableHeader || ctx.isTableCell) &&
            ctx.colKey !== null &&
            ctx.colKey !== '_extra' &&
            ctx.colKey !== '$key'
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null && ctx.colKey !== null) {
            openRenameColumnModal(ctx.tableId, ctx.colKey);
          }
        },
      },
      {
        id: 'editor.ctx.tableHideCol',
        location: 'editor/context',
        group: '3_table',
        order: 60,
        icon: 'eye',
        label: both('Hide Column', '隐藏列'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null &&
            (ctx.isTableHeader || ctx.isTableCell) &&
            ctx.colKey !== null &&
            ctx.colKey !== '_extra'
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null && ctx.colKey !== null) {
            toggleTableColumnHidden(ctx.tableId, ctx.colKey);
          }
        },
      },
      {
        id: 'editor.ctx.tableAddRow',
        location: 'editor/context',
        group: '3_table',
        order: 70,
        icon: 'plus',
        label: both('Add Row', '添加行'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && (ctx.isTableHeader || ctx.isTableCell)
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null) {
            insertTableRow(ctx.tableId);
          }
        },
      },
      {
        id: 'editor.ctx.tableDeleteRow',
        location: 'editor/context',
        group: '3_table',
        order: 80,
        icon: 'trash',
        danger: true,
        label: both('Delete Row', '删除当前行'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && ctx.isTableCell && ctx.rowId !== null
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null || ctx.tableId === null || ctx.rowId === null) {
            return;
          }
          const store = storeSignal.peek();
          const tx = buildDiscreteRowDeleteTransaction(
            store,
            ctx.tableId,
            [ctx.rowId],
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'editor.ctx.tableCopyTsv',
        location: 'editor/context',
        group: '3_table',
        order: 90,
        icon: 'table',
        label: both('Copy Table as TSV (Excel)', '复制表格为 TSV (Excel)'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && (ctx.isTableHeader || ctx.isTableCell)
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx !== null && ctx.tableId !== null) {
            copyTableTsv(ctx.tableId);
          }
        },
      },
      {
        id: 'editor.ctx.copyValue',
        location: 'editor/context',
        group: '4_clipboard',
        order: 10,
        icon: 'copy',
        shortcut: 'Ctrl+C',
        label: both('Copy Value', '复制值'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return ctx !== null && ctx.exists && !ctx.isTableHeader;
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const payload = buildClipboardPayload(ctx.store.reader, {
            type: 'nodes',
            anchorId: ctx.nodeId,
            focusId: ctx.nodeId,
            nodeIds: [ctx.nodeId],
          });
          writeClipboardBestEffort(
            payload?.jsonText ?? ctx.store.reader.rawText(ctx.nodeId),
          );
          notifyCopied('value');
        },
      },
      {
        id: 'editor.ctx.copyPath',
        location: 'editor/context',
        group: '4_clipboard',
        order: 20,
        icon: 'clipboard',
        label: both('Copy Path', '复制路径'),
        when: (raw) => readEditorContext(raw)?.exists === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const full = computeJsonPath(ctx.store.reader, ctx.nodeId);
          const shortPath = full.startsWith('$.') ? full.slice(2) : full;
          writeClipboardBestEffort(shortPath);
          notifyCopied(shortPath);
        },
      },
      {
        id: 'editor.ctx.copyJsonPath',
        location: 'editor/context',
        group: '4_clipboard',
        order: 30,
        icon: 'clipboard',
        shortcut: 'Ctrl+Shift+C',
        label: both('Copy JSONPath', '复制 JSONPath'),
        when: (raw) => readEditorContext(raw)?.exists === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const path = computeJsonPath(ctx.store.reader, ctx.nodeId);
          writeClipboardBestEffort(path);
          notifyCopied(path);
        },
      },
      {
        id: 'editor.ctx.copyJsonPointer',
        location: 'editor/context',
        group: '4_clipboard',
        order: 40,
        icon: 'clipboard',
        shortcut: 'Ctrl+Alt+C',
        label: both('Copy JSON Pointer', '复制 JSON Pointer'),
        when: (raw) => readEditorContext(raw)?.exists === true,
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const pointer = computeJsonPointer(ctx.store.reader, ctx.nodeId);
          writeClipboardBestEffort(pointer);
          notifyCopied(pointer || '/');
        },
      },
      {
        id: 'editor.ctx.deleteNode',
        location: 'editor/context',
        group: '9_danger',
        order: 10,
        icon: 'trash',
        shortcut: 'Del',
        danger: true,
        label: both('Delete', '删除'),
        when: (raw) => {
          const ctx = readEditorContext(raw);
          return (
            ctx !== null && ctx.canDelete && !ctx.isTableHeader
          );
        },
        run: (raw) => {
          const ctx = readEditorContext(raw);
          if (ctx === null) return;
          const store = storeSignal.peek();
          const tx = buildDeleteSelectionTransaction(
            store,
            selectionForContext(ctx),
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
    ];
    return [ui.menuRegistry.registerMany(descriptors)];
  }

  function registerBuiltinMenubarMenus(): readonly Disposer[] {
    const both = (en: string, zh: string): (() => string) => () =>
      i18n.locale.peek().toLowerCase().startsWith('en') ? en : zh;
    const typeTargets: readonly {
      readonly target:
        | 'string'
        | 'number'
        | 'boolean'
        | 'null'
        | 'object'
        | 'array';
      readonly en: string;
      readonly zh: string;
      readonly icon: string;
    }[] = [
      { target: 'string', en: 'String', zh: '字符串', icon: 'code' },
      { target: 'number', en: 'Number', zh: '数字', icon: 'sliders' },
      { target: 'boolean', en: 'Boolean', zh: '布尔值', icon: 'toggle' },
      { target: 'null', en: 'Null', zh: '空值', icon: 'x' },
      { target: 'object', en: 'Object', zh: '对象', icon: 'blocks' },
      { target: 'array', en: 'Array', zh: '数组', icon: 'brackets' },
    ];
    const descriptors: ExtensionMenuItemDescriptor[] = [
      // File
      {
        id: 'menu.file.new-tab',
        location: 'menubar/file',
        group: '1_file',
        order: 10,
        icon: 'file-plus',
        shortcut: normalizeShortcut('Ctrl+Alt+N'),
        label: both('New Tab', '新建标签页'),
        run: () => newTab(),
      },
      {
        id: 'menu.file.open',
        location: 'menubar/file',
        group: '1_file',
        order: 20,
        icon: 'file',
        shortcut: normalizeShortcut('Ctrl+O'),
        label: both('Open…', '打开…'),
        run: () => {
          void openFile();
        },
      },
      {
        id: 'menu.file.open-sample',
        location: 'menubar/file',
        group: '1_file',
        order: 30,
        icon: 'blocks',
        label: both('Open Sample', '打开示例'),
        submenu: WORKBENCH_PRESETS.map(
          (preset, index): ExtensionMenuItemDescriptor => ({
            id: `menu.file.sample.${preset.id}`,
            location: 'menubar/file',
            group: '1_samples',
            order: (index + 1) * 10,
            icon: preset.isStressTest === true ? 'table' : 'blocks',
            label: () =>
              i18n.locale.peek().toLowerCase().startsWith('en')
                ? preset.label
                : preset.labelZh,
            run: () => openPresetInTab(preset.id),
          }),
        ),
      },
      {
        id: 'menu.file.save',
        location: 'menubar/file',
        group: '2_save',
        order: 10,
        icon: 'save',
        shortcut: normalizeShortcut('Ctrl+S'),
        label: both('Save', '保存'),
        run: () => {
          void saveFile(false);
        },
      },
      {
        id: 'menu.file.save-as',
        location: 'menubar/file',
        group: '2_save',
        order: 20,
        icon: 'save',
        shortcut: normalizeShortcut('Ctrl+Shift+S'),
        label: both('Save As…', '另存为…'),
        run: () => {
          void saveFile(true);
        },
      },
      {
        id: 'menu.file.diff',
        location: 'menubar/file',
        group: '2_save',
        order: 30,
        icon: 'diff',
        shortcut: normalizeShortcut('Ctrl+Shift+D'),
        label: both('Dirty-Span Diff', 'Dirty-Span 差异对比'),
        run: () => openDiffModal(),
      },
      {
        id: 'menu.file.paste',
        location: 'menubar/file',
        group: '4_edit',
        order: 10,
        icon: 'copy',
        shortcut: normalizeShortcut('Ctrl+Shift+V'),
        label: both('Paste JSONC', '粘贴 JSONC'),
        run: () => openPasteModal(),
      },
      {
        id: 'menu.file.format',
        location: 'menubar/file',
        group: '4_edit',
        order: 20,
        icon: 'code',
        label: both('Format JSON', '格式化 JSON'),
        run: () => formatDocument(),
      },
      {
        id: 'menu.file.minify',
        location: 'menubar/file',
        group: '4_edit',
        order: 30,
        icon: 'code',
        label: both('Minify JSON', '压缩 JSON'),
        run: () => minifyDocument(),
      },

      // Edit
      {
        id: 'menu.edit.undo',
        location: 'menubar/edit',
        group: '1_history',
        order: 10,
        icon: 'arrow-back',
        shortcut: normalizeShortcut('Ctrl+Z'),
        label: both('Undo', '撤销'),
        disabled: () => storeSignal.peek().history.canUndo.peek() === false,
        run: () => {
          storeSignal.peek().history.undo();
        },
      },
      {
        id: 'menu.edit.redo',
        location: 'menubar/edit',
        group: '1_history',
        order: 20,
        icon: 'arrow-forward',
        shortcut: normalizeShortcut('Ctrl+Shift+Z'),
        label: both('Redo', '重做'),
        disabled: () => storeSignal.peek().history.canRedo.peek() === false,
        run: () => {
          storeSignal.peek().history.redo();
        },
      },
      {
        id: 'menu.edit.search',
        location: 'menubar/edit',
        group: '2_find',
        order: 10,
        icon: 'search',
        shortcut: normalizeShortcut('Ctrl+F'),
        label: both('Find', '查找'),
        run: () => openSearch('text'),
      },
      {
        id: 'menu.edit.replace',
        location: 'menubar/edit',
        group: '2_find',
        order: 20,
        icon: 'replace',
        shortcut: normalizeShortcut('Ctrl+H'),
        label: both('Find & Replace', '查找并替换'),
        run: () => openReplace(),
      },
      {
        id: 'menu.edit.jsonpath',
        location: 'menubar/edit',
        group: '2_find',
        order: 30,
        icon: 'filter',
        label: both('JSONPath Filter…', 'JSONPath 筛选…'),
        run: () => {
          if (searchModeSignal.peek() !== 'jsonpath') {
            searchQuerySignal.set('');
            searchActiveIndexSignal.set(0);
          }
          openSearch('jsonpath');
        },
      },
      {
        id: 'menu.edit.duplicate',
        location: 'menubar/edit',
        group: '3_edit',
        order: 10,
        icon: 'copy',
        shortcut: normalizeShortcut('Ctrl+D'),
        label: both('Duplicate', '创建副本'),
        run: () => {
          const store = storeSignal.peek();
          const tx = buildDuplicateSelectionTransaction(
            store,
            store.selection.peek(),
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'menu.edit.delete',
        location: 'menubar/edit',
        group: '3_edit',
        order: 20,
        icon: 'trash',
        shortcut: normalizeShortcut('Del'),
        danger: true,
        label: both('Delete', '删除'),
        run: () => {
          const store = storeSignal.peek();
          const tx = buildDeleteSelectionTransaction(
            store,
            store.selection.peek(),
          );
          if (tx !== null) store.dispatch(tx);
        },
      },

      // View
      {
        id: 'menu.view.tree',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 10,
        icon: 'blocks',
        label: both('Tree', '树视图'),
        checked: () => viewModeSignal.peek() === 'tree',
        run: () => setViewMode('tree'),
      },
      {
        id: 'menu.view.table',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 20,
        icon: 'table',
        label: both('Table', '表格视图'),
        checked: () => viewModeSignal.peek() === 'table',
        run: () => setViewMode('table'),
      },
      {
        id: 'menu.view.split',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 30,
        icon: 'code',
        label: both('Split Raw', '分屏源码'),
        checked: () => viewModeSignal.peek() === 'split',
        run: () => setViewMode('split'),
      },
      {
        id: 'menu.view.raw',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 40,
        icon: 'code',
        label: both('Raw', '源码视图'),
        checked: () => viewModeSignal.peek() === 'raw',
        run: () => setViewMode('raw'),
      },
      {
        id: 'menu.view.sidebar',
        location: 'menubar/view',
        group: '2_panels',
        order: 10,
        icon: 'panel-left',
        shortcut: normalizeShortcut('Ctrl+B'),
        label: both('Toggle Sidebar', '切换侧边栏'),
        checked: () => ui.sidebarOpen.peek(),
        run: () => ui.toggleSidebar(),
      },
      {
        id: 'menu.view.inspector',
        location: 'menubar/view',
        group: '2_panels',
        order: 20,
        icon: 'panel-right',
        shortcut: normalizeShortcut('Ctrl+I'),
        label: both('Toggle Inspector', '切换检查器'),
        checked: () => ui.inspectorOpen.peek(),
        run: () => ui.toggleInspector(),
      },
      {
        id: 'menu.view.bottom-panel',
        location: 'menubar/view',
        group: '2_panels',
        order: 30,
        icon: 'panel-bottom',
        shortcut: normalizeShortcut('Ctrl+J'),
        label: both('Toggle Bottom Panel', '切换底部面板'),
        checked: () => ui.bottomPanelOpen.peek(),
        run: () => ui.toggleBottomPanel(),
      },
      {
        id: 'menu.view.fold-all',
        location: 'menubar/view',
        group: '3_fold',
        order: 10,
        icon: 'folder-minus',
        label: both('Fold All', '全部折叠'),
        run: () => foldAll(),
      },
      {
        id: 'menu.view.unfold-all',
        location: 'menubar/view',
        group: '3_fold',
        order: 20,
        icon: 'folder-plus',
        label: both('Unfold All', '全部展开'),
        run: () => unfoldAll(),
      },
      {
        id: 'menu.view.theme',
        location: 'menubar/view',
        group: '4_workspace',
        order: 5,
        icon: 'sun',
        label: () => {
          const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
          const dark = theme.resolvedMode.peek() === 'dark';
          return isEn
            ? dark
              ? 'Switch to Light Theme'
              : 'Switch to Dark Theme'
            : dark
              ? '切换浅色主题'
              : '切换深色主题';
        },
        run: () => theme.toggleMode(),
      },
      {
        id: 'menu.view.plugins',
        location: 'menubar/view',
        group: '4_workspace',
        order: 10,
        icon: 'plug',
        shortcut: normalizeShortcut('Ctrl+Shift+X'),
        label: both('Plugins', '插件管理'),
        run: () => openPluginManagerModal(),
      },
      {
        id: 'menu.view.settings',
        location: 'menubar/view',
        group: '4_workspace',
        order: 20,
        icon: 'settings',
        shortcut: normalizeShortcut('Ctrl+,'),
        label: both('Settings', '设置'),
        run: () => openSettingsModal(),
      },

      // Transform
      {
        id: 'menu.transform.js',
        location: 'menubar/transform',
        group: '1_transform',
        order: 10,
        icon: 'sparkles',
        shortcut: normalizeShortcut('Ctrl+Shift+T'),
        label: both('JS Transform', 'JS 变换'),
        run: () => openJsTransformModal(),
      },
      {
        id: 'menu.transform.convert-type',
        location: 'menubar/transform',
        group: '2_types',
        order: 10,
        icon: 'switch',
        label: both('Convert Type', '转换类型'),
        submenu: typeTargets.map(
          (entry, index): ExtensionMenuItemDescriptor => ({
            id: `menu.transform.convert-type.${entry.target}`,
            location: 'menubar/transform',
            group: '1_types',
            order: (index + 1) * 10,
            icon: entry.icon,
            label: both(entry.en, entry.zh),
            run: () => switchSelectedNodeType(entry.target),
          }),
        ),
      },

      // Help
      {
        id: 'menu.help.shortcuts',
        location: 'menubar/help',
        group: '1_help',
        order: 10,
        icon: 'keyboard',
        shortcut: normalizeShortcut('?'),
        label: both('Keyboard Shortcuts', '键盘快捷键'),
        run: () => openShortcutsModal(),
      },
      {
        id: 'menu.help.settings',
        location: 'menubar/help',
        group: '1_help',
        order: 20,
        icon: 'settings',
        shortcut: normalizeShortcut('Ctrl+,'),
        label: both('Settings', '设置'),
        run: () => openSettingsModal(),
      },
    ];
    return [ui.menuRegistry.registerMany(descriptors)];
  }

  function openDiffModal(): void {
    const tab = getActiveTab();
    const baseline = tab.session.baselineText;
    const current = exportTabText(tab);
    diffBaselineTextSignal.set(baseline);
    diffCurrentTextSignal.set(current);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    void ui.openModal({
      id: 'dirty-span-diff',
      kind: 'diff',
      title: isEn ? 'Dirty-Span Diff' : '最小差异对比',
      width: 820,
      diffBefore: baseline,
      diffAfter: current,
      diffFileName: tab.session.fileName,
      diffSummaryTags: [
        tab.session.formatLabel,
        isTabDirty(tab)
          ? isEn
            ? 'Modified'
            : '已修改'
          : isEn
            ? 'Clean'
            : '无变更',
      ],
      confirmLabel: isEn ? 'Save' : '保存',
      extraLabel: isEn ? 'Revert' : '还原',
      cancelLabel: isEn ? 'Close' : '关闭',
      onConfirm: () => {
        void saveFile(false);
      },
      onExtra: () => {
        revertToBaseline();
      },
    });
  }

  function closeDiffModal(): void {
    if (ui.internal.modal.peek()?.id === 'dirty-span-diff') {
      ui.closeModal();
    }
  }

  function revertToBaseline(): void {
    markInteracted();
    const tab = getActiveTab();
    const session = tab.session;
    const baseline = session.baselineText;
    const parsed = parseJsonText(baseline);
    session.store = parsed.store;
    session.rawSourceText = baseline;
    session.formatStyle = parsed.style;
    session.codecMeta = parsed.meta;
    session.updatedAt = Date.now();
    tab.overrideText = null;
    resetDrillForTab(tab);
    bindTabRuntime(tab);
    markTabSaved(tab);
    syncActiveTabMirrors(tab);
    switchDocStoreService(session.store);
    viewStateVersionSignal.set(session.viewState.version);
    notifyFacadeListeners();
    lastSavedTextSignal.set(baseline);
    lastDiffLinesSignal.set(0);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
    closeDiffModal();
  }

  function openSettingsModal(): void {
    settingsModalOpenSignal.set(true);
  }

  function closeSettingsModal(): void {
    settingsModalOpenSignal.set(false);
  }

  function applySettingsRecord(next: WorkbenchSettings): void {
    const previous = settingsSignal.peek();
    settingsSignal.set(next);
    saveWorkbenchSettings(next);
    theme.setMode(next.themeMode);
    i18n.setLocale(next.locale);
    if (typeof document !== 'undefined') {
      applySettingsToDocument(document, next);
    }
    if (
      previous.fontSizePx !== next.fontSizePx ||
      previous.density !== next.density
    ) {
      viewportActions?.resetMeasurer();
    }
    scheduleSessionSave();
  }

  function updateSettings(patch: Partial<WorkbenchSettings>): void {
    const previous = settingsSignal.peek();
    applySettingsRecord({ ...previous, ...patch });
  }

  function resetSettings(): void {
    applySettingsRecord(DEFAULT_WORKBENCH_SETTINGS);
  }

  function toggleLocale(): void {
    const nextLocale =
      i18n.locale.peek() === 'zh-CN' ? 'en-US' : 'zh-CN';
    updateSettings({ locale: nextLocale });
  }

  function openPluginManagerModal(): void {
    pluginManagerModalOpenSignal.set(true);
  }

  function closePluginManagerModal(): void {
    pluginManagerModalOpenSignal.set(false);
  }

  function openShortcutsModal(): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.openModal({
      id: 'shortcuts',
      kind: 'shortcuts',
      title: isEn ? 'Keyboard shortcuts' : '键盘快捷键',
      width: 640,
    });
  }

  function setViewMode(mode: WorkbenchViewMode): void {
    markInteracted();
    const tab = getActiveTab();
    tab.session.viewMode = mode;
    tab.session.updatedAt = Date.now();
    viewModeSignal.set(mode);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function setActiveSchemaUri(uri: string | null): void {
    markInteracted();
    const tab = getActiveTab();
    tab.session.activeSchemaUri = uri;
    tab.session.updatedAt = Date.now();
    activeSchemaUriSignal.set(uri);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function setFrameMs(ms: number): void {
    frameMsSignal.set(ms);
  }

  function setZoomPercent(pct: number): void {
    if (!Number.isFinite(pct)) return;
    zoomPercentSignal.set(Math.min(800, Math.max(10, pct)));
  }

  function registerViewportActions(actions: ViewportActions | null): Disposer {
    const token = ++viewportActionsToken;
    viewportActions = actions;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (viewportActionsToken === token) {
        viewportActions = null;
      }
    };
  }

  function zoomIn(): void {
    if (viewportActions !== null) {
      viewportActions.zoomIn();
      return;
    }
    setZoomPercent(zoomPercentSignal.peek() + 10);
  }

  function zoomOut(): void {
    if (viewportActions !== null) {
      viewportActions.zoomOut();
      return;
    }
    setZoomPercent(zoomPercentSignal.peek() - 10);
  }

  function zoomReset(): void {
    if (viewportActions !== null) {
      viewportActions.zoomReset();
      return;
    }
    setZoomPercent(100);
  }

  function zoomFit(): void {
    viewportActions?.zoomFit();
  }

  function resolveSchemaForNode(
    reader: DocReader,
    nodeId: NodeId,
  ): EvaluatedJsonType | null {
    const cache = activeSchemaCacheSignal.peek();
    if (cache === null) return null;
    return cache.resolveAtNode(reader, nodeId);
  }

  function activeSchemaHasWidgets(): boolean {
    return activeSchemaHasWidgetsSignal.peek();
  }

  function inferSchemaColumns(
    reader: DocReader,
    tableId: NodeId,
  ): readonly string[] | undefined {
    const schema = activeSchemaSignal.peek();
    if (schema === null) return undefined;
    if (
      schema !== schemaColumnsCacheSchema ||
      reader !== schemaColumnsCacheReader ||
      reader.rev !== schemaColumnsCacheRev
    ) {
      schemaColumnsCacheSchema = schema;
      schemaColumnsCacheReader = reader;
      schemaColumnsCacheRev = reader.rev;
      schemaColumnsCache.clear();
    }
    if (schemaColumnsCache.has(tableId)) {
      return schemaColumnsCache.get(tableId);
    }
    const columns = inferTableColumnsFromSchema(schema, reader, tableId);
    schemaColumnsCache.set(tableId, columns);
    return columns;
  }

  function resolveSelectedNodeId(
    selection: SemanticSelection | null,
  ): NodeId | null {
    if (selection === null) return null;
    switch (selection.type) {
      case 'nodes':
        return selection.focusId;
      case 'cells':
        return selection.focus.cellNodeId ?? selection.focus.rowId;
      case 'text':
        return selection.nodeId;
      case 'slot':
        return selection.parentId;
    }
  }

  function selectedNodeId(): NodeId | null {
    return resolveSelectedNodeId(selectionSignal.peek());
  }

  function switchSelectedNodeType(
    target: 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array',
  ): void {
    markInteracted();
    const nodeId = selectedNodeId();
    if (nodeId === null || nodeId === NONE_ID) return;
    const store = storeSignal.peek();
    if (!store.reader.exists(nodeId)) return;
    const targetId =
      (store.reader.flags(nodeId) & FLAG_IS_KEY) !== 0
        ? store.reader.nextSibling(nodeId)
        : nodeId;
    if (targetId === NONE_ID || !store.reader.exists(targetId)) return;
    const tx = buildSwitchTypeTransaction(store, [targetId], target);
    if (tx !== null) store.dispatch(tx);
  }

  function switchSelectedVariant(
    variantOrSchema: SchemaVariantInfo | Record<string, unknown>,
  ): void {
    const schema = activeSchemaSignal.peek();
    if (schema === null) return;
    const nodeId = selectedNodeId();
    if (nodeId === null || nodeId === NONE_ID) return;
    const variantSchema: Record<string, unknown> =
      'schema' in variantOrSchema &&
      isPlainRecord(variantOrSchema.schema)
        ? variantOrSchema.schema
        : (variantOrSchema as Record<string, unknown>);
    const store = storeSignal.peek();
    if (!store.reader.exists(nodeId)) return;
    const targetId =
      (store.reader.flags(nodeId) & FLAG_IS_KEY) !== 0
        ? store.reader.nextSibling(nodeId)
        : nodeId;
    if (targetId === NONE_ID || !store.reader.exists(targetId)) return;
    markInteracted();
    const tx = buildVariantSwitchTransaction(
      store,
      targetId,
      variantSchema,
      schema,
    );
    if (tx === null) return;
    store.dispatch(tx);
  }

  function replaceNodeWithJsonValue(
    store: DocStore,
    nodeId: NodeId,
    value: unknown,
  ): boolean {
    const reader = store.reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
    if (reader.kind(nodeId) === NodeKind.Scalar) {
      commitWidgetScalar(nodeId, value);
      return true;
    }
    const parentId = reader.parent(nodeId);
    if (parentId === NONE_ID || !reader.exists(parentId)) return false;
    const children = childIdsOf(reader, parentId);
    const index = children.indexOf(nodeId);
    if (index < 0) return false;
    const sub = buildJsonSubtreeFromValue(store, value);
    const tx: Transaction = {
      steps: [
        {
          type: 'SpliceChildren',
          parentId,
          index,
          deleteCount: 1,
          insert: [sub],
        },
      ],
      selectionBefore: store.selection.peek(),
      selectionAfter: {
        type: 'nodes',
        anchorId: sub.id,
        focusId: sub.id,
        nodeIds: [sub.id],
      },
      label: 'Replace value',
      origin: 'schema.quickFix',
      addToHistory: true,
    };
    store.dispatch(tx);
    return true;
  }

  function deleteAdditionalKey(
    store: DocStore,
    diag: UnifiedDiagnostic,
    additionalKey: string,
  ): boolean {
    const reader = store.reader;
    const targetId = diag.nodeId;
    const matching: Array<{ readonly parentId: NodeId; readonly pair: JsonMappingPair }> = [];
    const findPair = (
      parentId: NodeId,
      requireNodeId: NodeId | null,
    ): { readonly parentId: NodeId; readonly pair: JsonMappingPair } | null => {
      if (
        parentId === NONE_ID ||
        !reader.exists(parentId) ||
        !isJsonObject(reader, parentId)
      ) {
        return null;
      }
      for (const pair of mappingPairsOf(reader, parentId)) {
        if (pair.key !== additionalKey) continue;
        if (
          requireNodeId !== null &&
          pair.valueId !== requireNodeId &&
          pair.keyId !== requireNodeId
        ) {
          continue;
        }
        return { parentId, pair };
      }
      return null;
    };
    const parentId = reader.exists(targetId) ? reader.parent(targetId) : NONE_ID;
    if (parentId !== NONE_ID) {
      const viaParent = findPair(parentId, targetId);
      if (viaParent !== null) matching.push(viaParent);
      const viaParentKey = findPair(parentId, null);
      if (viaParentKey !== null) matching.push(viaParentKey);
    }
    const direct = findPair(targetId, null);
    if (direct !== null) matching.push(direct);
    const match = matching[0];
    if (match === undefined) return false;
    const splice: SpliceChildrenStep = {
      type: 'SpliceChildren',
      parentId: match.parentId,
      index: match.pair.childIndex,
      deleteCount: 2,
      insert: [],
    };
    const tx: Transaction = {
      steps: [splice],
      selectionBefore: store.selection.peek(),
      label: `Remove additional property "${additionalKey}"`,
      origin: 'schema.quickFix',
      addToHistory: true,
    };
    store.dispatch(tx);
    return true;
  }

  function applyDiagnosticQuickFix(diag: UnifiedDiagnostic): boolean {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (!reader.exists(diag.nodeId)) {
      if (diag.missingKey === undefined) return false;
    }
    markInteracted();
    if (diag.missingKey !== undefined && diag.missingKey.length > 0) {
      let mappingId = diag.nodeId;
      if (!isJsonObject(reader, mappingId)) {
        const parent = reader.parent(mappingId);
        if (parent !== NONE_ID && isJsonObject(reader, parent)) {
          mappingId = parent;
        }
      }
      if (!isJsonObject(reader, mappingId)) return false;
      return insertMissingKeyInternal(mappingId, diag.missingKey);
    }
    if (diag.additionalKey !== undefined && diag.additionalKey.length > 0) {
      return deleteAdditionalKey(store, diag, diag.additionalKey);
    }
    if (diag.allowedValues !== undefined && diag.allowedValues.length > 0) {
      return replaceNodeWithJsonValue(store, diag.nodeId, diag.allowedValues[0]);
    }
    if (diag.expectedType !== undefined && diag.expectedType.length > 0) {
      const target = parseSwitchTarget(diag.expectedType);
      if (target === null) return false;
      const tx = buildSwitchTypeTransaction(store, [diag.nodeId], target);
      if (tx === null) return false;
      store.dispatch(tx);
      return true;
    }
    return false;
  }

  function getDocumentColors(): readonly string[] {
    const reader = storeSignal.peek().reader;
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return [];
    const colorPattern =
      /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\([^)]*\))$/i;
    const colors: string[] = [];
    const seen = new Set<string>();
    let stringsScanned = 0;
    const stack: NodeId[] = [reader.rootId];
    while (stack.length > 0 && stringsScanned < 2000 && colors.length < 24) {
      const id = stack.pop();
      if (id === undefined) break;
      if (id === NONE_ID || !reader.exists(id)) continue;
      const flags = reader.flags(id);
      if (
        (flags & FLAG_IS_KEY) === 0 &&
        reader.kind(id) === NodeKind.Scalar &&
        reader.subKind(id) === ScalarSubKind.String
      ) {
        stringsScanned++;
        const raw = reader.rawText(id);
        let decoded = raw;
        if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
          try {
            const parsed: unknown = JSON.parse(raw) as unknown;
            if (typeof parsed === 'string') decoded = parsed;
          } catch {
            decoded = raw.slice(1, -1);
          }
        }
        const trimmed = decoded.trim();
        if (colorPattern.test(trimmed) && !seen.has(trimmed)) {
          seen.add(trimmed);
          colors.push(trimmed);
          if (colors.length >= 24) break;
        }
      }
      let child = reader.firstChild(id);
      while (child !== NONE_ID) {
        stack.push(child);
        child = reader.nextSibling(child);
      }
    }
    return colors;
  }

  function buildTableInfo(tableId: NodeId): ActiveTableInfo | null {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return null;
    const config = delegatingViewState.getTableConfig(tableId) ?? {};
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const showSummaryRow =
      config.showSummaryRow ?? settingsSignal.peek().showTableSummaryRow;
    const meta = buildJsonDataTableMeta(reader, tableId, {
      config,
      viewState: delegatingViewState,
      includeSummaryRow: showSummaryRow,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const hiddenSet = new Set(config.hiddenColumns ?? []);
    const widths = config.columnWidths;
    const columns: ActiveTableColumnInfo[] = [];
    const seen = new Set<string>();
    const addColumn = (key: string, title: string, hidden: boolean): void => {
      if (seen.has(key)) return;
      seen.add(key);
      const rawWidth =
        widths !== undefined &&
        Object.prototype.hasOwnProperty.call(widths, key)
          ? widths[key]
          : undefined;
      const width =
        typeof rawWidth === 'number' && Number.isFinite(rawWidth)
          ? rawWidth
          : undefined;
      columns.push({
        key,
        title,
        hidden,
        ...(width !== undefined ? { width } : {}),
      });
    };
    for (const column of meta.columns) {
      if (column.key === '_extra' || column.isExtra === true) continue;
      addColumn(
        column.key,
        column.title,
        hiddenSet.has(column.key),
      );
    }
    for (const hiddenKey of config.hiddenColumns ?? []) {
      if (hiddenKey === '_extra' || seen.has(hiddenKey)) continue;
      addColumn(hiddenKey, hiddenKey === '$key' ? 'Key' : hiddenKey, true);
    }
    const rawTotal = isJsonArray(reader, tableId)
      ? reader.childCount(tableId)
      : isJsonObject(reader, tableId)
        ? Math.floor(reader.childCount(tableId) / 2)
        : meta.totalRows;
    return {
      tableId,
      tableLabel: computeJsonPath(reader, tableId),
      visibleRows: meta.rowIds.length,
      totalRows: rawTotal,
      filterQuery: config.filter?.query ?? '',
      sort:
        config.sort !== undefined
          ? { colKey: config.sort.colKey, dir: config.sort.dir }
          : null,
      columns,
      showSummaryRow,
    };
  }

  function getActiveTableInfo(): ActiveTableInfo | null {
    return activeTableInfoSignal.peek();
  }

  function setTableFilter(tableId: NodeId, query: string): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const trimmed = query.trim();
      if (trimmed.length === 0) {
        const { filter: _removed, ...rest } = prev;
        return rest;
      }
      const previousFilter = prev.filter;
      return {
        ...prev,
        filter: {
          ...(previousFilter?.colKey !== undefined
            ? { colKey: previousFilter.colKey }
            : {}),
          query,
          ...(previousFilter?.isJsonPath !== undefined
            ? { isJsonPath: previousFilter.isJsonPath }
            : {}),
        },
      };
    });
  }

  function toggleTableColumnHidden(tableId: NodeId, colKey: string): void {
    const config = delegatingViewState.getTableConfig(tableId);
    const hidden =
      config?.hiddenColumns !== undefined &&
      config.hiddenColumns.includes(colKey);
    if (hidden) {
      promoteExtraColumn(delegatingViewState, tableId, colKey);
    } else {
      hideTableColumn(delegatingViewState, tableId, colKey);
    }
  }

  function moveTableColumn(tableId: NodeId, colKey: string, dir: -1 | 1): void {
    const info = getActiveTableInfo();
    const keys =
      info !== null && info.tableId === tableId
        ? info.columns.map((column) => column.key)
        : (() => {
            const store = storeSignal.peek();
            const meta = buildJsonDataTableMeta(store.reader, tableId, {
              viewState: delegatingViewState,
            });
            return meta.columns
              .filter((column) => column.key !== '_extra' && !column.isExtra)
              .map((column) => column.key);
          })();
    const index = keys.indexOf(colKey);
    if (index < 0) return;
    const targetIndex = index + dir;
    if (targetIndex < 0 || targetIndex >= keys.length) return;
    const next = keys.slice();
    const moved = next[index];
    const swapped = next[targetIndex];
    if (moved === undefined || swapped === undefined) return;
    next[index] = swapped;
    next[targetIndex] = moved;
    reorderTableColumns(delegatingViewState, tableId, next);
  }

  function resetTableColumnWidths(tableId: NodeId): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const { columnWidths: _removed, ...rest } = prev;
      return rest;
    });
  }

  function setTableColumnWidth(
    tableId: NodeId,
    colKey: string,
    width: number,
  ): void {
    if (!Number.isFinite(width) || width <= 0) return;
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const nextWidths: Record<string, number> = {};
      const previous = prev.columnWidths;
      if (previous !== undefined) {
        for (const key of Object.keys(previous)) {
          const value = previous[key];
          if (typeof value === 'number' && Number.isFinite(value)) {
            defineRecordValue(nextWidths, key, value);
          }
        }
      }
      defineRecordValue(nextWidths, colKey, width);
      return { ...prev, columnWidths: nextWidths };
    });
  }

  function autoFitTableColumn(tableId: NodeId, colKey: string): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const column = meta.columns.find((entry) => entry.key === colKey);
    let maxChars = (column?.title ?? colKey).length;
    const rowLimit = Math.min(meta.rowIds.length, 200);
    for (let i = 0; i < rowLimit; i++) {
      const rowId = meta.rowIds[i];
      if (rowId === undefined) continue;
      const text = meta.getCellText?.(rowId, colKey) ?? '';
      if (text.length > maxChars) maxChars = text.length;
    }
    const width = Math.max(64, Math.min(420, Math.ceil(maxChars * 7.2 + 18)));
    setTableColumnWidth(tableId, colKey, width);
  }

  function cycleTableColumnAgg(tableId: NodeId, colKey: string): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const config = delegatingViewState.getTableConfig(tableId);
    const aggregations = config?.columnAggregations;
    const configured =
      aggregations !== undefined &&
      Object.prototype.hasOwnProperty.call(aggregations, colKey)
        ? aggregations[colKey]
        : undefined;
    const defaultMode = defaultColumnAggMode(
      reader,
      meta.rowIds,
      colKey,
      isJsonObject(reader, tableId),
    );
    const currentMode: TableAggMode = configured ?? defaultMode;
    let nonEmpty = 0;
    let numeric = 0;
    const sampleRows = Math.min(meta.rowIds.length, 32);
    for (let i = 0; i < sampleRows; i++) {
      const rowId = meta.rowIds[i];
      if (rowId === undefined) continue;
      const cellId = meta.getCellNodeId?.(rowId, colKey);
      if (cellId === undefined || cellId === NONE_ID || !reader.exists(cellId)) {
        continue;
      }
      if (reader.kind(cellId) !== NodeKind.Scalar) {
        nonEmpty++;
        continue;
      }
      const sub = reader.subKind(cellId);
      if (sub === ScalarSubKind.Null) continue;
      if (sub === ScalarSubKind.String && reader.rawText(cellId) === '""') {
        continue;
      }
      nonEmpty++;
      if (sub === ScalarSubKind.Number || sub === ScalarSubKind.BigInt) {
        numeric++;
      }
    }
    const numericColumn = nonEmpty > 0 && numeric / nonEmpty >= 0.7;
    const nextMode = cycleTableAggMode(currentMode, numericColumn);
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const nextAgg: Record<string, TableAggMode> = {};
      const previous = prev.columnAggregations;
      if (previous !== undefined) {
        for (const key of Object.keys(previous)) {
          const value = previous[key];
          if (value !== undefined) defineRecordValue(nextAgg, key, value);
        }
      }
      defineRecordValue(nextAgg, colKey, nextMode);
      return { ...prev, columnAggregations: nextAgg };
    });
  }

  function toggleTableSummaryRow(tableId: NodeId): void {
    const defaultShow = settingsSignal.peek().showTableSummaryRow;
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const current = prev.showSummaryRow ?? defaultShow;
      return { ...prev, showSummaryRow: !current };
    });
  }

  function setTableSort(
    tableId: NodeId,
    colKey: string,
    dir: 'asc' | 'desc',
  ): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => ({
      ...prev,
      sort: { colKey, dir },
    }));
  }

  function commitTableSort(tableId: NodeId): void {
    const store = storeSignal.peek();
    const meta = buildJsonDataTableMeta(store.reader, tableId, {
      viewState: delegatingViewState,
    });
    const tx = buildWriteBackSortOrderTransaction(
      store,
      tableId,
      meta.rowIds,
    );
    if (tx !== null) store.dispatch(tx);
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const { sort: _removed, ...rest } = prev;
      return rest;
    });
  }

  function clearTableSort(tableId: NodeId): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      const { sort: _removed, ...rest } = prev;
      return rest;
    });
  }

  function insertTableRow(tableId: NodeId): void {
    markInteracted();
    const store = storeSignal.peek();
    const result = buildInsertTableRowTransaction(store, tableId);
    if (result === null) return;
    store.dispatch(result.tx);
    revealNode(result.firstCellId);
  }

  function exportActiveTable(format: TableExportFormat): void {
    const tableId = activeTableIdSignal.peek();
    if (tableId === null) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? 'No active table to export'
          : '没有可导出的表格',
        { hue: 'amber' },
      );
      return;
    }
    const store = storeSignal.peek();
    const schemaColumns = inferSchemaColumns(store.reader, tableId);
    const meta = buildJsonDataTableMeta(store.reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    let text: string;
    let extension: string;
    let mime: string;
    let label: string;
    switch (format) {
      case 'csv':
        text = exportTableToCsv(store.reader, meta);
        extension = 'csv';
        mime = 'text/csv;charset=utf-8';
        label = 'CSV';
        break;
      case 'tsv':
        text = exportTableToTsv(store.reader, meta);
        extension = 'tsv';
        mime = 'text/tab-separated-values;charset=utf-8';
        label = 'TSV';
        break;
      case 'markdown':
        text = exportTableToMarkdown(store.reader, meta);
        extension = 'md';
        mime = 'text/markdown;charset=utf-8';
        label = 'Markdown';
        break;
      case 'json':
        text = exportTableToJson(store.reader, meta);
        extension = 'json';
        mime = 'application/json;charset=utf-8';
        label = 'JSON';
        break;
      case 'ndjson': {
        const jsonText = exportTableToJson(store.reader, meta);
        let rows: readonly unknown[] = [];
        try {
          const parsed: unknown = JSON.parse(jsonText);
          if (Array.isArray(parsed)) rows = parsed;
        } catch {
          rows = [];
        }
        text = rows.map((row) => JSON.stringify(row)).join('\n');
        extension = 'ndjson';
        mime = 'application/x-ndjson;charset=utf-8';
        label = 'NDJSON';
        break;
      }
    }
    const baseName =
      getActiveTab().session.fileName.replace(/\.[^.]+$/, '') || 'table';
    const fileName = `${baseName}.${extension}`;
    downloadTextFile(fileName, text, mime);
    const notifyMessage =
      i18n.locale.peek().toLowerCase().startsWith('en')
        ? `Exported ${label}: ${fileName}`
        : `已导出 ${label}: ${fileName}`;
    ui.notify(notifyMessage, { hue: 'green' });
    appendOutputLog('export', 'info', notifyMessage);
  }

  function buildSessionSnapshot(): PersistedWorkspaceSnapshot {
    const activeId = activeTabIdSignal.peek();
    const tabs: PersistedTabSnapshot[] = [];
    for (const tab of tabRuntimes) {
      const session = tab.session;
      const dirty =
        tab.historySignatureSignal.peek() !== tab.savedSignatureSignal.peek();
      const cleanStress = session.presetId === 'stress-5k' && !dirty;
      tabs.push({
        id: session.id,
        title: session.fileName,
        formatLabel: session.formatLabel,
        ...(cleanStress ? {} : { sourceText: exportTabText(tab) }),
        ...(session.presetId !== undefined
          ? { presetId: session.presetId }
          : {}),
        schemaUri: session.activeSchemaUri,
        viewMode: session.viewMode,
        viewStateByPointer: session.viewState.exportByPointer(
          session.store.reader,
        ),
        active: session.id === activeId,
        updatedAt: session.updatedAt,
        ...(session.codecId !== undefined ? { codecId: session.codecId } : {}),
        dirty,
      });
    }
    return {
      version: 1,
      activeTabId: activeId,
      tabs,
      savedAt: Date.now(),
    };
  }

  function scheduleSessionSave(): void {
    if (disposed || restoreInProgress) return;
    if (!settingsSignal.peek().autoSaveEnabled) {
      if (autoSaveTimer !== null) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
      return;
    }
    if (autoSaveTimer !== null) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null;
      if (disposed || restoreInProgress) return;
      if (!settingsSignal.peek().autoSaveEnabled) return;
      void sessionStore.save(buildSessionSnapshot()).catch(() => {});
    }, 800);
  }

  function flushSessionSave(): void {
    if (autoSaveTimer !== null) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (
      disposed ||
      restoreInProgress ||
      !settingsSignal.peek().autoSaveEnabled
    ) {
      return;
    }
    void sessionStore.save(buildSessionSnapshot()).catch(() => {});
  }

  async function restoreSession(): Promise<void> {
    if (!settingsSignal.peek().autoSaveEnabled) return;
    let snapshot: PersistedWorkspaceSnapshot | null = null;
    try {
      snapshot = await sessionStore.load();
    } catch {
      return;
    }
    if (
      disposed ||
      userInteracted ||
      snapshot === null ||
      snapshot.tabs.length === 0
    ) {
      return;
    }
    restoreInProgress = true;
    let repairedDuplicateIds = false;
    try {
      const restored: TabRuntime[] = [];
      const checkIds = new Set<string>();
      for (const rawTab of snapshot.tabs) {
        if (checkIds.has(rawTab.id)) {
          repairedDuplicateIds = true;
        }
        checkIds.add(rawTab.id);
        advanceTabCounterFromId(rawTab.id);
      }
      const seenIds = new Set<string>();
      for (const rawTab of snapshot.tabs) {
        let sourceText = rawTab.sourceText;
        if (sourceText === undefined) {
          const preset =
            rawTab.presetId !== undefined
              ? getWorkbenchPresetById(rawTab.presetId)
              : undefined;
          sourceText = preset !== undefined ? preset.getSource() : '{\n  \n}\n';
        }
        let store: DocStore | null = null;
        let formatStyle: JsonFormatStyle | null = null;
        let codecMeta: JsonCodecMetadata | null = null;
        let restoredCodecId: string | undefined = rawTab.codecId;
        let restoredByCodec = false;
        if (rawTab.codecId !== undefined && rawTab.codecId !== JSON_CODEC_ID) {
          const codec = facets
            .query(CodecFacet, NodeKind.Mapping)
            .find((entry) => entry.id === rawTab.codecId);
          if (codec !== undefined) {
            try {
              const parsedCodec = codec.parse(encoder.encode(sourceText));
              store = DocStore.fromTape(
                parsedCodec.tape,
                parsedCodec.rootId,
                parsedCodec.sourceBytes,
                parsedCodec.keys,
              );
              formatStyle = sniffJsonStyle(sourceText);
              codecMeta = {
                style: formatStyle,
                diagnostics: parsedCodec.diagnostics,
                duplicateKeys: [],
                errorNodeIds: [],
              };
              restoredByCodec = true;
            } catch {
              restoredByCodec = false;
            }
          }
        }
        if (!restoredByCodec) {
          const parsed = parseJsonText(sourceText);
          store = parsed.store;
          formatStyle = parsed.style;
          codecMeta = parsed.meta;
          if (rawTab.codecId !== undefined) restoredCodecId = JSON_CODEC_ID;
        }
        if (store === null || formatStyle === null || codecMeta === null) {
          continue;
        }
        const tab = createTabRuntime(
          {
            id: rawTab.id,
            fileName: rawTab.title,
            formatLabel: rawTab.formatLabel,
            store,
            baselineText: sourceText,
            rawSourceText: sourceText,
            formatStyle,
            codecMeta,
            activeSchemaUri: rawTab.schemaUri,
            viewMode: rawTab.viewMode,
            ...(rawTab.presetId !== undefined
              ? { presetId: rawTab.presetId }
              : {}),
            ...(restoredCodecId !== undefined ? { codecId: restoredCodecId } : {}),
            ...(rawTab.dirty === true ? { dirty: true } : {}),
            importViewState: rawTab.viewStateByPointer,
          },
          seenIds,
        );
        restored.push(tab);
      }
      if (restored.length === 0) return;
      const oldTabs = tabRuntimes.slice();
      activeTabRuntime = null;
      for (const old of oldTabs) disposeTabRuntime(old);
      tabRuntimes.length = 0;
      tabRuntimes.push(...restored);
      for (const entry of restored) {
        advanceTabCounterFromId(entry.session.id);
      }
      const activeTab =
        restored.find((entry) => entry.session.id === snapshot.activeTabId) ??
        restored.find((entry) => {
          const raw = snapshot.tabs.find(
            (item) => item.id === entry.session.id,
          );
          return raw?.active === true;
        }) ??
        restored[0]!;
      activateTabRuntime(activeTab, { fromRestore: true });
      lastSavedTextSignal.set(exportTabText(activeTab));
      tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    } finally {
      restoreInProgress = false;
    }
    if (repairedDuplicateIds) {
      flushSessionSave();
    }
  }

  const revSignal = computed<number>(() => storeSignal().revSignal());
  const activeSavedRevSignal = computed<number>(() => {
    activeTabIdSignal();
    return getActiveTab().savedRevSignal();
  });
  const dirtySignal = computed<boolean>(() => {
    activeTabIdSignal();
    revSignal();
    return isTabDirty(getActiveTab());
  });
  const selectionSignal = computed<SemanticSelection | null>(() =>
    storeSignal().selection(),
  );

  const fastScanSignal = computed<{
    readonly items: readonly UnifiedDiagnostic[];
    readonly nodeCount: number;
  }>(() => {
    const store = storeSignal();
    revSignal();
    const reader = store.reader;
    const items: UnifiedDiagnostic[] = [];
    let nodeCount = 0;
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) {
      return { items, nodeCount };
    }
    const stack: NodeId[] = [reader.rootId];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined) break;
      if (!reader.exists(id)) continue;
      nodeCount++;
      const flags = reader.flags(id);
      if (reader.kind(id) === NodeKind.Error || (flags & FLAG_HAS_ERROR) !== 0) {
        items.push(
          attachLineColForNode(reader, id, {
            nodeId: id,
            severity: 'error',
            source: 'syntax',
            message: `Syntax error: ${reader.rawText(id).slice(0, 48)}`,
            path: computeJsonPath(reader, id),
          }),
        );
      }
      if ((flags & FLAG_HAS_DUP_KEY) !== 0) {
        items.push(
          attachLineColForNode(reader, id, {
            nodeId: id,
            severity: 'warning',
            source: 'duplicate',
            message: `Duplicate key "${readJsonKey(reader, id)}"`,
            path: computeJsonPath(reader, id),
          }),
        );
      }
      let child = reader.firstChild(id);
      while (child !== NONE_ID) {
        stack.push(child);
        child = reader.nextSibling(child);
      }
    }
    return { items, nodeCount };
  });

  const fastDiagnosticsSignal = computed<readonly UnifiedDiagnostic[]>(
    () => fastScanSignal().items,
  );
  const schemaDiagnosticsSignal = signal<readonly UnifiedDiagnostic[]>([]);
  const diagnosticsSignal = computed<readonly UnifiedDiagnostic[]>(() => [
    ...fastDiagnosticsSignal(),
    ...schemaDiagnosticsSignal(),
  ]);

  const diagnosticMapSignal = signal<ReadonlyMap<NodeId, 'error' | 'warning'>>(
    new Map(),
  );

  const selectedPathSignal = computed<string>(() => {
    const store = storeSignal();
    revSignal();
    const sel = selectionSignal();
    if (sel === null) return '$';
    switch (sel.type) {
      case 'nodes':
        return computeJsonPath(store.reader, sel.focusId);
      case 'cells':
        return computeJsonPath(
          store.reader,
          sel.focus.cellNodeId ?? sel.focus.rowId,
        );
      case 'text':
        return computeJsonPath(store.reader, sel.nodeId);
      case 'slot':
        return `${computeJsonPath(store.reader, sel.parentId)}[${sel.index}]`;
    }
  });

  const selectionSummarySignal = computed<string>(() => {
    const store = storeSignal();
    revSignal();
    i18n.locale();
    const sel = selectionSignal();
    if (sel === null) return i18n.t('selection.none');
    const reader = store.reader;
    switch (sel.type) {
      case 'nodes': {
        const count = sel.nodeIds.length;
        const focus = sel.focusId;
        const kindLabel =
          !reader.exists(focus)
            ? 'none'
            : reader.kind(focus) === NodeKind.Error
              ? 'error'
              : (reader.flags(focus) & FLAG_IS_KEY) !== 0
                ? 'key'
                : reader.kind(focus) === NodeKind.Mapping
                  ? `object(${Math.floor(reader.childCount(focus) / 2)})`
                  : reader.kind(focus) === NodeKind.Sequence
                    ? `array(${reader.childCount(focus)})`
                    : reader.subKind(focus) === ScalarSubKind.BigInt
                      ? 'bigint'
                      : reader.subKind(focus) === ScalarSubKind.Number
                        ? 'number'
                        : reader.subKind(focus) === ScalarSubKind.String
                          ? 'string'
                          : reader.subKind(focus) === ScalarSubKind.Null
                            ? 'null'
                            : 'boolean';
        return count > 1 ? `${count} nodes · ${kindLabel}` : kindLabel;
      }
      case 'slot':
        return `slot @ ${sel.index}`;
      case 'cells':
        return `cell [${sel.focus.colKey}]`;
      case 'text':
        return 'text';
    }
  });

  const selectedSchemaTypeSignal = computed<EvaluatedJsonType | null>(() => {
    const store = storeSignal();
    revSignal();
    const sel = selectionSignal();
    const schema = activeSchemaSignal();
    if (schema === null || sel === null) return null;
    const nodeId =
      sel.type === 'nodes'
        ? sel.focusId
        : sel.type === 'cells'
          ? (sel.focus.cellNodeId ?? sel.focus.rowId)
          : sel.type === 'text'
            ? sel.nodeId
            : sel.parentId;
    if (nodeId === NONE_ID || !store.reader.exists(nodeId)) return null;
    const cache = activeSchemaCacheSignal.peek();
    if (cache !== null) {
      return cache.resolveAtNode(store.reader, nodeId);
    }
    return resolveSchemaAtNode(store.reader, schema, nodeId);
  });

  const missingRequiredKeysSignal = computed<readonly string[]>(() => {
    const store = storeSignal();
    revSignal();
    const sel = selectionSignal();
    const schema = activeSchemaSignal();
    if (schema === null || sel === null) return [];
    let target =
      sel.type === 'nodes'
        ? sel.focusId
        : sel.type === 'cells'
          ? sel.focus.rowId
          : sel.type === 'text'
            ? sel.nodeId
            : sel.parentId;
    if (target === NONE_ID || !store.reader.exists(target)) return [];
    if (!isJsonObject(store.reader, target)) {
      const parent = store.reader.parent(target);
      if (parent !== NONE_ID && isJsonObject(store.reader, parent)) {
        target = parent;
      } else {
        return [];
      }
    }
    return getMissingRequiredKeys(store.reader, schema, target);
  });

  const searchResultSignal = computed<{
    readonly matches: readonly JsonSearchMatch[];
    readonly error: string | null;
  }>(() => {
    const query = searchQuerySignal().trim();
    const mode = searchModeSignal();
    const store = storeSignal();
    revSignal();
    const caseSensitive = searchCaseSensitiveSignal();
    const scope = searchScopeSignal();
    if (query.length === 0) return { matches: [], error: null };
    if (mode === 'jsonpath' || query.startsWith('$')) {
      const res = queryJsonPath(store.reader, query);
      return {
        matches: res.matches,
        error: res.error ?? null,
      };
    }
    try {
      const matches = searchJsonDocument(store.reader, query, {
        regex: mode === 'regex',
        caseSensitive,
        keysOnly: scope === 'keys',
        valuesOnly: scope === 'values',
        maxResults: 500,
      });
      return { matches, error: null };
    } catch (err) {
      return {
        matches: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  const searchMatchesSignal = computed<readonly JsonSearchMatch[]>(
    () => searchResultSignal().matches,
  );
  const searchErrorSignal = computed<string | null>(
    () => searchResultSignal().error,
  );
  const searchMatchIdsSignal = computed<ReadonlySet<NodeId>>(() => {
    const ids = new Set<NodeId>();
    for (const match of searchMatchesSignal()) ids.add(match.nodeId);
    return ids;
  });
  const searchActiveNodeIdSignal = computed<NodeId | null>(() => {
    const matches = searchMatchesSignal();
    if (matches.length === 0) return null;
    const idx = Math.min(
      Math.max(searchActiveIndexSignal(), 0),
      matches.length - 1,
    );
    return matches[idx]?.nodeId ?? null;
  });

  const selectedNodeStatsSignal = computed<SelectedNodeStats | null>(() => {
    const store = storeSignal();
    revSignal();
    const sel = selectionSignal();
    const nodeId = resolveSelectedNodeId(sel);
    if (nodeId === null || nodeId === NONE_ID) return null;
    const reader = store.reader;
    if (!reader.exists(nodeId)) return null;
    const flags = reader.flags(nodeId);
    const isKey = (flags & FLAG_IS_KEY) !== 0;
    const kind = reader.kind(nodeId);
    const jsonObject = isJsonObject(reader, nodeId);
    const jsonArray = isJsonArray(reader, nodeId);
    let scalarSubKind: string | undefined;
    if (kind === NodeKind.Scalar) {
      switch (reader.subKind(nodeId)) {
        case ScalarSubKind.Null:
          scalarSubKind = 'null';
          break;
        case ScalarSubKind.BoolFalse:
        case ScalarSubKind.BoolTrue:
          scalarSubKind = 'boolean';
          break;
        case ScalarSubKind.Number:
          scalarSubKind = 'number';
          break;
        case ScalarSubKind.BigInt:
          scalarSubKind = 'bigint';
          break;
        case ScalarSubKind.String:
          scalarSubKind = 'string';
          break;
        default:
          scalarSubKind = 'custom';
          break;
      }
    }
    let kindLabel: string;
    if (isKey) kindLabel = 'key';
    else if (kind === NodeKind.Error) kindLabel = 'error';
    else if (jsonObject) kindLabel = 'object';
    else if (jsonArray) kindLabel = 'array';
    else if (kind === NodeKind.Scalar) kindLabel = scalarSubKind ?? 'scalar';
    else kindLabel = 'none';
    let currentTypeKind: SelectedNodeStats['currentTypeKind'];
    if (!isKey) {
      if (jsonObject) currentTypeKind = 'object';
      else if (jsonArray) currentTypeKind = 'array';
      else if (kind === NodeKind.Scalar) {
        switch (reader.subKind(nodeId)) {
          case ScalarSubKind.String:
            currentTypeKind = 'string';
            break;
          case ScalarSubKind.Number:
          case ScalarSubKind.BigInt:
            currentTypeKind = 'number';
            break;
          case ScalarSubKind.BoolFalse:
          case ScalarSubKind.BoolTrue:
            currentTypeKind = 'boolean';
            break;
          case ScalarSubKind.Null:
            currentTypeKind = 'null';
            break;
          default:
            currentTypeKind = undefined;
            break;
        }
      }
    }
    const childCount =
      jsonObject
        ? Math.floor(reader.childCount(nodeId) / 2)
        : jsonArray
          ? reader.childCount(nodeId)
          : undefined;
    let subtreeNodes = 0;
    const stack: NodeId[] = [nodeId];
    while (stack.length > 0 && subtreeNodes < 10_000) {
      const current = stack.pop();
      if (current === undefined) break;
      if (current === NONE_ID || !reader.exists(current)) continue;
      subtreeNodes++;
      let child = reader.firstChild(current);
      while (child !== NONE_ID) {
        stack.push(child);
        child = reader.nextSibling(child);
      }
    }
    const raw = reader.rawText(nodeId);
    const rawPreview = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
    return {
      nodeId,
      path: computeJsonPath(reader, nodeId),
      pointer: computeJsonPointer(reader, nodeId),
      kindLabel,
      ...(scalarSubKind !== undefined ? { scalarSubKind } : {}),
      byteSpan: {
        start: reader.spanStart(nodeId),
        end: reader.spanEnd(nodeId),
      },
      ...(childCount !== undefined ? { childCount } : {}),
      subtreeNodes,
      ...(rawPreview.length > 0 ? { rawPreview } : {}),
      isKey,
      canSwitchType: !isKey,
      ...(currentTypeKind !== undefined ? { currentTypeKind } : {}),
    };
  });

  const selectedNodeVariantsSignal = computed<readonly SchemaVariantInfo[]>(
    () => {
      const store = storeSignal();
      revSignal();
      const sel = selectionSignal();
      const schema = activeSchemaSignal();
      if (schema === null) return [];
      const nodeId = resolveSelectedNodeId(sel);
      if (nodeId === null || nodeId === NONE_ID) return [];
      if (!store.reader.exists(nodeId)) return [];
      return describeSchemaVariants(store.reader, schema, nodeId);
    },
  );

  const tabsSignal = computed<readonly WorkbenchTabView[]>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    const tabs: WorkbenchTabView[] = [];
    for (const tab of tabRuntimes) {
      const session = tab.session;
      const reader = session.store.reader;
      const lowerName = session.fileName.toLowerCase();
      const upperLabel = session.formatLabel.toUpperCase();
      let formatBadge: string;
      if (
        upperLabel === 'CSV' ||
        lowerName.endsWith('.csv') ||
        (session.codecId !== undefined &&
          session.codecId.toLowerCase().includes('csv') &&
          !lowerName.endsWith('.tsv'))
      ) {
        formatBadge = 'CSV';
      } else if (
        upperLabel === 'TSV' ||
        lowerName.endsWith('.tsv') ||
        (session.codecId !== undefined &&
          session.codecId.toLowerCase().includes('csv') &&
          lowerName.endsWith('.tsv'))
      ) {
        formatBadge = 'TSV';
      } else if (isJsonArray(reader, reader.rootId)) {
        formatBadge = '[]';
      } else if (isJsonObject(reader, reader.rootId)) {
        formatBadge = '{}';
      } else {
        formatBadge = session.formatLabel;
      }
      tabs.push({
        id: session.id,
        title: session.fileName,
        dirty: isTabDirty(tab),
        formatBadge,
        isActive: session.id === activeTabIdSignal(),
        diagnosticCount: tab.diagnosticCount,
      });
    }
    return tabs;
  });

  const activeTabIdReadonlySignal = computed<string>(() => activeTabIdSignal());
  const formatLabelSignal = computed<string>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return getActiveTab().session.formatLabel;
  });

  const tabPresetsSignal = computed<readonly WorkbenchTabPreset[]>(() => {
    const locale = i18n.locale();
    const isZh = locale.toLowerCase().startsWith('zh');
    return WORKBENCH_PRESETS.map((preset) => ({
      id: preset.id,
      label: isZh ? preset.labelZh : preset.label,
      detail: preset.fileName,
      icon: preset.isStressTest === true ? 'table' : 'blocks',
    }));
  });

  const drillRootIdSignal = computed<NodeId>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    return getActiveTab().session.drillStack.activeRootId;
  });

  const drillLabelSignal = computed<string | null>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    const stack = getActiveTab().session.drillStack;
    if (!stack.canPop) return null;
    const last = stack.breadcrumbs[stack.breadcrumbs.length - 1];
    return last?.label ?? null;
  });

  const activeContainerIdSignal = computed<NodeId | null>(() => {
    const store = storeSignal();
    revSignal();
    selectionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    const reader = store.reader;
    const tab = getActiveTab();
    const selected = resolveSelectedNodeId(selectionSignal());
    if (
      selected !== null &&
      selected !== NONE_ID &&
      reader.exists(selected)
    ) {
      if (isContainerJsonNode(reader, selected)) return selected;
      const parent = reader.parent(selected);
      if (parent !== NONE_ID && isContainerJsonNode(reader, parent)) {
        return parent;
      }
    }
    const drillRoot = tab.session.drillStack.activeRootId;
    if (drillRoot !== NONE_ID && isContainerJsonNode(reader, drillRoot)) {
      return drillRoot;
    }
    if (isContainerJsonNode(reader, reader.rootId)) return reader.rootId;
    return null;
  });

  const activeContainerLensModeSignal = computed<JsonLensMode>(() => {
    viewStateVersionSignal();
    activeTabIdSignal();
    const containerId = activeContainerIdSignal();
    if (containerId === null) return 'auto';
    const explicit = delegatingViewState.get(containerId)?.lensMode;
    if (explicit !== undefined) return explicit;
    const mode = viewModeSignal();
    if (mode === 'table') return 'table';
    if (mode === 'raw') return 'raw';
    return 'auto';
  });

  const availableContainerLensesSignal = computed<
    readonly ContainerLensOption[]
  >(() => {
    facets.version();
    const store = storeSignal();
    revSignal();
    const containerId = activeContainerIdSignal();
    const locale = i18n.locale();
    const isEn = locale.toLowerCase().startsWith('en');
    const options: ContainerLensOption[] = [
      {
        id: 'auto',
        lensId: 'auto',
        label: isEn ? 'Auto' : '自动',
        icon: 'sparkles',
      },
    ];
    if (containerId === null) return options;
    const reader = store.reader;
    if (!reader.exists(containerId)) return options;
    const kind = reader.kind(containerId);
    const traits = reader.traits(containerId);
    const seenModes = new Set<JsonLensMode>(['auto']);
    for (const lens of facets.query(LensFacet, kind)) {
      let mode: JsonLensMode | null = null;
      if (lens.id === 'json.block') {
        mode = 'block';
      } else if (lens.id === 'json.table') {
        if (
          lens.canRender({ reader, nodeId: containerId, kind, traits }) ||
          detectTabularKind(reader, containerId) !== null
        ) {
          mode = 'table';
        }
      } else if (lens.id === 'json.matrix') {
        if (lens.canRender({ reader, nodeId: containerId, kind, traits })) {
          mode = 'matrix';
        }
      }
      if (mode === null || seenModes.has(mode)) continue;
      seenModes.add(mode);
      const translated = i18n.t(lens.labelKey);
      const label =
        translated.length > 0 && translated !== lens.labelKey
          ? translated
          : mode === 'block'
            ? isEn
              ? 'Block'
              : '块'
            : mode === 'table'
              ? isEn
                ? 'Table'
                : '表格'
              : isEn
                ? 'Matrix'
                : '矩阵';
      const icon =
        lens.icon ??
        (mode === 'block' ? 'blocks' : mode === 'table' ? 'table' : 'grid');
      options.push({ id: mode, lensId: lens.id, label, icon });
    }
    return options;
  });

  const breadcrumbsSignal = computed<readonly BreadcrumbSegmentView[]>(() => {
    const store = storeSignal();
    revSignal();
    selectionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    const reader = store.reader;
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return [];
    const tab = getActiveTab();
    const drillRoot =
      tab.session.drillStack.canPop &&
      reader.exists(tab.session.drillStack.activeRootId)
        ? tab.session.drillStack.activeRootId
        : reader.rootId;
    const selected = resolveSelectedNodeId(selectionSignal());
    const target =
      selected !== null &&
      selected !== NONE_ID &&
      reader.exists(selected) &&
      isNodeAncestorOf(reader, drillRoot, selected)
        ? selected
        : drillRoot;
    const chain: NodeId[] = [];
    let current = target;
    let guard = 0;
    while (current !== NONE_ID && guard++ < 100_000) {
      chain.push(current);
      if (current === drillRoot) break;
      const parent = reader.parent(current);
      if (parent === NONE_ID || parent === current) break;
      current = parent;
    }
    chain.reverse();
    return chain.map((nodeId) => {
      const kind = reader.kind(nodeId);
      const isErr = kind === NodeKind.Error || isJsonError(reader, nodeId);
      const jsonObject = isJsonObject(reader, nodeId);
      const jsonArray = isJsonArray(reader, nodeId);
      const kindLabel: BreadcrumbSegmentView['kind'] = isErr
        ? 'error'
        : jsonObject
          ? 'object'
          : jsonArray
            ? 'array'
            : 'scalar';
      let label: string;
      if (nodeId === reader.rootId) {
        label = '$';
      } else {
        const parent = reader.parent(nodeId);
        if (parent !== NONE_ID && isJsonObject(reader, parent)) {
          label = '[?]';
          const pairs = mappingPairsOf(reader, parent);
          const found = pairs.find(
            (pair) => pair.valueId === nodeId || pair.keyId === nodeId,
          );
          if (found !== undefined) label = found.key;
        } else if (parent !== NONE_ID && isJsonArray(reader, parent)) {
          const kids = childIdsOf(reader, parent);
          const index = kids.indexOf(nodeId);
          label = `[${index >= 0 ? index : 0}]`;
        } else {
          label = `#${nodeId}`;
        }
      }
      const childCount = jsonObject
        ? Math.floor(reader.childCount(nodeId) / 2)
        : jsonArray
          ? reader.childCount(nodeId)
          : undefined;
      return {
        id: String(nodeId),
        label,
        kind: kindLabel,
        isDrillRoot: nodeId === drillRoot,
        ...(childCount !== undefined ? { childCount } : {}),
      };
    });
  });

  const activeTableIdSignal = computed<NodeId | null>(() => {
    const store = storeSignal();
    revSignal();
    viewStateVersionSignal();
    const selection = selectionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    const viewMode = viewModeSignal();
    const reader = store.reader;
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return null;
    const isActiveTableCandidate = (id: NodeId): boolean => {
      if (id === NONE_ID || !reader.exists(id)) return false;
      if (detectTabularKind(reader, id) === null) return false;
      const lensMode = delegatingViewState.get(id)?.lensMode;
      if (lensMode === 'block' || lensMode === 'matrix' || lensMode === 'raw') {
        return false;
      }
      if (lensMode === 'auto' || lensMode === undefined) {
        return shouldRecommendTable(reader, id) || viewMode === 'table';
      }
      return true;
    };
    if (selection?.type === 'cells' && reader.exists(selection.containerId)) {
      return selection.containerId;
    }
    const selected = resolveSelectedNodeId(selection);
    if (selected !== null && selected !== NONE_ID && reader.exists(selected)) {
      let cur = selected;
      let guard = 0;
      while (cur !== NONE_ID && guard++ < 64) {
        if (isActiveTableCandidate(cur)) return cur;
        if (cur === reader.rootId) break;
        const parent = reader.parent(cur);
        if (parent === NONE_ID || parent === cur) break;
        cur = parent;
      }
    }
    const drillRoot = getActiveTab().session.drillStack.activeRootId;
    if (isActiveTableCandidate(drillRoot)) return drillRoot;
    if (isActiveTableCandidate(reader.rootId)) return reader.rootId;
    if (viewMode === 'table') {
      let child = reader.firstChild(reader.rootId);
      while (child !== NONE_ID) {
        if (reader.exists(child) && detectTabularKind(reader, child) !== null) {
          return child;
        }
        let grand = reader.firstChild(child);
        while (grand !== NONE_ID) {
          if (
            reader.exists(grand) &&
            detectTabularKind(reader, grand) !== null
          ) {
            return grand;
          }
          grand = reader.nextSibling(grand);
        }
        child = reader.nextSibling(child);
      }
    }
    return null;
  });

  const activeTableInfoSignal = computed<ActiveTableInfo | null>(() => {
    storeSignal();
    revSignal();
    viewStateVersionSignal();
    activeTabIdSignal();
    activeSchemaSignal();
    settingsSignal();
    const tableId = activeTableIdSignal();
    if (tableId === null) return null;
    return buildTableInfo(tableId);
  });

  const shortcutsSignal = computed<readonly ShortcutEntry[]>(() => {
    return getWorkbenchShortcuts(i18n.locale());
  });

  const activeCodecIdSignal = computed<string>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return getActiveTab().session.codecId ?? JSON_CODEC_ID;
  });

  const workbenchService: WorkbenchService = {
    store: storeSignal,
    rev: revSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    activeCodecId: activeCodecIdSignal,
    loadDocumentBytes(bytes, fileName, codecId) {
      loadDocumentBytes(bytes, fileName, codecId);
    },
    exportDocumentBytes(codecId) {
      const tab = getActiveTab();
      const targetCodecId = codecId ?? tab.session.codecId ?? JSON_CODEC_ID;
      if (targetCodecId !== JSON_CODEC_ID) {
        const codec = facets
          .query(CodecFacet, NodeKind.Mapping)
          .find((entry) => entry.id === targetCodecId);
        if (codec !== undefined) {
          const text = serializeCodecToText(codec, tab.session.store.reader);
          if (text !== null) return encoder.encode(text);
        }
      }
      return encoder.encode(exportTabText(tab));
    },
    jumpToNode(nodeId) {
      revealNode(nodeId);
    },
    setViewMode(mode) {
      if (
        mode === 'tree' ||
        mode === 'table' ||
        mode === 'split' ||
        mode === 'raw'
      ) {
        setViewMode(mode);
      }
    },
  };

  function buildCommandDeps(): JsonCommandDeps {
    return {
      getStore: () => storeSignal.peek(),
      getColumnsOf: (seqId) =>
        delegatingViewState.getMatrixColumns(seqId) ?? 1,
      onOpenTypeSelector: () => openTypeSelector(),
      onOpenSearch: () => openSearch('text'),
      onOpenJsTransform: () => openJsTransformModal(),
      onCopyText: (text) => {
        internalClipboardText = text;
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {});
        }
      },
      onReadClipboard: () => internalClipboardText,
      onAdjustMatrixColumns: (store, arrayId, delta) => {
        const tx = buildMatrixStepColumnsTransaction(
          store,
          delegatingViewState,
          [arrayId],
          delta,
        );
        if (tx === null) return false;
        store.dispatch(tx);
        return true;
      },
    };
  }

  kernelCtx.provideService(FacetRegistryKey, facets);
  kernelCtx.provideService(I18nRegistryKey, i18n);
  kernelCtx.provideService(FocusStackKey, focusStack);
  kernelCtx.provideService(ThemeServiceKey, theme);
  kernelCtx.provideService(UiShellServiceKey, ui);
  kernelCtx.provideService(WorkbenchServiceKey, workbenchService);

  const initialTab = createTabRuntime({
    fileName: 'services-workbench.jsonc',
    formatLabel: formatLabelForJsonText(
      'services-workbench.jsonc',
      initialParsed.meta,
    ),
    store: initialStore,
    baselineText: DEMO_JSONC_SOURCE,
    rawSourceText: DEMO_JSONC_SOURCE,
    formatStyle: initialParsed.meta.style,
    codecMeta: initialParsed.meta,
    activeSchemaUri: initialSchemaUri,
    viewMode: 'tree',
    presetId: 'services-workbench',
    codecId: JSON_CODEC_ID,
  });
  tabRuntimes.push(initialTab);
  activeTabRuntime = initialTab;
  activeTabIdSignal.set(initialTab.session.id);
  syncActiveTabMirrors(initialTab);
  switchDocStoreService(initialTab.session.store);
  tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
  appendOutputLog(
    'document',
    'info',
    `Loaded ${initialTab.session.fileName} (${initialTab.session.formatLabel})`,
  );

  const mountedPlugin: MountedExtension = createJsonPluginExtension({
    viewState: delegatingViewState,
    getActiveSchema: () => activeSchemaSignal.peek(),
    commandDeps: buildCommandDeps(),
  }).mount(kernelCtx);

  const pluginManager = new PluginManager({
    context: kernelCtx,
    adapter: createWebPluginHostAdapter({
      builtinModules: {
        '@typetree/plugin-csv': () => import('@typetree/plugin-csv'),
        '@typetree/plugin-inspector-extras': () =>
          import('@typetree/plugin-inspector-extras'),
        '@typetree/plugin-json-stats': () => import('@typetree/plugin-json-stats'),
      },
    }),
  });
  kernelCtx.provideService(PluginManagerKey, pluginManager);

  const builtinViewBindings = new Map<string, BuiltinViewBinding>();
  const builtinContainerBadges = new Map<
    string,
    () => ViewBadgeState | undefined
  >();

  function setBuiltinViewBinding(
    viewId: string,
    binding: BuiltinViewBinding | null,
  ): void {
    if (binding === null) {
      builtinViewBindings.delete(viewId);
      return;
    }
    builtinViewBindings.set(viewId, binding);
  }

  function setBuiltinContainerBadge(
    containerId: string,
    badge: (() => ViewBadgeState | undefined) | null,
  ): void {
    if (badge === null) {
      builtinContainerBadges.delete(containerId);
      return;
    }
    builtinContainerBadges.set(containerId, badge);
  }

  const extensionHost = ensureWorkbenchExtensionHost(kernelCtx);
  const detachExtensionHost = ui.attachExtensionHost(extensionHost);
  const stopRevealView = onRevealView(kernelCtx, (viewId) => {
    setPaneCollapsed(viewId, false);
    ui.revealView(viewId);
  });
  const stopUiRevealView = ui.onRevealView((viewId) => {
    setPaneCollapsed(viewId, false);
  });

  const builtinDisposers: Disposer[] = [];
  const registerBuiltinContainer = (desc: ViewContainerDescriptor): void => {
    builtinDisposers.push(ui.registerViewContainer(desc));
  };

  registerBuiltinContainer({
    id: 'explorer',
    title: 'Explorer',
    icon: 'files',
    location: 'sidebar',
    order: 10,
  });
  registerBuiltinContainer({
    id: 'history',
    title: 'History',
    icon: 'history',
    location: 'sidebar',
    order: 20,
  });
  registerBuiltinContainer({
    id: 'extensions',
    title: 'Extensions',
    icon: 'puzzle',
    location: 'sidebar',
    order: 40,
    badge: () => {
      const override = builtinContainerBadges.get('extensions');
      if (override !== undefined) return override();
      const count = pluginManager.plugins.peek().length;
      return count > 0 ? { count, tone: 'accent' } : undefined;
    },
  });
  registerBuiltinContainer({
    id: 'inspector',
    title: 'Inspector',
    icon: 'panel-right',
    location: 'secondary',
    order: 10,
  });
  registerBuiltinContainer({
    id: 'bottom',
    title: 'Panel',
    icon: 'panel-bottom',
    location: 'bottom',
    order: 10,
  });

  const registerBuiltinView = (desc: ExtensionViewDescriptor): void => {
    builtinDisposers.push(ui.registerView(desc));
  };
  const bindBuiltinMount = (
    viewId: string,
  ): ((
    el: Parameters<ExtensionViewDescriptor['mount']>[0],
  ) => void | Disposer) => {
    return (el) =>
      builtinViewBindings
        .get(viewId)
        ?.mount?.(el as unknown as HTMLElement);
  };

  registerBuiltinView({
    id: 'explorer.editors',
    containerId: 'explorer',
    title: 'Open Editors',
    icon: 'files',
    order: 10,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['explorer.editors'] === true,
    defaultHeight: 150,
    keepAlive: true,
    mount: bindBuiltinMount('explorer.editors'),
  });
  registerBuiltinView({
    id: 'explorer.samples',
    containerId: 'explorer',
    title: 'Quick Samples & Actions',
    icon: 'blocks',
    order: 20,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['explorer.samples'] === true,
    defaultHeight: 220,
    keepAlive: true,
    mount: bindBuiltinMount('explorer.samples'),
  });
  registerBuiltinView({
    id: 'history.timeline',
    containerId: 'history',
    title: 'Timeline',
    icon: 'history',
    order: 10,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['history.timeline'] === true,
    keepAlive: true,
    mount: bindBuiltinMount('history.timeline'),
  });
  registerBuiltinView({
    id: 'extensions.list',
    containerId: 'extensions',
    title: 'Extensions',
    icon: 'puzzle',
    order: 10,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['extensions.list'] === true,
    keepAlive: true,
    mount: bindBuiltinMount('extensions.list'),
  });
  registerBuiltinView({
    id: 'inspector.node',
    containerId: 'inspector',
    title: 'Node Inspector',
    icon: 'code',
    order: 10,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['inspector.node'] === true,
    keepAlive: true,
    mount: bindBuiltinMount('inspector.node'),
  });
  registerBuiltinView({
    id: 'problems',
    containerId: 'bottom',
    title: 'Problems',
    icon: 'alert',
    order: 10,
    keepAlive: true,
    badge: () => {
      const binding = builtinViewBindings.get('problems');
      if (binding?.badge !== undefined) return binding.badge();
      const list = diagnosticsSignal.peek();
      if (list.length === 0) return undefined;
      const hasError = list.some((diag) => diag.severity === 'error');
      return { count: list.length, tone: hasError ? 'error' : 'warning' };
    },
    mount: bindBuiltinMount('problems'),
  });
  registerBuiltinView({
    id: 'output',
    containerId: 'bottom',
    title: 'Output',
    icon: 'terminal',
    order: 20,
    keepAlive: true,
    badge: () => {
      const binding = builtinViewBindings.get('output');
      return binding?.badge?.();
    },
    mount: bindBuiltinMount('output'),
  });

  ui.setSidebarWidth(persistedLayout.sidebarWidth);
  ui.setSidebarOpen(persistedLayout.sidebarOpen);
  ui.setInspectorWidth(persistedLayout.inspectorWidth);
  ui.setInspectorOpen(persistedLayout.inspectorOpen);
  ui.setBottomPanelHeight(persistedLayout.bottomPanelHeight);
  ui.setBottomPanelOpen(persistedLayout.bottomPanelOpen);
  ui.setActiveBottomViewId(persistedLayout.activeBottomViewId);
  ui.setActiveActivityId(persistedLayout.activeActivityId);

  builtinDisposers.push(...registerBuiltinEditorContextMenus());
  builtinDisposers.push(...registerBuiltinMenubarMenus());

  let layoutPersistInitialized = false;
  const stopLayoutPersist = effect(() => {
    const layout: PersistedWorkbenchLayout = {
      activeActivityId: ui.activeActivityId(),
      sidebarOpen: ui.sidebarOpen(),
      sidebarWidth: ui.sidebarWidth(),
      inspectorOpen: ui.inspectorOpen(),
      inspectorWidth: ui.inspectorWidth(),
      bottomPanelOpen: ui.bottomPanelOpen(),
      bottomPanelHeight: ui.bottomPanelHeight(),
      activeBottomViewId: ui.activeBottomViewId(),
      collapsedPanes: collapsedPanesSignal(),
    };
    if (!layoutPersistInitialized) {
      layoutPersistInitialized = true;
      return;
    }
    saveWorkbenchLayout(layout);
  });

  let previousPluginStatuses = new Map<string, string>();
  const stopPluginLogSync = effect(() => {
    const records = pluginManager.plugins();
    const nextStatuses = new Map<string, string>();
    for (const record of records) {
      const status = record.status;
      if (status === 'loading') {
        const previous = previousPluginStatuses.get(record.id);
        if (previous !== undefined) nextStatuses.set(record.id, previous);
        continue;
      }
      if (
        status === 'disabled' &&
        record.enabled &&
        previousPluginStatuses.get(record.id) === undefined
      ) {
        continue;
      }
      nextStatuses.set(record.id, status);
      const previous = previousPluginStatuses.get(record.id);
      if (previous === status) continue;
      const name =
        record.manifest.name.length > 0 ? record.manifest.name : record.id;
      const level =
        status === 'error' ? 'error' : status === 'disabled' ? 'warn' : 'info';
      const errorSuffix =
        status === 'error' &&
        record.error !== undefined &&
        record.error.length > 0
          ? `: ${record.error}`
          : '';
      appendOutputLog(
        'plugins',
        level,
        `Plugin ${name} (${record.id}): ${status}${errorSuffix}`,
      );
    }
    for (const id of previousPluginStatuses.keys()) {
      if (!nextStatuses.has(id)) {
        appendOutputLog('plugins', 'info', `Plugin ${id}: uninstalled`);
      }
    }
    previousPluginStatuses = nextStatuses;
  });

  void pluginManager.boot().catch(() => {});

  const slowPluginSignal = computed<{
    readonly id: string;
    readonly ms: number;
  } | null>(() => {
    pluginManager.plugins();
    const telemetry = pluginManager.getTelemetry();
    let slowest: { readonly id: string; readonly ms: number } | null = null;
    for (const entry of telemetry) {
      if (entry.status !== 'active' || !entry.slowPlugin) continue;
      const ms =
        typeof entry.activateMs === 'number' && Number.isFinite(entry.activateMs)
          ? entry.activateMs
          : 0;
      if (slowest === null || ms > slowest.ms) {
        slowest = { id: entry.id, ms };
      }
    }
    return slowest;
  });

  const stopSchemaValidation = effect(() => {
    const store = storeSignal();
    revSignal();
    const schema = activeSchemaSignal();
    activeTabIdSignal();
    facets.version();
    const token = ++validationToken;
    if (validationTimer !== null) {
      clearTimeout(validationTimer);
      validationTimer = null;
    }
    if (schema === null) {
      schemaDiagnosticsSignal.set([]);
      return;
    }
    const provider = facets.first(SchemaFacet, NodeKind.Mapping);
    if (provider === undefined) {
      schemaDiagnosticsSignal.set([]);
      return;
    }
    const nodeCount = fastScanSignal().nodeCount;
    const delay = nodeCount <= 5000 ? 80 : 250;
    validationTimer = setTimeout(() => {
      validationTimer = null;
      if (disposed || token !== validationToken) return;
      const currentStore = storeSignal.peek();
      const issues = provider.validate(currentStore.reader);
      const mapped = issues.map((issue) =>
        convertSchemaIssue(currentStore.reader, issue),
      );
      if (!disposed && token === validationToken) {
        schemaDiagnosticsSignal.set(mapped);
        let errorCount = 0;
        let warningCount = 0;
        for (const diag of mapped) {
          if (diag.severity === 'error') errorCount++;
          else if (diag.severity === 'warning') warningCount++;
        }
        const level =
          errorCount > 0 ? 'error' : warningCount > 0 ? 'warn' : 'info';
        const message =
          errorCount > 0
            ? `Schema validation: ${errorCount} error(s), ${warningCount} warning(s)`
            : warningCount > 0
              ? `Schema validation: ${warningCount} warning(s)`
              : 'Schema validation passed';
        appendOutputLog('schema', level, message);
      }
    }, delay);
  });

  const stopDiagnosticMapSync = effect(() => {
    const list = diagnosticsSignal();
    activeTabIdSignal();
    const next = new Map<NodeId, 'error' | 'warning'>();
    for (const diag of list) {
      if (diag.nodeId === NONE_ID) continue;
      const previous = next.get(diag.nodeId);
      if (diag.severity === 'error' || previous === undefined) {
        next.set(
          diag.nodeId,
          diag.severity === 'error' ? 'error' : 'warning',
        );
      }
    }
    const previousMap = diagnosticMapSignal.peek();
    let changed = previousMap.size !== next.size;
    if (!changed) {
      for (const [nodeId, severity] of next) {
        if (previousMap.get(nodeId) !== severity) {
          changed = true;
          break;
        }
      }
    }
    if (changed) diagnosticMapSignal.set(next);
    const activeTab = activeTabRuntime;
    if (activeTab !== null && activeTab.diagnosticCount !== list.length) {
      activeTab.diagnosticCount = list.length;
      tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    }
  });

  const stopAutoSaveEffect = effect(() => {
    storeSignal();
    revSignal();
    viewStateVersionSignal();
    activeSchemaUriSignal();
    viewModeSignal();
    activeTabIdSignal();
    tabStateVersionSignal();
    settingsSignal();
    if (!autoSaveInitialized) {
      autoSaveInitialized = true;
      return;
    }
    scheduleSessionSave();
  });

  const onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      flushSessionSave();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  void restoreSession();

  return {
    kernelCtx,
    facets,
    focusStack,
    i18n,
    ui,
    theme,
    viewState: delegatingViewState,
    get drillStack(): TableDrillStack {
      return getActiveTab().session.drillStack;
    },
    pluginManager,
    extensionHost,
    outputLog: outputLogSignal,
    availableContainerLenses: availableContainerLensesSignal,
    collapsedPanes: collapsedPanesSignal,

    store: storeSignal,
    rev: revSignal,
    viewStateVersion: viewStateVersionSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    dirty: dirtySignal,
    viewMode: viewModeSignal,
    frameMs: frameMsSignal,
    locale: i18n.locale,
    timeline: timelineSignal,
    codecMeta: codecMetaSignal,
    activeSchemaUri: activeSchemaUriSignal,
    activeSchema: activeSchemaSignal,
    diagnostics: diagnosticsSignal,
    fastDiagnostics: fastDiagnosticsSignal,
    schemaDiagnostics: schemaDiagnosticsSignal,
    diagnosticMap: diagnosticMapSignal,
    selectedPath: selectedPathSignal,
    selectionSummary: selectionSummarySignal,
    selectedSchemaType: selectedSchemaTypeSignal,
    missingRequiredKeys: missingRequiredKeysSignal,
    drillBreadcrumbs: drillBreadcrumbsSignal,

    tabs: tabsSignal,
    tabPresets: tabPresetsSignal,
    activeTabId: activeTabIdReadonlySignal,
    formatLabel: formatLabelSignal,
    drillRootId: drillRootIdSignal,
    drillLabel: drillLabelSignal,
    breadcrumbs: breadcrumbsSignal,
    activeContainerId: activeContainerIdSignal,
    activeContainerLensMode: activeContainerLensModeSignal,
    activeTableId: activeTableIdSignal,
    activeTableInfo: activeTableInfoSignal,
    slowPlugin: slowPluginSignal,

    searchOpen: searchOpenSignal,
    searchQuery: searchQuerySignal,
    searchMode: searchModeSignal,
    searchMatches: searchMatchesSignal,
    searchActiveIndex: searchActiveIndexSignal,
    searchError: searchErrorSignal,
    searchMatchIds: searchMatchIdsSignal,
    searchActiveNodeId: searchActiveNodeIdSignal,
    replaceOpen: replaceOpenSignal,
    replaceText: replaceTextSignal,
    replacePreserveType: replacePreserveTypeSignal,
    searchScope: searchScopeSignal,
    searchCaseSensitive: searchCaseSensitiveSignal,

    selectedNodeStats: selectedNodeStatsSignal,
    selectedNodeVariants: selectedNodeVariantsSignal,

    diffModalOpen: diffModalOpenSignal,
    diffBaselineText: diffBaselineTextSignal,
    diffCurrentText: diffCurrentTextSignal,
    settings: settingsSignal,
    settingsModalOpen: settingsModalOpenSignal,
    pluginManagerModalOpen: pluginManagerModalOpenSignal,
    jsTransformModalOpen: jsTransformModalOpenSignal,
    jsTransformExpression: jsTransformExpressionSignal,
    jsTransformPreview: jsTransformPreviewSignal,
    renameColumnModalState: renameColumnModalStateSignal,
    renameColumnConflictCount: renameColumnConflictCountSignal,
    shortcuts: shortcutsSignal,
    zoomPercent: zoomPercentSignal,

    lastSavedText: lastSavedTextSignal,
    lastDiffLines: lastDiffLinesSignal,

    setViewMode,
    setActiveSchemaUri,
    toggleLocale,
    setFrameMs,
    selectNode,
    setSelection,
    loadJsoncText,
    resetDemo: () =>
      loadJsoncText(DEMO_JSONC_SOURCE, 'services-workbench.jsonc'),
    newDocument: () => loadJsoncText('{\n  \n}\n', 'untitled.json'),
    exportPatchedText,
    savePatchedDocument,
    saveFile,
    formatDocument,
    minifyDocument,
    applyRawSourceText,
    formatCurrentDocument: formatDocument,
    minifyCurrentDocument: minifyDocument,
    jumpHistory,
    jumpToNode,
    jumpToFirstDiagnostic,
    revealNode,
    drillInto,
    jumpDrill,
    exitDrill,
    selectBreadcrumb,
    toggleFold,
    foldAll,
    unfoldAll,

    selectTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    duplicateTab,
    copyTabPath,
    newTab,
    openPresetInTab,
    loadDocumentBytes,
    openFile,
    openDroppedFiles,

    openSearch,
    closeSearch,
    setSearchQuery,
    setSearchMode,
    stepSearchMatch,
    openReplace,
    setReplaceOpen,
    toggleReplaceOpen,
    setReplaceText,
    setReplacePreserveType,
    setSearchScope,
    setSearchCaseSensitive,
    replaceCurrentMatch,
    replaceAllMatches,

    setSelectedContainerLensMode: (mode) => {
      const containerId = activeContainerIdSignal.peek();
      if (containerId === null) return;
      delegatingViewState.setLensMode(containerId, mode);
    },
    getActiveTableInfo,
    setTableFilter,
    toggleTableColumnHidden,
    moveTableColumn,
    resetTableColumnWidths,
    setTableColumnWidth,
    autoFitTableColumn,
    cycleTableColumnAgg,
    toggleTableSummaryRow,
    setTableSort,
    commitTableSort,
    clearTableSort,
    insertTableRow,
    exportActiveTable,
    getExtraRowProperties,
    promoteExtraProperty,

    resolveSchemaForNode,
    activeSchemaHasWidgets,
    inferSchemaColumns,
    switchSelectedNodeType,
    switchSelectedVariant,
    applyDiagnosticQuickFix,
    getDocumentColors,

    editScalar,
    commitWidgetScalar,
    repairErrorNode,
    openRepairErrorModal,
    insertMissingRequiredKey,
    openTypeSelector,
    openPasteModal,
    openJsTransformModal,
    closeJsTransformModal,
    setJsTransformExpression,
    runJsTransformDryRun,
    applyJsTransform,
    openRenameColumnModal,
    closeRenameColumnModal,
    previewRenameColumnKey,
    applyRenameColumn,
    openExtraPopoverMenu,
    openCommandPalette,
    getFileMenuActions,
    getCommanderItems,
    buildEditorContextMenuContext,
    resolveEditorContextMenu,
    getNodeContextMenu,

    appendOutputLog,
    clearOutputLog,
    setPaneCollapsed,
    setBuiltinViewBinding,
    setBuiltinContainerBadge,

    openDiffModal,
    closeDiffModal,
    revertToBaseline,
    openSettingsModal,
    closeSettingsModal,
    updateSettings,
    resetSettings,
    openPluginManagerModal,
    closePluginManagerModal,
    openShortcutsModal,

    setZoomPercent,
    registerViewportActions,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,

    copySelection,
    pasteFromText,
    copyTableTsv,
    pasteTableTsv,

    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (validationTimer !== null) {
        clearTimeout(validationTimer);
        validationTimer = null;
      }
      if (autoSaveTimer !== null) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      stopSchemaValidation();
      stopDiagnosticMapSync();
      stopAutoSaveEffect();
      stopLayoutPersist();
      stopPluginLogSync();
      detachExtensionHost();
      stopRevealView();
      stopUiRevealView();
      for (const release of builtinDisposers.splice(0)) release();
      builtinViewBindings.clear();
      builtinContainerBadges.clear();
      for (const tab of tabRuntimes.slice()) {
        disposeTabRuntime(tab);
      }
      tabRuntimes.length = 0;
      activeTabRuntime = null;
      facadeListeners.clear();
      mountedPlugin.dispose();
      pluginManager.dispose();
      if (docStoreDisposer !== null) {
        const release = docStoreDisposer;
        docStoreDisposer = null;
        release();
      }
      for (const release of i18nAppDisposers) release();
      viewportActions = null;
    },
  };
}
