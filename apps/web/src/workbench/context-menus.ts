import {
  FLAG_IS_KEY,
  type I18nRegistry,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type ReadonlySignal,
  type SemanticSelection,
  type TriviaSlot,
  type WritableSignal,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type { ExtensionMenuItemDescriptor } from '@typetree/plugin-sdk';
import {
  buildClipboardPayload,
  buildDeleteSelectionTransaction,
  buildDiscreteRowDeleteTransaction,
  buildDuplicateSelectionTransaction,
  buildExtractTransaction,
  buildMatrixStepColumnsTransaction,
  buildQuickInsertTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  buildSwitchTypeTransaction,
  buildToggleBooleanTransaction,
  computeJsonPath,
  computeJsonPointer,
  detectTabularKind,
  isJsonArray,
  isJsonError,
  isJsonObject,
  shouldRecommendTable,
  type JsonViewStateStore,
} from '@typetree/plugin-json';
import type {
  ContextMenuItem,
  ResolvedMenuEntry,
  ResolvedMenuItem,
  UiShellServiceWithState,
} from '@typetree/ui-shell';
import {
  BODY_MAX_WIDTH_PRESETS,
  type RecentFileEntry,
  type WorkbenchSettings,
} from '../workspace/index.js';
import {
  isContainerJsonNode,
  readEditorContext,
} from './helpers.js';
import { normalizeShortcut } from './i18n-dictionaries.js';
import type {
  EditorContextMenuContext,
  JsonWorkbenchState,
  SearchMode,
  ViewportActions,
  WorkbenchViewMode,
} from './types.js';

export interface MenuControllerDeps {
  readonly storeSignal: ReadonlySignal<DocStore>;
  readonly selectionSignal: ReadonlySignal<SemanticSelection | null>;
  readonly hasOpenDocumentSignal: ReadonlySignal<boolean>;
  readonly dirtySignal: ReadonlySignal<boolean>;
  readonly settingsSignal: ReadonlySignal<WorkbenchSettings>;
  readonly recentFilesSignal: ReadonlySignal<readonly RecentFileEntry[]>;
  readonly viewModeSignal: ReadonlySignal<WorkbenchViewMode>;
  readonly activeTabIdSignal: ReadonlySignal<string>;
  readonly searchQuerySignal: WritableSignal<string>;
  readonly searchModeSignal: WritableSignal<SearchMode>;
  readonly searchActiveIndexSignal: WritableSignal<number>;
  readonly delegatingViewState: JsonViewStateStore;
  readonly ui: UiShellServiceWithState;
  readonly i18n: I18nRegistry;
  getActiveTab(): object | null;
  getViewportActions(): ViewportActions | null;
  getTabCount(): number;
  setInternalClipboardText(text: string): void;
  openRepairErrorModal(nodeId: NodeId): void;
  openAboutModal(): void;
  openCommandPalette(): void;
  openDiffModal(): void;
  openExtensionsSidebar(): void;
  openFile(): Promise<void>;
  openJsTransformModal(): void;
  openRecentFile(id: string): Promise<boolean>;
  openRenameColumnModal(tableId: NodeId, oldKey: string): void;
  openSchemaPicker(): void;
  openSettingsModal(): void;
  openShortcutsModal(): void;
  openReplace(): void;
  openSearch(mode?: SearchMode): void;
  newFromClipboard(): Promise<void>;
  newTab(): void;
  clearRecentFiles(): void;
  copySelection(): boolean;
  cutSelection(): boolean;
  pasteFromClipboard(): Promise<boolean>;
  copyTableTsv(tableId: NodeId): boolean;
  insertTableRow(tableId: NodeId): void;
  toggleTableColumnHidden(tableId: NodeId, colKey: string): void;
  setTableSort(tableId: NodeId, colKey: string, dir: 'asc' | 'desc'): void;
  commitTableSort(tableId: NodeId): void;
  clearTableSort(tableId: NodeId): void;
  setViewMode(mode: WorkbenchViewMode): void;
  switchSelectedNodeType(
    target: 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array',
  ): void;
  formatDocument(): void;
  minifyDocument(): void;
  jumpToNextProblem(): void;
  foldAll(minDepth?: number): void;
  unfoldAll(): void;
  toggleFold(nodeId: NodeId, recursive?: boolean): void;
  requestOpenCommentEditor(nodeId: NodeId, slot: TriviaSlot): void;
  resolvePrimaryCommentSlot(reader: DocReader, nodeId: NodeId): TriviaSlot;
  nodeHasAnyComment(reader: DocReader, nodeId: NodeId): boolean;
  removeNodeComments(nodeId: NodeId): boolean;
  setNodeComment(
    nodeId: NodeId,
    slot: TriviaSlot,
    plainText: string,
    opts?: { readonly direct?: boolean },
  ): boolean;
  toggleCommentExpanded(ownerNodeId: NodeId, placement: TriviaSlot): boolean;
  requestCloseTab(id: string): void;
  requestCloseOtherTabs(keepId: string): void;
  requestCloseAllTabs(): void;
  revertToBaseline(): void;
  saveFile(saveAs?: boolean): Promise<boolean>;
  updateSettings(patch: Partial<WorkbenchSettings>): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
  zoomFit(): void;
}

export interface MenuController {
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
  resolvedEntriesToContextItems(
    entries: readonly ResolvedMenuEntry[],
    context: EditorContextMenuContext,
  ): readonly ContextMenuItem[];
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
  registerBuiltinEditorContextMenus(): readonly Disposer[];
  registerBuiltinMenubarMenus(): readonly Disposer[];
}

export function createMenuController(deps: MenuControllerDeps): MenuController {
  const {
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
  } = deps;
  const loc = (en: string, zh: string): (() => string) => () =>
    i18n.locale.peek().toLowerCase().startsWith('en') ? en : zh;

  function writeClipboardBestEffort(text: string): void {
    deps.setInternalClipboardText(text);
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
          deps.getViewportActions()?.openNodeEditor?.(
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
          deps.getViewportActions()?.openNodeEditor?.(ctx.nodeId, {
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
          deps.getViewportActions()?.openNodeEditor?.(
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
      if (deps.getActiveTab() === null) return;
      const store = storeSignal.peek();
      const tx = buildRestructTransaction(
        store,
        store.selection.peek(),
        kind,
      );
      if (tx !== null) store.dispatch(tx);
    };
    const runExtractSelection = (): void => {
      if (deps.getActiveTab() === null) return;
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
    const bodyWidthSubmenu: readonly ExtensionMenuItemDescriptor[] = [
      {
        id: 'menu.view.body-width.viewport',
        location: 'menubar/view',
        group: '1_width',
        order: 10,
        icon: 'maximize',
        label: loc('Follow Viewport', '跟随视口'),
        checked: () => settingsSignal.peek().bodyMaxWidthPx === null,
        run: () => updateSettings({ bodyMaxWidthPx: null }),
      },
      ...BODY_MAX_WIDTH_PRESETS.map(
        (px, index): ExtensionMenuItemDescriptor => ({
          id: `menu.view.body-width.${px}`,
          location: 'menubar/view',
          group: '2_presets',
          order: (index + 1) * 10,
          icon: 'sliders',
          label: `${px} px`,
          checked: () => settingsSignal.peek().bodyMaxWidthPx === px,
          run: () => updateSettings({ bodyMaxWidthPx: px }),
        }),
      ),
      {
        id: 'menu.view.body-width.custom',
        location: 'menubar/view',
        group: '3_custom',
        order: 10,
        icon: 'sliders',
        label: loc('Custom…', '自定义…'),
        checked: () => {
          const w = settingsSignal.peek().bodyMaxWidthPx;
          return (
            w !== null &&
            !(BODY_MAX_WIDTH_PRESETS as readonly number[]).includes(w)
          );
        },
        run: () => openSettingsModal(),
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
        disabled: () => deps.getTabCount() <= 1,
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
        id: 'menu.view.word-wrap',
        location: 'menubar/view',
        group: '3_layout',
        order: 10,
        icon: 'wrap-text',
        shortcut: normalizeShortcut('Alt+Z'),
        label: loc('String Word Wrap', '字符串自动换行'),
        checked: () => settingsSignal.peek().stringWordWrap,
        run: () =>
          updateSettings({
            stringWordWrap: !settingsSignal.peek().stringWordWrap,
          }),
      },
      {
        id: 'menu.view.body-width',
        location: 'menubar/view',
        group: '3_layout',
        order: 20,
        icon: 'sliders',
        label: loc('Body Display Width', '主体显示宽幅'),
        submenu: bodyWidthSubmenu,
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
  return {
    buildEditorContextMenuContext,
    resolveEditorContextMenu,
    resolvedEntriesToContextItems,
    getNodeContextMenu,
    registerBuiltinEditorContextMenus,
    registerBuiltinMenubarMenus,
  };
}
