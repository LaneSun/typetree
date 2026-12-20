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
  signal,
  type DocChangeEvent,
  type DocReader,
  type NodeId,
  type ReadonlySignal,
  type SemanticSelection,
} from '@typetree/core';
import {
  DocStoreKey,
  FacetRegistryKey,
  FocusStackKey,
  I18nRegistryKey,
  SchemaFacet,
  type MountedExtension,
  type SchemaValidationIssue,
} from '@typetree/plugin-sdk';
import {
  BUILTIN_SCHEMA_CATALOG,
  JSON_I18N_EN,
  JSON_I18N_ZH,
  JsonViewStateKey,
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
  buildJsTransformTransaction,
  buildJsonDataTableMeta,
  buildMatrixScaleTransaction,
  buildMatrixStepColumnsTransaction,
  buildPasteTransaction,
  buildPasteTsvTransaction,
  buildQuickInsertTransaction,
  buildRenameColumnTransaction,
  buildRepairErrorNodeTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  buildSwitchTypeTransaction,
  buildToggleBooleanTransaction,
  buildWriteBackSortOrderTransaction,
  childIdsOf,
  computeJsonPath,
  computeJsonPointer,
  createJsonPluginExtension,
  createJsonViewStateStore,
  detectColumnRenameConflicts,
  detectDocumentSchemaUri,
  detectTabularKind,
  formatJsonDocument,
  getExtraRowEntries,
  getMissingRequiredKeys,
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
  resolveSchemaAtNode,
  searchJsonDocument,
  serializeClipboardPayload,
  serializeTableSelectionToTsv,
  type EvaluatedJsonType,
  type JsonCodecMetadata,
  type JsonFormatStyle,
  type JsonLensMode,
  type JsonQuickInsertKind,
  type JsonSchemaBinding,
  type JsonSearchMatch,
  type JsonViewStateStore,
} from '@typetree/plugin-json';
import {
  createUiShellService,
  type AnchorRect,
  type CommanderItem,
  type ContextMenuItem,
  type FileMenuAction,
  type ThemeService,
  type TimelineItemView,
  type UiShellServiceWithState,
} from '@typetree/ui-shell';
import { DEMO_JSONC_SOURCE } from './demo-jsonc.js';

export type WorkbenchViewMode = 'tree' | 'table' | 'split' | 'raw';
export type SearchMode = 'text' | 'regex' | 'jsonpath';

export interface UnifiedDiagnostic {
  readonly nodeId: NodeId;
  readonly severity: 'error' | 'warning' | 'hint';
  readonly source: 'syntax' | 'duplicate' | 'schema';
  readonly message: string;
  readonly path: string;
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

class TimelineTracker {
  private readonly undoStack: TimelineRecord[] = [];
  private readonly redoStack: TimelineRecord[] = [];
  private readonly unsubscribe: Disposer;

  constructor(
    store: DocStore,
    private readonly onUpdate: (items: readonly TimelineItemView[]) => void,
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
    this.onUpdate(items);
  }

  dispose(): void {
    this.unsubscribe();
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
  readonly diagnosticMap: ReadonlySignal<ReadonlyMap<NodeId, 'error' | 'warning'>>;
  readonly selectedPath: ReadonlySignal<string>;
  readonly selectionSummary: ReadonlySignal<string>;
  readonly selectedSchemaType: ReadonlySignal<EvaluatedJsonType | null>;
  readonly missingRequiredKeys: ReadonlySignal<readonly string[]>;
  readonly drillBreadcrumbs: ReadonlySignal<
    readonly { readonly nodeId: NodeId; readonly label: string }[]
  >;

  // Search / JSONPath state
  readonly searchOpen: ReadonlySignal<boolean>;
  readonly searchQuery: ReadonlySignal<string>;
  readonly searchMode: ReadonlySignal<SearchMode>;
  readonly searchMatches: ReadonlySignal<readonly JsonSearchMatch[]>;
  readonly searchActiveIndex: ReadonlySignal<number>;
  readonly searchError: ReadonlySignal<string | null>;

  // Last Dirty-Span save output (inspectable!)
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
  formatCurrentDocument(): void;
  minifyCurrentDocument(): void;
  jumpHistory(rev: number, isRedo: boolean, steps: number): void;
  jumpToNode(nodeId: NodeId): void;
  jumpToFirstDiagnostic(): void;
  drillInto(nodeId: NodeId, label: string): void;
  jumpDrill(index: number): void;

  // Search / JSONPath
  openSearch(mode?: SearchMode): void;
  closeSearch(): void;
  setSearchQuery(q: string): void;
  setSearchMode(mode: SearchMode): void;
  stepSearchMatch(delta: 1 | -1): void;

  // Editing & Overlays
  editScalar(nodeId: NodeId, nextText: string): string | null;
  commitWidgetScalar(nodeId: NodeId, nextValue: unknown): void;
  repairErrorNode(nodeId: NodeId, replacementJson: string): boolean;
  openRepairErrorModal(nodeId: NodeId): void;
  insertMissingRequiredKey(mappingId: NodeId, key: string): void;
  openTypeSelector(anchor?: AnchorRect | null): void;
  openPasteModal(): void;
  openJsTransformModal(): void;
  openRenameColumnModal(tableId: NodeId, oldKey: string): void;
  openExtraPopoverMenu(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void;
  openCommandPalette(anchor?: AnchorRect | null): void;
  getFileMenuActions(): readonly FileMenuAction[];
  getNodeContextMenu(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
    },
  ): readonly ContextMenuItem[];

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
  const facets = new FacetRegistry();
  const focusStack = new FocusStack();
  const i18n = new I18nRegistry('zh-CN');
  const i18nAppDisposers = [
    i18n.register('zh-CN', APP_ZH_DICT),
    i18n.register('en-US', APP_EN_DICT),
  ];

  const ui = createUiShellService(focusStack, theme);
  const viewState = createJsonViewStateStore();

  kernelCtx.provideService(FacetRegistryKey, facets);
  kernelCtx.provideService(I18nRegistryKey, i18n);
  kernelCtx.provideService(FocusStackKey, focusStack);

  const initialParsed = parseJsoncWithMeta(encoder.encode(DEMO_JSONC_SOURCE));
  const initialStore = DocStore.fromTape(
    initialParsed.tape,
    initialParsed.rootId,
    initialParsed.sourceBytes,
    initialParsed.keys,
  );
  const drillStack = new TableDrillStack(initialStore.reader.rootId, '$');
  kernelCtx.provideService(DocStoreKey, initialStore);

  const storeSignal = signal<DocStore>(initialStore);
  const codecMetaSignal = signal<JsonCodecMetadata>(initialParsed.meta);
  const baselineTextSignal = signal<string>(DEMO_JSONC_SOURCE);
  const fileNameSignal = signal<string>('services-workbench.jsonc');
  const dirtySignal = signal<boolean>(false);
  const viewModeSignal = signal<WorkbenchViewMode>('tree');
  const frameMsSignal = signal<number>(0);
  const timelineSignal = signal<readonly TimelineItemView[]>([]);
  const viewStateVersionSignal = signal<number>(viewState.version);
  const drillBreadcrumbsSignal = signal<
    readonly { readonly nodeId: NodeId; readonly label: string }[]
  >([]);

  const initialSchemaUri =
    detectDocumentSchemaUri(initialStore.reader) ??
    BUILTIN_SCHEMA_CATALOG[0]?.uri ??
    null;
  const activeSchemaUriSignal = signal<string | null>(initialSchemaUri);

  // Search / JSONPath signals
  const searchOpenSignal = signal<boolean>(false);
  const searchQuerySignal = signal<string>('');
  const searchModeSignal = signal<SearchMode>('text');
  const searchActiveIndexSignal = signal<number>(0);
  const lastSavedTextSignal = signal<string>(DEMO_JSONC_SOURCE);
  const lastDiffLinesSignal = signal<number>(0);

  let internalClipboardText = '';

  const activeSchemaSignal = computed<Record<string, unknown> | null>(() => {
    const uri = activeSchemaUriSignal();
    if (uri === null) return null;
    const found: JsonSchemaBinding | undefined = BUILTIN_SCHEMA_CATALOG.find(
      (entry) => entry.uri === uri,
    );
    return found?.schema ?? null;
  });

  // Mount @typetree/plugin-json via official defineExtension()!
  const mountedPlugin: MountedExtension = createJsonPluginExtension({
    viewState,
    getActiveSchema: () => activeSchemaSignal.peek(),
  }).mount(kernelCtx);

  const unsubViewState = viewState.subscribe(() => {
    viewStateVersionSignal.set(viewState.version);
  });

  let activeTimelineTracker: TimelineTracker | null = null;
  let activeStoreViewLink: Disposer | null = null;

  const bindStore = (nextStore: DocStore): void => {
    activeTimelineTracker?.dispose();
    activeStoreViewLink?.();
    activeStoreViewLink = attachViewStateToStore(nextStore, viewState);
    activeTimelineTracker = new TimelineTracker(
      nextStore,
      (items) => timelineSignal.set(items),
      () => dirtySignal.set(true),
    );
  };
  bindStore(initialStore);

  const revSignal = computed<number>(() => storeSignal().revSignal());
  const selectionSignal = computed<SemanticSelection | null>(() =>
    storeSignal().selection(),
  );

  const diagnosticsSignal = computed<readonly UnifiedDiagnostic[]>(() => {
    const store = storeSignal();
    revSignal();
    const reader = store.reader;
    const out: UnifiedDiagnostic[] = [];

    // 1. Live scan for ErrorNodes & Duplicate Keys
    const stack: NodeId[] =
      reader.rootId !== NONE_ID && reader.exists(reader.rootId)
        ? [reader.rootId]
        : [];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (!reader.exists(id)) continue;
      const flags = reader.flags(id);
      if (reader.kind(id) === NodeKind.Error || (flags & FLAG_HAS_ERROR) !== 0) {
        out.push({
          nodeId: id,
          severity: 'error',
          source: 'syntax',
          message: `Syntax error: ${reader.rawText(id).slice(0, 48)}`,
          path: computeJsonPath(reader, id),
        });
      }
      if ((flags & FLAG_HAS_DUP_KEY) !== 0) {
        out.push({
          nodeId: id,
          severity: 'warning',
          source: 'duplicate',
          message: `Duplicate key "${readJsonKey(reader, id)}"`,
          path: computeJsonPath(reader, id),
        });
      }
      const kids = childIdsOf(reader, id);
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push(kids[i]!);
      }
    }

    // 2. Live AJV Schema validation via registered SchemaFacet
    const schema = activeSchemaSignal();
    const provider = facets.first(SchemaFacet, NodeKind.Mapping);
    if (schema !== null && provider !== undefined) {
      const issues: readonly SchemaValidationIssue[] = provider.validate(reader);
      for (const issue of issues) {
        out.push({
          nodeId: issue.nodeId,
          severity: issue.severity,
          source: 'schema',
          message: issue.message,
          path: computeJsonPath(reader, issue.nodeId),
        });
      }
    }

    return out;
  });

  const diagnosticMapSignal = computed<ReadonlyMap<NodeId, 'error' | 'warning'>>(
    () => {
      const map = new Map<NodeId, 'error' | 'warning'>();
      for (const diag of diagnosticsSignal()) {
        if (diag.nodeId === NONE_ID) continue;
        const prev = map.get(diag.nodeId);
        if (diag.severity === 'error' || prev === undefined) {
          map.set(
            diag.nodeId,
            diag.severity === 'error' ? 'error' : 'warning',
          );
        }
      }
      return map;
    },
  );

  const selectedNodeId = (): NodeId | null => {
    const sel = selectionSignal.peek();
    if (sel === null) return null;
    switch (sel.type) {
      case 'nodes':
        return sel.focusId;
      case 'cells':
        return sel.focus.cellNodeId ?? sel.focus.rowId;
      case 'text':
        return sel.nodeId;
      case 'slot':
        return sel.parentId;
    }
  };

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

  function syncDrillBreadcrumbs(): void {
    drillBreadcrumbsSignal.set(
      drillStack.canPop ? drillStack.breadcrumbs.slice(1) : [],
    );
  }

  function clearViewStateForStore(oldStore: DocStore): void {
    const reader = oldStore.reader;
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return;
    const stack: NodeId[] = [reader.rootId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (viewState.get(id) !== undefined) {
        viewState.applyViewEffect(id, 'json.lensMode', undefined);
        viewState.applyViewEffect(id, 'json.matrixColumns', undefined);
        viewState.applyViewEffect(id, 'json.tableConfig', undefined);
      }
      for (const child of reader.childrenOf(id)) {
        stack.push(child);
      }
    }
  }

  function loadJsoncText(text: string, name?: string): void {
    clearViewStateForStore(storeSignal.peek());
    const bytes = encoder.encode(text);
    const parsed = parseJsoncWithMeta(bytes);
    const nextStore = DocStore.fromTape(
      parsed.tape,
      parsed.rootId,
      parsed.sourceBytes,
      parsed.keys,
    );
    drillStack.reset(nextStore.reader.rootId, '$');
    syncDrillBreadcrumbs();
    bindStore(nextStore);
    storeSignal.set(nextStore);
    codecMetaSignal.set(parsed.meta);
    baselineTextSignal.set(text);
    lastSavedTextSignal.set(text);
    lastDiffLinesSignal.set(0);
    if (name !== undefined) fileNameSignal.set(name);
    dirtySignal.set(false);

    // Auto-detect $schema or filename catalog match
    const docUri = detectDocumentSchemaUri(nextStore.reader);
    if (docUri !== undefined && BUILTIN_SCHEMA_CATALOG.some((b) => b.uri === docUri)) {
      activeSchemaUriSignal.set(docUri);
    } else if (name !== undefined) {
      const matched = matchCatalogSchemaByFilename(name);
      if (matched !== undefined) activeSchemaUriSignal.set(matched.uri);
    }
  }

  function exportPatchedText(): string {
    const store = storeSignal.peek();
    const style: JsonFormatStyle = codecMetaSignal.peek().style;
    return decoder.decode(patchJsonDocument(store.reader, style));
  }

  function savePatchedDocument(): { readonly text: string; readonly changedLines: number } {
    const text = exportPatchedText();
    const before = baselineTextSignal.peek();
    const changedLines = countChangedLines(before, text);
    lastSavedTextSignal.set(text);
    lastDiffLinesSignal.set(changedLines);
    dirtySignal.set(false);
    ui.notify(
      i18n.locale.peek().startsWith('en')
        ? `Saved ${fileNameSignal.peek()} · Dirty-Span diff: ${changedLines} line(s)`
        : `已保存 ${fileNameSignal.peek()} · Dirty-Span 最小改动: ${changedLines} 行`,
      { hue: 'green' },
    );
    return { text, changedLines };
  }

  function formatCurrentDocument(): void {
    const store = storeSignal.peek();
    const formatted = decoder.decode(
      formatJsonDocument(store.reader, { indent: 2 }),
    );
    loadJsoncText(formatted);
    ui.notify(
      i18n.locale.peek().startsWith('en') ? 'Formatted JSON (2 spaces)' : '已格式化 JSON (2 空格)',
      { hue: 'cyan' },
    );
  }

  function minifyCurrentDocument(): void {
    const store = storeSignal.peek();
    const minified = decoder.decode(minifyJsonDocument(store.reader));
    loadJsoncText(minified);
    ui.notify(
      i18n.locale.peek().startsWith('en') ? 'Minified JSON' : '已压缩 JSON',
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

  function jumpToNode(nodeId: NodeId): void {
    selectNode(nodeId);
  }

  function jumpToFirstDiagnostic(): void {
    const list = diagnosticsSignal.peek();
    if (list.length === 0) {
      ui.notify(
        i18n.locale.peek().startsWith('en') ? 'No diagnostics' : '无错误或警告',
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

  function editScalar(nodeId: NodeId, nextText: string): string | null {
    const store = storeSignal.peek();
    const res = buildEditScalarTransaction(store, nodeId, nextText);
    if (res.error !== undefined) return res.error;
    if (res.tx !== null) store.dispatch(res.tx);
    return null;
  }

  function commitWidgetScalar(nodeId: NodeId, nextValue: unknown): void {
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
        i18n.locale.peek().startsWith('en')
          ? 'Invalid JSON replacement'
          : '替换文本不是合法 JSON',
        { hue: 'red' },
      );
      return false;
    }
    store.dispatch(tx);
    ui.notify(
      i18n.locale.peek().startsWith('en')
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
    ui.openModal({
      id: `repair-error:${nodeId}`,
      kind: 'paste',
      title: i18n.locale.peek().startsWith('en')
        ? 'Repair ErrorNode Inline'
        : '行内修复错误节点',
      message: i18n.locale.peek().startsWith('en')
        ? `Enter valid JSON to replace "${raw.slice(0, 48)}":`
        : `输入合法 JSON 以替换错误片段 "${raw.slice(0, 48)}"：`,
      initialText: '3',
      confirmLabel: i18n.locale.peek().startsWith('en') ? 'Repair' : '修复',
      cancelLabel: i18n.locale.peek().startsWith('en') ? 'Cancel' : '取消',
      onConfirm: (value) => {
        if (value !== undefined && value.trim().length > 0) {
          repairErrorNode(nodeId, value.trim());
        }
      },
    });
  }

  function insertMissingRequiredKey(mappingId: NodeId, key: string): void {
    const store = storeSignal.peek();
    const schema = activeSchemaSignal.peek();
    let defaultVal: unknown = null;
    if (schema !== null) {
      const evaluated = resolveSchemaAtNode(store.reader, schema, mappingId);
      const propSchema = evaluated?.properties?.[key];
      if (propSchema !== undefined) {
        if (propSchema.default !== undefined) defaultVal = propSchema.default;
        else if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
          defaultVal = propSchema.enum[0];
        } else {
          const skeleton = buildDefaultSkeletonFromSchema(store, propSchema, schema);
          defaultVal = skeleton.subKind === ScalarSubKind.String
            ? ''
            : skeleton.subKind === ScalarSubKind.Number
              ? 0
              : null;
        }
      }
    }
    const tx = buildGhostCellInsertTransaction(store, mappingId, key, defaultVal);
    if (tx !== null) {
      store.dispatch(tx);
      ui.notify(`+ "${key}"`, { hue: 'cyan' });
    }
  }

  function openTypeSelector(anchor?: AnchorRect | null): void {
    const isEn = i18n.locale.peek().startsWith('en');
    const items: CommanderItem[] = TYPE_SELECTOR_ITEMS.map((entry) => ({
      id: `insert:${entry.kind}`,
      label: isEn ? entry.label : `${i18n.t(`json.type.${entry.kind}`)} (${entry.label})`,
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
    const isEn = i18n.locale.peek().startsWith('en');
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

  function openJsTransformModal(): void {
    const isEn = i18n.locale.peek().startsWith('en');
    const store = storeSignal.peek();
    const sel = store.selection.peek();
    if (sel === null) {
      ui.notify(
        isEn ? 'Select a node or table cells first' : '请先选择节点或表格单元格',
        { hue: 'amber' },
      );
      return;
    }
    ui.openModal({
      id: 'js-transform',
      kind: 'paste',
      title: isEn ? 'JS Transform (Atomic Undo)' : 'JS 子树/列变换（原子撤销）',
      message: isEn
        ? 'Expression using `v` (current value), `key`, `index`, `path`, `root` — e.g. `v * 2` or `String(v).toUpperCase()`:'
        : '使用 `v`（当前值）、`key`、`index`、`path`、`root` 编写表达式，如 `v * 2` 或 `String(v).toUpperCase()`：',
      initialText: 'typeof v === "number" ? v * 2 : v',
      confirmLabel: isEn ? 'Transform' : '执行变换',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (expr) => {
        if (expr === undefined || expr.trim().length === 0) return;
        const res = buildJsTransformTransaction(
          storeSignal.peek(),
          storeSignal.peek().selection.peek(),
          expr.trim(),
        );
        if (res.error !== undefined || res.tx === null) {
          ui.notify(res.error ?? 'Transform produced no changes', {
            hue: 'red',
          });
          return;
        }
        storeSignal.peek().dispatch(res.tx);
        ui.notify(
          isEn
            ? `Transformed ${res.transformedCount} node(s) — Ctrl+Z to undo`
            : `已变换 ${res.transformedCount} 个节点（可 Ctrl+Z 一步撤销）`,
          { hue: 'green' },
        );
      },
    });
  }

  function openRenameColumnModal(tableId: NodeId, oldKey: string): void {
    const isEn = i18n.locale.peek().startsWith('en');
    ui.openModal({
      id: `rename-column:${tableId}:${oldKey}`,
      kind: 'paste',
      title: isEn ? `Rename Column "${oldKey}"` : `重命名列 "${oldKey}"`,
      message: isEn
        ? 'Enter new column key name (checks all rows for duplicate conflicts):'
        : '输入新列名（将自动检测全部行的重复键冲突）：',
      initialText: oldKey,
      confirmLabel: isEn ? 'Rename' : '重命名',
      cancelLabel: isEn ? 'Cancel' : '取消',
      onConfirm: (newKey) => {
        if (newKey === undefined) return;
        const trimmed = newKey.trim();
        if (trimmed.length === 0 || trimmed === oldKey) return;
        const store = storeSignal.peek();
        const conflicts = detectColumnRenameConflicts(
          store.reader,
          tableId,
          oldKey,
          trimmed,
        );
        if (conflicts.length === 0) {
          const tx = buildRenameColumnTransaction(
            store,
            tableId,
            oldKey,
            trimmed,
            'skip',
          );
          if (tx !== null) {
            store.dispatch(tx);
            promoteExtraColumn(viewState, tableId, trimmed);
          }
          return;
        }
        // 3-way duplicate conflict prompt via Commander!
        const choices: CommanderItem[] = [
          {
            id: 'conflict:overwrite',
            label: isEn
              ? `Overwrite existing "${trimmed}" in ${conflicts.length} row(s)`
              : `覆盖 ${conflicts.length} 行中已有的 "${trimmed}"`,
            category: isEn ? 'Conflict' : '冲突策略',
          },
          {
            id: 'conflict:skip',
            label: isEn
              ? `Skip ${conflicts.length} conflicting row(s)`
              : `跳过 ${conflicts.length} 个冲突行`,
            category: isEn ? 'Conflict' : '冲突策略',
          },
          {
            id: 'conflict:keep-both',
            label: isEn
              ? `Keep both duplicate keys in ${conflicts.length} row(s)`
              : `在 ${conflicts.length} 行中保留重复键`,
            category: isEn ? 'Conflict' : '冲突策略',
          },
        ];
        void ui
          .openCommander(choices, {
            placeholder: isEn
              ? `Duplicate key "${trimmed}" in ${conflicts.length} row(s) — choose strategy…`
              : `${conflicts.length} 行已存在 "${trimmed}" — 选择冲突处理策略…`,
          })
          .then((choice) => {
            if (choice === null) return;
            const strategy = choice.id.replace(/^conflict:/, '') as
              | 'skip'
              | 'overwrite'
              | 'keep-both';
            const tx = buildRenameColumnTransaction(
              storeSignal.peek(),
              tableId,
              oldKey,
              trimmed,
              strategy,
            );
            if (tx !== null) {
              storeSignal.peek().dispatch(tx);
              promoteExtraColumn(viewState, tableId, trimmed);
            }
          });
      },
    });
  }

  function openExtraPopoverMenu(
    tableId: NodeId,
    rowId: NodeId,
    clientX: number,
    clientY: number,
  ): void {
    const store = storeSignal.peek();
    const isEn = i18n.locale.peek().startsWith('en');
    const schema = activeSchemaSignal.peek();
    const schemaCols =
      schema !== null
        ? inferTableColumnsFromSchema(schema, store.reader, tableId)
        : undefined;
    const meta = buildJsonDataTableMeta(store.reader, tableId, {
      viewState,
      ...(schemaCols !== undefined ? { schemaColumns: schemaCols } : {}),
    });
    const visibleCols = new Set(meta.columns.filter((c) => !c.isExtra).map((c) => c.key));
    const extras = getExtraRowEntries(store.reader, rowId, visibleCols);
    if (extras.length === 0) return;

    const items: ContextMenuItem[] = extras.map((pair) => ({
      id: `promote:${pair.key}`,
      label: isEn
        ? `Promote "${pair.key}" to Table Column`
        : `将 "${pair.key}" 提升为表格列`,
      shortcut: store.reader.rawText(pair.valueId).slice(0, 14),
      onSelect: () => {
        promoteExtraColumn(viewState, tableId, pair.key);
        ui.notify(
          isEn ? `Promoted column "${pair.key}"` : `已提升列 "${pair.key}"`,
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
    const meta = buildJsonDataTableMeta(store.reader, tableId, { viewState });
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
    const store = storeSignal.peek();
    const meta = buildJsonDataTableMeta(store.reader, tableId, { viewState });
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
    if (mode !== undefined) searchModeSignal.set(mode);
    searchOpenSignal.set(true);
  }

  function closeSearch(): void {
    searchOpenSignal.set(false);
  }

  function stepSearchMatch(delta: 1 | -1): void {
    const matches = searchMatchesSignal.peek();
    if (matches.length === 0) return;
    const nextIdx =
      (searchActiveIndexSignal.peek() + delta + matches.length) % matches.length;
    searchActiveIndexSignal.set(nextIdx);
    const hit = matches[nextIdx];
    if (hit !== undefined) selectNode(hit.nodeId);
  }

  function getCommanderItems(): readonly CommanderItem[] {
    const isEn = i18n.locale.peek().startsWith('en');
    return [
      { id: 'view:tree', label: i18n.t('view.tree'), category: 'View', keywords: ['tree', 'block'] },
      { id: 'view:table', label: i18n.t('view.table'), category: 'View', keywords: ['table', 'grid'] },
      { id: 'view:split', label: i18n.t('view.split'), category: 'View', keywords: ['split', 'raw', 'jsonc'] },
      { id: 'view:raw', label: i18n.t('view.raw'), category: 'View', keywords: ['raw', 'source'] },
      { id: 'edit:search', label: i18n.t('toolbar.search'), category: 'Search', shortcut: 'Ctrl+F', keywords: ['search', 'find', 'jsonpath'] },
      { id: 'edit:jsonpath', label: 'JSONPath Filter ($.services[?(@.latencyMs>20)])', category: 'Search', keywords: ['jsonpath', 'filter', 'query'] },
      { id: 'edit:transform', label: i18n.t('toolbar.transform'), category: 'Transform', shortcut: 'Ctrl+Shift+T', keywords: ['js', 'transform', 'script'] },
      { id: 'edit:restruct-array', label: i18n.t('json.cmd.restructArray'), category: 'Edit', shortcut: '(', keywords: ['restruct', 'wrap', 'array'] },
      { id: 'edit:extract', label: i18n.t('json.cmd.extract'), category: 'Edit', keywords: ['extract', 'unwrap'] },
      { id: 'edit:inc-cols', label: i18n.t('json.matrix.increaseCols'), category: 'Matrix', shortcut: 'Alt+Right', keywords: ['column', 'matrix', 'inc'] },
      { id: 'edit:dec-cols', label: i18n.t('json.matrix.decreaseCols'), category: 'Matrix', shortcut: 'Alt+Left', keywords: ['column', 'matrix', 'dec'] },
      { id: 'file:save', label: i18n.t('file.save'), category: 'File', shortcut: 'Ctrl+S', keywords: ['save', 'diff', 'patch'] },
      { id: 'file:format', label: i18n.t('file.format'), category: 'File', keywords: ['format', 'pretty'] },
      { id: 'file:minify', label: i18n.t('file.minify'), category: 'File', keywords: ['minify', 'compact'] },
      { id: 'file:paste', label: i18n.t('file.paste'), category: 'File', shortcut: 'Ctrl+Shift+V', keywords: ['paste', 'import'] },
      { id: 'file:demo', label: i18n.t('file.demo'), category: 'File', keywords: ['demo', 'reset'] },
      { id: 'theme:toggle', label: isEn ? 'Toggle Theme (Dark / Light)' : '切换主题（深色 / 浅色）', category: 'View', shortcut: 'T', keywords: ['theme', 'dark', 'light', '切换'] },
      { id: 'locale:toggle', label: isEn ? 'Toggle Language (ZH / EN)' : '切换语言（中 / 英）', category: 'View', keywords: ['locale', 'lang', '切换'] },
      { id: 'diag:jump', label: isEn ? 'Jump to First Diagnostic' : '跳转到首个错误/警告', category: 'Schema', keywords: ['error', 'diagnostic', 'schema'] },
    ];
  }

  function openCommandPalette(anchor?: AnchorRect | null): void {
    const isEn = i18n.locale.peek().startsWith('en');
    void ui
      .openCommander(getCommanderItems(), {
        anchor: anchor ?? null,
        placeholder: isEn ? 'Type a command or search…' : '输入命令或搜索…',
      })
      .then((item) => {
        if (item === null) return;
        const store = storeSignal.peek();
        switch (item.id) {
          case 'view:tree':
            viewModeSignal.set('tree');
            break;
          case 'view:table':
            viewModeSignal.set('table');
            break;
          case 'view:split':
            viewModeSignal.set('split');
            break;
          case 'view:raw':
            viewModeSignal.set('raw');
            break;
          case 'edit:search':
            openSearch('text');
            break;
          case 'edit:jsonpath':
            searchQuerySignal.set('$.services[?(@.latencyMs > 20)]');
            openSearch('jsonpath');
            break;
          case 'edit:transform':
            openJsTransformModal();
            break;
          case 'edit:restruct-array': {
            const tx = buildRestructTransaction(store, store.selection.peek(), 'array');
            if (tx !== null) store.dispatch(tx);
            break;
          }
          case 'edit:extract': {
            const tx = buildExtractTransaction(store, store.selection.peek());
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
                  viewState,
                  [targetArr],
                  item.id === 'edit:inc-cols' ? 1 : -1,
                );
                if (tx !== null) store.dispatch(tx);
              }
            }
            break;
          }
          case 'file:save':
            savePatchedDocument();
            break;
          case 'file:format':
            formatCurrentDocument();
            break;
          case 'file:minify':
            minifyCurrentDocument();
            break;
          case 'file:paste':
            openPasteModal();
            break;
          case 'file:demo':
            loadJsoncText(DEMO_JSONC_SOURCE, 'services-workbench.jsonc');
            break;
          case 'theme:toggle':
            theme.toggleMode();
            break;
          case 'locale:toggle':
            i18n.setLocale(i18n.locale.peek() === 'zh-CN' ? 'en-US' : 'zh-CN');
            break;
          case 'diag:jump':
            jumpToFirstDiagnostic();
            break;
        }
      });
  }

  function getFileMenuActions(): readonly FileMenuAction[] {
    return [
      {
        id: 'new',
        label: i18n.t('file.new'),
        icon: 'file-plus',
        shortcut: 'Ctrl+N',
        onSelect: () => loadJsoncText('{\n  \n}\n', 'untitled.json'),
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
          savePatchedDocument();
        },
      },
      {
        id: 'format',
        label: i18n.t('file.format'),
        icon: 'code',
        onSelect: () => formatCurrentDocument(),
      },
      {
        id: 'minify',
        label: i18n.t('file.minify'),
        icon: 'code',
        onSelect: () => minifyCurrentDocument(),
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

  function getNodeContextMenu(
    nodeId: NodeId,
    tableCtx?: {
      readonly tableId: NodeId;
      readonly rowId?: NodeId;
      readonly colKey?: string;
    },
  ): readonly ContextMenuItem[] {
    const store = storeSignal.peek();
    const reader = store.reader;
    const isEn = i18n.locale.peek().startsWith('en');
    const items: ContextMenuItem[] = [];

    if (reader.exists(nodeId) && isJsonError(reader, nodeId)) {
      items.push({
        id: 'repair-error',
        label: isEn ? 'Repair ErrorNode…' : '修复错误节点…',
        shortcut: 'Enter',
        onSelect: () => openRepairErrorModal(nodeId),
      });
    }

    if (tableCtx !== undefined) {
      if (tableCtx.colKey !== undefined && tableCtx.colKey !== '_extra' && tableCtx.colKey !== '$key') {
        items.push({
          id: 'rename-col',
          label: isEn
            ? `Rename Column "${tableCtx.colKey}"…`
            : `重命名列 "${tableCtx.colKey}"…`,
          onSelect: () => openRenameColumnModal(tableCtx.tableId, tableCtx.colKey!),
        });
      }
      if (tableCtx.rowId !== undefined) {
        items.push({
          id: 'delete-row',
          label: isEn ? 'Delete Row' : '删除当前行',
          shortcut: 'Del',
          danger: true,
          onSelect: () => {
            const tx = buildDiscreteRowDeleteTransaction(
              storeSignal.peek(),
              tableCtx.tableId,
              [tableCtx.rowId!],
            );
            if (tx !== null) storeSignal.peek().dispatch(tx);
          },
        });
      }
      const tblCfg = viewState.getTableConfig(tableCtx.tableId);
      if (tblCfg?.sort !== undefined) {
        items.push({
          id: 'write-back-sort',
          label: isEn ? 'Commit Sort Order to Document' : '将当前排序写回文档',
          onSelect: () => {
            const meta = buildJsonDataTableMeta(
              storeSignal.peek().reader,
              tableCtx.tableId,
              { viewState },
            );
            const tx = buildWriteBackSortOrderTransaction(
              storeSignal.peek(),
              tableCtx.tableId,
              meta.rowIds,
            );
            if (tx !== null) {
              storeSignal.peek().dispatch(tx);
              viewState.updateTableConfig(tableCtx.tableId, (prev) => ({
                ...prev,
                sort: undefined,
              }));
            }
          },
        });
      }
      items.push({
        id: 'copy-tsv',
        label: isEn ? 'Copy Table as TSV (Excel)' : '复制表格为 TSV (Excel)',
        onSelect: () => {
          copyTableTsv(tableCtx.tableId);
        },
      });
    }

    // View mode switcher for arrays/objects
    if (
      reader.exists(nodeId) &&
      (isJsonArray(reader, nodeId) || isJsonObject(reader, nodeId))
    ) {
      const canTable = detectTabularKind(reader, nodeId) !== null;
      const curMode = viewState.get(nodeId)?.lensMode ?? 'auto';
      const nextLens: JsonLensMode =
        curMode === 'block'
          ? canTable
            ? 'table'
            : 'matrix'
          : 'block';
      items.push({
        id: 'toggle-lens',
        label: isEn
          ? `Switch Container View → ${nextLens}`
          : `切换容器视图 → ${nextLens}`,
        onSelect: () => {
          viewState.setLensMode(nodeId, nextLens);
        },
      });
    }

    // Matrix column controls (explicit Chinese/English labels + shortcuts!)
    const matrixTarget =
      reader.exists(nodeId) && isJsonArray(reader, nodeId)
        ? nodeId
        : reader.exists(nodeId) &&
            reader.parent(nodeId) !== NONE_ID &&
            isJsonArray(reader, reader.parent(nodeId))
          ? reader.parent(nodeId)
          : NONE_ID;
    if (matrixTarget !== NONE_ID) {
      items.push(
        {
          id: 'inc-cols',
          label: i18n.t('json.matrix.increaseCols'),
          shortcut: 'Alt+→',
          onSelect: () => {
            const tx = buildMatrixStepColumnsTransaction(
              storeSignal.peek(),
              viewState,
              [matrixTarget],
              1,
            );
            if (tx !== null) storeSignal.peek().dispatch(tx);
          },
        },
        {
          id: 'dec-cols',
          label: i18n.t('json.matrix.decreaseCols'),
          shortcut: 'Alt+←',
          onSelect: () => {
            const tx = buildMatrixStepColumnsTransaction(
              storeSignal.peek(),
              viewState,
              [matrixTarget],
              -1,
            );
            if (tx !== null) storeSignal.peek().dispatch(tx);
          },
        },
        {
          id: 'restruct-rows',
          label: isEn ? 'Restruct Matrix Rows (×3)' : '重排矩阵行 (×3 列)',
          onSelect: () => {
            const prev = viewState.getMatrixColumns(matrixTarget);
            const tx = buildRestructRowsTransaction(
              storeSignal.peek(),
              matrixTarget,
              3,
              prev,
            );
            if (tx !== null) storeSignal.peek().dispatch(tx);
          },
        },
      );
    }

    items.push(
      {
        id: 'restruct-array',
        label: i18n.t('json.cmd.restructArray'),
        shortcut: '(',
        onSelect: () => {
          const tx = buildRestructTransaction(
            storeSignal.peek(),
            storeSignal.peek().selection.peek(),
            'array',
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
      {
        id: 'extract',
        label: i18n.t('json.cmd.extract'),
        onSelect: () => {
          const tx = buildExtractTransaction(
            storeSignal.peek(),
            storeSignal.peek().selection.peek(),
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
      {
        id: 'toggle-bool',
        label: i18n.t('json.cmd.toggleBoolean'),
        onSelect: () => {
          const tx = buildToggleBooleanTransaction(
            storeSignal.peek(),
            storeSignal.peek().selection.peek(),
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
      {
        id: 'js-transform',
        label: i18n.t('toolbar.transform'),
        shortcut: 'Ctrl+Shift+T',
        onSelect: () => openJsTransformModal(),
      },
      {
        id: 'copy-jsonpath',
        label: i18n.t('json.cmd.copyJsonPath'),
        shortcut: 'Ctrl+Shift+C',
        onSelect: () => {
          const path = computeJsonPath(storeSignal.peek().reader, nodeId);
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(path).catch(() => {});
          }
          ui.notify(`Copied ${path}`, { hue: 'cyan' });
        },
      },
      {
        id: 'copy-pointer',
        label: i18n.t('json.cmd.copyJsonPointer'),
        onSelect: () => {
          const ptr = computeJsonPointer(storeSignal.peek().reader, nodeId);
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(ptr).catch(() => {});
          }
          ui.notify(`Copied ${ptr || '/'}`, { hue: 'cyan' });
        },
      },
      {
        id: 'duplicate',
        label: i18n.t('json.cmd.duplicate'),
        shortcut: 'Ctrl+D',
        onSelect: () => {
          const tx = buildDuplicateSelectionTransaction(
            storeSignal.peek(),
            storeSignal.peek().selection.peek(),
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
      {
        id: 'clear',
        label: i18n.t('json.cmd.clear'),
        onSelect: () => {
          const tx = buildClearTransaction(
            storeSignal.peek(),
            storeSignal.peek().selection.peek(),
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
      {
        id: 'switch-string',
        label: isEn ? 'Convert to String' : '转换为字符串',
        onSelect: () => {
          const tx = buildSwitchTypeTransaction(
            storeSignal.peek(),
            [nodeId],
            'string',
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
      {
        id: 'delete',
        label: i18n.t('json.cmd.delete'),
        shortcut: 'Del',
        danger: true,
        onSelect: () => {
          const tx = buildDeleteSelectionTransaction(
            storeSignal.peek(),
            storeSignal.peek().selection.peek(),
          );
          if (tx !== null) storeSignal.peek().dispatch(tx);
        },
      },
    );

    return items;
  }

  return {
    kernelCtx,
    facets,
    focusStack,
    i18n,
    ui,
    theme,
    viewState,
    drillStack,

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
    diagnosticMap: diagnosticMapSignal,
    selectedPath: selectedPathSignal,
    selectionSummary: selectionSummarySignal,
    selectedSchemaType: selectedSchemaTypeSignal,
    missingRequiredKeys: missingRequiredKeysSignal,
    drillBreadcrumbs: drillBreadcrumbsSignal,

    searchOpen: searchOpenSignal,
    searchQuery: searchQuerySignal,
    searchMode: searchModeSignal,
    searchMatches: searchMatchesSignal,
    searchActiveIndex: searchActiveIndexSignal,
    searchError: searchErrorSignal,

    lastSavedText: lastSavedTextSignal,
    lastDiffLines: lastDiffLinesSignal,

    setViewMode: (mode) => viewModeSignal.set(mode),
    setActiveSchemaUri: (uri) => activeSchemaUriSignal.set(uri),
    toggleLocale: () => {
      i18n.setLocale(i18n.locale.peek() === 'zh-CN' ? 'en-US' : 'zh-CN');
    },
    setFrameMs: (ms) => frameMsSignal.set(ms),
    selectNode,
    setSelection,
    loadJsoncText,
    resetDemo: () =>
      loadJsoncText(DEMO_JSONC_SOURCE, 'services-workbench.jsonc'),
    newDocument: () => loadJsoncText('{\n  \n}\n', 'untitled.json'),
    exportPatchedText,
    savePatchedDocument,
    formatCurrentDocument,
    minifyCurrentDocument,
    jumpHistory,
    jumpToNode,
    jumpToFirstDiagnostic,
    drillInto: (nodeId, label) => {
      drillStack.push(nodeId, label);
      syncDrillBreadcrumbs();
    },
    jumpDrill: (index) => {
      if (index < 0) drillStack.jumpTo(0);
      else drillStack.jumpTo(index + 1);
      syncDrillBreadcrumbs();
    },

    openSearch,
    closeSearch,
    setSearchQuery: (q) => {
      searchQuerySignal.set(q);
      searchActiveIndexSignal.set(0);
    },
    setSearchMode: (m) => {
      searchModeSignal.set(m);
      searchActiveIndexSignal.set(0);
    },
    stepSearchMatch,

    editScalar,
    commitWidgetScalar,
    repairErrorNode,
    openRepairErrorModal,
    insertMissingRequiredKey,
    openTypeSelector,
    openPasteModal,
    openJsTransformModal,
    openRenameColumnModal,
    openExtraPopoverMenu,
    openCommandPalette,
    getFileMenuActions,
    getNodeContextMenu,

    copySelection,
    pasteFromText,
    copyTableTsv,
    pasteTableTsv,

    dispose: () => {
      activeTimelineTracker?.dispose();
      activeStoreViewLink?.();
      unsubViewState();
      mountedPlugin.dispose();
      for (const d of i18nAppDisposers) d();
    },
  };
}
