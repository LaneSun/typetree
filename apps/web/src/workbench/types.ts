import type { Context, Disposer } from '@typetree/kernel';
import type {
  DocReader,
  DocStore,
  FacetRegistry,
  FocusStack,
  I18nRegistry,
  NodeId,
  NodeKind,
  ReadonlySignal,
  ScalarSubKind,
  SemanticSelection,
  TriviaSlot,
} from '@typetree/core';
import type {
  CodecPlugin,
  DynamicSchemaRegistration,
  ExtensionViewDescriptor,
  FrameMetricSample,
  KeymapBinding,
  KeymapDispatcher,
  TableExporterContribution,
  ViewBadgeState,
  WorkbenchExtensionHost,
  WorkbenchService,
} from '@typetree/plugin-sdk';
import type { PluginManager } from '@typetree/plugin-manager';
import type {
  ColumnRenameStrategy,
  EvaluatedJsonType,
  JsonCodecMetadata,
  JsonFormatStyle,
  JsonLensMode,
  JsonNodeViewState,
  JsonSchemaBinding,
  JsonSearchMatch,
  JsonViewStateStore,
  JsTransformDryRunResult,
  SchemaVariantInfo,
  TableDrillStack,
} from '@typetree/plugin-json';
import type {
  AnchorRect,
  BreadcrumbSegmentView,
  BreadcrumbSiblingView,
  CommanderItem,
  ContextMenuItem,
  FileMenuAction,
  ResolvedMenuEntry,
  ThemeService,
  TimelineItemView,
  UiShellServiceWithState,
  WorkbenchTabView,
} from '@typetree/ui-shell';
import type {
  PickedFile,
  PlatformHost,
  PlatformFileFingerprint,
  RecentFileEntry,
  ShortcutEntry,
  WorkbenchSettings,
} from '../workspace/index.js';
import type { DocumentOutlineItem } from '@typetree/structural-workbench';

export type { DocumentOutlineItem } from '@typetree/structural-workbench';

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
  readonly flattenNestedPaths?: boolean;
  readonly supportsFlatten?: boolean;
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

export interface RawSearchMatch {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly col: number;
  readonly preview: string;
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
  toggleTableFlattenNestedPaths(tableId: NodeId): void;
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
  toggleStringWordWrap(): void;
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
