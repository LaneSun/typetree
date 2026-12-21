import { Context, type Disposer } from '@typetree/kernel';
import { appLogoUrl } from './assets/app-logo.js';
import {
  DocStore,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  FacetRegistry,
  FocusLayer,
  FocusStack,
  I18nRegistry,
  NONE_ID,
  NodeKind,
  Prec,
  ScalarSubKind,
  computed,
  effect,
  signal,
  triviaEntriesEqual,
  type DocChangeEvent,
  type DocReader,
  type KeyInternTable,
  type NodeId,
  type ReadonlySignal,
  type SemanticSelection,
  type SerializedSubtree,
  type SetScalarStep,
  type SpliceChildrenStep,
  type Step,
  type Transaction,
  type TriviaEntry,
  type TriviaSlot,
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
  PluginHostKey,
  SchemaFacet,
  TableExporterFacet,
  TransformFacet,
  WorkbenchServiceKey,
  createKeymapDispatcher,
  encodeCodecDocument,
  ensureWorkbenchExtensionHost,
  onRevealView,
  type CodecPlugin,
  type CommandContext,
  type CommandDefinition,
  type ExtensionMenuItemDescriptor,
  type ExtensionViewDescriptor,
  type KeymapDispatcher,
  type KeymapBinding,
  type MountedExtension,
  type SchemaValidationIssue,
  type TransformPlugin,
  type ViewBadgeState,
  type ViewContainerDescriptor,
  type WorkbenchExtensionHost,
  type WorkbenchService,
  type DynamicSchemaRegistration,
  type FrameMetricSample,
  type OpenDocumentOptions,
  type TableExporterContribution,
} from '@typetree/plugin-sdk';
import {
  DuplicateKeyIndex,
  JSON_I18N_EN,
  JSON_I18N_ZH,
  TYPE_SELECTOR_ITEMS,
  TableDrillStack,
  allocJsonKeySubtree,
  attachViewStateToStore,
  buildAddTableColumnTransaction,
  buildClearTransaction,
  buildClipboardPayload,
  buildCommitTableSortTransaction,
  buildDefaultSkeletonFromSchema,
  buildDeleteSelectionTransaction,
  buildDeleteTableColumnTransaction,
  buildDiscreteRowDeleteTransaction,
  buildDuplicateSelectionTransaction,
  buildDuplicateTableRowsTransaction,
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
  buildProjectedTableModel,
  buildQuickInsertTransaction,
  buildRenameColumnTransaction,
  buildRepairErrorNodeTransaction as buildRepairSyntaxErrorTransaction,
  buildReplaceMatchesTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  buildSwitchTypeTransaction,
  buildToggleBooleanTransaction,
  buildSetNodeCommentTransaction,
  buildVariantSwitchTransaction,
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
  findCatalogSchemaByUri,
  formatJsonDocument,
  getExtraRowEntries,
  getMissingRequiredKeys,
  getSchemaCatalog,
  hideTableColumn,
  inferTableColumnsFromSchema,
  isJsonArray,
  isJsonError,
  isJsonObject,
  jsonCommentSyntax,
  mappingPairsOf,
  matchCatalogSchemaByFilename,
  minifyJsonDocument,
  onSchemaCatalogChange,
  parseJsoncWithMeta,
  patchJsonDocument,
  promoteExtraColumn,
  queryJsonPath,
  readJsonKey,
  registerRuntimeSchema,
  reorderTableColumns,
  resolveJsonCommentTargets,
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
  BUILTIN_DEV_INDEX_URL,
  PluginManager,
  PluginManagerKey,
  createElectronPluginHostAdapter,
  createWebPluginHostAdapter,
  type ElectronHostPluginsBridge,
  type PluginIndexEntry,
} from '@typetree/plugin-manager';
import {
  createUiShellService,
  ThemeServiceKey,
  UiShellServiceKey,
  type AnchorRect,
  type BreadcrumbSegmentView,
  type BreadcrumbSiblingView,
  type CommanderItem,
  type ContextMenuItem,
  type FileMenuAction,
  type ResolvedMenuEntry,
  type ResolvedMenuItem,
  type ThemeService,
  type TimelineItemView,
  type UiShellServiceWithState,
  type WorkbenchTabView,
} from '@typetree/ui-shell';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  MAX_SESSION_SOURCE_CHARS,
  applySettingsToDocument,
  buildShortcutsCatalog,
  createRecentFilesStore,
  createWorkspaceSessionStore,
  downloadBytesFile,
  downloadTextFile,
  indentStringFromSetting,
  isBinaryFile,
  loadWorkbenchLayout,
  loadWorkbenchSettings,
  openFilesFromHostPaths,
  openFilesWithPicker,
  readPickedFileFromHandle,
  resolvePlatformHost,
  saveFileWithPicker,
  saveWorkbenchLayout,
  saveWorkbenchSettings,
  type CodecFilterDescriptor,
  type PersistedTabSnapshot,
  type PersistedWorkbenchLayout,
  type PersistedWorkspaceSnapshot,
  type PickedFile,
  type PlatformFileFingerprint,
  type PlatformHost,
  type RecentFileEntry,
  type ShortcutEntry,
  type WorkbenchSettings,
} from './workspace/index.js';

export type WorkbenchViewMode = 'tree' | 'table' | 'split' | 'raw';
export type SearchMode = 'text' | 'regex' | 'jsonpath';
export type SearchScope = 'all' | 'keys' | 'values';
export type TableExportFormat = string;

export interface RecommendedPluginInfo {
  readonly fileName: string;
  readonly extension: string;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly indexUrl: string;
  readonly installedDisabled?: boolean;
}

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
  filePath?: string;
  diskFingerprint?: PlatformFileFingerprint | null;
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
  readonly filterColKey?: string;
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
  readonly comments?: {
    readonly leadingTargetId: NodeId;
    readonly trailingTargetId: NodeId;
    readonly danglingTargetId: NodeId;
    readonly leadingText: string;
    readonly trailingText: string;
    readonly danglingText: string;
    readonly hasLeading: boolean;
    readonly hasTrailing: boolean;
    readonly hasDangling: boolean;
    readonly isContainer: boolean;
  };
}

export interface ViewportActions {
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly zoomReset: () => void;
  readonly zoomFit: () => void;
  readonly scrollToNode: (nodeId: NodeId) => void;
  readonly resetMeasurer: () => void;
  readonly selectRawRange?: (start: number, end: number) => void;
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

export interface PendingCloseConfirm {
  readonly tabIds: readonly string[];
  readonly titles: readonly string[];
  readonly closeWindow?: boolean;
}

export interface DocumentOutlineItem {
  readonly nodeId: NodeId;
  readonly path: string;
  readonly label: string;
  readonly kind: 'object' | 'array' | 'scalar' | 'error';
  readonly depth: number;
  readonly parentId: NodeId | null;
  readonly hasChildren: boolean;
  readonly childCount?: number;
}

export interface RawSearchMatch {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly preview: string;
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
  'toolbar.save': '保存',
  'toolbar.command': '命令面板',
  'json.editLeadingComment': '添加 / 编辑注释',
  'json.editInlineComment': '添加 / 编辑行内注释',
  'json.removeComment': '删除注释',
  'view.toggleComments': '视图：切换显示注释',
  'file.new': '新建',
  'file.open': '打开',
  'file.paste': '粘贴 JSONC',
  'file.save': '保存',
  'file.format': '格式化 JSON',
  'file.minify': '压缩 JSON',
  'timeline.empty': '暂无历史记录',
  'selection.none': '未选择',
  'workbench.cmd.file.new': '新建文档',
  'workbench.cmd.file.open': '打开文件',
  'workbench.cmd.file.save': '保存',
  'workbench.cmd.file.saveAs': '另存为',
  'workbench.cmd.file.saveAll': '全部保存',
  'workbench.cmd.file.closeTab': '关闭标签页',
  'workbench.cmd.file.newFromClipboard': '从剪贴板新建',
  'workbench.cmd.edit.undo': '撤销',
  'workbench.cmd.edit.redo': '重做',
  'workbench.cmd.find.open': '查找',
  'workbench.cmd.find.replace': '查找并替换',
  'workbench.cmd.find.next': '查找下一个',
  'workbench.cmd.find.prev': '查找上一个',
  'workbench.cmd.problems.next': '下一个问题',
  'workbench.cmd.problems.prev': '上一个问题',
  'workbench.cmd.commandPalette': '命令面板',
  'workbench.cmd.view.toggleSidebar': '切换侧边栏',
  'workbench.cmd.view.toggleInspector': '切换检查器',
  'workbench.cmd.view.toggleBottomPanel': '切换底部面板',
  'workbench.cmd.view.settings': '设置',
  'workbench.cmd.view.plugins': '扩展',
  'workbench.cmd.view.diff': '查看更改',
  'workbench.cmd.view.zoomIn': '放大',
  'workbench.cmd.view.zoomOut': '缩小',
  'workbench.cmd.view.zoomReset': '重置缩放',
  'workbench.cmd.tab.next': '下一个标签页',
  'workbench.cmd.tab.prev': '上一个标签页',
  'workbench.cmd.tab.selectIndex': '选择标签页',
  'workbench.cmd.help.shortcuts': '键盘快捷键',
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
  'toolbar.save': 'Save',
  'toolbar.command': 'Command Palette',
  'json.editLeadingComment': 'Add / Edit Comment',
  'json.editInlineComment': 'Add / Edit Inline Comment',
  'json.removeComment': 'Remove Comment',
  'view.toggleComments': 'View: Toggle Comments',
  'file.new': 'New',
  'file.open': 'Open',
  'file.paste': 'Paste JSONC',
  'file.save': 'Save',
  'file.format': 'Format JSON',
  'file.minify': 'Minify JSON',
  'timeline.empty': 'No history yet',
  'selection.none': 'No selection',
  'workbench.cmd.file.new': 'New Document',
  'workbench.cmd.file.open': 'Open File',
  'workbench.cmd.file.save': 'Save',
  'workbench.cmd.file.saveAs': 'Save As',
  'workbench.cmd.file.saveAll': 'Save All',
  'workbench.cmd.file.closeTab': 'Close Tab',
  'workbench.cmd.file.newFromClipboard': 'New from Clipboard',
  'workbench.cmd.edit.undo': 'Undo',
  'workbench.cmd.edit.redo': 'Redo',
  'workbench.cmd.find.open': 'Find',
  'workbench.cmd.find.replace': 'Find and Replace',
  'workbench.cmd.find.next': 'Find Next',
  'workbench.cmd.find.prev': 'Find Previous',
  'workbench.cmd.problems.next': 'Next Problem',
  'workbench.cmd.problems.prev': 'Previous Problem',
  'workbench.cmd.commandPalette': 'Command Palette',
  'workbench.cmd.view.toggleSidebar': 'Toggle Sidebar',
  'workbench.cmd.view.toggleInspector': 'Toggle Inspector',
  'workbench.cmd.view.toggleBottomPanel': 'Toggle Bottom Panel',
  'workbench.cmd.view.settings': 'Settings',
  'workbench.cmd.view.plugins': 'Extensions',
  'workbench.cmd.view.diff': 'Review Changes',
  'workbench.cmd.view.zoomIn': 'Zoom In',
  'workbench.cmd.view.zoomOut': 'Zoom Out',
  'workbench.cmd.view.zoomReset': 'Reset Zoom',
  'workbench.cmd.tab.next': 'Next Tab',
  'workbench.cmd.tab.prev': 'Previous Tab',
  'workbench.cmd.tab.selectIndex': 'Select Tab',
  'workbench.cmd.help.shortcuts': 'Keyboard Shortcuts',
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

type CommanderCategoryKey =
  | 'file'
  | 'edit'
  | 'view'
  | 'tools'
  | 'table'
  | 'navigation'
  | 'extensions';

const COMMANDER_CATEGORY_EN: Readonly<Record<CommanderCategoryKey, string>> = {
  file: 'File',
  edit: 'Edit',
  view: 'View',
  tools: 'Tools',
  table: 'Table',
  navigation: 'Navigation',
  extensions: 'Extensions',
};

const COMMANDER_CATEGORY_ZH: Readonly<Record<CommanderCategoryKey, string>> = {
  file: '文件',
  edit: '编辑',
  view: '视图',
  tools: '工具',
  table: '表格',
  navigation: '导航',
  extensions: '扩展',
};

function normalizeCommanderCategory(
  category: string | undefined,
  commandId: string,
  isEn: boolean,
): string {
  const trimmed = (category ?? '').trim();
  const lower = trimmed.toLowerCase();
  const localized = (key: CommanderCategoryKey): string =>
    isEn ? COMMANDER_CATEGORY_EN[key] : COMMANDER_CATEGORY_ZH[key];
  if (trimmed.length === 0) return localized('extensions');
  if (lower === 'json') {
    if (commandId.startsWith('json.nav.')) return localized('navigation');
    if (
      commandId.startsWith('json.matrix.') ||
      commandId === 'json.edit.restructRows'
    ) {
      return localized('table');
    }
    if (commandId === 'json.ui.jsTransform') return localized('tools');
    if (
      commandId.startsWith('json.edit.') ||
      commandId.startsWith('json.insert.') ||
      commandId.startsWith('json.clipboard.') ||
      commandId.startsWith('json.history.')
    ) {
      return localized('edit');
    }
    return localized('edit');
  }
  switch (lower) {
    case 'search':
      return localized('navigation');
    case 'workspace':
    case 'view':
    case 'schema':
      return localized('view');
    case 'presets':
    case '预设':
    case 'file':
      return localized('file');
    case 'matrix':
    case 'table':
      return localized('table');
    case 'transform':
    case 'tools':
      return localized('tools');
    case 'edit':
      return localized('edit');
    case 'navigation':
    case 'nav':
      return localized('navigation');
    case 'plugin':
    case 'plugins':
    case 'extensions':
      return localized('extensions');
    case 'csv':
      return localized('table');
    case 'stats':
    case 'inspector':
      return localized('view');
    case 'dev fixtures':
      return localized('extensions');
    /* c8 ignore next 2 */
    default:
      break;
  }
  return localized('extensions');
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
  externalChangeState: 'none' | 'changed' | 'removed';
  watchDisposer: Disposer | null;
  rawDraftText: string | null;
  rawDraftDirtySignal: WritableSignal<boolean>;
  duplicateKeyIndex: DuplicateKeyIndex;
  duplicateKeyUnsub: Disposer | null;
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
  readonly filePath?: string;
  readonly diskFingerprint?: PlatformFileFingerprint | null;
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

function findFirstTabularNode(
  reader: DocReader,
  rootId: NodeId,
): NodeId | null {
  if (rootId === NONE_ID || !reader.exists(rootId)) return null;
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  let visited = 0;
  while (stack.length > 0 && visited < 5000) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    visited += 1;
    if (detectTabularKind(reader, id) !== null) return id;
    let child = reader.firstChild(id);
    const children: NodeId[] = [];
    while (child !== NONE_ID) {
      children.push(child);
      child = reader.nextSibling(child);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const next = children[i];
      if (next !== undefined) stack.push(next);
    }
  }
  return null;
}

function isWorkbenchViewMode(value: string): value is WorkbenchViewMode {
  return (
    value === 'tree' ||
    value === 'table' ||
    value === 'split' ||
    value === 'raw'
  );
}

const BUILTIN_VIEW_BINDING_ALIASES: ReadonlyMap<string, string> = new Map([
  ['problems', 'bottom.problems'],
  ['output', 'bottom.output'],
  ['history.timeline', 'explorer.history'],
]);

function canonicalBuiltinViewId(viewId: string): string {
  return BUILTIN_VIEW_BINDING_ALIASES.get(viewId) ?? viewId;
}

function localizeSchemaDiagnostic(
  diagnostic: UnifiedDiagnostic,
  isEn: boolean,
): UnifiedDiagnostic {
  let message: string;
  if (diagnostic.missingKey !== undefined) {
    message = isEn
      ? `Missing required property "${diagnostic.missingKey}"`
      : `缺少必填属性 "${diagnostic.missingKey}"`;
  } else if (diagnostic.additionalKey !== undefined) {
    message = isEn
      ? `Unexpected additional property "${diagnostic.additionalKey}"`
      : `不允许的额外属性 "${diagnostic.additionalKey}"`;
  } else if (diagnostic.expectedType !== undefined) {
    message = isEn
      ? `Expected type ${diagnostic.expectedType}`
      : `类型不匹配：期望 ${diagnostic.expectedType}`;
  } else if (diagnostic.allowedValues !== undefined) {
    message = isEn
      ? 'Value must be one of the allowed values'
      : '值必须是允许的枚举项之一';
  } else {
    message = diagnostic.message;
  }
  return message === diagnostic.message
    ? diagnostic
    : { ...diagnostic, message };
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
        ...(trivia.dangling !== undefined ? { dangling: trivia.dangling } : {}),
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

const lineStartsCache = new WeakMap<Uint8Array, Uint32Array>();

function getLineStarts(sourceBytes: Uint8Array): Uint32Array {
  const cached = lineStartsCache.get(sourceBytes);
  if (cached !== undefined) return cached;
  let lineCount = 1;
  for (let i = 0; i < sourceBytes.length; i++) {
    if (sourceBytes[i] === 0x0a) lineCount++;
  }
  const starts = new Uint32Array(lineCount);
  starts[0] = 0;
  let next = 1;
  for (let i = 0; i < sourceBytes.length; i++) {
    if (sourceBytes[i] === 0x0a) {
      starts[next++] = i + 1;
    }
  }
  lineStartsCache.set(sourceBytes, starts);
  return starts;
}

export function computeLineColForOffset(
  sourceBytes: Uint8Array,
  byteOffset: number,
): { readonly line: number; readonly column: number } | undefined {
  if (!Number.isFinite(byteOffset)) return undefined;
  const limit = Math.min(Math.max(0, Math.trunc(byteOffset)), sourceBytes.length);
  const starts = getLineStarts(sourceBytes);
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if ((starts[mid] ?? 0) <= limit) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const lineStart = starts[low] ?? 0;
  let column = 1;
  for (let i = lineStart; i < limit; i++) {
    const byte = sourceBytes[i];
    if (byte === undefined) break;
    if ((byte & 0xc0) !== 0x80) column++;
  }
  return { line: low + 1, column };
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

function encodeCodecToBytesSync(
  codec: CodecPlugin,
  reader: DocReader,
): Uint8Array | null {
  const normalize = (value: unknown): Uint8Array | undefined => {
    if (value instanceof Uint8Array) return value;
    if (typeof value === 'string') return encoder.encode(value);
    return undefined;
  };
  const isPromiseLike = (value: unknown): boolean =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { readonly then?: unknown }).then === 'function';
  if (typeof codec.encode === 'function') {
    const raw: unknown = codec.encode(reader);
    if (isPromiseLike(raw)) return null;
    const encoded = normalize(raw);
    if (encoded !== undefined) return encoded;
  }
  if (typeof codec.formatDocument === 'function') {
    const formatted = normalize(codec.formatDocument(reader));
    if (formatted !== undefined) return formatted;
  }
  const legacy = codec as CodecPlugin & {
    readonly serialize?: (input: DocReader) => unknown;
  };
  if (typeof legacy.serialize === 'function') {
    const raw: unknown = legacy.serialize(reader);
    if (isPromiseLike(raw)) return null;
    const serialized = normalize(raw);
    if (serialized !== undefined) return serialized;
  }
  if (typeof codec.printSubtree === 'function') {
    const printed = normalize(codec.printSubtree(reader, reader.rootId));
    if (printed !== undefined) return printed;
  }
  return null;
}

function codecSniffScore(
  codec: CodecPlugin,
  bytes: Uint8Array,
  fileName?: string,
): number {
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
    const score = codec.detect(bytes, fileName);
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
  readonly platformHost: PlatformHost;
  readonly isDesktop: boolean;
  readonly windowMaximized: ReadonlySignal<boolean>;
  readonly windowFocused: ReadonlySignal<boolean>;
  minimizeWindow(): void;
  toggleMaximizeWindow(): void;
  closeWindow(): void;
  readonly keymapDispatcher: KeymapDispatcher;
  readonly viewState: JsonViewStateStore;
  readonly drillStack: TableDrillStack;
  readonly pluginManager: PluginManager;
  readonly extensionHost: WorkbenchExtensionHost;
  readonly supportedExtensions: ReadonlySignal<readonly string[]>;
  readonly tableExporters: ReadonlySignal<readonly TableExporterContribution[]>;
  readonly recommendedPlugin: ReadonlySignal<RecommendedPluginInfo | null>;
  readonly extensionsRequestedTab: ReadonlySignal<
    'installed' | 'discover' | 'sources'
  >;
  readonly extensionsRequestedTabNonce: ReadonlySignal<number>;
  readonly extensionsHighlightPluginId: ReadonlySignal<string | null>;
  readonly outputLog: ReadonlySignal<readonly WorkbenchOutputEntry[]>;
  readonly availableContainerLenses: ReadonlySignal<
    readonly ContainerLensOption[]
  >;
  readonly collapsedPanes: ReadonlySignal<Readonly<Record<string, boolean>>>;
  readonly splitPaneRatio: ReadonlySignal<number>;

  readonly store: ReadonlySignal<DocStore>;
  readonly rev: ReadonlySignal<number>;
  readonly viewStateVersion: ReadonlySignal<number>;
  readonly selection: ReadonlySignal<SemanticSelection | null>;
  readonly fileName: ReadonlySignal<string>;
  readonly activeFilePath: ReadonlySignal<string | null>;
  readonly activeTabExternalChange: ReadonlySignal<
    'none' | 'changed' | 'removed'
  >;
  readonly rawDraftDirty: ReadonlySignal<boolean>;
  readonly rawDraftText: ReadonlySignal<string | null>;
  readonly dirty: ReadonlySignal<boolean>;
  readonly hasOpenDocument: ReadonlySignal<boolean>;
  readonly hasComments: ReadonlySignal<boolean>;
  readonly viewMode: ReadonlySignal<WorkbenchViewMode>;
  readonly frameMs: ReadonlySignal<number>;
  readonly locale: ReadonlySignal<string>;
  readonly timeline: ReadonlySignal<readonly TimelineItemView[]>;
  readonly codecMeta: ReadonlySignal<JsonCodecMetadata>;
  readonly activeSchemaUri: ReadonlySignal<string | null>;
  readonly activeSchema: ReadonlySignal<Record<string, unknown> | null>;
  readonly schemaCatalog: ReadonlySignal<readonly JsonSchemaBinding[]>;
  readonly recentFiles: ReadonlySignal<readonly RecentFileEntry[]>;
  readonly pendingCloseConfirm: ReadonlySignal<PendingCloseConfirm | null>;
  readonly documentOutline: ReadonlySignal<readonly DocumentOutlineItem[]>;
  readonly diagnostics: ReadonlySignal<readonly UnifiedDiagnostic[]>;
  readonly fastDiagnostics: ReadonlySignal<readonly UnifiedDiagnostic[]>;
  readonly schemaDiagnostics: ReadonlySignal<readonly UnifiedDiagnostic[]>;
  readonly errorCount: ReadonlySignal<number>;
  readonly warningCount: ReadonlySignal<number>;
  readonly diagnosticMap: ReadonlySignal<ReadonlyMap<NodeId, 'error' | 'warning'>>;
  readonly selectedPath: ReadonlySignal<string>;
  readonly selectionSummary: ReadonlySignal<string>;
  readonly selectedSchemaType: ReadonlySignal<EvaluatedJsonType | null>;
  readonly missingRequiredKeys: ReadonlySignal<readonly string[]>;
  readonly drillBreadcrumbs: ReadonlySignal<
    readonly { readonly nodeId: NodeId; readonly label: string }[]
  >;

  readonly tabs: ReadonlySignal<readonly WorkbenchTabView[]>;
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
  readonly searchTruncated: ReadonlySignal<boolean>;
  readonly rawSearchMatches: ReadonlySignal<readonly RawSearchMatch[]>;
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
  readonly jsTransformModalOpen: ReadonlySignal<boolean>;
  readonly jsTransformExpression: ReadonlySignal<string>;
  readonly jsTransformPreview: ReadonlySignal<JsTransformDryRunResult | null>;
  readonly renameColumnModalState: ReadonlySignal<RenameColumnModalState | null>;
  readonly renameColumnConflictCount: ReadonlySignal<number>;
  readonly shortcuts: ReadonlySignal<readonly ShortcutEntry[]>;
  readonly zoomPercent: ReadonlySignal<number>;

  // Last saved output (inspectable)
  readonly lastSavedText: ReadonlySignal<string>;
  readonly lastDiffLines: ReadonlySignal<number>;

  // Actions
  setViewMode(mode: WorkbenchViewMode): void;
  setActiveSchemaUri(uri: string | null): void;
  toggleLocale(): void;
  toggleTheme(): void;
  setFrameMs(ms: number): void;
  selectNode(nodeId: NodeId | null): void;
  setSelection(sel: SemanticSelection | null): void;
  loadJsoncText(text: string, name?: string): void;
  resetDemo(): void;
  newDocument(): void;
  newFromText(text: string, fileName?: string): boolean;
  newFromClipboard(): Promise<void>;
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
  jumpToNextProblem(): void;
  jumpToPreviousProblem(): void;
  jumpTimelineBaseline(): void;
  diffTimelineEntry(rev: number): void;
  revealNode(nodeId: NodeId): void;
  drillInto(nodeId: NodeId, label: string): void;
  jumpDrill(index: number): void;
  exitDrill(): void;
  selectBreadcrumb(segmentId: string): void;
  getBreadcrumbSiblings(segmentId: string): readonly BreadcrumbSiblingView[];
  selectBreadcrumbSibling(segmentId: string, siblingId: string): void;
  toggleFold(nodeId: NodeId, recursive?: boolean): void;
  foldAll(minDepth?: number): void;
  unfoldAll(): void;
  setRawDraft(text: string | null): void;
  isDuplicateKey(nodeId: NodeId): boolean;

  // Multi-tab and file actions
  selectTab(tabId: string): void;
  closeTab(tabId: string): void;
  closeOtherTabs(tabId: string): void;
  closeAllTabs(): void;
  requestCloseTab(id: string): void;
  requestCloseOtherTabs(keepId: string): void;
  requestCloseAllTabs(): void;
  confirmCloseSave(): Promise<void>;
  confirmCloseDiscard(): void;
  cancelCloseConfirm(): void;
  duplicateTab(tabId: string): void;
  copyTabPath(tabId: string): void;
  newTab(): void;
  loadDocumentBytes(name: string, bytes: Uint8Array, codecId?: string): void;
  loadDocumentBytes(bytes: Uint8Array, name?: string, codecId?: string): void;
  openFile(): Promise<void>;
  openFilesFromPaths(paths: readonly string[]): Promise<void>;
  openDroppedFiles(files: readonly PickedFile[]): void;
  openRecentFile(id: string): Promise<boolean>;
  removeRecentFile(id: string): void;
  clearRecentFiles(): void;
  saveTab(tabId: string): Promise<boolean>;
  saveAll(): Promise<boolean>;
  requestCloseTabsToRight(tabId: string): void;
  requestCloseSavedTabs(): void;
  reorderTab(fromId: string, toId: string, position?: 'before' | 'after'): void;
  revealTabInFolder(tabId: string): Promise<void>;
  reloadActiveTabFromDisk(): Promise<boolean>;
  openExternalChangeDiff(): Promise<void>;
  dismissExternalChange(): void;
  onTabClosed(cb: (tabId: string) => void): Disposer;
  setSplitPaneRatio(ratio: number): void;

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
  reorderTableColumn(tableId: NodeId, colKey: string, toIndex: number): void;
  resetTableColumnWidths(tableId: NodeId): void;
  setTableColumnWidth(tableId: NodeId, colKey: string, width: number): void;
  autoFitTableColumn(tableId: NodeId, colKey: string): void;
  cycleTableColumnAgg(tableId: NodeId, colKey: string): void;
  toggleTableSummaryRow(tableId: NodeId): void;
  setTableSort(tableId: NodeId, colKey: string, dir: 'asc' | 'desc'): void;
  commitTableSort(tableId: NodeId): void;
  clearTableSort(tableId: NodeId): void;
  insertTableRow(tableId: NodeId): void;
  insertTableRowAbove(tableId: NodeId, rowId?: NodeId): void;
  insertTableRowBelow(tableId: NodeId, rowId?: NodeId): void;
  duplicateSelectedTableRows(tableId: NodeId): void;
  deleteSelectedTableRows(tableId: NodeId): void;
  addTableColumn(tableId: NodeId, colKey: string, defaultValue?: unknown): boolean;
  deleteTableColumn(tableId: NodeId, colKey: string): boolean;
  setTableColumnFilter(
    tableId: NodeId,
    colKey: string | undefined,
    query: string,
  ): void;
  exportActiveTable(formatOrId: string): void;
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
  setNodeComment(
    nodeId: NodeId,
    slot: TriviaSlot,
    plainText: string,
    opts?: { readonly direct?: boolean },
  ): boolean;
  toggleCommentExpanded(ownerNodeId: NodeId, placement: TriviaSlot): boolean;
  toggleShowComments(): void;
  registerCommentEditorOpener(
    fn: ((nodeId: NodeId, slot: TriviaSlot) => void) | null,
  ): Disposer;
  commitWidgetScalar(nodeId: NodeId, nextValue: unknown): void;
  repairErrorNode(nodeId: NodeId, replacementJson: string): boolean;
  repairSyntaxError(nodeId: NodeId, replacementJson: string): boolean;
  openRepairErrorModal(nodeId: NodeId): void;
  insertMissingRequiredKey(mappingId: NodeId, key: string): void;
  openTypeSelector(anchor?: AnchorRect | null): void;
  openPasteModal(): void;
  openLoadSchemaModal(): void;
  openSchemaPicker(): void;
  loadSchemaFromText(name: string, text: string): boolean;
  openAboutModal(): void;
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
    commentCtx?: {
      readonly ownerNodeId: NodeId;
      readonly placement: TriviaSlot;
      readonly isTruncated: boolean;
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
  openExtensionsSidebar(
    tab?: 'installed' | 'discover' | 'sources',
    highlightPluginId?: string | null,
  ): void;
  installRecommendedPlugin(): Promise<boolean>;
  dismissRecommendedPlugin(): void;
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
  cutSelection(): boolean;
  pasteFromText(text: string): boolean;
  pasteFromClipboard(): Promise<boolean>;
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
  options?: { readonly platformHost?: PlatformHost },
): JsonWorkbenchState {
  const platformHost = options?.platformHost ?? resolvePlatformHost();
  const isDesktop = platformHost.isDesktop;
  const windowMaximizedSignal = signal<boolean>(false);
  const windowFocusedSignal = signal<boolean>(true);
  const isMacPlatform = (): boolean =>
    /mac|darwin|iphone|ipad|ipod/i.test(platformHost.platform);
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
  const collapsedPanesSignal = ui.collapsedPanes;
  const splitPaneRatioSignal = signal<number>(persistedLayout.splitPaneRatio);

  const emptyParsed = parseJsonText('{}');
  const emptyDocStore = emptyParsed.store;
  const emptyDrillStack = new TableDrillStack(NONE_ID, '$');

  const schemaCatalogVersionSignal = signal<number>(0);
  const stopCatalogSync = onSchemaCatalogChange(() => {
    schemaCatalogVersionSignal.set(schemaCatalogVersionSignal.peek() + 1);
  });
  const schemaCatalogSignal = computed<readonly JsonSchemaBinding[]>(() => {
    schemaCatalogVersionSignal();
    return getSchemaCatalog();
  });

  const recentFilesStore = createRecentFilesStore();
  const recentFilesSignal = signal<readonly RecentFileEntry[]>(
    recentFilesStore.load(),
  );
  const pendingCloseConfirmSignal = signal<PendingCloseConfirm | null>(null);

  const storeSignal = signal<DocStore>(emptyDocStore);
  const codecMetaSignal = signal<JsonCodecMetadata>(emptyParsed.meta);
  const fileNameSignal = signal<string>('');
  const viewModeSignal = signal<WorkbenchViewMode>('tree');
  const frameMsSignal = signal<number>(0);
  const timelineSignal = signal<readonly TimelineItemView[]>([]);
  const viewStateVersionSignal = signal<number>(0);
  const drillVersionSignal = signal<number>(0);
  const tabStateVersionSignal = signal<number>(0);
  const duplicateIndexVersionSignal = signal<number>(0);
  const activeTabIdSignal = signal<string>('');
  const activeSchemaUriSignal = signal<string | null>(null);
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
  const lastSavedTextSignal = signal<string>('');
  const lastDiffLinesSignal = signal<number>(0);

  const outputLogSignal = signal<readonly WorkbenchOutputEntry[]>([]);
  let outputLogSeq = 0;
  const diffModalOpenSignal = computed<boolean>(
    () => ui.internal.modal()?.id === 'dirty-span-diff',
  );
  const diffBaselineTextSignal = signal<string>('');
  const diffCurrentTextSignal = signal<string>('');
  const settingsModalOpenSignal = signal<boolean>(false);
  const jsTransformModalOpenSignal = signal<boolean>(false);
  const jsTransformExpressionSignal = signal<string>(
    'typeof v === "number" ? v * 2 : v',
  );
  const jsTransformPreviewSignal = signal<JsTransformDryRunResult | null>(null);
  const renameColumnModalStateSignal = signal<RenameColumnModalState | null>(null);
  const renameColumnConflictCountSignal = signal<number>(0);
  const zoomPercentSignal = signal<number>(100);
  const recommendedPluginSignal = signal<RecommendedPluginInfo | null>(null);
  const extensionsRequestedTabSignal = signal<
    'installed' | 'discover' | 'sources'
  >('installed');
  const extensionsRequestedTabNonceSignal = signal<number>(0);
  const extensionsHighlightPluginIdSignal = signal<string | null>(null);
  let pendingRecommendedFiles: PickedFile[] = [];

  const activeCodecsSignal = computed<readonly CodecPlugin[]>(() => {
    facets.version();
    return facets.queryGlobal(CodecFacet);
  });

  const supportedExtensionsSignal = computed<readonly string[]>(() => {
    const seen = new Set<string>();
    const extensions: string[] = [];
    for (const codec of activeCodecsSignal()) {
      for (const raw of codec.extensions) {
        const ext = normalizeExtensionToken(raw);
        if (ext.length === 0 || seen.has(ext)) continue;
        seen.add(ext);
        extensions.push(ext);
      }
    }
    return extensions;
  });

  const tableExportersSignal = computed<readonly TableExporterContribution[]>(
    () => {
      facets.version();
      return [...facets.queryGlobal(TableExporterFacet)].sort(
        (a, b) =>
          (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
      );
    },
  );

  function normalizeExtensionToken(raw: string): string {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length === 0) return '';
    return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
  }

  function extractFileExtension(fileName: string): string {
    const slash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
    const basename = (
      slash >= 0 ? fileName.slice(slash + 1) : fileName
    ).toLowerCase();
    const dot = basename.lastIndexOf('.');
    if (dot < 0) return '';
    if (dot === 0 && basename.indexOf('.', 1) === -1) return '';
    return basename.slice(dot);
  }

  function getActiveCodecFilterDescriptors(): readonly CodecFilterDescriptor[] {
    return activeCodecsSignal.peek().map((codec) => ({
      id: codec.id,
      name: codec.name,
      extensions: codec.extensions,
      mimeTypes: codec.mimeTypes,
      ...(codec.binary !== undefined ? { binary: codec.binary } : {}),
    }));
  }

  function getActiveBinaryCodecExtensions(): ReadonlySet<string> {
    const extensions = new Set<string>();
    for (const codec of activeCodecsSignal.peek()) {
      if (codec.binary !== true) continue;
      for (const raw of codec.extensions) {
        const ext = normalizeExtensionToken(raw);
        if (ext.length > 0) extensions.add(ext);
      }
    }
    return extensions;
  }

  const activeSchemaSignal = computed<Record<string, unknown> | null>(() => {
    schemaCatalogVersionSignal();
    const uri = activeSchemaUriSignal();
    if (uri === null) return null;
    return findCatalogSchemaByUri(uri)?.schema ?? null;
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
  let commentEditorOpener: ((nodeId: NodeId, slot: TriviaSlot) => void) | null =
    null;
  let commentEditorOpenerToken = 0;
  let internalClipboardText = '';
  let pendingCloseTargetTabIds: readonly string[] = [];
  let lastProblemIndex = -1;
  const frameMetricListeners = new Set<(sample: FrameMetricSample) => void>();
  const tabClosedListeners = new Set<(tabId: string) => void>();

  const hasOpenDocumentSignal = computed<boolean>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime !== null;
  });
  const loc = (en: string, zh: string): (() => string) => () =>
    i18n.locale().toLowerCase().startsWith('en') ? en : zh;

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
    isCommentExpanded(nodeId: NodeId, placement: TriviaSlot): boolean {
      return (
        activeTabRuntime?.session.viewState.isCommentExpanded?.(
          nodeId,
          placement,
        ) ?? false
      );
    },
    setCommentExpanded(
      nodeId: NodeId,
      placement: TriviaSlot,
      expanded: boolean,
    ): void {
      activeTabRuntime?.session.viewState.setCommentExpanded?.(
        nodeId,
        placement,
        expanded,
      );
    },
    toggleCommentExpanded(nodeId: NodeId, placement: TriviaSlot): boolean {
      return (
        activeTabRuntime?.session.viewState.toggleCommentExpanded?.(
          nodeId,
          placement,
        ) ?? false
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
    ui.setPaneCollapsed(viewId, collapsed);
  }

  function markInteracted(): void {
    userInteracted = true;
  }

  function notifyFacadeListeners(): void {
    for (const listener of Array.from(facadeListeners)) {
      listener();
    }
  }

  function createDocStoreFromParsed(parsed: {
    readonly tape: Uint32Array;
    readonly rootId: NodeId;
    readonly sourceBytes: Uint8Array;
    readonly keys: KeyInternTable;
    readonly auxBytes?: Uint8Array;
    readonly trivia?: ReadonlyMap<NodeId, TriviaEntry>;
  }): DocStore {
    return new DocStore({
      tape: parsed.tape,
      rootId: parsed.rootId,
      sourceBytes: parsed.sourceBytes,
      keys: parsed.keys,
      ...(parsed.auxBytes !== undefined ? { auxBytes: parsed.auxBytes } : {}),
      ...(parsed.trivia !== undefined ? { initialTrivia: parsed.trivia } : {}),
    });
  }

  function parseJsonText(text: string): {
    readonly store: DocStore;
    readonly meta: JsonCodecMetadata;
    readonly style: JsonFormatStyle;
  } {
    const bytes = encoder.encode(text);
    const parsed = parseJsoncWithMeta(bytes);
    const store = createDocStoreFromParsed(parsed);
    return { store, meta: parsed.meta, style: parsed.meta.style };
  }

  function resolveAutoSchemaUri(
    reader: DocReader,
    fileName: string,
  ): string | null {
    const docUri = detectDocumentSchemaUri(reader);
    if (docUri !== undefined && findCatalogSchemaByUri(docUri) !== undefined) {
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
    return (
      tab.historySignatureSignal() !== tab.savedSignatureSignal() ||
      tab.rawDraftDirtySignal()
    );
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
    if (tab.duplicateKeyUnsub !== null) {
      const previous = tab.duplicateKeyUnsub;
      tab.duplicateKeyUnsub = null;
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
    tab.duplicateKeyUnsub = tab.duplicateKeyIndex.attach(session.store);
    tab.storeUnsub = session.store.subscribe((ev) => {
      handleTabStoreEvent(tab, ev);
      if (activeTabRuntime === tab) {
        duplicateIndexVersionSignal.set(
          duplicateIndexVersionSignal.peek() + 1,
        );
      }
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

  function disposeTabRuntime(tab: TabRuntime, notifyClose = false): void {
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
    if (tab.duplicateKeyUnsub !== null) {
      const unsubscribe = tab.duplicateKeyUnsub;
      tab.duplicateKeyUnsub = null;
      unsubscribe();
    }
    if (tab.watchDisposer !== null) {
      const disposeWatch = tab.watchDisposer;
      tab.watchDisposer = null;
      try {
        disposeWatch();
      } catch {
        // Ignore watcher teardown failures.
      }
    }
    if (notifyClose) {
      const tabId = tab.session.id;
      for (const listener of Array.from(tabClosedListeners)) {
        try {
          listener(tabId);
        } catch {
          // A tab-closed subscriber must not break teardown.
        }
      }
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
      ...(init.filePath !== undefined ? { filePath: init.filePath } : {}),
      ...(init.diskFingerprint !== undefined
        ? { diskFingerprint: init.diskFingerprint }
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
      externalChangeState: 'none',
      watchDisposer: null,
      rawDraftText: null,
      rawDraftDirtySignal: signal(false),
      duplicateKeyIndex: new DuplicateKeyIndex(),
      duplicateKeyUnsub: null,
    };
    bindTabRuntime(tab);
    if (tab.session.filePath !== undefined && tab.session.filePath.length > 0) {
      attachTabWatcher(tab);
    }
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

  function clearActiveTabToEmpty(): void {
    activeTabRuntime = null;
    activeTabIdSignal.set('');
    storeSignal.set(emptyDocStore);
    codecMetaSignal.set(emptyParsed.meta);
    fileNameSignal.set('');
    activeSchemaUriSignal.set(null);
    viewModeSignal.set('tree');
    timelineSignal.set([]);
    drillBreadcrumbsSignal.set([]);
    viewStateVersionSignal.set(0);
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    searchOpenSignal.set(false);
    closeDiffModal();
    switchDocStoreService(emptyDocStore);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    notifyFacadeListeners();
    flushSessionSave();
  }

  function closeTabsByIds(targetIds: readonly string[]): void {
    const targetSet = new Set(targetIds);
    if (targetSet.size === 0) return;
    const original = tabRuntimes.slice();
    const closing = original.filter((entry) => targetSet.has(entry.session.id));
    if (closing.length === 0) return;
    markInteracted();
    const active = activeTabRuntime;
    const activeWasClosed =
      active !== null && targetSet.has(active.session.id);
    const activeIndex = active !== null ? original.indexOf(active) : -1;
    for (const entry of closing) {
      disposeTabRuntime(entry, true);
    }
    for (let i = tabRuntimes.length - 1; i >= 0; i--) {
      const entry = tabRuntimes[i];
      if (entry !== undefined && targetSet.has(entry.session.id)) {
        tabRuntimes.splice(i, 1);
      }
    }
    if (tabRuntimes.length === 0) {
      clearActiveTabToEmpty();
      return;
    }
    if (activeWasClosed) {
      let next: TabRuntime | undefined;
      for (let i = activeIndex + 1; i < original.length; i++) {
        const candidate = original[i];
        if (candidate !== undefined && !targetSet.has(candidate.session.id)) {
          next = candidate;
          break;
        }
      }
      if (next === undefined) {
        for (let i = activeIndex - 1; i >= 0; i--) {
          const candidate = original[i];
          if (candidate !== undefined && !targetSet.has(candidate.session.id)) {
            next = candidate;
            break;
          }
        }
      }
      const fallback = next ?? tabRuntimes[0];
      if (fallback !== undefined) {
        activateTabRuntime(fallback);
        return;
      }
      clearActiveTabToEmpty();
      return;
    }
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    flushSessionSave();
  }

  function closeTab(tabId: string): void {
    closeTabsByIds([tabId]);
  }

  function closeOtherTabs(tabId: string): void {
    const target = tabRuntimes.find((entry) => entry.session.id === tabId);
    if (target === undefined) return;
    markInteracted();
    for (const entry of tabRuntimes.slice()) {
      if (entry !== target) disposeTabRuntime(entry, true);
    }
    tabRuntimes.length = 0;
    tabRuntimes.push(target);
    activateTabRuntime(target);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function closeAllTabs(): void {
    closeTabsByIds(tabRuntimes.map((entry) => entry.session.id));
  }

  function requestCloseTabsInternal(targetIds: readonly string[]): void {
    const idSet = new Set(targetIds);
    const targets = tabRuntimes.filter((entry) =>
      idSet.has(entry.session.id),
    );
    if (targets.length === 0) return;
    const dirtyTabs = targets.filter((entry) => isTabDirty(entry));
    if (dirtyTabs.length === 0) {
      closeTabsByIds(targets.map((entry) => entry.session.id));
      return;
    }
    pendingCloseTargetTabIds = targets.map((entry) => entry.session.id);
    pendingCloseConfirmSignal.set({
      tabIds: dirtyTabs.map((entry) => entry.session.id),
      titles: dirtyTabs.map((entry) => entry.session.fileName),
    });
  }

  function requestCloseTab(id: string): void {
    requestCloseTabsInternal([id]);
  }

  function requestCloseOtherTabs(keepId: string): void {
    requestCloseTabsInternal(
      tabRuntimes
        .filter((entry) => entry.session.id !== keepId)
        .map((entry) => entry.session.id),
    );
  }

  function requestCloseAllTabs(): void {
    requestCloseTabsInternal(tabRuntimes.map((entry) => entry.session.id));
  }

  function requestCloseTabsToRight(tabId: string): void {
    const index = tabRuntimes.findIndex((entry) => entry.session.id === tabId);
    if (index < 0) return;
    requestCloseTabsInternal(
      tabRuntimes.slice(index + 1).map((entry) => entry.session.id),
    );
  }

  function requestCloseSavedTabs(): void {
    closeTabsByIds(
      tabRuntimes
        .filter((entry) => !isTabDirty(entry))
        .map((entry) => entry.session.id),
    );
  }

  function reorderTab(
    fromId: string,
    toId: string,
    position: 'before' | 'after' = 'before',
  ): void {
    if (fromId === toId) return;
    const fromIndex = tabRuntimes.findIndex(
      (entry) => entry.session.id === fromId,
    );
    if (fromIndex < 0) return;
    const moving = tabRuntimes[fromIndex];
    if (moving === undefined) return;
    tabRuntimes.splice(fromIndex, 1);
    const targetIndex = tabRuntimes.findIndex(
      (entry) => entry.session.id === toId,
    );
    if (targetIndex < 0) {
      tabRuntimes.splice(fromIndex, 0, moving);
      return;
    }
    const insertIndex = position === 'after' ? targetIndex + 1 : targetIndex;
    tabRuntimes.splice(insertIndex, 0, moving);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  async function revealTabInFolder(tabId: string): Promise<void> {
    const tab = tabRuntimes.find((entry) => entry.session.id === tabId);
    if (tab === undefined) return;
    const filePath = tab.session.filePath;
    if (!platformHost.isDesktop || filePath === undefined || filePath.length === 0) {
      return;
    }
    try {
      await platformHost.shell.revealInFolder(filePath);
    } catch {
      // Reveal failures are non-fatal.
    }
  }

  function onTabClosed(cb: (tabId: string) => void): Disposer {
    tabClosedListeners.add(cb);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      tabClosedListeners.delete(cb);
    };
  }

  async function confirmCloseSave(): Promise<void> {
    const pending = pendingCloseConfirmSignal.peek();
    const targets = pendingCloseTargetTabIds;
    if (pending === null) return;
    const shouldCloseWindow = pending.closeWindow === true;
    for (const tabId of pending.tabIds) {
      const tab = tabRuntimes.find((entry) => entry.session.id === tabId);
      if (tab === undefined) continue;
      if (!isTabDirty(tab)) continue;
      const saved = await saveTabRuntime(tab, false);
      if (!saved) {
        pendingCloseConfirmSignal.set(null);
        pendingCloseTargetTabIds = [];
        if (shouldCloseWindow) {
          void Promise.resolve(
            platformHost.window.confirmClose(false),
          ).catch(() => {});
        }
        return;
      }
    }
    pendingCloseConfirmSignal.set(null);
    pendingCloseTargetTabIds = [];
    if (shouldCloseWindow) {
      flushSessionSave();
      void Promise.resolve(platformHost.window.confirmClose(true)).catch(
        () => {},
      );
      return;
    }
    closeTabsByIds(targets);
  }

  function confirmCloseDiscard(): void {
    const shouldCloseWindow =
      pendingCloseConfirmSignal.peek()?.closeWindow === true;
    const targets = pendingCloseTargetTabIds;
    pendingCloseConfirmSignal.set(null);
    pendingCloseTargetTabIds = [];
    if (shouldCloseWindow) {
      flushSessionSave();
      void Promise.resolve(platformHost.window.confirmClose(true)).catch(
        () => {},
      );
      return;
    }
    closeTabsByIds(targets);
  }

  function cancelCloseConfirm(): void {
    const shouldCloseWindow =
      pendingCloseConfirmSignal.peek()?.closeWindow === true;
    pendingCloseConfirmSignal.set(null);
    pendingCloseTargetTabIds = [];
    if (shouldCloseWindow) {
      void Promise.resolve(platformHost.window.confirmClose(false)).catch(
        () => {},
      );
    }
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
        .queryGlobal(CodecFacet)
        .find((entry) => entry.id === codecId);
      if (codec !== undefined) {
        try {
          const bytes = encoder.encode(text);
          const parsedCodec = codec.parse(bytes);
          const store = createDocStoreFromParsed(parsedCodec);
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

  function isReusableEmptyTab(tab: TabRuntime): boolean {
    if (tab.session.fileName !== 'untitled.json') return false;
    if (
      tab.session.filePath !== undefined ||
      tab.session.fileHandle !== undefined
    ) {
      return false;
    }
    if (isTabDirty(tab) || tab.rawDraftDirtySignal.peek()) return false;
    const trimmed = tab.session.baselineText.replace(/\s+/g, '');
    if (trimmed !== '{}') return false;
    const reader = tab.session.store.reader;
    return (
      reader.exists(reader.rootId) && reader.childCount(reader.rootId) === 0
    );
  }

  function findTabByFilePath(filePath: string): TabRuntime | undefined {
    return tabRuntimes.find((tab) => tab.session.filePath === filePath);
  }

  function contributesClaimExtension(
    contributions: readonly string[] | undefined,
    ext: string,
  ): boolean {
    if (contributions === undefined) return false;
    const needle = normalizeExtensionToken(ext);
    if (needle.length === 0) return false;
    const bare = needle.slice(1);
    for (const raw of contributions) {
      const token = raw.trim().toLowerCase();
      if (token.length === 0) continue;
      if (normalizeExtensionToken(token) === needle || token === bare) {
        return true;
      }
    }
    return false;
  }

  function findPluginRecommendationForExtension(
    ext: string,
    fileName: string,
  ): RecommendedPluginInfo | null {
    if (ext.length === 0) return null;
    const needle = normalizeExtensionToken(ext);
    if (needle.length === 0) return null;
    const installed = pluginManager.plugins.peek();
    for (const record of installed) {
      if (record.enabled) continue;
      const contributes = record.manifest.contributes;
      if (
        contributesClaimExtension(contributes?.fileExtensions, needle) ||
        contributesClaimExtension(contributes?.codecs, needle)
      ) {
        return {
          fileName,
          extension: needle,
          pluginId: record.id,
          pluginName: record.manifest.name,
          indexUrl: '',
          installedDisabled: true,
        };
      }
    }
    for (const index of pluginManager.indexes.peek()) {
      const entries: readonly PluginIndexEntry[] = index.plugins;
      for (const entry of entries) {
        if (
          !contributesClaimExtension(entry.contributes?.fileExtensions, needle) &&
          !contributesClaimExtension(entry.contributes?.codecs, needle)
        ) {
          continue;
        }
        const installedRecord = installed.find(
          (record) => record.id === entry.id,
        );
        const installedDisabled =
          installedRecord !== undefined && !installedRecord.enabled;
        return {
          fileName,
          extension: needle,
          pluginId: entry.id,
          pluginName: entry.name,
          indexUrl: index.url,
          ...(installedDisabled ? { installedDisabled: true } : {}),
        };
      }
    }
    return null;
  }

  function codecMatchesExtension(codec: CodecPlugin, lowerName: string): boolean {
    for (const raw of codec.extensions) {
      const ext = normalizeExtensionToken(raw);
      if (ext.length > 0 && lowerName.endsWith(ext)) return true;
    }
    return false;
  }

  function findMatchingCodec(
    codecs: readonly CodecPlugin[],
    name: string,
    bytes: Uint8Array,
    explicitCodecId?: string,
  ): CodecPlugin | undefined {
    if (explicitCodecId !== undefined) {
      return codecs.find((codec) => codec.id === explicitCodecId);
    }
    const ext = extractFileExtension(name);
    const lower = name.toLowerCase();
    const jsonCodec = codecs.find((codec) => codec.id === JSON_CODEC_ID);
    for (const codec of codecs) {
      if (codec.id === JSON_CODEC_ID) continue;
      if (codecMatchesExtension(codec, lower)) return codec;
    }
    if (jsonCodec !== undefined && codecMatchesExtension(jsonCodec, lower)) {
      return jsonCodec;
    }
    if (
      ext.length > 0 &&
      findPluginRecommendationForExtension(ext, name) !== null
    ) {
      return undefined;
    }
    for (const codec of codecs) {
      if (codec.id === JSON_CODEC_ID) continue;
      if (codecSniffScore(codec, bytes, name) >= 0.5) return codec;
    }
    if (
      jsonCodec !== undefined &&
      codecSniffScore(jsonCodec, bytes, name) >= 0.5
    ) {
      return jsonCodec;
    }
    return undefined;
  }

  function parseBytesToTabInit(
    name: string,
    bytes: Uint8Array,
    codecId?: string,
  ): CreateTabInit | null {
    const codecs = facets.queryGlobal(CodecFacet);
    const matched = findMatchingCodec(codecs, name, bytes, codecId);
    if (matched === undefined) return null;
    const lower = name.toLowerCase();
    if (matched.id !== JSON_CODEC_ID) {
      let parsed: ReturnType<CodecPlugin['parse']>;
      try {
        parsed = matched.parse(bytes);
      } catch {
        return null;
      }
      const nextStore = createDocStoreFromParsed(parsed);
      const rawText = decoder.decode(bytes);
      const style = sniffJsonStyle(rawText);
      const meta: JsonCodecMetadata = {
        style,
        diagnostics: parsed.diagnostics,
        duplicateKeys: [],
        errorNodeIds: [],
      };
      const fileInfo = matched.resolveFileInfo?.(name);
      const firstExt = matched.extensions[0]?.replace(/^\./, '').toUpperCase();
      const formatLabel =
        fileInfo?.formatLabel ??
        (matched.badgeLabel !== undefined && matched.badgeLabel.length > 0
          ? matched.badgeLabel
          : firstExt || 'DATA');
      return {
        fileName: name,
        formatLabel,
        store: nextStore,
        baselineText: rawText,
        rawSourceText: rawText,
        formatStyle: style,
        codecMeta: meta,
        activeSchemaUri: null,
        viewMode: matched.defaultViewMode ?? 'tree',
        codecId: matched.id,
      };
    }

    const parsed = parseJsoncWithMeta(bytes);
    const nextStore = createDocStoreFromParsed(parsed);
    const rawText = decoder.decode(bytes);
    const formatLabel =
      lower.endsWith('.jsonc') || parsed.meta.style.hasComments
        ? 'JSONC'
        : 'JSON';
    return {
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

  function loadBytesIntoWorkbench(
    name: string,
    bytes: Uint8Array,
    codecId?: string,
    options?: {
      readonly handle?: FileSystemFileHandle;
      readonly fromRestore?: boolean;
      readonly forceNew?: boolean;
      readonly filePath?: string;
      readonly diskFingerprint?: PlatformFileFingerprint | null;
    },
  ): TabRuntime | null {
    const init = parseBytesToTabInit(name, bytes, codecId);
    if (init === null) return null;
    const active = activeTabRuntime;
    if (
      options?.forceNew !== true &&
      active !== null &&
      isReusableEmptyTab(active)
    ) {
      const index = tabRuntimes.indexOf(active);
      disposeTabRuntime(active);
      if (index >= 0) tabRuntimes.splice(index, 1);
      if (activeTabRuntime === active) activeTabRuntime = null;
      const replacement = createTabRuntime({
        ...init,
        id: active.session.id,
        ...(options?.handle !== undefined
          ? { fileHandle: options.handle }
          : {}),
        ...(options?.filePath !== undefined
          ? { filePath: options.filePath }
          : {}),
        ...(options?.diskFingerprint !== undefined
          ? { diskFingerprint: options.diskFingerprint }
          : {}),
      });
      if (index >= 0) {
        tabRuntimes.splice(index, 0, replacement);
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
      ...(options?.filePath !== undefined
        ? { filePath: options.filePath }
        : {}),
      ...(options?.diskFingerprint !== undefined
        ? { diskFingerprint: options.diskFingerprint }
        : {}),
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

  function recordRecentTab(tab: TabRuntime, text?: string): void {
    const content = text ?? exportTabText(tab);
    const next = recentFilesStore.record({
      fileName: tab.session.fileName,
      formatLabel: tab.session.formatLabel,
      byteSize: encoder.encode(content).byteLength,
      codecId: tab.session.codecId,
      schemaUri: tab.session.activeSchemaUri,
      ...(tab.session.fileHandle !== undefined
        ? { handle: tab.session.fileHandle }
        : {}),
      ...(tab.session.filePath !== undefined
        ? { filePath: tab.session.filePath }
        : {}),
      text: content,
    });
    recentFilesSignal.set(next);
  }

  function bytesForPicked(file: PickedFile): Uint8Array {
    return file.bytes.byteLength > 0 || file.text.length === 0
      ? file.bytes
      : encoder.encode(file.text);
  }

  function notifyBinaryFileRejected(fileName: string): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.notify(
      isEn
        ? `Cannot open binary file "${fileName}"`
        : `无法打开二进制文件 "${fileName}"`,
      { hue: 'red' },
    );
  }

  function handleUnmatchedPickedFile(file: PickedFile): void {
    const ext = extractFileExtension(file.name);
    const rec = findPluginRecommendationForExtension(ext, file.name);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    if (rec !== null) {
      const current = recommendedPluginSignal.peek();
      const key = `${file.name}:${file.bytes.byteLength}`;
      if (current === null || current.pluginId !== rec.pluginId) {
        pendingRecommendedFiles = [file];
      } else if (
        !pendingRecommendedFiles.some(
          (pending) =>
            `${pending.name}:${pending.bytes.byteLength}` === key,
        )
      ) {
        pendingRecommendedFiles = [...pendingRecommendedFiles, file];
      }
      recommendedPluginSignal.set(rec);
      openExtensionsSidebar(
        rec.installedDisabled === true ? 'installed' : 'discover',
        rec.pluginId,
      );
      const pluginName =
        rec.pluginName.length > 0 ? rec.pluginName : rec.pluginId;
      const fileLabel = ext || file.name;
      const message = isEn
        ? `${fileLabel} files can be opened with ${pluginName}`
        : `可使用 ${pluginName} 打开 ${fileLabel} 文件`;
      const actionLabel =
        rec.installedDisabled === true
          ? isEn
            ? 'Enable & Open'
            : '启用并打开'
          : isEn
            ? 'Install & Open'
            : '安装并打开';
      ui.notify(message, {
        hue: 'cyan',
        actionLabel,
        onAction: () => {
          void installRecommendedPlugin();
        },
      });
      return;
    }
    const label = ext || file.name;
    ui.notify(
      isEn
        ? `Unsupported file type "${label}" — no active format plugin handles it`
        : `暂不支持的文件类型 "${label}"：当前没有已启用的格式插件支持此格式`,
      { hue: 'amber' },
    );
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
    const pickedFiles = await openFilesWithPicker(platformHost, {
      codecs: getActiveCodecFilterDescriptors(),
      locale: i18n.locale.peek(),
    });
    if (disposed || pickedFiles.length === 0) return;
    let last: TabRuntime | null = null;
    for (const picked of pickedFiles) {
      const bytes = bytesForPicked(picked);
      if (isBinaryFile(picked.name, bytes, getActiveBinaryCodecExtensions())) {
        notifyBinaryFileRejected(picked.name);
        continue;
      }
      if (picked.filePath !== undefined && picked.filePath.length > 0) {
        const existing = findTabByFilePath(picked.filePath);
        if (existing !== undefined) {
          activateTabRuntime(existing);
          last = existing;
          continue;
        }
      }
      const opened = loadBytesIntoWorkbench(picked.name, bytes, undefined, {
        ...(picked.handle !== undefined ? { handle: picked.handle } : {}),
        ...(picked.filePath !== undefined ? { filePath: picked.filePath } : {}),
        ...(picked.diskFingerprint !== undefined
          ? { diskFingerprint: picked.diskFingerprint }
          : {}),
      });
      if (opened !== null) {
        recordRecentTab(opened, picked.text);
        last = opened;
      } else {
        handleUnmatchedPickedFile(picked);
      }
    }
    if (last !== null && activeTabRuntime !== last) {
      activateTabRuntime(last);
    }
  }

  function openDroppedFiles(files: readonly PickedFile[]): void {
    if (files.length === 0) return;
    markInteracted();
    let last: TabRuntime | null = null;
    let openedCount = 0;
    for (const file of files) {
      const bytes = bytesForPicked(file);
      if (isBinaryFile(file.name, bytes, getActiveBinaryCodecExtensions())) {
        notifyBinaryFileRejected(file.name);
        continue;
      }
      if (file.filePath !== undefined && file.filePath.length > 0) {
        const existing = findTabByFilePath(file.filePath);
        if (existing !== undefined) {
          activateTabRuntime(existing);
          last = existing;
          continue;
        }
      }
      const opened = loadBytesIntoWorkbench(file.name, bytes, undefined, {
        ...(file.handle !== undefined ? { handle: file.handle } : {}),
        ...(file.filePath !== undefined ? { filePath: file.filePath } : {}),
        ...(file.diskFingerprint !== undefined
          ? { diskFingerprint: file.diskFingerprint }
          : {}),
      });
      if (opened !== null) {
        openedCount++;
        recordRecentTab(opened, file.text);
        last = opened;
      } else {
        handleUnmatchedPickedFile(file);
      }
    }
    if (last !== null && activeTabRuntime !== last) {
      activateTabRuntime(last);
    }
    if (openedCount > 0) {
      const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
      ui.notify(
        isEn
          ? `Opened ${openedCount} file${openedCount === 1 ? '' : 's'}`
          : `已打开 ${openedCount} 个文件`,
        { hue: 'cyan' },
      );
    }
  }

  async function openFilesFromPaths(paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    const toOpen: string[] = [];
    for (const path of paths) {
      const existing = findTabByFilePath(path);
      if (existing !== undefined) {
        activateTabRuntime(existing);
      } else {
        toOpen.push(path);
      }
    }
    if (toOpen.length === 0) return;
    const picked = await openFilesFromHostPaths(
      platformHost,
      toOpen,
      getActiveBinaryCodecExtensions(),
    );
    if (disposed || picked.length === 0) return;
    openDroppedFiles(picked);
  }

  async function openRecentFile(id: string): Promise<boolean> {
    const entry = recentFilesSignal.peek().find((item) => item.id === id);
    if (entry === undefined) return false;
    if (
      platformHost.isDesktop &&
      entry.filePath !== undefined &&
      entry.filePath.length > 0
    ) {
      const existing = findTabByFilePath(entry.filePath);
      if (existing !== undefined) {
        activateTabRuntime(existing);
        return true;
      }
      const picked = await openFilesFromHostPaths(
        platformHost,
        [entry.filePath],
        getActiveBinaryCodecExtensions(),
      );
      if (disposed) return false;
      const file = picked[0];
      if (file !== undefined) {
        const bytes = bytesForPicked(file);
        if (isBinaryFile(file.name, bytes, getActiveBinaryCodecExtensions())) {
          notifyBinaryFileRejected(file.name);
          return false;
        }
        const opened = loadBytesIntoWorkbench(
          file.name,
          bytes,
          entry.codecId,
          {
            ...(file.filePath !== undefined ? { filePath: file.filePath } : {}),
            ...(file.diskFingerprint !== undefined
              ? { diskFingerprint: file.diskFingerprint }
              : {}),
          },
        );
        if (opened !== null) {
          recordRecentTab(opened, file.text);
          return true;
        }
        handleUnmatchedPickedFile(file);
        return false;
      }
    }
    if (entry.hasHandle) {
      try {
        const handle = await recentFilesStore.getHandle(id);
        if (disposed) return false;
        if (handle !== null) {
          const picked = await readPickedFileFromHandle(handle);
          if (disposed) return false;
          if (picked !== null) {
            const bytes = bytesForPicked(picked);
            if (isBinaryFile(picked.name, bytes, getActiveBinaryCodecExtensions())) {
              notifyBinaryFileRejected(picked.name);
              return false;
            }
            const opened = loadBytesIntoWorkbench(
              picked.name,
              bytes,
              entry.codecId,
              { handle: picked.handle ?? handle },
            );
            if (opened !== null) {
              recordRecentTab(opened, picked.text);
              return true;
            }
            handleUnmatchedPickedFile(picked);
            return false;
          }
        }
      } catch {
        // Fall through to the cached text fallback.
      }
    }
    const cached = recentFilesStore.getCachedText(id);
    if (cached !== null) {
      if (disposed) return false;
      const cachedBytes = encoder.encode(cached);
      const opened = loadBytesIntoWorkbench(
        entry.fileName,
        cachedBytes,
        entry.codecId,
      );
      if (opened !== null) {
        recordRecentTab(opened, cached);
        return true;
      }
      handleUnmatchedPickedFile({
        name: entry.fileName,
        text: cached,
        bytes: cachedBytes,
      });
      return false;
    }
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.notify(
      isEn
        ? `Unable to reopen "${entry.fileName}". Please open it from disk.`
        : `无法重新打开 "${entry.fileName}"，请从磁盘重新选择文件。`,
      { hue: 'amber' },
    );
    return false;
  }

  function removeRecentFile(id: string): void {
    recentFilesSignal.set(recentFilesStore.remove(id));
  }

  function clearRecentFiles(): void {
    recentFilesSignal.set(recentFilesStore.clear());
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
    if (activeTabRuntime === null) {
      const fileName = name ?? 'untitled.json';
      const parsed = parseJsonText(text);
      const schemaUri = resolveAutoSchemaUri(
        parsed.store.reader,
        fileName,
      );
      const tab = createTabRuntime({
        fileName,
        formatLabel: formatLabelForJsonText(fileName, parsed.meta),
        store: parsed.store,
        baselineText: text,
        rawSourceText: text,
        formatStyle: parsed.style,
        codecMeta: parsed.meta,
        activeSchemaUri: schemaUri,
        viewMode: 'tree',
        codecId: JSON_CODEC_ID,
      });
      tabRuntimes.push(tab);
      activateTabRuntime(tab);
      appendOutputLog(
        'document',
        'info',
        `Loaded ${tab.session.fileName} (${tab.session.formatLabel})`,
      );
      return;
    }
    const tab = activeTabRuntime;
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
    if (tab.overrideText !== null) return tab.overrideText;
    const codecId = session.codecId;
    if (codecId !== undefined && codecId !== JSON_CODEC_ID) {
      const codec = facets
        .queryGlobal(CodecFacet)
        .find((entry) => entry.id === codecId);
      if (codec !== undefined) {
        let encoded: Uint8Array | null = null;
        try {
          encoded = encodeCodecToBytesSync(codec, session.store.reader);
        } catch {
          encoded = null;
        }
        if (encoded !== null) return decoder.decode(encoded);
      }
      throw new Error(
        `Codec "${codecId}" is unavailable; cannot save "${session.fileName}" safely`,
      );
    }
    return decoder.decode(
      patchJsonDocument(session.store.reader, session.formatStyle),
    );
  }

  function exportPatchedText(): string {
    return activeTabRuntime !== null ? exportTabText(activeTabRuntime) : '';
  }

  function savePatchedDocument(): {
    readonly text: string;
    readonly changedLines: number;
  } {
    const tab = activeTabRuntime;
    if (tab === null) return { text: '', changedLines: 0 };
    markInteracted();
    const text = exportTabText(tab);
    const before = tab.session.baselineText;
    const changedLines = countChangedLines(before, text);
    tab.session.baselineText = text;
    markTabSaved(tab);
    tab.session.updatedAt = Date.now();
    lastSavedTextSignal.set(text);
    lastDiffLinesSignal.set(changedLines);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.notify(
      isEn
        ? `Saved ${tab.session.fileName} (${changedLines} ${changedLines === 1 ? 'line' : 'lines'} changed)`
        : `已保存 ${tab.session.fileName}（改动 ${changedLines} 行）`,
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

  function attachTabWatcher(tab: TabRuntime): void {
    if (tab.watchDisposer !== null) {
      const previous = tab.watchDisposer;
      tab.watchDisposer = null;
      try {
        previous();
      } catch {
        // Ignore watcher teardown failures.
      }
    }
    if (!platformHost.isDesktop) return;
    const filePath = tab.session.filePath;
    if (filePath === undefined || filePath.length === 0) return;
    const watchedPath = filePath;
    void platformHost.watcher
      .watch(watchedPath, (ev) => {
        if (
          disposed ||
          !tabRuntimes.includes(tab) ||
          tab.session.filePath !== watchedPath
        ) {
          return;
        }
        if (ev.kind === 'error') return;
        if (ev.kind === 'removed') {
          tab.externalChangeState = 'removed';
          tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
          return;
        }
        const fingerprint = ev.fingerprint;
        const known = tab.session.diskFingerprint;
        if (
          fingerprint !== undefined &&
          known !== null &&
          known !== undefined &&
          fingerprint.size === known.size &&
          Math.abs(fingerprint.mtimeMs - known.mtimeMs) < 2
        ) {
          return;
        }
        if (!isTabDirty(tab)) {
          void reloadTabFromDisk(tab, { silentIfUnchanged: true });
        } else {
          tab.externalChangeState = 'changed';
          tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
        }
      })
      .then((unsub) => {
        if (
          disposed ||
          !tabRuntimes.includes(tab) ||
          tab.session.filePath !== watchedPath
        ) {
          try {
            unsub();
          } catch {
            // Ignore watcher teardown failures.
          }
          return;
        }
        tab.watchDisposer = unsub;
      })
      .catch(() => {});
  }

  async function reloadTabFromDisk(
    tab: TabRuntime,
    _options?: { readonly silentIfUnchanged?: boolean },
  ): Promise<boolean> {
    const filePath = tab.session.filePath;
    if (filePath === undefined || filePath.length === 0) return false;
    let bytes: Uint8Array;
    try {
      bytes = await platformHost.fs.readFile(filePath);
    } catch {
      return false;
    }
    let fingerprint: PlatformFileFingerprint | null = null;
    try {
      fingerprint = await platformHost.fs.statFingerprint(filePath);
    } catch {
      fingerprint = null;
    }
    if (disposed || !tabRuntimes.includes(tab)) return false;
    const init = parseBytesToTabInit(
      tab.session.fileName,
      bytes,
      tab.session.codecId,
    );
    if (init === null) return false;
    const session = tab.session;
    session.store = init.store;
    session.baselineText = init.baselineText;
    session.rawSourceText = init.rawSourceText;
    session.formatStyle = init.formatStyle;
    session.codecMeta = init.codecMeta;
    session.diskFingerprint = fingerprint;
    session.formatLabel = init.formatLabel;
    session.updatedAt = Date.now();
    tab.overrideText = null;
    tab.rawDraftText = null;
    tab.rawDraftDirtySignal.set(false);
    tab.externalChangeState = 'none';
    resetDrillForTab(tab);
    bindTabRuntime(tab);
    markTabSaved(tab);
    if (activeTabRuntime === tab) {
      syncActiveTabMirrors(tab);
      switchDocStoreService(session.store);
      viewStateVersionSignal.set(session.viewState.version);
      notifyFacadeListeners();
    }
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
    return true;
  }

  async function reloadActiveTabFromDisk(): Promise<boolean> {
    const tab = activeTabRuntime;
    if (tab === null) return false;
    return reloadTabFromDisk(tab);
  }

  async function openExternalChangeDiff(): Promise<void> {
    const tab = activeTabRuntime;
    if (tab === null) return;
    const filePath = tab.session.filePath;
    if (filePath === undefined || filePath.length === 0) return;
    let diskText: string;
    try {
      diskText = decoder.decode(await platformHost.fs.readFile(filePath));
    } catch {
      return;
    }
    if (disposed || activeTabRuntime !== tab) return;
    const current = tab.rawDraftText ?? exportTabText(tab);
    diffBaselineTextSignal.set(diskText);
    diffCurrentTextSignal.set(current);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.openModal({
      id: 'dirty-span-diff',
      kind: 'diff',
      title: isEn ? 'External Change Detected' : '检测到外部更改',
      width: 820,
      diffBefore: diskText,
      diffAfter: current,
      diffFileName: tab.session.fileName,
      diffSummaryTags: [
        tab.session.formatLabel,
        isEn ? 'Disk' : '磁盘',
        isEn ? 'Editor' : '编辑器',
      ],
      confirmLabel: isEn ? 'Reload' : '重新加载',
      extraLabel: isEn ? 'Keep' : '保留',
      cancelLabel: isEn ? 'Close' : '关闭',
      onConfirm: () => {
        void reloadTabFromDisk(tab);
      },
      onExtra: () => {
        tab.externalChangeState = 'none';
        tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
      },
    });
  }

  function dismissExternalChange(): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    if (tab.externalChangeState === 'none') return;
    tab.externalChangeState = 'none';
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
  }

  function commitRawDraftIntoTab(tab: TabRuntime, draft: string): void {
    if (activeTabRuntime === tab) {
      applyRawSourceTextInternal(draft, 'Apply raw source');
      return;
    }
    const init = parseBytesToTabInit(
      tab.session.fileName,
      encoder.encode(draft),
      tab.session.codecId,
    );
    if (init === null) return;
    tab.session.store = init.store;
    tab.session.rawSourceText = init.rawSourceText;
    tab.session.formatStyle = init.formatStyle;
    tab.session.codecMeta = init.codecMeta;
    tab.session.savedRev = -1;
    tab.overrideText = draft;
    tab.savedRevSignal.set(-1);
    tab.savedSignatureSignal.set('__dirty__');
    bindTabRuntime(tab);
  }

  async function exportTabPayloadAsync(
    tab: TabRuntime,
  ): Promise<{ readonly text: string; readonly bytes?: Uint8Array }> {
    const session = tab.session;
    if (tab.overrideText !== null) return { text: tab.overrideText };
    const codecId = session.codecId;
    if (codecId !== undefined && codecId !== JSON_CODEC_ID) {
      const codec = facets
        .queryGlobal(CodecFacet)
        .find((entry) => entry.id === codecId);
      if (codec !== undefined) {
        const encoded = await encodeCodecDocument(codec, session.store.reader);
        if (encoded !== null) {
          return { text: decoder.decode(encoded), bytes: encoded };
        }
      }
      throw new Error(
        `Codec "${codecId}" is unavailable; cannot save "${session.fileName}" safely`,
      );
    }
    return { text: exportTabText(tab) };
  }

  async function saveTabRuntime(
    tab: TabRuntime,
    saveAs: boolean,
  ): Promise<boolean> {
    const hasRawDraft =
      tab.rawDraftDirtySignal.peek() && tab.rawDraftText !== null;
    let text: string;
    let rawBytes: Uint8Array | undefined;
    if (hasRawDraft) {
      text = tab.rawDraftText!;
    } else {
      try {
        const payload = await exportTabPayloadAsync(tab);
        text = payload.text;
        rawBytes = payload.bytes;
      } catch {
        const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
        const codecLabel = tab.session.codecId ?? 'unknown';
        const message = isEn
          ? `Cannot save "${tab.session.fileName}": the format plugin "${codecLabel}" is disabled or missing.`
          : `无法保存 "${tab.session.fileName}"：格式插件 "${codecLabel}" 已禁用或缺失。`;
        ui.notify(message, { hue: 'red' });
        appendOutputLog('document', 'error', message);
        return false;
      }
    }
    const result = await saveFileWithPicker(text, {
      suggestedName: tab.session.fileName,
      ...(rawBytes !== undefined ? { bytes: rawBytes } : {}),
      ...(tab.session.fileHandle !== undefined
        ? { existingHandle: tab.session.fileHandle }
        : {}),
      ...(tab.session.filePath !== undefined
        ? { existingPath: tab.session.filePath }
        : {}),
      forcePicker: saveAs,
      host: platformHost,
      codecs: getActiveCodecFilterDescriptors(),
      locale: i18n.locale.peek(),
    });
    if (!result.saved) return false;
    if (hasRawDraft) {
      commitRawDraftIntoTab(tab, text);
      let exported = text;
      try {
        exported = exportTabText(tab);
      } catch {
        exported = text;
      }
      if (exported !== text) {
        tab.overrideText = text;
      }
    }
    const previousPath = tab.session.filePath;
    const handle = result.handle ?? tab.session.fileHandle;
    if (handle !== undefined) tab.session.fileHandle = handle;
    tab.session.fileName = result.name;
    if (result.filePath !== undefined) {
      tab.session.filePath = result.filePath;
    }
    if (result.diskFingerprint !== undefined) {
      tab.session.diskFingerprint = result.diskFingerprint;
    }
    if (tab.session.filePath !== previousPath) {
      attachTabWatcher(tab);
    }
    tab.externalChangeState = 'none';
    tab.rawDraftText = null;
    tab.rawDraftDirtySignal.set(false);
    if (activeTabRuntime === tab) fileNameSignal.set(result.name);
    const changedLines = countChangedLines(tab.session.baselineText, text);
    tab.session.baselineText = text;
    markTabSaved(tab);
    tab.session.updatedAt = Date.now();
    if (activeTabRuntime === tab) {
      lastSavedTextSignal.set(text);
      lastDiffLinesSignal.set(changedLines);
    }
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.notify(
      isEn
        ? `Saved ${result.name} (${changedLines} ${changedLines === 1 ? 'line' : 'lines'} changed)`
        : `已保存 ${result.name}（改动 ${changedLines} 行）`,
      { hue: 'green' },
    );
    appendOutputLog(
      'document',
      'info',
      `Saved ${result.name} (${changedLines} line(s) changed)`,
    );
    recordRecentTab(tab, text);
    scheduleSessionSave();
    return true;
  }

  async function saveFile(saveAs?: boolean): Promise<boolean> {
    const tab = activeTabRuntime;
    if (tab === null) return false;
    markInteracted();
    return saveTabRuntime(tab, saveAs === true);
  }

  async function saveTab(tabId: string): Promise<boolean> {
    const tab = tabRuntimes.find((entry) => entry.session.id === tabId);
    if (tab === undefined) return false;
    markInteracted();
    return saveTabRuntime(tab, false);
  }

  async function saveAll(): Promise<boolean> {
    markInteracted();
    let allSaved = true;
    for (const tab of tabRuntimes.slice()) {
      if (!isTabDirty(tab)) continue;
      const saved = await saveTabRuntime(tab, false);
      if (!saved) allSaved = false;
    }
    return allSaved;
  }

  function applyRawSourceTextInternal(
    nextText: string,
    label: string,
  ): boolean {
    const tab = activeTabRuntime;
    if (tab === null) return false;
    if (nextText === exportTabText(tab)) return true;
    const session = tab.session;
    if (
      session.codecId !== undefined &&
      session.codecId !== JSON_CODEC_ID
    ) {
      return applyNonJsonCodecText(tab, nextText, label);
    }
    markInteracted();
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
      const steps: Step[] = [step];
      if (
        !triviaEntriesEqual(
          currentReader.triviaOf(currentRoot),
          parsedReader.triviaOf(nextRoot),
        )
      ) {
        steps.push({
          type: 'SetTrivia',
          nodeId: currentRoot,
          trivia: parsedReader.triviaOf(nextRoot),
        });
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
        steps,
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

  function setRawDraft(text: string | null): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    tab.rawDraftText = text;
    tab.rawDraftDirtySignal.set(text !== null && text !== exportTabText(tab));
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function isDuplicateKey(nodeId: NodeId): boolean {
    return activeTabRuntime?.duplicateKeyIndex.isDuplicateKey(nodeId) ?? false;
  }

  function getCodecForTab(tab: TabRuntime): CodecPlugin | undefined {
    const codecId = tab.session.codecId ?? JSON_CODEC_ID;
    return facets
      .queryGlobal(CodecFacet)
      .find((entry) => entry.id === codecId);
  }

  function applyNonJsonCodecText(
    tab: TabRuntime,
    nextText: string,
    _label: string,
  ): boolean {
    const codec = getCodecForTab(tab);
    if (codec === undefined) return false;
    let parsed: ReturnType<CodecPlugin['parse']>;
    try {
      parsed = codec.parse(encoder.encode(nextText));
    } catch {
      return false;
    }
    const session = tab.session;
    session.store = createDocStoreFromParsed(parsed);
    session.rawSourceText = nextText;
    session.formatStyle = sniffJsonStyle(nextText);
    session.codecMeta = {
      style: session.formatStyle,
      diagnostics: parsed.diagnostics,
      duplicateKeys: [],
      errorNodeIds: [],
    };
    session.updatedAt = Date.now();
    tab.overrideText = nextText;
    tab.rawDraftText = null;
    tab.rawDraftDirtySignal.set(false);
    resetDrillForTab(tab);
    bindTabRuntime(tab);
    if (nextText === session.baselineText) {
      markTabSaved(tab);
    } else {
      session.savedRev = -1;
      tab.savedRevSignal.set(-1);
      tab.savedSignatureSignal.set('__dirty__');
    }
    syncActiveTabMirrors(tab);
    switchDocStoreService(session.store);
    viewStateVersionSignal.set(session.viewState.version);
    notifyFacadeListeners();
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
    return true;
  }

  function formatDocument(): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const indent = indentStringFromSetting(settingsSignal.peek().defaultIndent);
    const codecId = tab.session.codecId;
    const isNonJson = codecId !== undefined && codecId !== JSON_CODEC_ID;
    if (isNonJson) {
      const codec = getCodecForTab(tab);
      if (codec?.formatDocument === undefined) {
        ui.notify(
          isEn
            ? `Formatting is not supported for ${tab.session.formatLabel}`
            : `${tab.session.formatLabel} 不支持格式化`,
          { hue: 'amber' },
        );
        return;
      }
      let formatted: string;
      try {
        formatted = decoder.decode(
          codec.formatDocument(tab.session.store.reader, { indent }),
        );
      } catch {
        ui.notify(
          isEn ? 'Formatting failed' : '格式化失败',
          { hue: 'red' },
        );
        return;
      }
      if (applyNonJsonCodecText(tab, formatted, 'Format')) {
        ui.notify(
          isEn
            ? `Formatted ${tab.session.formatLabel}`
            : `已格式化 ${tab.session.formatLabel}`,
          { hue: 'cyan' },
        );
      }
      return;
    }
    const formatted = decoder.decode(
      formatJsonDocument(tab.session.store.reader, { indent }),
    );
    applyRawSourceTextInternal(formatted, 'Format JSON');
    ui.notify(
      isEn ? 'Formatted JSON' : '已格式化 JSON',
      { hue: 'cyan' },
    );
  }

  function minifyDocument(): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const codecId = tab.session.codecId;
    const isNonJson = codecId !== undefined && codecId !== JSON_CODEC_ID;
    if (isNonJson) {
      const codec = getCodecForTab(tab);
      if (codec?.minifyDocument === undefined) {
        ui.notify(
          isEn
            ? `Minifying is not supported for ${tab.session.formatLabel}`
            : `${tab.session.formatLabel} 不支持压缩`,
          { hue: 'amber' },
        );
        return;
      }
      let minified: string;
      try {
        minified = decoder.decode(
          codec.minifyDocument(tab.session.store.reader),
        );
      } catch {
        ui.notify(
          isEn ? 'Minifying failed' : '压缩失败',
          { hue: 'red' },
        );
        return;
      }
      if (applyNonJsonCodecText(tab, minified, 'Minify')) {
        ui.notify(
          isEn
            ? `Minified ${tab.session.formatLabel}`
            : `已压缩 ${tab.session.formatLabel}`,
          { hue: 'cyan' },
        );
      }
      return;
    }
    const minified = decoder.decode(
      minifyJsonDocument(tab.session.store.reader),
    );
    applyRawSourceTextInternal(minified, 'Minify JSON');
    ui.notify(
      isEn ? 'Minified JSON' : '已压缩 JSON',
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
    const tab = activeTabRuntime;
    if (tab === null) return;
    const store = tab.session.store;
    const reader = store.reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return;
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

  function jumpToNextProblem(): void {
    const list = diagnosticsSignal.peek();
    if (list.length === 0) {
      lastProblemIndex = -1;
      ui.notify(loc('No problems found', '未发现问题')(), { hue: 'green' });
      return;
    }
    lastProblemIndex = (lastProblemIndex + 1) % list.length;
    const next = list[lastProblemIndex]!;
    revealNode(next.nodeId);
    ui.notify(`${next.path} — ${next.message}`, {
      hue: next.severity === 'error' ? 'red' : 'amber',
    });
  }

  function jumpToPreviousProblem(): void {
    const list = diagnosticsSignal.peek();
    if (list.length === 0) {
      lastProblemIndex = -1;
      ui.notify(loc('No problems found', '未发现问题')(), { hue: 'green' });
      return;
    }
    if (lastProblemIndex < 0 || lastProblemIndex >= list.length) {
      lastProblemIndex = list.length - 1;
    } else {
      lastProblemIndex = (lastProblemIndex - 1 + list.length) % list.length;
    }
    const previous = list[lastProblemIndex]!;
    revealNode(previous.nodeId);
    ui.notify(`${previous.path} — ${previous.message}`, {
      hue: previous.severity === 'error' ? 'red' : 'amber',
    });
  }

  function jumpTimelineBaseline(): void {
    markInteracted();
    const store = storeSignal.peek();
    let guard = 0;
    while (store.history.canUndo.peek() && guard++ < 100_000) {
      if (!store.history.undo()) break;
    }
  }

  function diffTimelineEntry(_rev: number): void {
    openDiffModal();
  }

  function toggleFold(nodeId: NodeId, recursive?: boolean): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    const store = storeSignal.peek();
    const reader = store.reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return;
    const viewState = tab.session.viewState;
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
    const tab = activeTabRuntime;
    if (tab === null) return;
    const store = storeSignal.peek();
    const reader = store.reader;
    tab.session.viewState.foldAll(reader, minDepth);
  }

  function unfoldAll(): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    tab.session.viewState.unfoldAll();
  }

  function drillInto(nodeId: NodeId, label: string): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    tab.session.drillStack.push(nodeId, label);
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function jumpDrill(index: number): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    if (index < 0) tab.session.drillStack.jumpTo(0);
    else tab.session.drillStack.jumpTo(index + 1);
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function exitDrill(): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    tab.session.drillStack.pop();
    drillVersionSignal.set(drillVersionSignal.peek() + 1);
    syncDrillBreadcrumbs(tab);
  }

  function selectBreadcrumb(segmentId: string): void {
    const nodeId = Number(segmentId);
    if (!Number.isInteger(nodeId) || nodeId < 0) return;
    const tab = activeTabRuntime;
    if (tab === null) return;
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

  function getBreadcrumbSiblings(
    segmentId: string,
  ): readonly BreadcrumbSiblingView[] {
    const tab = activeTabRuntime;
    if (tab === null) return [];
    const nodeId = Number(segmentId);
    if (!Number.isInteger(nodeId) || nodeId < 0) return [];
    const reader = tab.session.store.reader;
    if (!reader.exists(nodeId)) return [];
    if (nodeId === reader.rootId) {
      return [{ id: String(reader.rootId), label: '$', active: true }];
    }
    const parent = reader.parent(nodeId);
    if (parent === NONE_ID || !reader.exists(parent)) return [];
    if (isJsonObject(reader, parent)) {
      return mappingPairsOf(reader, parent)
        .slice(0, 200)
        .map((pair) => ({
          id: String(pair.valueId),
          label: pair.key,
          active: pair.valueId === nodeId || pair.keyId === nodeId,
        }));
    }
    if (isJsonArray(reader, parent)) {
      return childIdsOf(reader, parent)
        .slice(0, 200)
        .map((childId, index) => ({
          id: String(childId),
          label: `[${index}]`,
          active: childId === nodeId,
        }));
    }
    return [];
  }

  function selectBreadcrumbSibling(
    _segmentId: string,
    siblingId: string,
  ): void {
    const targetId = Number(siblingId);
    if (!Number.isInteger(targetId) || targetId < 0) return;
    revealNode(targetId);
  }

  function editScalar(nodeId: NodeId, nextText: string): string | null {
    const store = storeSignal.peek();
    const res = buildEditScalarTransaction(store, nodeId, nextText);
    if (res.error !== undefined) return res.error;
    if (res.tx !== null) store.dispatch(res.tx);
    return null;
  }

  function setNodeComment(
    nodeId: NodeId,
    slot: TriviaSlot,
    plainText: string,
    opts?: { readonly direct?: boolean },
  ): boolean {
    const store = storeSignal.peek();
    if (nodeId === NONE_ID || !store.reader.exists(nodeId)) return false;
    const hadTriviaBefore = store.reader.hasAnyTrivia;
    const tx = buildSetNodeCommentTransaction(
      store,
      nodeId,
      slot,
      plainText,
      opts,
    );
    if (tx === null) return false;
    markInteracted();
    store.dispatch(tx);
    if (!hadTriviaBefore && plainText.trim().length > 0) {
      const fileName =
        activeTabRuntime?.session.fileName ?? fileNameSignal.peek();
      if (fileName.toLowerCase().endsWith('.json')) {
        const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
        ui.notify(
          isEn
            ? 'Comment added (JSONC syntax)'
            : '已添加注释（JSONC 语法）',
          { hue: 'cyan' },
        );
      }
    }
    return true;
  }

  function toggleCommentExpanded(
    ownerNodeId: NodeId,
    placement: TriviaSlot,
  ): boolean {
    return (
      delegatingViewState.toggleCommentExpanded?.(
        ownerNodeId,
        placement,
      ) ?? false
    );
  }

  function toggleShowComments(): void {
    updateSettings({
      showComments: !settingsSignal.peek().showComments,
    });
  }

  function registerCommentEditorOpener(
    fn: ((nodeId: NodeId, slot: TriviaSlot) => void) | null,
  ): Disposer {
    const token = ++commentEditorOpenerToken;
    commentEditorOpener = fn;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (commentEditorOpenerToken === token && commentEditorOpener === fn) {
        commentEditorOpener = null;
      }
    };
  }

  function requestOpenCommentEditor(nodeId: NodeId, slot: TriviaSlot): void {
    commentEditorOpener?.(nodeId, slot);
  }

  function resolveActiveCommentNodeId(): NodeId | null {
    const sel = storeSignal.peek().selection.peek();
    if (sel === null) return null;
    if (sel.type === 'nodes') return sel.focusId;
    if (sel.type === 'cells') return sel.focus.cellNodeId ?? sel.focus.rowId;
    if (sel.type === 'text') return sel.nodeId;
    if (sel.type === 'slot') return sel.parentId;
    return null;
  }

  function readNodeCommentSlot(
    reader: DocReader,
    targetId: NodeId,
    slot: TriviaSlot,
  ): string | undefined {
    if (targetId === NONE_ID || !reader.exists(targetId)) return undefined;
    const raw = reader.triviaOf(targetId)?.[slot];
    if (raw === undefined || raw.trim().length === 0) return undefined;
    return raw;
  }

  function nodeHasAnyComment(reader: DocReader, nodeId: NodeId): boolean {
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
    const targets = resolveJsonCommentTargets(reader, nodeId);
    return (
      readNodeCommentSlot(reader, targets.leadingTargetId, 'leading') !==
        undefined ||
      readNodeCommentSlot(reader, targets.trailingTargetId, 'trailing') !==
        undefined ||
      readNodeCommentSlot(reader, targets.danglingTargetId, 'dangling') !==
        undefined
    );
  }

  function resolvePrimaryCommentSlot(
    reader: DocReader,
    nodeId: NodeId,
  ): TriviaSlot {
    const targets = resolveJsonCommentTargets(reader, nodeId);
    const leading = readNodeCommentSlot(
      reader,
      targets.leadingTargetId,
      'leading',
    );
    const trailing = readNodeCommentSlot(
      reader,
      targets.trailingTargetId,
      'trailing',
    );
    return trailing !== undefined && leading === undefined
      ? 'trailing'
      : 'leading';
  }

  function removeNodeComments(nodeId: NodeId): boolean {
    const reader = storeSignal.peek().reader;
    if (nodeId === NONE_ID || !reader.exists(nodeId)) return false;
    const targets = resolveJsonCommentTargets(reader, nodeId);
    const slots: readonly TriviaSlot[] = ['leading', 'trailing', 'dangling'];
    const targetBySlot: Readonly<Record<TriviaSlot, NodeId>> = {
      leading: targets.leadingTargetId,
      trailing: targets.trailingTargetId,
      dangling: targets.danglingTargetId,
    };
    let removed = false;
    for (const slot of slots) {
      if (readNodeCommentSlot(reader, targetBySlot[slot], slot) === undefined) {
        continue;
      }
      if (setNodeComment(nodeId, slot, '')) removed = true;
    }
    return removed;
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

  function repairSyntaxError(nodeId: NodeId, replacementJson: string): boolean {
    const store = storeSignal.peek();
    const tx = buildRepairSyntaxErrorTransaction(
      store,
      nodeId,
      replacementJson,
    );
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
        ? 'Repaired syntax error'
        : '已修复语法错误',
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
      title: isEn ? 'Repair Syntax Error' : '修复语法错误',
      message: isEn
        ? `Enter valid JSON to replace "${raw.slice(0, 48)}":`
        : `输入合法 JSON 以替换 "${raw.slice(0, 48)}"：`,
      initialText: raw,
      confirmLabel: isEn ? 'Repair' : '修复',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (value) => {
        if (value !== undefined && value.trim().length > 0) {
          repairSyntaxError(nodeId, value.trim());
        }
      },
    });
  }

  function insertMissingKeyInternal(mappingId: NodeId, key: string): boolean {
    const store = storeSignal.peek();
    const schema = activeSchemaSignal.peek();
    let defaultVal: unknown = null;
    let propSchema: Record<string, unknown> | undefined;
    let useSkeleton = false;
    if (schema !== null) {
      const evaluated = resolveSchemaAtNode(store.reader, schema, mappingId);
      propSchema = evaluated?.properties?.[key];
      if (propSchema !== undefined) {
        if (propSchema['default'] !== undefined) {
          defaultVal = propSchema['default'];
        } else if (
          Array.isArray(propSchema['enum']) &&
          propSchema['enum'].length > 0
        ) {
          defaultVal = propSchema['enum'][0];
        } else {
          useSkeleton = true;
        }
      }
    }
    if (propSchema !== undefined && useSkeleton && schema !== null) {
      const valueSubtree = buildDefaultSkeletonFromSchema(
        store,
        propSchema,
        schema,
      );
      const keySubtree = allocJsonKeySubtree(store, key);
      const selectionBefore = store.selection.peek();
      const splice: SpliceChildrenStep = {
        type: 'SpliceChildren',
        parentId: mappingId,
        index: store.reader.childCount(mappingId),
        deleteCount: 0,
        insert: [keySubtree, valueSubtree],
      };
      const tx: Transaction = {
        steps: [splice],
        selectionBefore,
        selectionAfter: {
          type: 'nodes',
          anchorId: valueSubtree.id,
          focusId: valueSubtree.id,
          nodeIds: [valueSubtree.id],
        },
        label: `Insert "${key}"`,
        origin: 'schema.quickFix',
        addToHistory: true,
      };
      store.dispatch(tx);
      ui.notify(`+ "${key}"`, { hue: 'cyan' });
      return true;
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
        : '支持注释、尾逗号、BigInt 原文保留、重复键与容错解析。',
      initialText: '',
      placeholder: isEn ? 'Paste JSON or JSONC…' : '粘贴 JSON 或 JSONC…',
      confirmLabel: isEn ? 'Load' : '载入',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (value) => {
        if (value !== undefined && value.trim().length > 0) {
          markInteracted();
          loadBytesIntoWorkbench('pasted.jsonc', encoder.encode(value), undefined, {
            forceNew: true,
          });
          ui.notify(isEn ? 'Loaded pasted JSONC' : '已载入 JSONC', {
            hue: 'cyan',
          });
        }
      },
    });
  }

  function newFromText(text: string, fileName = 'clipboard.jsonc'): boolean {
    if (text.trim().length === 0) return false;
    markInteracted();
    loadBytesIntoWorkbench(
      fileName,
      encoder.encode(text),
      undefined,
      { forceNew: true },
    );
    ui.notify(
      loc('Created new document from clipboard', '已从剪贴板新建文档')(),
      { hue: 'cyan' },
    );
    return true;
  }

  async function newFromClipboard(): Promise<void> {
    let clipboardText = '';
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard?.readText !== undefined
      ) {
        clipboardText = await navigator.clipboard.readText();
      }
    } catch {
      clipboardText = '';
    }
    if (disposed) return;
    if (newFromText(clipboardText, 'clipboard.jsonc')) {
      return;
    }
    openPasteModal();
  }

  function slugifySchemaName(name: string): string {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return slug.length > 0 ? slug : 'schema';
  }

  function loadSchemaFromText(name: string, text: string): boolean {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      ui.notify(
        isEn
          ? `Invalid JSON Schema "${name}": invalid JSON`
          : `无效的 JSON Schema "${name}"：JSON 格式错误`,
        { hue: 'red' },
      );
      return false;
    }
    if (!isPlainRecord(parsed)) {
      ui.notify(
        isEn
          ? `Invalid JSON Schema "${name}": expected a JSON object`
          : `无效的 JSON Schema "${name}"：需要一个 JSON 对象`,
        { hue: 'red' },
      );
      return false;
    }
    const schema = parsed;
    const rawId = schema['$id'];
    const uri =
      typeof rawId === 'string' && rawId.trim().length > 0
        ? rawId.trim()
        : `typetree://custom-schemas/${slugifySchemaName(name)}`;
    registerRuntimeSchema({ uri, name, schema });
    schemaCatalogVersionSignal.set(schemaCatalogVersionSignal.peek() + 1);
    if (activeTabRuntime !== null) {
      const tab = activeTabRuntime;
      tab.session.activeSchemaUri = uri;
      tab.session.updatedAt = Date.now();
      activeSchemaUriSignal.set(uri);
      tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
      scheduleSessionSave();
    }
    ui.notify(
      isEn
        ? `Loaded JSON Schema "${name}"`
        : `已加载 JSON Schema "${name}"`,
      { hue: 'green' },
    );
    return true;
  }

  function openLoadSchemaModal(): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.openModal({
      id: 'load-json-schema',
      kind: 'paste',
      title: isEn ? 'Load Custom JSON Schema' : '加载自定义 JSON Schema',
      message: isEn
        ? 'Paste a JSON Schema object (Draft-07 / 2020-12).'
        : '粘贴一个 JSON Schema 对象（Draft-07 / 2020-12）。',
      initialText: '',
      placeholder: isEn ? 'Paste JSON Schema…' : '粘贴 JSON Schema…',
      confirmLabel: isEn ? 'Load' : '加载',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (value) => {
        if (value !== undefined && value.trim().length > 0) {
          loadSchemaFromText('custom.schema.json', value);
        }
      },
    });
  }

  function openSchemaPicker(): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const category = isEn ? 'Schema' : 'Schema';
    const items: CommanderItem[] = [
      {
        id: 'schema:none',
        label: isEn ? 'None (No Schema)' : '无 Schema',
        category,
        icon: 'x',
        keywords: ['none', 'schema'],
      },
    ];
    for (const entry of getSchemaCatalog()) {
      items.push({
        id: `schema:${entry.uri}`,
        label: entry.name.length > 0 ? entry.name : entry.uri,
        category,
        icon: 'sliders',
        keywords: [entry.uri, entry.name],
      });
    }
    items.push({
      id: 'schema:custom',
      label: isEn
        ? 'Load Custom JSON Schema…'
        : '加载自定义 JSON Schema…',
      category,
      icon: 'file-plus',
      keywords: ['custom', 'load', 'schema'],
    });
    void ui
      .openCommander(items, {
        placeholder: isEn ? 'Select JSON Schema…' : '选择 JSON Schema…',
      })
      .then((chosen) => {
        if (chosen === null) return;
        if (chosen.id === 'schema:none') {
          setActiveSchemaUri(null);
          return;
        }
        if (chosen.id === 'schema:custom') {
          openLoadSchemaModal();
          return;
        }
        if (chosen.id.startsWith('schema:')) {
          setActiveSchemaUri(chosen.id.slice('schema:'.length));
        }
      });
  }

  function openAboutModal(): void {
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    ui.openModal({
      id: 'about-typetree',
      kind: 'custom',
      title: isEn ? 'About TypeTree' : '关于 TypeTree',
      width: 440,
      cancelLabel: isEn ? 'Close' : '关闭',
      mountContent: (host) => {
        const doc = host.ownerDocument;
        const wrap = doc.createElement('div');
        wrap.style.display = 'flex';
        wrap.style.flexDirection = 'column';
        wrap.style.gap = '10px';
        wrap.style.fontSize = '12px';
        wrap.style.lineHeight = '1.5';
        wrap.style.color = 'var(--tt-fg-base, #e2e8f0)';

        const heading = doc.createElement('div');
        heading.style.display = 'flex';
        heading.style.alignItems = 'center';
        heading.style.justifyContent = 'space-between';
        heading.style.gap = '10px';
        heading.style.paddingBottom = '8px';
        heading.style.borderBottom = '1px solid var(--tt-border-subtle, #272e3a)';

        const brand = doc.createElement('div');
        brand.style.display = 'flex';
        brand.style.alignItems = 'center';
        brand.style.gap = '8px';

        const logoImg = doc.createElement('img');
        logoImg.src = appLogoUrl;
        logoImg.alt = 'TypeTree';
        logoImg.draggable = false;
        logoImg.style.width = '28px';
        logoImg.style.height = '28px';
        logoImg.style.objectFit = 'contain';
        logoImg.style.display = 'block';
        logoImg.style.flexShrink = '0';

        const title = doc.createElement('strong');
        title.textContent = 'TypeTree';
        title.style.fontSize = '15px';
        title.style.letterSpacing = '0.01em';
        brand.append(logoImg, title);

        const version = doc.createElement('span');
        version.textContent = 'v2.0.0-alpha.1';
        version.style.fontFamily = 'var(--tt-font-mono, monospace)';
        version.style.fontSize = '11px';
        version.style.color = 'var(--tt-fg-muted, #94a3b8)';
        heading.append(brand, version);

        const desc = doc.createElement('p');
        desc.style.margin = '0';
        desc.style.color = 'var(--tt-fg-muted, #94a3b8)';
        desc.textContent = isEn
          ? 'Structured JSON / JSONC workbench with virtualized Tree & DataTable views, JSON Schema validation, JSONPath search, and extensible format codecs.'
          : '面向结构化数据的 JSON / JSONC 工作台，提供虚拟化树视图与数据表格、JSON Schema 校验、JSONPath 查询及可扩展格式编解码器。';

        wrap.append(heading, desc);
        host.appendChild(wrap);
        return () => {
          wrap.remove();
        };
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
    const activeTab = activeTabRuntime;
    if (activeTab !== null) {
      promoteExtraColumn(activeTab.session.viewState, state.tableId, trimmed);
    }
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
    if (
      tableId === NONE_ID ||
      oldKey.length === 0 ||
      !hasOpenDocumentSignal.peek()
    ) {
      return;
    }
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
    const payload = buildClipboardPayload(
      store.reader,
      store.selection.peek(),
      delegatingViewState,
    );
    if (payload === null) return false;
    const text = serializeClipboardPayload(payload);
    internalClipboardText = text;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(payload.jsonText).catch(() => {});
    }
    ui.notify(loc('Copied selection', '已复制选区')(), { hue: 'cyan' });
    return true;
  }

  function cutSelection(): boolean {
    const tab = activeTabRuntime;
    if (tab === null) return false;
    if (!copySelection()) return false;
    const store = storeSignal.peek();
    const tx = buildDeleteSelectionTransaction(store, store.selection.peek());
    if (tx !== null) store.dispatch(tx);
    ui.notify(loc('Cut selection', '已剪切选区')(), { hue: 'cyan' });
    return true;
  }

  function pasteFromText(text: string): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const source = text.length > 0 ? text : internalClipboardText;
    if (source.length === 0) return false;
    const tx = buildPasteTransaction(
      store,
      store.selection.peek(),
      source,
      delegatingViewState,
    );
    if (tx === null) return false;
    store.dispatch(tx);
    ui.notify(loc('Pasted from clipboard', '已从剪贴板粘贴')(), {
      hue: 'green',
    });
    return true;
  }

  async function pasteFromClipboard(): Promise<boolean> {
    let text = '';
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard?.readText !== undefined
      ) {
        text = await navigator.clipboard.readText();
      }
    } catch {
      text = '';
    }
    if (disposed) return false;
    return pasteFromText(text);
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
    ui.notify(loc('Copied TSV', '已复制 TSV')(), { hue: 'cyan' });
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
    ui.notify(loc('Pasted TSV grid', '已粘贴 TSV 表格')(), {
      hue: 'green',
    });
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

  function resolveSearchVisibleRoot(
    reader: DocReader,
    tab: TabRuntime,
    viewMode: WorkbenchViewMode,
  ): NodeId {
    const drillRoot = tab.session.drillStack.activeRootId;
    if (tab.session.drillStack.canPop && reader.exists(drillRoot)) {
      return drillRoot;
    }
    if (viewMode === 'table') {
      return (
        activeTableIdSignal.peek() ??
        findFirstTabularNode(reader, reader.rootId) ??
        reader.rootId
      );
    }
    return reader.rootId;
  }

  function applyRawReplacementText(nextText: string, label: string): boolean {
    const tab = activeTabRuntime;
    if (tab === null) return false;
    const applied = applyRawSourceTextInternal(nextText, label);
    if (applied) {
      tab.rawDraftText = null;
      tab.rawDraftDirtySignal.set(false);
      tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
      scheduleSessionSave();
      return true;
    }
    tab.rawDraftText = nextText;
    tab.rawDraftDirtySignal.set(nextText !== exportTabText(tab));
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
    return false;
  }

  function stepSearchMatch(delta: 1 | -1): void {
    if (viewModeSignal.peek() === 'raw') {
      const rawMatches = rawSearchMatchesSignal.peek();
      if (rawMatches.length === 0) return;
      const nextIdx =
        (searchActiveIndexSignal.peek() + delta + rawMatches.length) %
        rawMatches.length;
      searchActiveIndexSignal.set(nextIdx);
      const hit = rawMatches[nextIdx];
      if (hit !== undefined) {
        viewportActions?.selectRawRange?.(hit.start, hit.end);
      }
      return;
    }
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

  function replaceRawText(
    rawText: string,
    query: string,
    replacement: string,
    regex: boolean,
    caseSensitive: boolean,
    global: boolean,
  ): { readonly text: string; readonly count: number } {
    if (query.length === 0) return { text: rawText, count: 0 };
    if (regex) {
      let pattern: RegExp;
      try {
        pattern = new RegExp(query, caseSensitive ? 'g' : 'gi');
      } catch {
        return { text: rawText, count: 0 };
      }
      const counter = new RegExp(pattern.source, pattern.flags);
      let count = 0;
      let match: RegExpExecArray | null;
      while ((match = counter.exec(rawText)) !== null) {
        count++;
        if (match[0].length === 0) {
          counter.lastIndex++;
          if (counter.lastIndex > rawText.length) break;
        }
      }
      if (count === 0) return { text: rawText, count: 0 };
      if (!global) {
        const single = new RegExp(query, caseSensitive ? '' : 'i');
        return {
          text: rawText.replace(single, replacement),
          count: 1,
        };
      }
      return {
        text: rawText.replace(pattern, replacement),
        count,
      };
    }
    if (caseSensitive) {
      let count = 0;
      let index = 0;
      let text = '';
      let found = false;
      while (true) {
        const next = rawText.indexOf(query, index);
        if (next < 0) break;
        found = true;
        text += rawText.slice(index, next) + replacement;
        index = next + query.length;
        count++;
        if (!global) break;
      }
      if (!found) return { text: rawText, count: 0 };
      if (global) text += rawText.slice(index);
      else text += rawText.slice(index);
      return { text, count };
    }
    const lowerText = rawText.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let count = 0;
    let index = 0;
    let text = '';
    let found = false;
    while (true) {
      const next = lowerText.indexOf(lowerQuery, index);
      if (next < 0) break;
      found = true;
      text += rawText.slice(index, next) + replacement;
      index = next + query.length;
      count++;
      if (!global) break;
    }
    if (!found) return { text: rawText, count: 0 };
    text += rawText.slice(index);
    return { text, count };
  }

  function replaceCurrentMatch(): number {
    if (viewModeSignal.peek() === 'raw') {
      const tab = activeTabRuntime;
      if (tab === null) return 0;
      const hits = rawSearchMatchesSignal.peek();
      if (hits.length === 0) return 0;
      const idx = Math.min(
        Math.max(searchActiveIndexSignal.peek(), 0),
        hits.length - 1,
      );
      const hit = hits[idx];
      if (hit === undefined) return 0;
      const query = searchQuerySignal.peek().trim();
      if (query.length === 0) return 0;
      const rawText = tab.rawDraftText ?? exportTabText(tab);
      const nextText =
        rawText.slice(0, hit.start) +
        replaceTextSignal.peek() +
        rawText.slice(hit.end);
      markInteracted();
      applyRawReplacementText(nextText, 'Replace match (raw)');
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? 'Replaced 1 match'
          : '已替换 1 处匹配',
        { hue: 'green' },
      );
      return 1;
    }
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
    if (viewModeSignal.peek() === 'raw') {
      const tab = activeTabRuntime;
      if (tab === null) return 0;
      const query = searchQuerySignal.peek().trim();
      if (query.length === 0) return 0;
      const rawText = tab.rawDraftText ?? exportTabText(tab);
      const mode = searchModeSignal.peek();
      const result = replaceRawText(
        rawText,
        query,
        replaceTextSignal.peek(),
        mode === 'regex',
        searchCaseSensitiveSignal.peek(),
        true,
      );
      if (result.count === 0) return 0;
      markInteracted();
      applyRawReplacementText(result.text, 'Replace all (raw)');
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? `Replaced ${result.count} match(es)`
          : `已替换 ${result.count} 处匹配`,
        { hue: 'green' },
      );
      return result.count;
    }
    if (searchTruncatedSignal.peek()) {
      const query = searchQuerySignal.peek().trim();
      if (query.length === 0) return 0;
      const store = storeSignal.peek();
      const tab = activeTabRuntime;
      if (tab === null) return 0;
      const reader = store.reader;
      const scope = searchScopeSignal.peek();
      const mode = searchModeSignal.peek();
      const caseSensitive = searchCaseSensitiveSignal.peek();
      const viewMode = viewModeSignal.peek();
      const visibleRootId = resolveSearchVisibleRoot(reader, tab, viewMode);
      let matches: readonly JsonSearchMatch[];
      if (mode === 'jsonpath' || query.startsWith('$')) {
        matches = queryJsonPath(reader, query).matches;
      } else {
        matches = searchJsonDocument(reader, query, {
          regex: mode === 'regex',
          caseSensitive,
          keysOnly: scope === 'keys',
          valuesOnly: scope === 'values',
          maxResults: Number.MAX_SAFE_INTEGER,
        });
      }
      const scoped =
        visibleRootId === reader.rootId
          ? matches
          : matches.filter((match) =>
              isNodeAncestorOf(reader, visibleRootId, match.nodeId),
            );
      return runReplace(scoped);
    }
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
      { id: 'file:new-tab', label: isEn ? 'New Document' : '新建文档', category: 'File', shortcut: 'Ctrl+Alt+N', keywords: ['new', 'tab'] },
      { id: 'file:save', label: i18n.t('file.save'), category: 'File', shortcut: 'Ctrl+S', keywords: ['save', 'diff', 'patch'] },
      { id: 'file:save-as', label: isEn ? 'Save As…' : '另存为…', category: 'File', shortcut: 'Ctrl+Shift+S', keywords: ['save', 'as'] },
      { id: 'file:diff', label: isEn ? 'Review Changes…' : '查看更改…', category: 'File', shortcut: 'Ctrl+Shift+D', keywords: ['diff', 'review', 'changes'] },
      { id: 'file:format', label: i18n.t('file.format'), category: 'File', keywords: ['format', 'pretty'] },
      { id: 'file:minify', label: i18n.t('file.minify'), category: 'File', keywords: ['minify', 'compact'] },
      { id: 'file:paste', label: i18n.t('file.paste'), category: 'File', shortcut: 'Ctrl+Shift+V', keywords: ['paste', 'import'] },
      { id: 'settings:open', label: isEn ? 'Settings' : '设置', category: 'Workspace', shortcut: 'Ctrl+,', keywords: ['settings', 'preferences'] },
      { id: 'plugins:open', label: isEn ? 'Extensions' : '扩展', category: 'Workspace', shortcut: 'Ctrl+Shift+X', keywords: ['plugins', 'extensions'] },
      { id: 'shortcuts:open', label: isEn ? 'Keyboard Shortcuts' : '键盘快捷键', category: 'Workspace', shortcut: '?', keywords: ['shortcuts', 'keys'] },
      { id: 'theme:toggle', label: isEn ? 'Toggle Theme (Dark / Light)' : '切换主题（深色 / 浅色）', category: 'View', keywords: ['theme', 'dark', 'light', '切换'] },
      { id: 'locale:toggle', label: isEn ? 'Toggle Language (ZH / EN)' : '切换语言（中 / 英）', category: 'View', keywords: ['locale', 'lang', '切换'] },
      { id: 'diag:jump', label: isEn ? 'Jump to Next Problem' : '跳转到下一个问题', category: 'Schema', shortcut: 'F8', keywords: ['error', 'diagnostic', 'schema'] },
    ];
    const items: CommanderItem[] = rawItems.map((item) => ({
      ...item,
      category: normalizeCommanderCategory(item.category, item.id, isEn),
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
    for (const binding of facets.queryGlobal(KeymapFacet)) {
      if (binding.commandId.length === 0) continue;
      if (keymapShortcuts.has(binding.commandId)) continue;
      keymapShortcuts.set(
        binding.commandId,
        normalizeShortcut(binding.key),
      );
    }
    for (const command of facets.queryGlobal(CommandFacet)) {
      if (command.id.startsWith('workbench.')) continue;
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
        category: normalizeCommanderCategory(command.category, command.id, isEn),
        ...(shortcut !== undefined
          ? { shortcut: normalizeShortcut(shortcut) }
          : {}),
        keywords: [command.id, command.titleKey],
        data: command,
      });
    }
    for (const transform of facets.query(TransformFacet, NodeKind.Mapping)) {
      if (transform.id === 'json.jsTransform') continue;
      const id = `transform:${transform.id}`;
      if (seen.has(id)) continue;
      const translated = i18n.t(transform.labelKey);
      const label =
        translated.length > 0 && translated !== transform.labelKey
          ? translated
          : transform.id;
      const labelKey = label.trim().toLowerCase();
      if (seenLabels.has(labelKey)) continue;
      seen.add(id);
      seenLabels.add(labelKey);
      items.push({
        id,
        label,
        category: normalizeCommanderCategory('transform', id, isEn),
        keywords: [transform.id, transform.labelKey],
        data: transform,
      });
    }
    return items;
  }

  function executeTransformPlugin(transform: TransformPlugin): boolean {
    const store = storeSignal.peek();
    const transformCtx = {
      reader: store.reader,
      store,
      selection: store.selection.peek(),
    };
    const withRun = transform as TransformPlugin & {
      readonly run?: (
        ctx: typeof transformCtx,
      ) => Transaction | null | void | boolean;
    };
    if (typeof withRun.run === 'function') {
      const result = withRun.run(transformCtx);
      if (result === false) return false;
      if (
        result !== null &&
        result !== undefined &&
        typeof result === 'object' &&
        'steps' in result
      ) {
        store.dispatch(result as Transaction);
      }
      return true;
    }
    if (!transform.canApply(transformCtx)) return false;
    const tx = transform.buildTransaction(transformCtx);
    if (tx === null) return false;
    store.dispatch(tx);
    return true;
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
        if (item.id.startsWith('transform:')) {
          const transform =
            (isPlainRecord(item.data) &&
            typeof (item.data as unknown as TransformPlugin).buildTransaction ===
              'function'
              ? (item.data as unknown as TransformPlugin)
              : undefined) ??
            facets
              .query(TransformFacet, NodeKind.Mapping)
              .find((entry) => `transform:${entry.id}` === item.id);
          if (transform !== undefined) {
            executeTransformPlugin(transform);
            return;
          }
        }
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
          case 'settings:open':
            openSettingsModal();
            break;
          case 'plugins:open':
            openExtensionsSidebar();
            break;
          case 'shortcuts:open':
            openShortcutsModal();
            break;
          case 'theme:toggle':
            toggleTheme();
            break;
          case 'locale:toggle':
            toggleLocale();
            break;
          case 'diag:jump':
            jumpToNextProblem();
            break;
          default:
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
        label: isEn ? 'Review Changes…' : '查看更改…',
        icon: 'diff',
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
    commentCtx?: {
      readonly ownerNodeId: NodeId;
      readonly placement: TriviaSlot;
      readonly isTruncated: boolean;
    },
  ): {
    readonly entries: readonly ResolvedMenuEntry[];
    readonly context: EditorContextMenuContext;
  } {
    const context = buildEditorContextMenuContext(nodeId, tableCtx);
    const rawEntries = ui.menuRegistry.resolve('editor/context', context);
    const wrapEntries = (
      entries: readonly ResolvedMenuEntry[],
    ): readonly ResolvedMenuEntry[] =>
      entries.map((entry) => {
        if (entry.kind === 'separator') return entry;
        const originalRun = entry.run;
        const wrapped: ResolvedMenuEntry = {
          ...entry,
          ...(originalRun !== undefined
            ? {
                run: (raw?: unknown) => originalRun(raw ?? context),
              }
            : {}),
          ...(entry.submenu !== undefined
            ? { submenu: wrapEntries(entry.submenu) }
            : {}),
        };
        return wrapped;
      });
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    const commentEntries: ResolvedMenuEntry[] = [];
    const makeCommentItem = (
      id: string,
      label: string,
      icon: string,
      shortcut: string | undefined,
      run: () => void,
      danger = false,
    ): ResolvedMenuItem => ({
      kind: 'item',
      id,
      group: '0_comment',
      order: (commentEntries.length + 1) * 10,
      label,
      ...(shortcut !== undefined ? { shortcut } : {}),
      icon,
      disabled: false,
      danger,
      run,
    });
    if (commentCtx !== undefined) {
      commentEntries.push(
        makeCommentItem(
          'editor.ctx.comment.edit',
          isEn ? 'Edit Comment' : '编辑注释',
          'edit',
          'Ctrl+/',
          () => {
            requestOpenCommentEditor(
              commentCtx.ownerNodeId,
              commentCtx.placement,
            );
          },
        ),
      );
      if (commentCtx.isTruncated) {
        commentEntries.push(
          makeCommentItem(
            'editor.ctx.comment.toggleExpanded',
            isEn ? 'Expand / Collapse Comment' : '展开 / 折叠注释',
            'chevron-down',
            undefined,
            () => {
              toggleCommentExpanded(
                commentCtx.ownerNodeId,
                commentCtx.placement,
              );
            },
          ),
        );
      }
      commentEntries.push(
        makeCommentItem(
          'editor.ctx.comment.remove',
          isEn ? 'Remove Comment' : '删除注释',
          'trash',
          undefined,
          () => {
            setNodeComment(commentCtx.ownerNodeId, commentCtx.placement, '', {
              direct: true,
            });
          },
          true,
        ),
      );
      commentEntries.push({
        kind: 'separator',
        id: 'sep:comment',
      });
      return {
        entries: [...commentEntries, ...wrapEntries(rawEntries)],
        context,
      };
    }
    const wrappedRaw = wrapEntries(rawEntries);
    if (context.isTableHeader) {
      return {
        entries: wrappedRaw,
        context,
      };
    }
    const store = storeSignal.peek();
    const reader = store.reader;
    if (nodeId !== NONE_ID && reader.exists(nodeId)) {
      commentEntries.push(
        makeCommentItem(
          'editor.ctx.comment.edit',
          isEn ? 'Add / Edit Comment' : '添加 / 编辑注释',
          'edit',
          'Ctrl+/',
          () => {
            const activeStore = storeSignal.peek();
            const activeReader = activeStore.reader;
            if (!activeReader.exists(nodeId)) return;
            requestOpenCommentEditor(
              nodeId,
              resolvePrimaryCommentSlot(activeReader, nodeId),
            );
          },
        ),
        makeCommentItem(
          'editor.ctx.comment.editInline',
          isEn ? 'Add / Edit Inline Comment' : '添加 / 编辑行内注释',
          'edit',
          'Ctrl+Shift+/',
          () => {
            requestOpenCommentEditor(nodeId, 'trailing');
          },
        ),
      );
      if (nodeHasAnyComment(reader, nodeId)) {
        commentEntries.push(
          makeCommentItem(
            'editor.ctx.comment.remove',
            isEn ? 'Remove Comment' : '删除注释',
            'trash',
            undefined,
            () => {
              removeNodeComments(nodeId);
            },
            true,
          ),
        );
      }
      if (commentEntries.length > 0 && wrappedRaw.length > 0) {
        return {
          entries: [
            ...wrappedRaw,
            {
              kind: 'separator',
              id: 'sep:comment',
            },
            ...commentEntries,
          ],
          context,
        };
      }
    }
    return {
      entries: [...wrappedRaw, ...commentEntries],
      context,
    };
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
        label: both('Repair Syntax Error…', '修复语法错误…'),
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
          let selection: SemanticSelection;
          const currentSelection = store.selection.peek();
          if (
            ctx.isTableCell &&
            ctx.tableId !== null &&
            ctx.rowId !== null &&
            ctx.colKey !== null
          ) {
            if (
              currentSelection !== null &&
              currentSelection.type === 'cells' &&
              currentSelection.containerId === ctx.tableId
            ) {
              selection = currentSelection;
            } else {
              const coord = {
                rowId: ctx.rowId,
                colKey: ctx.colKey,
                ...(ctx.nodeId !== NONE_ID
                  ? { cellNodeId: ctx.nodeId }
                  : {}),
              };
              selection = {
                type: 'cells',
                containerId: ctx.tableId,
                anchor: coord,
                focus: coord,
              };
            }
          } else {
            selection = {
              type: 'nodes',
              anchorId: ctx.nodeId,
              focusId: ctx.nodeId,
              nodeIds: [ctx.nodeId],
            };
          }
          const tx = buildToggleBooleanTransaction(store, selection);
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
          ui.notify(loc('Copied value', '已复制值')(), { hue: 'cyan' });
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
    const noDocument = (): boolean => !hasOpenDocumentSignal();
    const noSelection = (): boolean =>
      !hasOpenDocumentSignal() || selectionSignal.peek() === null;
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
    const runWrapSelection = (kind: 'array' | 'object'): void => {
      if (activeTabRuntime === null) return;
      const store = storeSignal.peek();
      const tx = buildRestructTransaction(
        store,
        store.selection.peek(),
        kind,
      );
      if (tx !== null) store.dispatch(tx);
    };
    const runExtractSelection = (): void => {
      if (activeTabRuntime === null) return;
      const store = storeSignal.peek();
      const tx = buildExtractTransaction(store, store.selection.peek());
      if (tx !== null) store.dispatch(tx);
    };
    const recentSubmenu = (): readonly ExtensionMenuItemDescriptor[] => {
      const entries = recentFilesSignal.peek();
      if (entries.length === 0) {
        return [
          {
            id: 'menu.file.recent.empty',
            location: 'menubar/file',
            group: '1_empty',
            order: 10,
            icon: 'clock',
            label: loc('No Recent Files', '暂无最近文件'),
            disabled: () => true,
          },
        ];
      }
      const items: ExtensionMenuItemDescriptor[] = entries.map(
        (entry, index) => ({
          id: `menu.file.recent.${entry.id}`,
          location: 'menubar/file',
          group: '1_entries',
          order: (index + 1) * 10,
          icon: 'file',
          label: entry.fileName,
          detail: entry.formatLabel,
          run: () => {
            void openRecentFile(entry.id);
          },
        }),
      );
      items.push({
        id: 'menu.file.recent.clear',
        location: 'menubar/file',
        group: '9_clear',
        order: 10,
        icon: 'trash',
        label: loc('Clear Recent Files', '清除最近文件'),
        run: () => clearRecentFiles(),
      });
      return items;
    };
    const themeSubmenu: readonly ExtensionMenuItemDescriptor[] = [
      {
        id: 'menu.view.theme.dark',
        location: 'menubar/view',
        group: '1_theme',
        order: 10,
        icon: 'moon',
        label: loc('Dark', '深色'),
        checked: () => settingsSignal.peek().themeMode === 'dark',
        run: () => updateSettings({ themeMode: 'dark' }),
      },
      {
        id: 'menu.view.theme.light',
        location: 'menubar/view',
        group: '1_theme',
        order: 20,
        icon: 'sun',
        label: loc('Light', '浅色'),
        checked: () => settingsSignal.peek().themeMode === 'light',
        run: () => updateSettings({ themeMode: 'light' }),
      },
      {
        id: 'menu.view.theme.system',
        location: 'menubar/view',
        group: '1_theme',
        order: 30,
        icon: 'sliders',
        label: loc('System', '跟随系统'),
        checked: () => settingsSignal.peek().themeMode === 'system',
        run: () => updateSettings({ themeMode: 'system' }),
      },
    ];
    const languageSubmenu: readonly ExtensionMenuItemDescriptor[] = [
      {
        id: 'menu.view.language.zh',
        location: 'menubar/view',
        group: '1_language',
        order: 10,
        icon: 'sliders',
        label: '中文',
        checked: () => settingsSignal.peek().locale === 'zh-CN',
        run: () => updateSettings({ locale: 'zh-CN' }),
      },
      {
        id: 'menu.view.language.en',
        location: 'menubar/view',
        group: '1_language',
        order: 20,
        icon: 'sliders',
        label: 'English',
        checked: () => settingsSignal.peek().locale === 'en-US',
        run: () => updateSettings({ locale: 'en-US' }),
      },
    ];
    const descriptors: ExtensionMenuItemDescriptor[] = [
      // File
      {
        id: 'menu.file.new',
        location: 'menubar/file',
        group: '1_new_open',
        order: 10,
        icon: 'file-plus',
        shortcut: normalizeShortcut('Ctrl+Alt+N'),
        label: loc('New Document', '新建文档'),
        run: () => newTab(),
      },
      {
        id: 'menu.file.open',
        location: 'menubar/file',
        group: '1_new_open',
        order: 20,
        icon: 'folder-open',
        shortcut: normalizeShortcut('Ctrl+O'),
        label: loc('Open File…', '打开文件…'),
        run: () => {
          void openFile();
        },
      },
      {
        id: 'menu.file.new-clipboard',
        location: 'menubar/file',
        group: '1_new_open',
        order: 30,
        icon: 'clipboard-paste',
        shortcut: normalizeShortcut('Ctrl+Shift+V'),
        label: loc('New from Clipboard', '从剪贴板新建'),
        run: () => {
          void newFromClipboard();
        },
      },
      {
        id: 'menu.file.recent',
        location: 'menubar/file',
        group: '1_new_open',
        order: 40,
        icon: 'clock',
        label: loc('Recent Files', '最近文件'),
        submenu: recentSubmenu,
      },
      {
        id: 'menu.file.save',
        location: 'menubar/file',
        group: '2_save',
        order: 10,
        icon: 'save',
        shortcut: normalizeShortcut('Ctrl+S'),
        label: loc('Save', '保存'),
        disabled: noDocument,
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
        label: loc('Save As…', '另存为…'),
        disabled: noDocument,
        run: () => {
          void saveFile(true);
        },
      },
      {
        id: 'menu.file.review-changes',
        location: 'menubar/file',
        group: '2_save',
        order: 30,
        icon: 'diff',
        shortcut: normalizeShortcut('Ctrl+Shift+D'),
        label: loc('Review Changes…', '查看更改…'),
        disabled: noDocument,
        run: () => openDiffModal(),
      },
      {
        id: 'menu.file.revert',
        location: 'menubar/file',
        group: '2_save',
        order: 40,
        icon: 'refresh',
        label: loc('Revert to Saved', '还原至上次保存'),
        disabled: () => !hasOpenDocumentSignal() || !dirtySignal.peek(),
        run: () => revertToBaseline(),
      },
      {
        id: 'menu.file.close-tab',
        location: 'menubar/file',
        group: '4_close',
        order: 10,
        icon: 'x',
        label: loc('Close Tab', '关闭标签页'),
        disabled: noDocument,
        run: () => requestCloseTab(activeTabIdSignal.peek()),
      },
      {
        id: 'menu.file.close-others',
        location: 'menubar/file',
        group: '4_close',
        order: 20,
        icon: 'x',
        label: loc('Close Other Tabs', '关闭其他标签页'),
        disabled: () => tabRuntimes.length <= 1,
        run: () => requestCloseOtherTabs(activeTabIdSignal.peek()),
      },
      {
        id: 'menu.file.close-all',
        location: 'menubar/file',
        group: '4_close',
        order: 30,
        icon: 'x',
        label: loc('Close All Tabs', '关闭全部标签页'),
        disabled: noDocument,
        run: () => requestCloseAllTabs(),
      },
      {
        id: 'menu.file.settings',
        location: 'menubar/file',
        group: '5_settings',
        order: 10,
        icon: 'settings',
        shortcut: normalizeShortcut('Ctrl+,'),
        label: loc('Settings…', '设置…'),
        run: () => openSettingsModal(),
      },

      // Edit
      {
        id: 'menu.edit.undo',
        location: 'menubar/edit',
        group: '1_history',
        order: 10,
        icon: 'arrow-back',
        shortcut: normalizeShortcut('Ctrl+Z'),
        label: loc('Undo', '撤销'),
        disabled: () =>
          !hasOpenDocumentSignal() ||
          !storeSignal.peek().history.canUndo.peek(),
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
        label: loc('Redo', '重做'),
        disabled: () =>
          !hasOpenDocumentSignal() ||
          !storeSignal.peek().history.canRedo.peek(),
        run: () => {
          storeSignal.peek().history.redo();
        },
      },
      {
        id: 'menu.edit.cut',
        location: 'menubar/edit',
        group: '2_clipboard',
        order: 10,
        icon: 'edit',
        shortcut: normalizeShortcut('Ctrl+X'),
        label: loc('Cut', '剪切'),
        disabled: noSelection,
        run: () => cutSelection(),
      },
      {
        id: 'menu.edit.copy',
        location: 'menubar/edit',
        group: '2_clipboard',
        order: 20,
        icon: 'copy',
        shortcut: normalizeShortcut('Ctrl+C'),
        label: loc('Copy', '复制'),
        disabled: noSelection,
        run: () => copySelection(),
      },
      {
        id: 'menu.edit.paste',
        location: 'menubar/edit',
        group: '2_clipboard',
        order: 30,
        icon: 'clipboard',
        shortcut: normalizeShortcut('Ctrl+V'),
        label: loc('Paste', '粘贴'),
        disabled: noDocument,
        run: () => {
          void pasteFromClipboard();
        },
      },
      {
        id: 'menu.edit.duplicate',
        location: 'menubar/edit',
        group: '2_clipboard',
        order: 40,
        icon: 'copy',
        shortcut: normalizeShortcut('Ctrl+D'),
        label: loc('Duplicate', '创建副本'),
        disabled: noSelection,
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
        group: '2_clipboard',
        order: 50,
        icon: 'trash',
        shortcut: normalizeShortcut('Del'),
        danger: true,
        label: loc('Delete', '删除'),
        disabled: noSelection,
        run: () => {
          const store = storeSignal.peek();
          const tx = buildDeleteSelectionTransaction(
            store,
            store.selection.peek(),
          );
          if (tx !== null) store.dispatch(tx);
        },
      },
      {
        id: 'menu.edit.search',
        location: 'menubar/edit',
        group: '3_find',
        order: 10,
        icon: 'search',
        shortcut: normalizeShortcut('Ctrl+F'),
        label: loc('Find…', '查找…'),
        disabled: noDocument,
        run: () => openSearch('text'),
      },
      {
        id: 'menu.edit.replace',
        location: 'menubar/edit',
        group: '3_find',
        order: 20,
        icon: 'replace',
        shortcut: normalizeShortcut('Ctrl+H'),
        label: loc('Find & Replace…', '查找并替换…'),
        disabled: noDocument,
        run: () => openReplace(),
      },
      {
        id: 'menu.edit.jsonpath',
        location: 'menubar/edit',
        group: '3_find',
        order: 30,
        icon: 'filter',
        label: loc('Query JSONPath…', 'JSONPath 查询…'),
        disabled: noDocument,
        run: () => {
          if (searchModeSignal.peek() !== 'jsonpath') {
            searchQuerySignal.set('');
            searchActiveIndexSignal.set(0);
          }
          openSearch('jsonpath');
        },
      },
      {
        id: 'menu.edit.format',
        location: 'menubar/edit',
        group: '4_format',
        order: 10,
        icon: 'code',
        shortcut: normalizeShortcut('Shift+Alt+F'),
        label: loc('Format Document', '格式化文档'),
        disabled: noDocument,
        run: () => formatDocument(),
      },
      {
        id: 'menu.edit.minify',
        location: 'menubar/edit',
        group: '4_format',
        order: 20,
        icon: 'code',
        label: loc('Minify Document', '压缩文档'),
        disabled: noDocument,
        run: () => minifyDocument(),
      },

      // View
      {
        id: 'menu.view.tree',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 10,
        icon: 'blocks',
        label: loc('Tree', '树视图'),
        checked: () => viewModeSignal.peek() === 'tree',
        disabled: noDocument,
        run: () => setViewMode('tree'),
      },
      {
        id: 'menu.view.table',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 20,
        icon: 'table',
        label: loc('Table', '表格视图'),
        checked: () => viewModeSignal.peek() === 'table',
        disabled: noDocument,
        run: () => setViewMode('table'),
      },
      {
        id: 'menu.view.split',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 30,
        icon: 'code',
        label: loc('Split', '分屏源码'),
        checked: () => viewModeSignal.peek() === 'split',
        disabled: noDocument,
        run: () => setViewMode('split'),
      },
      {
        id: 'menu.view.raw',
        location: 'menubar/view',
        group: '1_view_mode',
        order: 40,
        icon: 'code',
        label: loc('Raw', '源码视图'),
        checked: () => viewModeSignal.peek() === 'raw',
        disabled: noDocument,
        run: () => setViewMode('raw'),
      },
      {
        id: 'menu.view.sidebar',
        location: 'menubar/view',
        group: '2_panels',
        order: 10,
        icon: 'panel-left',
        shortcut: normalizeShortcut('Ctrl+B'),
        label: loc('Sidebar', '侧边栏'),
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
        label: loc('Inspector', '检查器'),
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
        label: loc('Bottom Panel', '底部面板'),
        checked: () => ui.bottomPanelOpen.peek(),
        run: () => ui.toggleBottomPanel(),
      },
      {
        id: 'menu.view.fold-all',
        location: 'menubar/view',
        group: '4_fold',
        order: 10,
        icon: 'folder-minus',
        label: loc('Fold All', '全部折叠'),
        disabled: noDocument,
        run: () => foldAll(),
      },
      {
        id: 'menu.view.unfold-all',
        location: 'menubar/view',
        group: '4_fold',
        order: 20,
        icon: 'folder-plus',
        label: loc('Unfold All', '全部展开'),
        disabled: noDocument,
        run: () => unfoldAll(),
      },
      {
        id: 'menu.view.zoom-in',
        location: 'menubar/view',
        group: '5_zoom',
        order: 10,
        icon: 'plus',
        shortcut: normalizeShortcut('Ctrl++'),
        label: loc('Zoom In', '放大'),
        run: () => zoomIn(),
      },
      {
        id: 'menu.view.zoom-out',
        location: 'menubar/view',
        group: '5_zoom',
        order: 20,
        icon: 'minimize',
        shortcut: normalizeShortcut('Ctrl+-'),
        label: loc('Zoom Out', '缩小'),
        run: () => zoomOut(),
      },
      {
        id: 'menu.view.zoom-reset',
        location: 'menubar/view',
        group: '5_zoom',
        order: 30,
        icon: 'refresh',
        shortcut: normalizeShortcut('Ctrl+0'),
        label: loc('Reset Zoom', '重置缩放'),
        run: () => zoomReset(),
      },
      {
        id: 'menu.view.zoom-fit',
        location: 'menubar/view',
        group: '5_zoom',
        order: 40,
        icon: 'maximize',
        label: loc('Fit to Screen', '适应窗口'),
        run: () => zoomFit(),
      },
      {
        id: 'menu.view.theme',
        location: 'menubar/view',
        group: '6_appearance',
        order: 10,
        icon: 'sun',
        label: loc('Theme', '主题'),
        submenu: themeSubmenu,
      },
      {
        id: 'menu.view.language',
        location: 'menubar/view',
        group: '6_appearance',
        order: 20,
        icon: 'sliders',
        label: loc('Language', '语言'),
        submenu: languageSubmenu,
      },

      // Tools
      {
        id: 'menu.transform.js',
        location: 'menubar/transform',
        group: '1_transform',
        order: 10,
        icon: 'sparkles',
        shortcut: normalizeShortcut('Ctrl+Shift+T'),
        label: loc('JS Expression Transform…', 'JS 表达式变换…'),
        disabled: noDocument,
        run: () => openJsTransformModal(),
      },
      {
        id: 'menu.transform.convert-type',
        location: 'menubar/transform',
        group: '1_transform',
        order: 20,
        icon: 'switch',
        label: loc('Convert Node Type', '转换节点类型'),
        disabled: noDocument,
        submenu: typeTargets.map(
          (entry, index): ExtensionMenuItemDescriptor => ({
            id: `menu.transform.convert-type.${entry.target}`,
            location: 'menubar/transform',
            group: '1_types',
            order: (index + 1) * 10,
            icon: entry.icon,
            label: loc(entry.en, entry.zh),
            disabled: noDocument,
            run: () => switchSelectedNodeType(entry.target),
          }),
        ),
      },
      {
        id: 'menu.transform.wrap-array',
        location: 'menubar/transform',
        group: '1_transform',
        order: 30,
        icon: 'brackets',
        shortcut: normalizeShortcut('('),
        label: loc('Wrap in Array', '包裹为数组'),
        disabled: noDocument,
        run: () => runWrapSelection('array'),
      },
      {
        id: 'menu.transform.wrap-object',
        location: 'menubar/transform',
        group: '1_transform',
        order: 40,
        icon: 'blocks',
        label: loc('Wrap in Object', '包裹为对象'),
        disabled: noDocument,
        run: () => runWrapSelection('object'),
      },
      {
        id: 'menu.transform.extract',
        location: 'menubar/transform',
        group: '1_transform',
        order: 50,
        icon: 'external-link',
        shortcut: normalizeShortcut('e'),
        label: loc('Extract in Place', '原地展开'),
        disabled: noDocument,
        run: () => runExtractSelection(),
      },
      {
        id: 'menu.transform.select-schema',
        location: 'menubar/transform',
        group: '2_schema_diag',
        order: 10,
        icon: 'sliders',
        label: loc('Select JSON Schema…', '选择 JSON Schema…'),
        disabled: noDocument,
        run: () => openSchemaPicker(),
      },
      {
        id: 'menu.transform.next-problem',
        location: 'menubar/transform',
        group: '2_schema_diag',
        order: 20,
        icon: 'alert',
        shortcut: normalizeShortcut('F8'),
        label: loc('Jump to Next Problem', '跳转到下一个问题'),
        disabled: noDocument,
        run: () => jumpToNextProblem(),
      },
      {
        id: 'menu.transform.extensions',
        location: 'menubar/transform',
        group: '3_extensions',
        order: 10,
        icon: 'puzzle',
        shortcut: normalizeShortcut('Ctrl+Shift+X'),
        label: loc('Extensions', '扩展'),
        run: () => openExtensionsSidebar(),
      },

      // Help
      {
        id: 'menu.help.command-palette',
        location: 'menubar/help',
        group: '1_help',
        order: 10,
        icon: 'command',
        shortcut: normalizeShortcut('Ctrl+K'),
        label: loc('Command Palette', '命令面板'),
        run: () => openCommandPalette(),
      },
      {
        id: 'menu.help.shortcuts',
        location: 'menubar/help',
        group: '1_help',
        order: 20,
        icon: 'keyboard',
        shortcut: normalizeShortcut('?'),
        label: loc('Keyboard Shortcuts', '键盘快捷键'),
        run: () => openShortcutsModal(),
      },
      {
        id: 'menu.help.about',
        location: 'menubar/help',
        group: '2_about',
        order: 10,
        icon: 'info',
        label: loc('About TypeTree', '关于 TypeTree'),
        run: () => openAboutModal(),
      },
    ];
    return [ui.menuRegistry.registerMany(descriptors)];
  }

  function openDiffModal(): void {
    const tab = activeTabRuntime;
    if (tab === null) return;
    const baseline = tab.session.baselineText;
    const current = tab.rawDraftText ?? exportTabText(tab);
    diffBaselineTextSignal.set(baseline);
    diffCurrentTextSignal.set(current);
    const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
    void ui.openModal({
      id: 'dirty-span-diff',
      kind: 'diff',
      title: isEn ? 'Review Changes' : '查看更改',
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
    const tab = activeTabRuntime;
    if (tab === null) return;
    markInteracted();
    const session = tab.session;
    const baseline = session.baselineText;
    const init = parseBytesToTabInit(
      session.fileName,
      encoder.encode(baseline),
      session.codecId,
    );
    if (init !== null) {
      session.store = init.store;
      session.rawSourceText = baseline;
      session.formatStyle = init.formatStyle;
      session.codecMeta = init.codecMeta;
    } else {
      const parsed = parseJsonText(baseline);
      session.store = parsed.store;
      session.rawSourceText = baseline;
      session.formatStyle = parsed.style;
      session.codecMeta = parsed.meta;
    }
    session.updatedAt = Date.now();
    tab.overrideText = baseline;
    tab.rawDraftText = null;
    tab.rawDraftDirtySignal.set(false);
    tab.externalChangeState = 'none';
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

  function toggleTheme(): void {
    updateSettings({
      themeMode: theme.resolvedMode.peek() === 'dark' ? 'light' : 'dark',
    });
  }

  function openExtensionsSidebar(
    tab?: 'installed' | 'discover' | 'sources',
    highlightPluginId?: string | null,
  ): void {
    if (tab !== undefined) {
      extensionsRequestedTabSignal.set(tab);
      extensionsRequestedTabNonceSignal.set(
        extensionsRequestedTabNonceSignal.peek() + 1,
      );
    }
    if (highlightPluginId !== undefined) {
      extensionsHighlightPluginIdSignal.set(highlightPluginId);
    }
    ui.revealView('extensions.list');
  }

  async function installRecommendedPlugin(): Promise<boolean> {
    const rec = recommendedPluginSignal.peek();
    if (rec === null) return false;
    const filesToOpen = pendingRecommendedFiles.slice();
    const installed = pluginManager.plugins
      .peek()
      .some((plugin) => plugin.id === rec.pluginId);
    if (installed) {
      await pluginManager.enable(rec.pluginId);
    } else {
      await pluginManager.install({
        kind: 'index',
        indexUrl: rec.indexUrl,
        pluginId: rec.pluginId,
      });
    }
    recommendedPluginSignal.set(null);
    extensionsHighlightPluginIdSignal.set(null);
    pendingRecommendedFiles = [];
    if (filesToOpen.length > 0) {
      openDroppedFiles(filesToOpen);
    }
    return true;
  }

  function dismissRecommendedPlugin(): void {
    recommendedPluginSignal.set(null);
    extensionsHighlightPluginIdSignal.set(null);
    pendingRecommendedFiles = [];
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
    const tab = activeTabRuntime;
    if (tab === null) return;
    if (mode === 'table') {
      const reader = tab.session.store.reader;
      const targetTableId =
        activeTableIdSignal.peek() ??
        findFirstTabularNode(reader, reader.rootId);
      if (targetTableId === null) {
        ui.notify(
          loc(
            'No tabular array or record collection found in this document',
            '当前文档中未找到适合表格视图的数组或记录集合',
          )(),
          { hue: 'amber' },
        );
        return;
      }
      tab.session.viewMode = mode;
      tab.session.updatedAt = Date.now();
      viewModeSignal.set(mode);
      const selectedId = resolveSelectedNodeId(
        tab.session.store.selection.peek(),
      );
      if (
        selectedId === null ||
        selectedId === NONE_ID ||
        !isNodeAncestorOf(reader, targetTableId, selectedId)
      ) {
        selectNode(targetTableId);
      }
      tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
      scheduleSessionSave();
      return;
    }
    tab.session.viewMode = mode;
    tab.session.updatedAt = Date.now();
    viewModeSignal.set(mode);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function setActiveSchemaUri(uri: string | null): void {
    markInteracted();
    const tab = activeTabRuntime;
    if (tab === null) return;
    tab.session.activeSchemaUri = uri;
    tab.session.updatedAt = Date.now();
    activeSchemaUriSignal.set(uri);
    tabStateVersionSignal.set(tabStateVersionSignal.peek() + 1);
    scheduleSessionSave();
  }

  function setFrameMs(ms: number): void {
    frameMsSignal.set(ms);
    const sample: FrameMetricSample = { frameMs: ms };
    for (const listener of Array.from(frameMetricListeners)) {
      try {
        listener(sample);
      } catch {
        // A misbehaving metric subscriber must not affect the frame loop.
      }
    }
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
    if (diag.source === 'syntax') {
      openRepairErrorModal(diag.nodeId);
      return true;
    }
    if (diag.source === 'duplicate') {
      const parentId = reader.parent(diag.nodeId);
      if (parentId === NONE_ID || !reader.exists(parentId)) return false;
      const children = childIdsOf(reader, parentId);
      const index = children.indexOf(diag.nodeId);
      if (!(index >= 0 && index % 2 === 0 && index + 1 < children.length)) {
        return false;
      }
      markInteracted();
      const selectionBefore = store.selection.peek();
      const neighbor =
        children[index + 2] ?? children[index - 2] ?? parentId;
      const splice: SpliceChildrenStep = {
        type: 'SpliceChildren',
        parentId,
        index,
        deleteCount: 2,
        insert: [],
      };
      const tx: Transaction = {
        steps: [splice],
        selectionBefore,
        selectionAfter: {
          type: 'nodes',
          anchorId: neighbor,
          focusId: neighbor,
          nodeIds: [neighbor],
        },
        label: 'Remove duplicate key',
        origin: 'json.quickFix.duplicateKey',
        addToHistory: true,
      };
      store.dispatch(tx);
      return true;
    }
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
      ...(config.filter?.colKey !== undefined
        ? { filterColKey: config.filter.colKey }
        : {}),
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

  function setTableColumnFilter(
    tableId: NodeId,
    colKey: string | undefined,
    query: string,
  ): void {
    delegatingViewState.updateTableConfig(tableId, (prev) => {
      if (colKey === undefined && query.trim().length === 0) {
        const { filter: _removed, ...rest } = prev;
        return rest;
      }
      const previousFilter = prev.filter;
      return {
        ...prev,
        filter: {
          ...(colKey !== undefined ? { colKey } : {}),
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

  function reorderTableColumn(
    tableId: NodeId,
    colKey: string,
    toIndex: number,
  ): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    if (!Number.isInteger(toIndex)) return;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const visibleCols = meta.columns.filter(
      (column) => column.key !== '_extra' && column.isExtra !== true,
    );
    let pinnedCount = 0;
    for (const column of visibleCols) {
      if (column.pinned === 'left') pinnedCount += 1;
      else break;
    }
    const visibleKeys = visibleCols.map((column) => column.key);
    const fromIndex = visibleKeys.indexOf(colKey);
    if (
      fromIndex < pinnedCount ||
      fromIndex < 0 ||
      toIndex < pinnedCount ||
      toIndex >= visibleKeys.length ||
      toIndex === fromIndex
    ) {
      return;
    }
    const nextVisible = visibleKeys.slice();
    const [moved] = nextVisible.splice(fromIndex, 1);
    if (moved === undefined) return;
    nextVisible.splice(toIndex, 0, moved);
    const config = delegatingViewState.getTableConfig(tableId);
    const hiddenKeys: string[] = [];
    const seen = new Set<string>(nextVisible);
    const appendHidden = (key: string): void => {
      if (key === '_extra' || seen.has(key)) return;
      seen.add(key);
      hiddenKeys.push(key);
    };
    if (config?.columnOrder !== undefined) {
      for (const key of config.columnOrder) appendHidden(key);
    }
    if (config?.hiddenColumns !== undefined) {
      for (const key of config.hiddenColumns) appendHidden(key);
    }
    reorderTableColumns(delegatingViewState, tableId, [
      ...nextVisible,
      ...hiddenKeys,
    ]);
  }

  function moveTableColumn(tableId: NodeId, colKey: string, dir: -1 | 1): void {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    const schemaColumns = inferSchemaColumns(reader, tableId);
    const meta = buildJsonDataTableMeta(reader, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    const visibleCols = meta.columns.filter(
      (column) => column.key !== '_extra' && column.isExtra !== true,
    );
    let pinnedCount = 0;
    for (const column of visibleCols) {
      if (column.pinned === 'left') pinnedCount += 1;
      else break;
    }
    const keys = visibleCols.map((column) => column.key);
    const index = keys.indexOf(colKey);
    if (index < 0 || index < pinnedCount) return;
    const targetIndex = index + dir;
    if (targetIndex < pinnedCount || targetIndex >= keys.length) return;
    reorderTableColumn(tableId, colKey, targetIndex);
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
    const schemaColumns = inferSchemaColumns(store.reader, tableId);
    const tx = buildCommitTableSortTransaction(store, tableId, {
      viewState: delegatingViewState,
      ...(schemaColumns !== undefined ? { schemaColumns } : {}),
    });
    if (tx !== null) store.dispatch(tx);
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

  function getTableRowIds(reader: DocReader, tableId: NodeId): NodeId[] {
    if (isJsonArray(reader, tableId)) return childIdsOf(reader, tableId);
    if (isJsonObject(reader, tableId)) {
      return mappingPairsOf(reader, tableId).map((pair) => pair.valueId);
    }
    return [];
  }

  function getSelectedTableRowIds(tableId: NodeId): NodeId[] {
    const store = storeSignal.peek();
    const reader = store.reader;
    if (
      tableId === NONE_ID ||
      !reader.exists(tableId) ||
      (!isJsonArray(reader, tableId) && !isJsonObject(reader, tableId))
    ) {
      return [];
    }
    const selection = store.selection.peek();
    const result: NodeId[] = [];
    const seen = new Set<NodeId>();
    const add = (id: NodeId): void => {
      if (id === NONE_ID || !reader.exists(id) || seen.has(id)) return;
      seen.add(id);
      result.push(id);
    };
    if (selection?.type === 'cells' && selection.containerId === tableId) {
      const schemaColumns = inferSchemaColumns(reader, tableId);
      const projected = buildProjectedTableModel(
        reader,
        tableId,
        undefined,
        {
          viewState: delegatingViewState,
          ...(schemaColumns !== undefined ? { schemaColumns } : {}),
        },
      );
      const projectedRows = projected.rowIds;
      const anchorIdx = projectedRows.indexOf(selection.anchor.rowId);
      const focusIdx = projectedRows.indexOf(selection.focus.rowId);
      if (anchorIdx >= 0 && focusIdx >= 0) {
        const min = Math.min(anchorIdx, focusIdx);
        const max = Math.max(anchorIdx, focusIdx);
        for (let i = min; i <= max; i++) {
          const rowId = projectedRows[i];
          if (rowId !== undefined) add(rowId);
        }
      } else {
        add(selection.anchor.rowId);
        add(selection.focus.rowId);
      }
      return result;
    }
    const candidates: readonly NodeId[] =
      selection?.type === 'nodes'
        ? selection.nodeIds
        : (() => {
            const single = resolveSelectedNodeId(selection);
            return single !== null ? [single] : [];
          })();
    for (const candidate of candidates) {
      if (candidate === NONE_ID || !reader.exists(candidate)) continue;
      let current = candidate;
      let guard = 0;
      while (
        current !== NONE_ID &&
        current !== tableId &&
        guard++ < 64
      ) {
        const parent = reader.parent(current);
        if (parent === tableId) {
          if (
            isJsonObject(reader, tableId) &&
            (reader.flags(current) & FLAG_IS_KEY) !== 0
          ) {
            const val = reader.nextSibling(current);
            if (val !== NONE_ID) add(val);
          } else {
            add(current);
          }
          break;
        }
        current = parent;
      }
    }
    return result;
  }

  function insertTableRowRelative(
    tableId: NodeId,
    rowId: NodeId | undefined,
    mode: 'above' | 'below',
  ): void {
    markInteracted();
    const store = storeSignal.peek();
    const reader = store.reader;
    if (tableId === NONE_ID || !reader.exists(tableId)) return;
    const rows = getTableRowIds(reader, tableId);
    let targetRowId: NodeId | undefined = rowId;
    if (targetRowId === undefined) {
      targetRowId = getSelectedTableRowIds(tableId)[0];
    }
    let afterRowId: NodeId | undefined;
    let insertAtStart = false;
    if (
      targetRowId !== undefined &&
      targetRowId !== NONE_ID &&
      reader.exists(targetRowId)
    ) {
      if (mode === 'below') {
        afterRowId = targetRowId;
      } else {
        const idx = rows.indexOf(targetRowId);
        if (idx > 0) {
          afterRowId = rows[idx - 1];
        } else {
          insertAtStart = true;
        }
      }
    }
    const result = buildInsertTableRowTransaction(
      store,
      tableId,
      afterRowId !== undefined ? { afterRowId } : undefined,
    );
    if (result === null) return;
    let tx = result.tx;
    if (insertAtStart) {
      tx = {
        ...tx,
        steps: tx.steps.map((step) =>
          step.type === 'SpliceChildren' ? { ...step, index: 0 } : step,
        ),
      };
    }
    store.dispatch(tx);
    revealNode(result.firstCellId);
  }

  function insertTableRowAbove(tableId: NodeId, rowId?: NodeId): void {
    insertTableRowRelative(tableId, rowId, 'above');
  }

  function insertTableRowBelow(tableId: NodeId, rowId?: NodeId): void {
    insertTableRowRelative(tableId, rowId, 'below');
  }

  function duplicateSelectedTableRows(tableId: NodeId): void {
    markInteracted();
    const store = storeSignal.peek();
    const rowIds = getSelectedTableRowIds(tableId);
    if (rowIds.length === 0) return;
    const tx = buildDuplicateTableRowsTransaction(store, tableId, rowIds);
    if (tx !== null) store.dispatch(tx);
  }

  function deleteSelectedTableRows(tableId: NodeId): void {
    markInteracted();
    const store = storeSignal.peek();
    const rowIds = getSelectedTableRowIds(tableId);
    if (rowIds.length === 0) return;
    const tx = buildDiscreteRowDeleteTransaction(store, tableId, rowIds);
    if (tx !== null) store.dispatch(tx);
  }

  function addTableColumn(
    tableId: NodeId,
    colKey: string,
    defaultValue?: unknown,
  ): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const tx = buildAddTableColumnTransaction(
      store,
      tableId,
      colKey,
      { defaultValue: defaultValue ?? null, viewState: delegatingViewState },
    );
    if (tx === null) return false;
    store.dispatch(tx);
    return true;
  }

  function deleteTableColumn(tableId: NodeId, colKey: string): boolean {
    markInteracted();
    const store = storeSignal.peek();
    const tx = buildDeleteTableColumnTransaction(
      store,
      tableId,
      colKey,
      { viewState: delegatingViewState },
    );
    if (tx === null) return false;
    store.dispatch(tx);
    return true;
  }

  function exportActiveTable(formatOrId: string): void {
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
    const needle = formatOrId.trim().toLowerCase();
    const exporters = tableExportersSignal.peek();
    const exporter =
      exporters.find((entry) => entry.id === formatOrId) ??
      exporters.find((entry) => {
        const idLower = entry.id.toLowerCase();
        const extLower = entry.extension.toLowerCase();
        return (
          idLower.endsWith(`.${needle}`) ||
          extLower.replace(/^\./, '') === needle ||
          (needle === 'markdown' && extLower === '.md')
        );
      });
    if (exporter === undefined) {
      ui.notify(
        i18n.locale.peek().toLowerCase().startsWith('en')
          ? `Table exporter "${formatOrId}" is unavailable`
          : `表格导出器 "${formatOrId}" 不可用`,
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
    const output = exporter.exportTable({
      reader: store.reader,
      tableId,
      columns: meta.columns.map((column) => ({
        key: column.key,
        title: column.title,
      })),
      rowIds: meta.rowIds,
    });
    const extension = exporter.extension.replace(/^\./, '');
    const activeName =
      activeTabRuntime?.session.fileName.replace(/\.[^.]+$/, '') || 'table';
    const fileName =
      extension.length > 0 ? `${activeName}.${extension}` : activeName;
    if (output instanceof Uint8Array) {
      downloadBytesFile(fileName, output, exporter.mimeType);
    } else {
      downloadTextFile(fileName, output, exporter.mimeType);
    }
    const label =
      typeof exporter.label === 'function' ? exporter.label() : exporter.label;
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
      const dirty = isTabDirty(tab);
      const text = tab.rawDraftText ?? exportTabText(tab);
      const includeSource = dirty || text.length <= MAX_SESSION_SOURCE_CHARS;
      tabs.push({
        id: session.id,
        title: session.fileName,
        formatLabel: session.formatLabel,
        ...(includeSource ? { sourceText: text } : {}),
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
        ...(session.filePath !== undefined
          ? { filePath: session.filePath }
          : {}),
        ...(session.diskFingerprint !== undefined &&
        session.diskFingerprint !== null
          ? {
              diskFingerprint: {
                size: session.diskFingerprint.size,
                mtimeMs: session.diskFingerprint.mtimeMs,
              },
            }
          : {}),
        ...(dirty && session.baselineText.length <= MAX_SESSION_SOURCE_CHARS
          ? { baselineText: session.baselineText }
          : {}),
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
          if (rawTab.dirty === true) {
            sourceText = '{\n  \n}\n';
          } else {
            continue;
          }
        }
        let store: DocStore | null = null;
        let formatStyle: JsonFormatStyle | null = null;
        let codecMeta: JsonCodecMetadata | null = null;
        let restoredCodecId: string | undefined = rawTab.codecId;
        let restoredByCodec = false;
        if (rawTab.codecId !== undefined && rawTab.codecId !== JSON_CODEC_ID) {
          const codec = facets
            .queryGlobal(CodecFacet)
            .find((entry) => entry.id === rawTab.codecId);
          if (codec !== undefined) {
            try {
              const parsedCodec = codec.parse(encoder.encode(sourceText));
              store = createDocStoreFromParsed(parsedCodec);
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
            baselineText: rawTab.baselineText ?? sourceText,
            rawSourceText: sourceText,
            formatStyle,
            codecMeta,
            activeSchemaUri: rawTab.schemaUri,
            viewMode: rawTab.viewMode,
            ...(rawTab.presetId !== undefined
              ? { presetId: rawTab.presetId }
              : {}),
            ...(restoredCodecId !== undefined ? { codecId: restoredCodecId } : {}),
            ...(rawTab.filePath !== undefined
              ? { filePath: rawTab.filePath }
              : {}),
            ...(rawTab.diskFingerprint !== undefined
              ? { diskFingerprint: rawTab.diskFingerprint }
              : {}),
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
  const hasCommentsSignal = computed<boolean>(() => {
    if (!hasOpenDocumentSignal()) return false;
    const store = storeSignal();
    revSignal();
    const reader = store.reader;
    return reader.hasAnyTrivia && !reader.triviaEntries().next().done;
  });
  const activeSavedRevSignal = computed<number>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime?.savedRevSignal() ?? 0;
  });
  const dirtySignal = computed<boolean>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    revSignal();
    return activeTabRuntime !== null ? isTabDirty(activeTabRuntime) : false;
  });
  const activeFilePathSignal = computed<string | null>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime?.session.filePath ?? null;
  });
  const activeTabExternalChangeSignal = computed<
    'none' | 'changed' | 'removed'
  >(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime?.externalChangeState ?? 'none';
  });
  const rawDraftDirtySignal = computed<boolean>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime?.rawDraftDirtySignal() ?? false;
  });
  const rawDraftTextSignal = computed<string | null>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime?.rawDraftText ?? null;
  });
  const selectionSignal = computed<SemanticSelection | null>(() =>
    storeSignal().selection(),
  );

  const fastScanSignal = computed<{
    readonly items: readonly UnifiedDiagnostic[];
    readonly nodeCount: number;
  }>(() => {
    const locale = i18n.locale();
    const isEn = locale.toLowerCase().startsWith('en');
    duplicateIndexVersionSignal();
    if (!hasOpenDocumentSignal()) return { items: [], nodeCount: 0 };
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
            message: isEn
              ? `Syntax error: ${reader.rawText(id).slice(0, 48)}`
              : `语法错误：${reader.rawText(id).slice(0, 48)}`,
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
    const duplicateDiagnostics =
      activeTabRuntime?.duplicateKeyIndex.getDiagnostics(reader) ?? [];
    for (const dup of duplicateDiagnostics) {
      items.push(
        attachLineColForNode(reader, dup.keyId, {
          nodeId: dup.keyId,
          severity: 'warning',
          source: 'duplicate',
          message: isEn
            ? `Duplicate key "${dup.key}"`
            : `重复键 "${dup.key}"`,
          path: computeJsonPath(reader, dup.keyId),
        }),
      );
    }
    return { items, nodeCount };
  });

  const fastDiagnosticsSignal = computed<readonly UnifiedDiagnostic[]>(
    () => fastScanSignal().items,
  );
  const schemaDiagnosticsSignal = signal<readonly UnifiedDiagnostic[]>([]);
  const localizedSchemaDiagnosticsSignal = computed<
    readonly UnifiedDiagnostic[]
  >(() => {
    const isEn = i18n.locale().toLowerCase().startsWith('en');
    return schemaDiagnosticsSignal().map((diagnostic) =>
      localizeSchemaDiagnostic(diagnostic, isEn),
    );
  });
  const diagnosticsSignal = computed<readonly UnifiedDiagnostic[]>(() => [
    ...fastDiagnosticsSignal(),
    ...localizedSchemaDiagnosticsSignal(),
  ]);
  const errorCountSignal = computed<number>(() => {
    let count = 0;
    for (const diag of diagnosticsSignal()) {
      if (diag.severity === 'error') count++;
    }
    return count;
  });
  const warningCountSignal = computed<number>(() => {
    let count = 0;
    for (const diag of diagnosticsSignal()) {
      if (diag.severity === 'warning') count++;
    }
    return count;
  });

  const diagnosticMapSignal = signal<ReadonlyMap<NodeId, 'error' | 'warning'>>(
    new Map(),
  );

  const selectedPathSignal = computed<string>(() => {
    if (!hasOpenDocumentSignal()) return '';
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
    const locale = i18n.locale();
    const isEn = locale.toLowerCase().startsWith('en');
    if (!hasOpenDocumentSignal()) return i18n.t('selection.none');
    const store = storeSignal();
    revSignal();
    const sel = selectionSignal();
    if (sel === null) return i18n.t('selection.none');
    const reader = store.reader;
    switch (sel.type) {
      case 'nodes': {
        const count = sel.nodeIds.length;
        const focus = sel.focusId;
        let kindLabel: string;
        if (!reader.exists(focus)) {
          kindLabel = isEn ? 'None' : '无';
        } else if (reader.kind(focus) === NodeKind.Error) {
          kindLabel = isEn ? 'Syntax Error' : '语法错误';
        } else if ((reader.flags(focus) & FLAG_IS_KEY) !== 0) {
          kindLabel = isEn ? 'Key' : '键';
        } else if (reader.kind(focus) === NodeKind.Mapping) {
          const n = Math.floor(reader.childCount(focus) / 2);
          kindLabel = isEn
            ? `Object · ${n} ${n === 1 ? 'item' : 'items'}`
            : `对象 · ${n} 项`;
        } else if (reader.kind(focus) === NodeKind.Sequence) {
          const n = reader.childCount(focus);
          kindLabel = isEn
            ? `Array · ${n} ${n === 1 ? 'item' : 'items'}`
            : `数组 · ${n} 项`;
        } else if (reader.subKind(focus) === ScalarSubKind.BigInt) {
          kindLabel = isEn ? 'BigInt' : '大整数';
        } else if (reader.subKind(focus) === ScalarSubKind.Number) {
          kindLabel = isEn ? 'Number' : '数字';
        } else if (reader.subKind(focus) === ScalarSubKind.String) {
          kindLabel = isEn ? 'String' : '字符串';
        } else if (reader.subKind(focus) === ScalarSubKind.Null) {
          kindLabel = isEn ? 'Null' : '空值';
        } else {
          kindLabel = isEn ? 'Boolean' : '布尔值';
        }
        return count > 1
          ? isEn
            ? `${count} nodes · ${kindLabel}`
            : `${count} 个节点 · ${kindLabel}`
          : kindLabel;
      }
      case 'slot':
        return isEn ? `Slot #${sel.index}` : `插入位 #${sel.index}`;
      case 'cells':
        return isEn
          ? `Cell [${sel.focus.colKey}]`
          : `单元格 [${sel.focus.colKey}]`;
      case 'text':
        return isEn ? 'Text' : '文本';
    }
  });

  const selectedSchemaTypeSignal = computed<EvaluatedJsonType | null>(() => {
    if (!hasOpenDocumentSignal()) return null;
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
    if (!hasOpenDocumentSignal()) return [];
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
    readonly truncated: boolean;
  }>(() => {
    const query = searchQuerySignal().trim();
    const mode = searchModeSignal();
    const viewMode = viewModeSignal();
    drillVersionSignal();
    if (!hasOpenDocumentSignal()) {
      return { matches: [], error: null, truncated: false };
    }
    const store = storeSignal();
    revSignal();
    const tab = activeTabRuntime;
    if (tab === null) return { matches: [], error: null, truncated: false };
    const caseSensitive = searchCaseSensitiveSignal();
    const scope = searchScopeSignal();
    if (query.length === 0) {
      return { matches: [], error: null, truncated: false };
    }
    const reader = store.reader;
    const visibleRootId = resolveSearchVisibleRoot(reader, tab, viewMode);
    const scopeMatches = (
      matches: readonly JsonSearchMatch[],
    ): readonly JsonSearchMatch[] =>
      visibleRootId === reader.rootId
        ? matches
        : matches.filter((match) =>
            isNodeAncestorOf(reader, visibleRootId, match.nodeId),
          );
    if (mode === 'jsonpath' || query.startsWith('$')) {
      const res = queryJsonPath(reader, query);
      return {
        matches: scopeMatches(res.matches),
        error: res.error ?? null,
        truncated: false,
      };
    }
    try {
      const matches = searchJsonDocument(reader, query, {
        regex: mode === 'regex',
        caseSensitive,
        keysOnly: scope === 'keys',
        valuesOnly: scope === 'values',
        maxResults: 501,
      });
      const scoped = scopeMatches(matches);
      if (scoped.length > 500) {
        return {
          matches: scoped.slice(0, 500),
          error: null,
          truncated: true,
        };
      }
      return { matches: scoped, error: null, truncated: false };
    } catch (err) {
      return {
        matches: [],
        error: err instanceof Error ? err.message : String(err),
        truncated: false,
      };
    }
  });

  const rawSearchResultSignal = computed<{
    readonly matches: readonly RawSearchMatch[];
    readonly truncated: boolean;
    readonly error: string | null;
  }>(() => {
    hasOpenDocumentSignal();
    tabStateVersionSignal();
    activeTabIdSignal();
    storeSignal();
    revSignal();
    rawDraftTextSignal();
    if (viewModeSignal() !== 'raw') {
      return { matches: [], truncated: false, error: null };
    }
    if (!hasOpenDocumentSignal()) {
      return { matches: [], truncated: false, error: null };
    }
    const query = searchQuerySignal().trim();
    if (query.length === 0) {
      return { matches: [], truncated: false, error: null };
    }
    const tab = activeTabRuntime;
    if (tab === null) {
      return { matches: [], truncated: false, error: null };
    }
    const text = tab.rawDraftText ?? exportTabText(tab);
    const mode = searchModeSignal();
    if (mode === 'jsonpath') {
      return { matches: [], truncated: false, error: null };
    }
    const caseSensitive = searchCaseSensitiveSignal();
    const matches: RawSearchMatch[] = [];
    const limit = 500;
    const pushMatch = (start: number, end: number): void => {
      let line = 1;
      let lineStart = 0;
      for (let i = 0; i < start; i++) {
        if (text.charCodeAt(i) === 0x0a) {
          line++;
          lineStart = i + 1;
        }
      }
      let lineEnd = text.indexOf('\n', start);
      if (lineEnd < 0) lineEnd = text.length;
      const rawLine = text.slice(lineStart, lineEnd).replace(/\r$/, '');
      const preview =
        rawLine.length > 120 ? `${rawLine.slice(0, 120)}…` : rawLine;
      matches.push({
        start,
        end,
        line,
        col: start - lineStart + 1,
        preview,
      });
    };
    if (mode === 'regex') {
      let pattern: RegExp;
      try {
        pattern = new RegExp(query, caseSensitive ? 'g' : 'gi');
      } catch (err) {
        return {
          matches: [],
          truncated: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        if (match[0].length === 0) {
          pattern.lastIndex++;
          if (pattern.lastIndex > text.length) break;
          continue;
        }
        const start = match.index;
        pushMatch(start, start + match[0].length);
        if (matches.length > limit) break;
      }
    } else {
      const haystack = caseSensitive ? text : text.toLowerCase();
      const needle = caseSensitive ? query : query.toLowerCase();
      let from = 0;
      while (from <= haystack.length - needle.length) {
        const index = haystack.indexOf(needle, from);
        if (index < 0) break;
        pushMatch(index, index + needle.length);
        if (matches.length > limit) break;
        from = index + Math.max(1, needle.length);
      }
    }
    if (matches.length > limit) {
      return { matches: matches.slice(0, limit), truncated: true, error: null };
    }
    return { matches, truncated: false, error: null };
  });

  const searchMatchesSignal = computed<readonly JsonSearchMatch[]>(
    () => searchResultSignal().matches,
  );
  const searchErrorSignal = computed<string | null>(() => {
    if (viewModeSignal() === 'raw') {
      return rawSearchResultSignal().error;
    }
    return searchResultSignal().error;
  });
  const rawSearchMatchesSignal = computed<readonly RawSearchMatch[]>(
    () => rawSearchResultSignal().matches,
  );
  const searchTruncatedSignal = computed<boolean>(() => {
    if (viewModeSignal() === 'raw') {
      return rawSearchResultSignal().truncated;
    }
    return searchResultSignal().truncated;
  });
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
    if (!hasOpenDocumentSignal()) return null;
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
    const spanStart = reader.spanStart(nodeId);
    const spanEnd = reader.spanEnd(nodeId);
    let raw: string;
    let rawWasTruncated = false;
    if (spanEnd - spanStart > 512 && !reader.hasRawOverride(nodeId)) {
      let previewEnd = Math.min(spanEnd, spanStart + 256);
      if (previewEnd < spanEnd) {
        while (
          previewEnd > spanStart &&
          ((reader.sourceBytes[previewEnd] ?? 0) & 0xc0) === 0x80
        ) {
          previewEnd--;
        }
      }
      raw = decoder.decode(reader.sourceBytes.subarray(spanStart, previewEnd));
      rawWasTruncated = true;
    } else {
      raw = reader.rawText(nodeId);
    }
    const rawPreview =
      raw.length > 80
        ? `${raw.slice(0, 80)}…`
        : rawWasTruncated
          ? `${raw}…`
          : raw;
    const commentTargets = resolveJsonCommentTargets(reader, nodeId);
    const readSlot = (targetId: NodeId, slot: TriviaSlot): string | undefined => {
      if (targetId === NONE_ID || !reader.exists(targetId)) return undefined;
      const slotRaw = reader.triviaOf(targetId)?.[slot];
      if (slotRaw === undefined || slotRaw.trim().length === 0) {
        return undefined;
      }
      return slotRaw;
    };
    const leadingRaw = readSlot(commentTargets.leadingTargetId, 'leading');
    const trailingRaw = readSlot(commentTargets.trailingTargetId, 'trailing');
    const danglingRaw = readSlot(commentTargets.danglingTargetId, 'dangling');
    const comments = {
      leadingTargetId: commentTargets.leadingTargetId,
      trailingTargetId: commentTargets.trailingTargetId,
      danglingTargetId: commentTargets.danglingTargetId,
      leadingText:
        leadingRaw !== undefined ? jsonCommentSyntax.decode(leadingRaw) : '',
      trailingText:
        trailingRaw !== undefined ? jsonCommentSyntax.decode(trailingRaw) : '',
      danglingText:
        danglingRaw !== undefined ? jsonCommentSyntax.decode(danglingRaw) : '',
      hasLeading: leadingRaw !== undefined,
      hasTrailing: trailingRaw !== undefined,
      hasDangling: danglingRaw !== undefined,
      isContainer:
        commentTargets.danglingTargetId !== NONE_ID &&
        reader.exists(commentTargets.danglingTargetId),
    };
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
      comments,
    };
  });

  const selectedNodeVariantsSignal = computed<readonly SchemaVariantInfo[]>(
    () => {
      if (!hasOpenDocumentSignal()) return [];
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
      const codec =
        session.codecId !== undefined && session.codecId !== JSON_CODEC_ID
          ? facets
              .queryGlobal(CodecFacet)
              .find((entry) => entry.id === session.codecId)
          : undefined;
      let formatBadge: string;
      if (codec?.badgeLabel !== undefined && codec.badgeLabel.length > 0) {
        formatBadge = codec.badgeLabel;
      } else if (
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
        ...(session.filePath !== undefined
          ? { filePath: session.filePath }
          : {}),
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
    return activeTabRuntime?.session.formatLabel ?? '';
  });

  const drillRootIdSignal = computed<NodeId>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    return activeTabRuntime?.session.drillStack.activeRootId ?? NONE_ID;
  });

  const drillLabelSignal = computed<string | null>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    drillVersionSignal();
    const tab = activeTabRuntime;
    if (tab === null) return null;
    const stack = tab.session.drillStack;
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
    if (!hasOpenDocumentSignal()) return null;
    const tab = activeTabRuntime;
    if (tab === null) return null;
    const reader = store.reader;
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
    const seenModes = new Set<string>(['auto']);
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
      } else if (lens.id !== 'json.raw') {
        if (lens.canRender({ reader, nodeId: containerId, kind, traits })) {
          const pluginMode = lens.id;
          if (!seenModes.has(pluginMode)) {
            seenModes.add(pluginMode);
            const translated = i18n.t(lens.labelKey);
            const label =
              translated.length > 0 && translated !== lens.labelKey
                ? translated
                : lens.labelKey;
            options.push({
              id: pluginMode as JsonLensMode,
              lensId: lens.id,
              label,
              icon: lens.icon ?? 'puzzle',
            });
          }
        }
        continue;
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
    if (!hasOpenDocumentSignal()) return [];
    const tab = activeTabRuntime;
    if (tab === null) return [];
    const reader = store.reader;
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return [];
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
    if (!hasOpenDocumentSignal()) return null;
    const tab = activeTabRuntime;
    if (tab === null) return null;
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
    const drillRoot = tab.session.drillStack.activeRootId;
    if (isActiveTableCandidate(drillRoot)) return drillRoot;
    if (isActiveTableCandidate(reader.rootId)) return reader.rootId;
    if (viewMode === 'table') {
      return findFirstTabularNode(reader, reader.rootId);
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
    facets.version();
    return buildShortcutsCatalog(i18n.locale(), {
      bindings: facets.queryGlobal(KeymapFacet),
      commands: facets.queryGlobal(CommandFacet),
      resolveLabel: (cmd) => {
        const t = i18n.t(cmd.titleKey);
        return t !== cmd.titleKey ? t : cmd.id;
      },
      isMac: isMacPlatform(),
    });
  });

  const activeCodecIdSignal = computed<string>(() => {
    tabStateVersionSignal();
    activeTabIdSignal();
    return activeTabRuntime?.session.codecId ?? JSON_CODEC_ID;
  });

  const documentOutlineSignal = computed<readonly DocumentOutlineItem[]>(
    () => {
      if (!hasOpenDocumentSignal()) return [];
      const store = storeSignal();
      revSignal();
      const reader = store.reader;
      const rootId = reader.rootId;
      if (rootId === NONE_ID || !reader.exists(rootId)) return [];
      const items: DocumentOutlineItem[] = [];
      const maxItems = 500;
      const pushNode = (
        id: NodeId,
        depth: number,
        label: string,
        parentId: NodeId | null,
      ): void => {
        if (items.length >= maxItems || depth > 6) return;
        if (id === NONE_ID || !reader.exists(id)) return;
        if ((reader.flags(id) & FLAG_IS_KEY) !== 0) return;
        const kind = reader.kind(id);
        const isErr = kind === NodeKind.Error || isJsonError(reader, id);
        const isObj = isJsonObject(reader, id);
        const isArr = isJsonArray(reader, id);
        const childCount = isObj
          ? Math.floor(reader.childCount(id) / 2)
          : isArr
            ? reader.childCount(id)
            : undefined;
        const hasChildren =
          (isObj && childCount !== undefined && childCount > 0) ||
          (isArr && childCount !== undefined && childCount > 0);
        const raw = !isObj && !isArr ? reader.rawText(id) : '';
        const displayLabel =
          label.length > 0
            ? label
            : raw.length > 60
              ? `${raw.slice(0, 60)}…`
              : raw;
        items.push({
          nodeId: id,
          path: computeJsonPath(reader, id),
          label: displayLabel,
          kind: isErr ? 'error' : isObj ? 'object' : isArr ? 'array' : 'scalar',
          depth,
          parentId,
          hasChildren,
          ...(childCount !== undefined ? { childCount } : {}),
        });
        if (depth >= 6 || items.length >= maxItems) return;
        if (isObj) {
          for (const pair of mappingPairsOf(reader, id)) {
            if (items.length >= maxItems) break;
            pushNode(pair.valueId, depth + 1, pair.key, id);
          }
        } else if (isArr) {
          let child = reader.firstChild(id);
          let index = 0;
          while (child !== NONE_ID && items.length < maxItems) {
            pushNode(child, depth + 1, `[${index}]`, id);
            child = reader.nextSibling(child);
            index++;
          }
        }
      };
      const rootObj = isJsonObject(reader, rootId);
      const rootArr = isJsonArray(reader, rootId);
      if (rootObj) {
        for (const pair of mappingPairsOf(reader, rootId)) {
          if (items.length >= maxItems) break;
          pushNode(pair.valueId, 1, pair.key, null);
        }
      } else if (rootArr) {
        let child = reader.firstChild(rootId);
        let index = 0;
        while (child !== NONE_ID && items.length < maxItems) {
          pushNode(child, 1, `[${index}]`, null);
          child = reader.nextSibling(child);
          index++;
        }
      } else {
        pushNode(rootId, 0, '$', null);
      }
      return items;
    },
  );

  const workbenchService: WorkbenchService = {
    store: storeSignal,
    rev: revSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    activeCodecId: activeCodecIdSignal,
    hasOpenDocument: hasOpenDocumentSignal,
    dirty: dirtySignal,
    viewMode: viewModeSignal,
    filePath: activeFilePathSignal,
    locale: i18n.locale,
    io: {
      async openFiles() {
        const picked = await openFilesWithPicker(platformHost, {
          codecs: getActiveCodecFilterDescriptors(),
          locale: i18n.locale.peek(),
        });
        return picked.map((file) => ({
          fileName: file.name,
          ...(file.filePath !== undefined ? { filePath: file.filePath } : {}),
          bytes: file.bytes,
        }));
      },
      async saveFile(opts) {
        const result = await saveFileWithPicker(decoder.decode(opts.bytes), {
          suggestedName: opts.defaultFileName,
          ...(opts.filePath !== undefined && opts.filePath.length > 0
            ? { existingPath: opts.filePath }
            : {}),
          bytes: opts.bytes,
          host: platformHost,
          codecs: getActiveCodecFilterDescriptors(),
          locale: i18n.locale.peek(),
        });
        return {
          saved: result.saved,
          ...(result.name !== undefined ? { fileName: result.name } : {}),
          ...(result.filePath !== undefined
            ? { filePath: result.filePath }
            : {}),
        };
      },
    },
    isViewVisible(viewId: string): boolean {
      const view = ui.views.peek().find((entry) => entry.id === viewId);
      if (view === undefined) return false;
      const containerId = view.containerId;
      const container = ui.viewContainers
        .peek()
        .find((entry) => entry.id === containerId);
      const location = container?.location;
      const activeSecondary = ui.activeSecondaryContainerId.peek();
      let visible = false;
      if (location === 'sidebar') {
        visible =
          ui.sidebarOpen.peek() && ui.activeActivityId.peek() === containerId;
      } else if (location === 'secondary') {
        visible =
          ui.inspectorOpen.peek() &&
          (activeSecondary === '' || activeSecondary === containerId);
      } else if (location === 'bottom') {
        visible =
          ui.bottomPanelOpen.peek() &&
          ui.activeBottomViewId.peek() === viewId;
      }
      if (!visible) return false;
      if (ui.hiddenViews.peek()[viewId] === true) return false;
      if (ui.collapsedPanes.peek()[viewId] === true) return false;
      return true;
    },
    loadDocumentBytes(bytes, fileName, codecId) {
      loadDocumentBytes(bytes, fileName, codecId);
    },
    exportDocumentBytes(codecId) {
      const tab = activeTabRuntime;
      if (tab === null) return new Uint8Array(0);
      const targetCodecId = codecId ?? tab.session.codecId ?? JSON_CODEC_ID;
      if (targetCodecId !== JSON_CODEC_ID) {
        const codec = facets
          .queryGlobal(CodecFacet)
          .find((entry) => entry.id === targetCodecId);
        if (codec !== undefined) {
          const encoded = encodeCodecToBytesSync(codec, tab.session.store.reader);
          if (encoded !== null) return encoded;
        }
        throw new Error(
          `Codec "${targetCodecId}" is unavailable; cannot export "${tab.session.fileName}" safely`,
        );
      }
      return encoder.encode(exportTabText(tab));
    },
    jumpToNode(nodeId) {
      revealNode(nodeId);
    },
    setViewMode(mode) {
      if (isWorkbenchViewMode(mode)) {
        setViewMode(mode);
      }
    },
    openDocument(opts: OpenDocumentOptions) {
      markInteracted();
      const init = parseBytesToTabInit(
        opts.fileName,
        opts.bytes,
        opts.codecId,
      );
      if (init === null) return;
      const replaceActive =
        opts.openInNewTab === false && activeTabRuntime !== null;
      let tab: TabRuntime;
      if (replaceActive) {
        const active = activeTabRuntime;
        if (active === null) return;
        const oldId = active.session.id;
        const index = tabRuntimes.indexOf(active);
        disposeTabRuntime(active);
        if (index >= 0) tabRuntimes.splice(index, 1);
        if (activeTabRuntime === active) activeTabRuntime = null;
        const replacement = createTabRuntime({ ...init, id: oldId });
        if (opts.schemaUri !== undefined) {
          replacement.session.activeSchemaUri = opts.schemaUri;
        }
        if (
          opts.viewMode !== undefined &&
          isWorkbenchViewMode(opts.viewMode)
        ) {
          replacement.session.viewMode = opts.viewMode;
        }
        tab = replacement;
        if (index >= 0) {
          tabRuntimes.splice(index, 0, tab);
        } else {
          tabRuntimes.push(tab);
        }
        activateTabRuntime(tab);
      } else {
        const created = createTabRuntime(init);
        if (opts.schemaUri !== undefined) {
          created.session.activeSchemaUri = opts.schemaUri;
        }
        if (
          opts.viewMode !== undefined &&
          isWorkbenchViewMode(opts.viewMode)
        ) {
          created.session.viewMode = opts.viewMode;
        }
        tab = created;
        tabRuntimes.push(tab);
        activateTabRuntime(tab);
      }
      if (opts.schemaUri !== undefined) {
        activeSchemaUriSignal.set(tab.session.activeSchemaUri);
      }
      if (tab.session.viewMode === 'table') {
        const reader = tab.session.store.reader;
        const tableId = findFirstTabularNode(reader, reader.rootId);
        if (tableId !== null) selectNode(tableId);
      }
      appendOutputLog(
        'document',
        'info',
        `Loaded ${tab.session.fileName} (${tab.session.formatLabel})`,
      );
    },
    registerSchema(reg: DynamicSchemaRegistration): Disposer {
      const dispose = registerRuntimeSchema({
        uri: reg.uri,
        name: reg.name,
        schema: reg.schema,
        ...(reg.fileMatch !== undefined ? { fileMatch: reg.fileMatch } : {}),
      });
      schemaCatalogVersionSignal.set(schemaCatalogVersionSignal.peek() + 1);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        dispose();
        schemaCatalogVersionSignal.set(schemaCatalogVersionSignal.peek() + 1);
      };
    },
    subscribeFrameMetrics(cb: (sample: FrameMetricSample) => void): Disposer {
      frameMetricListeners.add(cb);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        frameMetricListeners.delete(cb);
      };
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
  kernelCtx.provideService(PluginHostKey, {
    runtime: platformHost.isDesktop ? 'desktop' : 'web',
    platform: platformHost.platform,
    ...(platformHost.host?.fs !== undefined ? { fs: platformHost.host.fs } : {}),
    ...(platformHost.host?.proc !== undefined
      ? { proc: platformHost.host.proc }
      : {}),
    ...(platformHost.host?.net !== undefined
      ? { net: platformHost.host.net }
      : {}),
  });

  switchDocStoreService(emptyDocStore);

  const mountedPlugin: MountedExtension = createJsonPluginExtension({
    viewState: delegatingViewState,
    getActiveSchema: () => activeSchemaSignal.peek(),
    commandDeps: buildCommandDeps(),
  }).mount(kernelCtx);

  const builtinModules: Record<string, () => Promise<unknown>> = {
    '@typetree/plugin-csv': () => import('@typetree/plugin-csv'),
    '@typetree/plugin-inspector-extras': () =>
      import('@typetree/plugin-inspector-extras'),
    '@typetree/plugin-json-stats': () => import('@typetree/plugin-json-stats'),
  };
  if (import.meta.env?.DEV === true) {
    builtinModules['@typetree/plugin-dev-fixtures'] = () =>
      import('@typetree/plugin-dev-fixtures');
  }
  const webPluginAdapter = createWebPluginHostAdapter({
    builtinModules,
  });
  const pluginAdapter =
    platformHost.isDesktop && platformHost.plugins !== undefined
      ? createElectronPluginHostAdapter(
          platformHost.plugins as unknown as ElectronHostPluginsBridge,
          webPluginAdapter,
        )
      : webPluginAdapter;
  const pluginManager = new PluginManager({
    context: kernelCtx,
    adapter: pluginAdapter,
    runtime: platformHost.isDesktop ? 'desktop' : 'web',
  });
  kernelCtx.provideService(PluginManagerKey, pluginManager);

  const localPluginWatchers = new Map<
    string,
    { readonly path: string; readonly dispose: () => void }
  >();
  const stopLocalPluginWatchSync = effect(() => {
    const watchLocal = platformHost.plugins?.watchLocal;
    if (!platformHost.isDesktop || typeof watchLocal !== 'function') return;
    const records = pluginManager.plugins();
    const desired = new Map<string, string>();
    for (const rec of records) {
      if (rec.enabled && rec.source.kind === 'local') {
        desired.set(rec.id, rec.source.path);
      }
    }
    for (const [id, active] of [...localPluginWatchers.entries()]) {
      if (desired.get(id) !== active.path) {
        localPluginWatchers.delete(id);
        try {
          active.dispose();
        } catch {
          // Ignore watcher teardown failures.
        }
      }
    }
    for (const [id, dirPath] of desired) {
      if (localPluginWatchers.has(id)) continue;
      try {
        const disposeWatch = watchLocal(id, dirPath, () => {
          if (disposed) return;
          void pluginManager
            .install({ kind: 'local', path: dirPath })
            .catch(() => {});
        });
        localPluginWatchers.set(id, { path: dirPath, dispose: disposeWatch });
      } catch {
        // Ignore watch registration failures on unavailable paths.
      }
    }
  });

  const builtinViewBindings = new Map<string, BuiltinViewBinding>();
  const builtinContainerBadges = new Map<
    string,
    () => ViewBadgeState | undefined
  >();

  function setBuiltinViewBinding(
    viewId: string,
    binding: BuiltinViewBinding | null,
  ): void {
    const canonicalId = canonicalBuiltinViewId(viewId);
    if (binding === null) {
      builtinViewBindings.delete(canonicalId);
      return;
    }
    builtinViewBindings.set(canonicalId, binding);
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

  function isAnyOverlayOpen(): boolean {
    if ((focusStack.activeLayer.peek() ?? 0) >= FocusLayer.Overlay) {
      return true;
    }
    if (ui.internal.commander.peek() !== null) return true;
    if (ui.internal.contextMenu.peek() !== null) return true;
    if (ui.internal.modal.peek() !== null) return true;
    if (
      settingsModalOpenSignal.peek() ||
      jsTransformModalOpenSignal.peek()
    ) {
      return true;
    }
    if (renameColumnModalStateSignal.peek() !== null) return true;
    if (pendingCloseConfirmSignal.peek() !== null) return true;
    return false;
  }

  const workbenchCommands: readonly CommandDefinition[] = [
    {
      id: 'workbench.file.new',
      titleKey: 'workbench.cmd.file.new',
      category: 'File',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        newTab();
      },
    },
    {
      id: 'workbench.file.open',
      titleKey: 'workbench.cmd.file.open',
      category: 'File',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        void openFile();
      },
    },
    {
      id: 'workbench.file.save',
      titleKey: 'workbench.cmd.file.save',
      category: 'File',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        void saveFile(false);
      },
    },
    {
      id: 'workbench.file.saveAs',
      titleKey: 'workbench.cmd.file.saveAs',
      category: 'File',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        void saveFile(true);
      },
    },
    {
      id: 'workbench.file.saveAll',
      titleKey: 'workbench.cmd.file.saveAll',
      category: 'File',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        void saveAll();
      },
    },
    {
      id: 'workbench.file.closeTab',
      titleKey: 'workbench.cmd.file.closeTab',
      category: 'File',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        const activeId = activeTabIdSignal.peek();
        if (activeId.length > 0) requestCloseTab(activeId);
      },
    },
    {
      id: 'workbench.file.newFromClipboard',
      titleKey: 'workbench.cmd.file.newFromClipboard',
      category: 'File',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        void newFromClipboard();
      },
    },
    {
      id: 'workbench.edit.undo',
      titleKey: 'workbench.cmd.edit.undo',
      category: 'Edit',
      when: () =>
        !isAnyOverlayOpen() &&
        hasOpenDocumentSignal.peek() &&
        storeSignal.peek().history.canUndo.peek(),
      execute: () => {
        storeSignal.peek().history.undo();
      },
    },
    {
      id: 'workbench.edit.redo',
      titleKey: 'workbench.cmd.edit.redo',
      category: 'Edit',
      when: () =>
        !isAnyOverlayOpen() &&
        hasOpenDocumentSignal.peek() &&
        storeSignal.peek().history.canRedo.peek(),
      execute: () => {
        storeSignal.peek().history.redo();
      },
    },
    {
      id: 'workbench.find.open',
      titleKey: 'workbench.cmd.find.open',
      category: 'Edit',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        openSearch();
      },
    },
    {
      id: 'workbench.find.replace',
      titleKey: 'workbench.cmd.find.replace',
      category: 'Edit',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        openReplace();
      },
    },
    {
      id: 'workbench.find.next',
      titleKey: 'workbench.cmd.find.next',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen() && searchOpenSignal.peek(),
      execute: () => {
        stepSearchMatch(1);
      },
    },
    {
      id: 'workbench.find.prev',
      titleKey: 'workbench.cmd.find.prev',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen() && searchOpenSignal.peek(),
      execute: () => {
        stepSearchMatch(-1);
      },
    },
    {
      id: 'workbench.problems.next',
      titleKey: 'workbench.cmd.problems.next',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        jumpToNextProblem();
      },
    },
    {
      id: 'workbench.problems.prev',
      titleKey: 'workbench.cmd.problems.prev',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        jumpToPreviousProblem();
      },
    },
    {
      id: 'workbench.commandPalette',
      titleKey: 'workbench.cmd.commandPalette',
      category: 'View',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        openCommandPalette();
      },
    },
    {
      id: 'workbench.view.toggleSidebar',
      titleKey: 'workbench.cmd.view.toggleSidebar',
      category: 'View',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        ui.toggleSidebar();
      },
    },
    {
      id: 'workbench.view.toggleInspector',
      titleKey: 'workbench.cmd.view.toggleInspector',
      category: 'View',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        ui.toggleInspector();
      },
    },
    {
      id: 'workbench.view.toggleBottomPanel',
      titleKey: 'workbench.cmd.view.toggleBottomPanel',
      category: 'View',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        ui.toggleBottomPanel();
      },
    },
    {
      id: 'workbench.view.settings',
      titleKey: 'workbench.cmd.view.settings',
      category: 'View',
      execute: () => {
        if (settingsModalOpenSignal.peek()) closeSettingsModal();
        else openSettingsModal();
      },
    },
    {
      id: 'workbench.view.plugins',
      titleKey: 'workbench.cmd.view.plugins',
      category: 'View',
      execute: () => {
        if (
          ui.sidebarOpen.peek() &&
          ui.activeActivityId.peek() === 'extensions'
        ) {
          ui.setSidebarOpen(false);
        } else {
          openExtensionsSidebar();
        }
      },
    },
    {
      id: 'workbench.view.diff',
      titleKey: 'workbench.cmd.view.diff',
      category: 'View',
      when: () =>
        hasOpenDocumentSignal.peek() || diffModalOpenSignal.peek(),
      execute: () => {
        if (diffModalOpenSignal.peek()) closeDiffModal();
        else openDiffModal();
      },
    },
    {
      id: 'workbench.view.zoomIn',
      titleKey: 'workbench.cmd.view.zoomIn',
      category: 'View',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        zoomIn();
      },
    },
    {
      id: 'workbench.view.zoomOut',
      titleKey: 'workbench.cmd.view.zoomOut',
      category: 'View',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        zoomOut();
      },
    },
    {
      id: 'workbench.view.zoomReset',
      titleKey: 'workbench.cmd.view.zoomReset',
      category: 'View',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        zoomReset();
      },
    },
    {
      id: 'json.editLeadingComment',
      titleKey: 'json.editLeadingComment',
      category: 'Edit',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        const nodeId = resolveActiveCommentNodeId();
        if (nodeId === null || nodeId === NONE_ID) return;
        const reader = storeSignal.peek().reader;
        if (!reader.exists(nodeId)) return;
        requestOpenCommentEditor(
          nodeId,
          resolvePrimaryCommentSlot(reader, nodeId),
        );
      },
    },
    {
      id: 'json.editInlineComment',
      titleKey: 'json.editInlineComment',
      category: 'Edit',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        const nodeId = resolveActiveCommentNodeId();
        if (nodeId === null || nodeId === NONE_ID) return;
        const reader = storeSignal.peek().reader;
        if (!reader.exists(nodeId)) return;
        requestOpenCommentEditor(nodeId, 'trailing');
      },
    },
    {
      id: 'json.removeComment',
      titleKey: 'json.removeComment',
      category: 'Edit',
      when: () => !isAnyOverlayOpen() && hasOpenDocumentSignal.peek(),
      execute: () => {
        const nodeId = resolveActiveCommentNodeId();
        if (nodeId === null || nodeId === NONE_ID) return;
        removeNodeComments(nodeId);
      },
    },
    {
      id: 'view.toggleComments',
      titleKey: 'view.toggleComments',
      category: 'View',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        toggleShowComments();
      },
    },
    {
      id: 'workbench.tab.next',
      titleKey: 'workbench.cmd.tab.next',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen() && tabRuntimes.length > 1,
      execute: () => {
        const activeId = activeTabIdSignal.peek();
        const idx = tabRuntimes.findIndex(
          (entry) => entry.session.id === activeId,
        );
        if (idx < 0 || tabRuntimes.length === 0) return;
        const next = tabRuntimes[(idx + 1) % tabRuntimes.length];
        if (next !== undefined) selectTab(next.session.id);
      },
    },
    {
      id: 'workbench.tab.prev',
      titleKey: 'workbench.cmd.tab.prev',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen() && tabRuntimes.length > 1,
      execute: () => {
        const activeId = activeTabIdSignal.peek();
        const idx = tabRuntimes.findIndex(
          (entry) => entry.session.id === activeId,
        );
        if (idx < 0 || tabRuntimes.length === 0) return;
        const prev =
          tabRuntimes[(idx - 1 + tabRuntimes.length) % tabRuntimes.length];
        if (prev !== undefined) selectTab(prev.session.id);
      },
    },
    {
      id: 'workbench.tab.selectIndex',
      titleKey: 'workbench.cmd.tab.selectIndex',
      category: 'Navigation',
      when: () => !isAnyOverlayOpen(),
      execute: (cmdCtx) => {
        if (!isPlainRecord(cmdCtx.args)) return;
        const index = cmdCtx.args['index'];
        if (typeof index !== 'number' || !Number.isInteger(index)) return;
        const tab = tabRuntimes[index];
        if (tab !== undefined) selectTab(tab.session.id);
      },
    },
    {
      id: 'workbench.help.shortcuts',
      titleKey: 'workbench.cmd.help.shortcuts',
      category: 'Help',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        openShortcutsModal();
      },
    },
  ];
  for (const command of workbenchCommands) {
    builtinDisposers.push(
      facets.register(CommandFacet, command, { prec: Prec.Core }),
    );
  }

  const workbenchBindings: readonly KeymapBinding[] = [
    { key: 'Mod+Alt+N', commandId: 'workbench.file.new', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+O', commandId: 'workbench.file.open', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+S', commandId: 'workbench.file.save', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+Shift+S', commandId: 'workbench.file.saveAs', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+Alt+S', commandId: 'workbench.file.saveAll', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+W', commandId: 'workbench.file.closeTab', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+Shift+V', commandId: 'workbench.file.newFromClipboard', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+Z', commandId: 'workbench.edit.undo', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+Shift+Z', commandId: 'workbench.edit.redo', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+Y', commandId: 'workbench.edit.redo', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+F', commandId: 'workbench.find.open', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+H', commandId: 'workbench.find.replace', allowInEditable: true, prec: Prec.Core },
    { key: 'F3', commandId: 'workbench.find.next', allowInEditable: true, prec: Prec.Core },
    { key: 'Shift+F3', commandId: 'workbench.find.prev', allowInEditable: true, prec: Prec.Core },
    { key: 'F8', commandId: 'workbench.problems.next', allowInEditable: true, prec: Prec.Core },
    { key: 'Shift+F8', commandId: 'workbench.problems.prev', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+K', commandId: 'workbench.commandPalette', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+Shift+P', commandId: 'workbench.commandPalette', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+B', commandId: 'workbench.view.toggleSidebar', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+I', commandId: 'workbench.view.toggleInspector', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+J', commandId: 'workbench.view.toggleBottomPanel', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+,', commandId: 'workbench.view.settings', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+Shift+X', commandId: 'workbench.view.plugins', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+Shift+D', commandId: 'workbench.view.diff', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+=', commandId: 'workbench.view.zoomIn', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod++', commandId: 'workbench.view.zoomIn', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+-', commandId: 'workbench.view.zoomOut', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+0', commandId: 'workbench.view.zoomReset', allowInEditable: true, prec: Prec.Core },
    { key: 'Mod+/', commandId: 'json.editLeadingComment', allowInEditable: false, prec: Prec.Core },
    { key: 'Mod+Shift+/', commandId: 'json.editInlineComment', allowInEditable: false, prec: Prec.Core },
    { key: 'Ctrl+Tab', commandId: 'workbench.tab.next', allowInEditable: true, prec: Prec.Core },
    { key: 'Ctrl+Shift+Tab', commandId: 'workbench.tab.prev', allowInEditable: true, prec: Prec.Core },
    ...Array.from({ length: 9 }, (_, index): KeymapBinding => ({
      key: `Mod+${index + 1}`,
      commandId: 'workbench.tab.selectIndex',
      args: { index },
      allowInEditable: true,
      prec: Prec.Core,
    })),
    { key: '?', commandId: 'workbench.help.shortcuts', allowInEditable: false, prec: Prec.Core },
  ];
  for (const binding of workbenchBindings) {
    builtinDisposers.push(
      facets.register(KeymapFacet, binding, { prec: Prec.Core }),
    );
  }

  const keymapDispatcher = createKeymapDispatcher({
    facets,
    focusStack,
    ctx: kernelCtx,
    isMac: isMacPlatform,
    commandContext: () => ({
      ctx: kernelCtx,
      store: storeSignal.peek(),
      focus: focusStack,
    }),
  });

  const registerBuiltinContainer = (desc: ViewContainerDescriptor): void => {
    builtinDisposers.push(ui.registerViewContainer(desc));
  };

  registerBuiltinContainer({
    id: 'explorer',
    title: loc('Explorer', '资源管理器'),
    icon: 'files',
    location: 'sidebar',
    order: 10,
  });
  registerBuiltinContainer({
    id: 'extensions',
    title: loc('Extensions', '扩展'),
    icon: 'puzzle',
    location: 'sidebar',
    order: 50,
    badge: () => {
      const override = builtinContainerBadges.get('extensions');
      if (override !== undefined) return override();
      const count = pluginManager.plugins().length;
      return count > 0 ? { count, tone: 'accent' } : undefined;
    },
  });
  registerBuiltinContainer({
    id: 'inspector',
    title: loc('Inspector', '检查器'),
    icon: 'panel-right',
    location: 'secondary',
    order: 10,
  });
  registerBuiltinContainer({
    id: 'bottom',
    title: loc('Panel', '面板'),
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
    title: loc('Open Documents', '已打开文档'),
    icon: 'files',
    order: 10,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['explorer.editors'] === true,
    defaultHeight: 150,
    keepAlive: true,
    mount: bindBuiltinMount('explorer.editors'),
  });
  registerBuiltinView({
    id: 'explorer.outline',
    containerId: 'explorer',
    title: loc('Outline', '文档大纲'),
    icon: 'outline',
    order: 20,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['explorer.outline'] === true,
    defaultHeight: 220,
    keepAlive: true,
    mount: bindBuiltinMount('explorer.outline'),
  });
  registerBuiltinView({
    id: 'explorer.recent',
    containerId: 'explorer',
    title: loc('Recent Files', '最近文件'),
    icon: 'clock',
    order: 30,
    collapsible: true,
    defaultCollapsed:
      persistedLayout.collapsedPanes['explorer.recent'] ?? true,
    defaultHeight: 140,
    keepAlive: true,
    mount: bindBuiltinMount('explorer.recent'),
  });
  registerBuiltinView({
    id: 'explorer.history',
    containerId: 'explorer',
    title: loc('History', '历史记录'),
    icon: 'history',
    order: 40,
    collapsible: true,
    defaultCollapsed:
      persistedLayout.collapsedPanes['explorer.history'] ?? true,
    defaultHeight: 160,
    keepAlive: true,
    badge: () => {
      const binding = builtinViewBindings.get('explorer.history');
      if (binding?.badge !== undefined) return binding.badge();
      const count = timelineSignal().filter((entry) => !entry.isRedo).length;
      return count > 0 ? { count, tone: 'neutral' } : undefined;
    },
    mount: bindBuiltinMount('explorer.history'),
  });
  registerBuiltinView({
    id: 'extensions.list',
    containerId: 'extensions',
    title: loc('Extensions', '扩展'),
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
    title: loc('Node Inspector', '节点检查器'),
    icon: 'code',
    order: 10,
    collapsible: true,
    defaultCollapsed: persistedLayout.collapsedPanes['inspector.node'] === true,
    keepAlive: true,
    mount: bindBuiltinMount('inspector.node'),
  });
  registerBuiltinView({
    id: 'bottom.problems',
    containerId: 'bottom',
    title: loc('Problems', '问题'),
    icon: 'alert',
    order: 10,
    keepAlive: true,
    badge: () => {
      const binding = builtinViewBindings.get('bottom.problems');
      if (binding?.badge !== undefined) return binding.badge();
      const list = diagnosticsSignal();
      if (list.length === 0) return undefined;
      const hasError = list.some((diag) => diag.severity === 'error');
      return { count: list.length, tone: hasError ? 'error' : 'warning' };
    },
    mount: bindBuiltinMount('bottom.problems'),
  });
  registerBuiltinView({
    id: 'bottom.output',
    containerId: 'bottom',
    title: loc('Output', '输出'),
    icon: 'terminal',
    order: 20,
    keepAlive: true,
    badge: () => {
      const binding = builtinViewBindings.get('bottom.output');
      if (binding?.badge !== undefined) return binding.badge();
      const count = outputLogSignal().length;
      return count > 0 ? { count, tone: 'neutral' } : undefined;
    },
    mount: bindBuiltinMount('bottom.output'),
  });

  ui.setSidebarWidth(persistedLayout.sidebarWidth);
  ui.setSidebarOpen(persistedLayout.sidebarOpen);
  ui.setInspectorWidth(persistedLayout.inspectorWidth);
  ui.setInspectorOpen(persistedLayout.inspectorOpen);
  ui.setBottomPanelHeight(persistedLayout.bottomPanelHeight);
  ui.setBottomPanelOpen(persistedLayout.bottomPanelOpen);
  ui.setActiveBottomViewId(persistedLayout.activeBottomViewId);
  ui.setActiveActivityId(persistedLayout.activeActivityId);
  for (const [key, value] of Object.entries(persistedLayout.collapsedPanes)) {
    ui.setPaneCollapsed(key, value);
  }
  for (const [key, value] of Object.entries(persistedLayout.hiddenViews ?? {})) {
    ui.setViewHidden(key, value);
  }
  for (const [key, value] of Object.entries(persistedLayout.paneWeights ?? {})) {
    ui.setPaneWeight(key, value);
  }
  if (
    persistedLayout.activeSecondaryContainerId !== undefined &&
    persistedLayout.activeSecondaryContainerId.length > 0
  ) {
    ui.setActiveSecondaryContainer(
      persistedLayout.activeSecondaryContainerId,
    );
  }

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
      collapsedPanes: ui.collapsedPanes(),
      hiddenViews: ui.hiddenViews(),
      paneWeights: ui.paneWeights(),
      activeSecondaryContainerId: ui.activeSecondaryContainerId(),
      splitPaneRatio: splitPaneRatioSignal(),
    };
    if (!layoutPersistInitialized) {
      layoutPersistInitialized = true;
      return;
    }
    saveWorkbenchLayout(layout);
  });

  function setSplitPaneRatio(ratio: number): void {
    if (!Number.isFinite(ratio)) return;
    splitPaneRatioSignal.set(Math.min(0.8, Math.max(0.2, ratio)));
  }

  const stopThemeSettingsSync = effect(() => {
    const mode = theme.mode();
    const current = settingsSignal.peek();
    if (current.themeMode !== mode) {
      const next = { ...current, themeMode: mode };
      settingsSignal.set(next);
      saveWorkbenchSettings(next);
    }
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
    if (!hasOpenDocumentSignal() || schema === null) {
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

  const stopWindowTitleSync = effect(() => {
    const hasOpen = hasOpenDocumentSignal();
    const dirty = dirtySignal();
    const name = fileNameSignal();
    const title = !hasOpen
      ? 'TypeTree'
      : `${dirty ? '● ' : ''}${name} — TypeTree`;
    if (typeof document !== 'undefined') {
      document.title = title;
    }
    if (platformHost.isDesktop) {
      void Promise.resolve(platformHost.window.setTitle(title)).catch(() => {});
      void Promise.resolve(platformHost.window.setDocumentEdited(dirty)).catch(
        () => {},
      );
    }
  });

  const disposeOpenFilesListener = platformHost.app.onOpenFiles((paths) => {
    void openFilesFromPaths(paths);
  });
  const disposeMenuCommandListener = platformHost.app.onMenuCommand(
    (commandId) => {
      if (disposed) return;
      switch (commandId) {
        case 'file.new':
          newTab();
          break;
        case 'file.open':
          void openFile();
          break;
        case 'file.save':
          void saveFile(false);
          break;
        case 'file.saveAs':
          void saveFile(true);
          break;
        case 'file.saveAll':
          void saveAll();
          break;
        case 'file.closeTab': {
          const activeId = activeTabIdSignal.peek();
          if (activeId.length > 0) requestCloseTab(activeId);
          break;
        }
        case 'edit.undo': {
          const store = storeSignal.peek();
          store.history.undo();
          break;
        }
        case 'edit.redo': {
          const store = storeSignal.peek();
          store.history.redo();
          break;
        }
        case 'view.commandPalette':
          openCommandPalette();
          break;
        case 'help.about':
          openAboutModal();
          break;
        default:
          break;
      }
    },
  );
  const disposeRequestCloseListener = platformHost.window.onRequestClose(() => {
    if (disposed) return;
    const dirtyTabs = tabRuntimes.filter((entry) => isTabDirty(entry));
    if (dirtyTabs.length === 0) {
      flushSessionSave();
      void Promise.resolve(platformHost.window.confirmClose(true)).catch(
        () => {},
      );
      return;
    }
    pendingCloseTargetTabIds = tabRuntimes.map((entry) => entry.session.id);
    pendingCloseConfirmSignal.set({
      tabIds: dirtyTabs.map((entry) => entry.session.id),
      titles: dirtyTabs.map((entry) => entry.session.fileName),
      closeWindow: true,
    });
  });

  const disposeWindowStateListener =
    platformHost.isDesktop && typeof platformHost.window.onStateChange === 'function'
      ? platformHost.window.onStateChange((state) => {
          if (disposed) return;
          windowMaximizedSignal.set(state.isMaximized || state.isFullScreen);
          windowFocusedSignal.set(state.isFocused);
        })
      : () => {};

  if (platformHost.isDesktop && typeof platformHost.window.getState === 'function') {
    void Promise.resolve(platformHost.window.getState())
      .then((state) => {
        if (disposed) return;
        windowMaximizedSignal.set(state.isMaximized || state.isFullScreen);
        windowFocusedSignal.set(state.isFocused);
      })
      .catch(() => {});
  }

  function minimizeWindow(): void {
    if (!platformHost.isDesktop) return;
    void Promise.resolve(platformHost.window.minimize?.()).catch(() => {});
  }

  function toggleMaximizeWindow(): void {
    if (!platformHost.isDesktop) return;
    void Promise.resolve(platformHost.window.toggleMaximize?.()).catch(() => {});
  }

  function closeWindow(): void {
    if (!platformHost.isDesktop) return;
    void Promise.resolve(platformHost.window.close?.()).catch(() => {});
  }

  void (async () => {
    try {
      await pluginManager.boot();
      if (disposed) return;
      if (
        import.meta.env?.DEV === true &&
        typeof location !== 'undefined' &&
        new URLSearchParams(location.search).has('dev')
      ) {
        const existing = pluginManager.plugins
          .peek()
          .find((entry) => entry.id === '@typetree/plugin-dev-fixtures');
        if (existing === undefined) {
          await pluginManager.install({
            kind: 'index',
            indexUrl: BUILTIN_DEV_INDEX_URL,
            pluginId: '@typetree/plugin-dev-fixtures',
          });
        } else if (!existing.enabled) {
          await pluginManager.enable('@typetree/plugin-dev-fixtures');
        }
      }
      if (!disposed) await restoreSession();
      if (!disposed && platformHost.isDesktop) {
        try {
          await platformHost.app.signalReady();
        } catch {
          // Ready handshake failures are non-fatal.
        }
      }
    } catch {
      // Startup failures must not leak as unhandled rejections.
    }
  })();

  return {
    kernelCtx,
    facets,
    focusStack,
    i18n,
    ui,
    theme,
    platformHost,
    isDesktop,
    windowMaximized: windowMaximizedSignal,
    windowFocused: windowFocusedSignal,
    minimizeWindow,
    toggleMaximizeWindow,
    closeWindow,
    keymapDispatcher,
    viewState: delegatingViewState,
    get drillStack(): TableDrillStack {
      return activeTabRuntime?.session.drillStack ?? emptyDrillStack;
    },
    pluginManager,
    extensionHost,
    supportedExtensions: supportedExtensionsSignal,
    tableExporters: tableExportersSignal,
    recommendedPlugin: recommendedPluginSignal,
    extensionsRequestedTab: extensionsRequestedTabSignal,
    extensionsRequestedTabNonce: extensionsRequestedTabNonceSignal,
    extensionsHighlightPluginId: extensionsHighlightPluginIdSignal,
    outputLog: outputLogSignal,
    availableContainerLenses: availableContainerLensesSignal,
    collapsedPanes: collapsedPanesSignal,
    splitPaneRatio: splitPaneRatioSignal,

    store: storeSignal,
    rev: revSignal,
    viewStateVersion: viewStateVersionSignal,
    selection: selectionSignal,
    fileName: fileNameSignal,
    activeFilePath: activeFilePathSignal,
    activeTabExternalChange: activeTabExternalChangeSignal,
    rawDraftDirty: rawDraftDirtySignal,
    rawDraftText: rawDraftTextSignal,
    dirty: dirtySignal,
    hasOpenDocument: hasOpenDocumentSignal,
    hasComments: hasCommentsSignal,
    viewMode: viewModeSignal,
    frameMs: frameMsSignal,
    locale: i18n.locale,
    timeline: timelineSignal,
    codecMeta: codecMetaSignal,
    activeSchemaUri: activeSchemaUriSignal,
    activeSchema: activeSchemaSignal,
    schemaCatalog: schemaCatalogSignal,
    recentFiles: recentFilesSignal,
    pendingCloseConfirm: pendingCloseConfirmSignal,
    documentOutline: documentOutlineSignal,
    diagnostics: diagnosticsSignal,
    fastDiagnostics: fastDiagnosticsSignal,
    schemaDiagnostics: localizedSchemaDiagnosticsSignal,
    errorCount: errorCountSignal,
    warningCount: warningCountSignal,
    diagnosticMap: diagnosticMapSignal,
    selectedPath: selectedPathSignal,
    selectionSummary: selectionSummarySignal,
    selectedSchemaType: selectedSchemaTypeSignal,
    missingRequiredKeys: missingRequiredKeysSignal,
    drillBreadcrumbs: drillBreadcrumbsSignal,

    tabs: tabsSignal,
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
    searchTruncated: searchTruncatedSignal,
    rawSearchMatches: rawSearchMatchesSignal,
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
    toggleTheme,
    setFrameMs,
    selectNode,
    setSelection,
    loadJsoncText,
    resetDemo: () => newTab(),
    newDocument: () => newTab(),
    newFromText,
    newFromClipboard,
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
    jumpToNextProblem,
    jumpToPreviousProblem,
    jumpTimelineBaseline,
    diffTimelineEntry,
    revealNode,
    drillInto,
    jumpDrill,
    exitDrill,
    selectBreadcrumb,
    getBreadcrumbSiblings,
    selectBreadcrumbSibling,
    toggleFold,
    foldAll,
    unfoldAll,
    setRawDraft,
    isDuplicateKey,

    selectTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    requestCloseTab,
    requestCloseOtherTabs,
    requestCloseAllTabs,
    confirmCloseSave,
    confirmCloseDiscard,
    cancelCloseConfirm,
    duplicateTab,
    copyTabPath,
    newTab,
    loadDocumentBytes,
    openFile,
    openFilesFromPaths,
    openDroppedFiles,
    openRecentFile,
    removeRecentFile,
    clearRecentFiles,
    saveTab,
    saveAll,
    requestCloseTabsToRight,
    requestCloseSavedTabs,
    reorderTab,
    revealTabInFolder,
    reloadActiveTabFromDisk,
    openExternalChangeDiff,
    dismissExternalChange,
    onTabClosed,
    setSplitPaneRatio,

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
    reorderTableColumn,
    resetTableColumnWidths,
    setTableColumnWidth,
    autoFitTableColumn,
    cycleTableColumnAgg,
    toggleTableSummaryRow,
    setTableSort,
    commitTableSort,
    clearTableSort,
    insertTableRow,
    insertTableRowAbove,
    insertTableRowBelow,
    duplicateSelectedTableRows,
    deleteSelectedTableRows,
    addTableColumn,
    deleteTableColumn,
    setTableColumnFilter,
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
    setNodeComment,
    toggleCommentExpanded,
    toggleShowComments,
    registerCommentEditorOpener,
    commitWidgetScalar,
    repairErrorNode: repairSyntaxError,
    repairSyntaxError,
    openRepairErrorModal,
    insertMissingRequiredKey,
    openTypeSelector,
    openPasteModal,
    openLoadSchemaModal,
    openSchemaPicker,
    loadSchemaFromText,
    openAboutModal,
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
    openExtensionsSidebar,
    installRecommendedPlugin,
    dismissRecommendedPlugin,
    openShortcutsModal,

    setZoomPercent,
    registerViewportActions,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,

    copySelection,
    cutSelection,
    pasteFromText,
    pasteFromClipboard,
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
      stopWindowTitleSync();
      stopLayoutPersist();
      stopThemeSettingsSync();
      stopPluginLogSync();
      stopLocalPluginWatchSync();
      for (const active of localPluginWatchers.values()) {
        try {
          active.dispose();
        } catch {
          // Ignore watcher teardown failures.
        }
      }
      localPluginWatchers.clear();
      stopCatalogSync();
      disposeOpenFilesListener();
      disposeMenuCommandListener();
      disposeRequestCloseListener();
      disposeWindowStateListener();
      frameMetricListeners.clear();
      tabClosedListeners.clear();
      pendingCloseConfirmSignal.set(null);
      pendingCloseTargetTabIds = [];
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
      commentEditorOpener = null;
    },
  };
}
