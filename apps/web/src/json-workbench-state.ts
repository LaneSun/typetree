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
  detectAnyTabularKind,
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
  WorkerEngine,
  createBackgroundCompactor,
  type BackgroundCompactor,
} from '@typetree/worker-engine';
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
  clampBodyMaxWidthPx,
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

export type {
  WorkbenchViewMode,
  SearchMode,
  SearchScope,
  TableExportFormat,
  RecommendedPluginInfo,
  UnifiedDiagnostic,
  WorkbenchOutputEntry,
  ContainerLensOption,
  EditorContextMenuContext,
  ExtraRowPropertyEntry,
  BuiltinViewBinding,
  DocumentTabSession,
  ActiveTableColumnInfo,
  ActiveTableInfo,
  SelectedNodeStats,
  ViewportActions,
  RenameColumnModalState,
  PendingCloseConfirm,
  DocumentOutlineItem,
  RawSearchMatch,
  JsonWorkbenchState,
} from './workbench/types.js';
export { computeLineColForOffset } from './workbench/helpers.js';

import type {
  WorkbenchViewMode,
  SearchMode,
  SearchScope,
  RecommendedPluginInfo,
  UnifiedDiagnostic,
  WorkbenchOutputEntry,
  ContainerLensOption,
  EditorContextMenuContext,
  ExtraRowPropertyEntry,
  BuiltinViewBinding,
  DocumentTabSession,
  ActiveTableColumnInfo,
  ActiveTableInfo,
  SelectedNodeStats,
  ViewportActions,
  RenameColumnModalState,
  PendingCloseConfirm,
  DocumentOutlineItem,
  RawSearchMatch,
  JsonWorkbenchState,
} from './workbench/types.js';
import {
  APP_EN_DICT,
  APP_ZH_DICT,
  TimelineTracker,
  formatClock,
  normalizeCommanderCategory,
  normalizeShortcut,
  SUPERSEDED_PLUGIN_COMMAND_IDS,
} from './workbench/i18n-dictionaries.js';
import {
  BUILTIN_VIEW_BINDING_ALIASES,
  attachLineColForNode,
  canonicalBuiltinViewId,
  cloneReaderSubtree,
  codecSniffScore,
  computeLineColForOffset,
  convertSchemaIssue,
  countChangedLines,
  defineRecordValue,
  encodeCodecToBytesSync,
  findFirstTabularNode,
  isCommandDefinition,
  isContainerJsonNode,
  isEditorContextMenuContext,
  isJsonFormatStyleValue,
  isNodeAncestorOf,
  isPlainRecord,
  isSwitchTargetValue,
  isWorkbenchViewMode,
  localizeSchemaDiagnostic,
  parseSwitchTarget,
  readEditorContext,
  readIssueField,
} from './workbench/helpers.js';
import {
  buildWorkbenchBreadcrumbs,
  buildWorkbenchOutline,
  getWorkbenchBreadcrumbSiblings,
} from './workbench/outline-breadcrumbs.js';
import { createSearchController } from './workbench/search-controller.js';
import { createTableController } from './workbench/table-controller.js';
import { createMenuController } from './workbench/context-menus.js';
import {
  createRemoteSchemaHydrator,
  isExternalSchemaUri,
  resolveSchemaUriWithBase,
} from './workbench/remote-schema-hydrator.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const JSON_CODEC_ID = 'typetree.codec.json';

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
  backgroundCompactor: BackgroundCompactor | null;
  walDocKey: string | null;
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

export function createJsonWorkbenchState(
  theme: ThemeService,
  options?: {
    readonly platformHost?: PlatformHost;
    readonly workerEngine?: WorkerEngine;
    readonly remoteSchemaFetch?: (
      uri: string,
      signal?: AbortSignal,
    ) => Promise<Record<string, unknown>>;
    readonly compactionPatchThreshold?: number;
    readonly compactionDebounceMs?: number;
  },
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
  let ownsWorkerEngine = false;
  const createWorkbenchWorkerEngine = (): WorkerEngine => {
    ownsWorkerEngine = true;
    if (typeof Worker !== 'undefined' && typeof window !== 'undefined') {
      try {
        const worker = new Worker(
          new URL('./workbench/doc-worker.ts', import.meta.url),
          { type: 'module' },
        );
        return new WorkerEngine(worker);
      } catch {
        return new WorkerEngine();
      }
    }
    return new WorkerEngine();
  };
  const workerEngine =
    options?.workerEngine !== undefined
      ? options.workerEngine
      : createWorkbenchWorkerEngine();
  const remoteSchemaDisposers: Disposer[] = [];
  const remoteSchemaHydrator = createRemoteSchemaHydrator({
    ...(options?.remoteSchemaFetch !== undefined
      ? { fetchJson: options.remoteSchemaFetch }
      : {}),
    ...(platformHost.host?.net !== undefined
      ? {
          hostNetFetch: async (
            url: string,
            init?: {
              readonly method?: string;
              readonly headers?: Readonly<Record<string, string>>;
            },
          ) => {
            const response = await platformHost.host!.net!.fetch(url, init);
            return {
              status: response.status,
              ok: response.status >= 200 && response.status < 300,
              bodyText: response.text(),
            };
          },
        }
      : {}),
    ...(platformHost.host?.fs !== undefined
      ? {
          hostFsReadText: async (filePath: string) => {
            const bytes = await platformHost.host!.fs!.readFile(filePath);
            return decoder.decode(bytes);
          },
        }
      : {}),
    isInCatalog: (uri) => findCatalogSchemaByUri(uri) !== undefined,
    onResolved: (uri, name, resolved) => {
      if (disposed) return;
      const release = registerRuntimeSchema({
        uri,
        name,
        schema: resolved.schema,
      });
      remoteSchemaDisposers.push(release);
    },
    onWarning: (uri, message) => {
      if (disposed) return;
      appendOutputLog('schema', 'warn', `[${uri}] ${message}`);
    },
  });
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

  const searchController = createSearchController({
    storeSignal,
    viewModeSignal,
    tabStateVersionSignal,
    ui,
    i18n,
    getActiveTab: () => activeTabRuntime,
    getActiveTableId: () => activeTableIdSignal.peek(),
    getRawSearchMatches: () => rawSearchMatchesSignal.peek(),
    getSearchMatches: () => searchMatchesSignal.peek(),
    getSearchTruncated: () => searchTruncatedSignal.peek(),
    selectRawRange: (start, end) => {
      viewportActions?.selectRawRange?.(start, end);
    },
    applyRawSourceTextInternal,
    exportTabText: (tab) => exportTabText(tab as TabRuntime),
    scheduleSessionSave,
    markInteracted,
    revealNode,
  });
  const {
    searchOpenSignal,
    searchQuerySignal,
    searchModeSignal,
    searchActiveIndexSignal,
    replaceOpenSignal,
    replaceTextSignal,
    replacePreserveTypeSignal,
    searchScopeSignal,
    searchCaseSensitiveSignal,
    resolveSearchVisibleRoot,
    stepSearchMatch,
    openSearch,
    closeSearch,
    setSearchQuery,
    setSearchMode,
    openReplace,
    setReplaceOpen,
    toggleReplaceOpen,
    setReplaceText,
    setReplacePreserveType,
    setSearchScope,
    setSearchCaseSensitive,
    replaceCurrentMatch,
    replaceAllMatches,
  } = searchController;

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
    filePath?: string,
  ): string | null {
    const docUri = detectDocumentSchemaUri(reader);
    if (docUri !== undefined) {
      if (findCatalogSchemaByUri(docUri) !== undefined) {
        return docUri;
      }
      if (isExternalSchemaUri(docUri, Boolean(filePath && filePath.length > 0))) {
        const canonicalUri = resolveSchemaUriWithBase(docUri, filePath);
        void remoteSchemaHydrator.ensureSchemaUri(canonicalUri, filePath);
        return canonicalUri;
      }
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

  function resolveTabWalDocKey(tab: TabRuntime): string {
    return tab.session.filePath ?? tab.session.id;
  }

  function attachTabWalSink(tab: TabRuntime): void {
    if (platformHost.wal === undefined) {
      tab.walDocKey = null;
      tab.session.store.history.setWalSink(null);
      return;
    }
    const wal = platformHost.wal;
    const docKey = resolveTabWalDocKey(tab);
    tab.walDocKey = docKey;
    tab.session.store.history.setWalSink({
      append(record) {
        void wal.append(docKey, record).catch(() => undefined);
      },
    });
  }

  function bindTabRuntime(tab: TabRuntime): void {
    if (tab.backgroundCompactor !== null) {
      const previous = tab.backgroundCompactor;
      tab.backgroundCompactor = null;
      previous.dispose();
    }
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
    tab.backgroundCompactor = createBackgroundCompactor(
      session.store,
      workerEngine,
      {
        patchThreshold: options?.compactionPatchThreshold ?? 256,
        debounceMs: options?.compactionDebounceMs ?? 120,
        onError: (error) => {
          appendOutputLog(
            'document',
            'warn',
            `Background compaction skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      },
    );
    attachTabWalSink(tab);
  }

  function disposeTabRuntime(tab: TabRuntime, notifyClose = false): void {
    if (tab.backgroundCompactor !== null) {
      const compactor = tab.backgroundCompactor;
      tab.backgroundCompactor = null;
      compactor.dispose();
    }
    tab.session.store.history.setWalSink(null);
    if (notifyClose && platformHost.wal !== undefined) {
      const walKey = tab.walDocKey ?? resolveTabWalDocKey(tab);
      void platformHost.wal.truncate(walKey).catch(() => undefined);
    }
    tab.walDocKey = null;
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
      backgroundCompactor: null,
      walDocKey: null,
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
    filePath?: string,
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
      activeSchemaUri: resolveAutoSchemaUri(nextStore.reader, name, filePath),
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
    const init = parseBytesToTabInit(
      name,
      bytes,
      codecId,
      options?.filePath,
    );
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
    const failures: Array<{
      readonly filePath: string;
      readonly message: string;
    }> = [];
    const picked = await openFilesFromHostPaths(
      platformHost,
      toOpen,
      getActiveBinaryCodecExtensions(),
      (filePath, error) => {
        failures.push({
          filePath,
          message: error instanceof Error ? error.message : String(error),
        });
      },
    );
    if (!disposed) {
      const isEn = i18n.locale.peek().toLowerCase().startsWith('en');
      for (const failure of failures) {
        const message = isEn
          ? `Failed to open "${failure.filePath}": ${failure.message}`
          : `无法打开 "${failure.filePath}"：${failure.message}`;
        appendOutputLog('document', 'error', message);
        ui.notify(message, { hue: 'red' });
      }
    }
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
    const detected = resolveAutoSchemaUri(
      session.store.reader,
      session.fileName,
      session.filePath,
    );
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
      filePath,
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
      tab.session.filePath,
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
    if (platformHost.wal !== undefined) {
      const prevWalKey = tab.walDocKey ?? previousPath ?? tab.session.id;
      void platformHost.wal.truncate(prevWalKey).catch(() => undefined);
      const nextWalKey = resolveTabWalDocKey(tab);
      if (nextWalKey !== prevWalKey) {
        void platformHost.wal.truncate(nextWalKey).catch(() => undefined);
        attachTabWalSink(tab);
      }
    }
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
    const prevViewStateSnapshot =
      session.viewState.exportByPointer(currentReader);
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
      session.viewState.importByPointer(
        currentStore.reader,
        prevViewStateSnapshot,
      );
      viewStateVersionSignal.set(session.viewState.version);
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
    session.viewState.importByPointer(
      session.store.reader,
      prevViewStateSnapshot,
    );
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
    return getWorkbenchBreadcrumbSiblings(reader, nodeId);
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

  function toggleStringWordWrap(): void {
    updateSettings({
      stringWordWrap: !settingsSignal.peek().stringWordWrap,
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
      session.filePath,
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
    const sanitizedPatch =
      patch.bodyMaxWidthPx !== undefined
        ? {
            ...patch,
            bodyMaxWidthPx: clampBodyMaxWidthPx(patch.bodyMaxWidthPx),
          }
        : patch;
    applySettingsRecord({ ...previous, ...sanitizedPatch });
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
        findFirstTabularNode(reader, reader.rootId, true);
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
    if (
      uri !== null &&
      findCatalogSchemaByUri(uri) === undefined &&
      isExternalSchemaUri(uri, Boolean(tab.session.filePath))
    ) {
      void remoteSchemaHydrator.ensureSchemaUri(uri, tab.session.filePath);
    }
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
        if (
        rawTab.schemaUri !== null &&
        findCatalogSchemaByUri(rawTab.schemaUri) === undefined &&
        isExternalSchemaUri(rawTab.schemaUri, Boolean(rawTab.filePath))
      ) {
        void remoteSchemaHydrator.ensureSchemaUri(
          rawTab.schemaUri,
          rawTab.filePath,
        );
      }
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
      const codec =
        session.codecId !== undefined && session.codecId !== JSON_CODEC_ID
          ? facets
              .queryGlobal(CodecFacet)
              .find((entry) => entry.id === session.codecId)
          : undefined;
      let formatBadge: string;
      if (codec?.badgeLabel !== undefined && codec.badgeLabel.length > 0) {
        formatBadge = codec.badgeLabel;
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
          detectAnyTabularKind(reader, containerId) !== null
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
    return buildWorkbenchBreadcrumbs(reader, drillRoot, target);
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
      const lensMode = delegatingViewState.get(id)?.lensMode;
      if (lensMode === 'block' || lensMode === 'matrix' || lensMode === 'raw') {
        return false;
      }
      if (lensMode === 'table' || viewMode === 'table') {
        return detectAnyTabularKind(reader, id) !== null;
      }
      return shouldRecommendTable(reader, id);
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
      return findFirstTabularNode(reader, reader.rootId, true);
    }
    return null;
  });

  const tableController = createTableController({
    storeSignal,
    delegatingViewState,
    settingsSignal,
    activeTableIdSignal,
    tableExportersSignal,
    ui,
    i18n,
    getActiveTab: () => activeTabRuntime,
    inferSchemaColumns: (reader, tableId) =>
      inferSchemaColumns(reader, tableId),
    resolveSelectedNodeId: (selection) =>
      resolveSelectedNodeId(selection as SemanticSelection | null),
    markInteracted,
    revealNode,
    appendOutputLog,
    getActiveTableInfo: () => activeTableInfoSignal.peek(),
  });
  const {
    buildTableInfo,
    getActiveTableInfo,
    setTableFilter,
    setTableColumnFilter,
    toggleTableColumnHidden,
    toggleTableFlattenNestedPaths,
    reorderTableColumn,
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
    insertTableRowAbove,
    insertTableRowBelow,
    duplicateSelectedTableRows,
    deleteSelectedTableRows,
    addTableColumn,
    deleteTableColumn,
    exportActiveTable,
  } = tableController;

  const menuController = createMenuController({
    storeSignal,
    selectionSignal,
    hasOpenDocumentSignal,
    dirtySignal,
    settingsSignal,
    recentFilesSignal,
    viewModeSignal,
    activeTabIdSignal,
    searchQuerySignal,
    searchModeSignal,
    searchActiveIndexSignal,
    delegatingViewState,
    ui,
    i18n,
    getActiveTab: () => activeTabRuntime,
    getViewportActions: () => viewportActions,
    getTabCount: () => tabRuntimes.length,
    setInternalClipboardText: (text) => {
      internalClipboardText = text;
    },
    openRepairErrorModal,
    openAboutModal,
    openCommandPalette,
    openDiffModal,
    openExtensionsSidebar,
    openFile,
    openJsTransformModal,
    openRecentFile,
    openRenameColumnModal,
    openSchemaPicker,
    openSettingsModal,
    openShortcutsModal,
    openReplace,
    openSearch,
    newFromClipboard,
    newTab,
    clearRecentFiles,
    copySelection,
    cutSelection,
    pasteFromClipboard,
    copyTableTsv,
    insertTableRow,
    toggleTableColumnHidden,
    setTableSort,
    commitTableSort,
    clearTableSort,
    setViewMode,
    switchSelectedNodeType,
    formatDocument,
    minifyDocument,
    jumpToNextProblem,
    foldAll,
    unfoldAll,
    toggleFold,
    requestOpenCommentEditor,
    resolvePrimaryCommentSlot,
    nodeHasAnyComment,
    removeNodeComments,
    setNodeComment,
    toggleCommentExpanded,
    requestCloseTab,
    requestCloseOtherTabs,
    requestCloseAllTabs,
    revertToBaseline,
    saveFile,
    updateSettings,
    zoomIn,
    zoomOut,
    zoomReset,
    zoomFit,
  });
  const {
    buildEditorContextMenuContext,
    resolveEditorContextMenu,
    resolvedEntriesToContextItems,
    getNodeContextMenu,
    registerBuiltinEditorContextMenus,
    registerBuiltinMenubarMenus,
  } = menuController;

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
      return buildWorkbenchOutline(reader);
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
      id: 'view.toggleWordWrap',
      titleKey: 'view.toggleWordWrap',
      category: 'View',
      when: () => !isAnyOverlayOpen(),
      execute: () => {
        toggleStringWordWrap();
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
    { key: 'Alt+Z', commandId: 'view.toggleWordWrap', allowInEditable: false, prec: Prec.Core },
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
    keepAlive: false,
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
    toggleTableFlattenNestedPaths,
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
    toggleStringWordWrap,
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
      remoteSchemaHydrator.dispose();
      for (const release of remoteSchemaDisposers.splice(0)) release();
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
      if (ownsWorkerEngine) {
        workerEngine.dispose();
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
