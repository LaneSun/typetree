import {
  FLAG_IS_KEY,
  FocusLayer,
  NONE_ID,
  NodeKind,
  Prec,
  ScalarSubKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type SemanticSelection,
  type Transaction,
} from '@typetree/core';
import type {
  CommandContext,
  CommandDefinition,
  KeymapBinding,
} from '@typetree/plugin-sdk';
import {
  JsonViewStateKey,
  VIEW_KEY_MATRIX_COLS,
  computeJsonPath,
  computeJsonPointer,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  type JsonViewStateStore,
} from '../contracts.js';
import { detectTabularKind } from '../lenses/tabular-lens.js';
import {
  navigateSelection,
  navigateWithFoldAction,
  selectAllSiblings,
  type NavigationDirection,
  type NavigateOptions,
} from './navigation.js';
import {
  buildClearTransaction,
  buildDeleteSelectionTransaction,
  buildDuplicateSelectionTransaction,
  buildExtractTransaction,
  buildMoveSiblingTransaction,
  buildQuickInsertTransaction,
  buildRestructRowsTransaction,
  buildRestructTransaction,
  buildSwitchTypeTransaction,
  buildToggleBooleanTransaction,
  resolveCellSelectionNodeIds,
  type JsonQuickInsertKind,
  type JsonSwitchTargetKind,
} from './operations.js';
import {
  TYPETREE_CLIPBOARD_MIME,
  buildClipboardPayload,
  buildPasteTransaction,
  serializeClipboardPayload,
} from './clipboard.js';
import { buildJsTransformTransaction } from './js-transform.js';

// ---------------------------------------------------------------------------
// i18n dictionaries
// ---------------------------------------------------------------------------

export const JSON_I18N_ZH: Readonly<Record<string, string>> = {
  'json.matrix.increaseCols': '增加列数',
  'json.matrix.decreaseCols': '减少列数',

  'json.type.null': '空值',
  'json.type.number': '数字',
  'json.type.string': '字符串',
  'json.type.boolean': '布尔值',
  'json.type.array': '数组',
  'json.type.varray': '纵向数组',
  'json.type.object': '对象',
  'json.type.hobject': '横向对象',

  'json.cmd.navUp': '向上移动',
  'json.cmd.navDown': '向下移动',
  'json.cmd.navLeft': '向左移动',
  'json.cmd.navRight': '向右移动',
  'json.cmd.navHome': '移到行首',
  'json.cmd.navEnd': '移到行尾',
  'json.cmd.navPageUp': '向上翻页',
  'json.cmd.navPageDown': '向下翻页',
  'json.cmd.navParent': '选择父节点',
  'json.cmd.navChild': '进入子节点',
  'json.cmd.navExtendUp': '向上扩展选择',
  'json.cmd.navExtendDown': '向下扩展选择',
  'json.cmd.navExtendLeft': '向左扩展选择',
  'json.cmd.navExtendRight': '向右扩展选择',
  'json.cmd.navEdgeUp': '移动到上方插入槽',
  'json.cmd.navEdgeDown': '移动到下方插入槽',
  'json.cmd.navEdgeLeft': '移动到左侧插入槽',
  'json.cmd.navEdgeRight': '移动到右侧插入槽',
  'json.cmd.selectAll': '全选同级',
  'json.cmd.insertNull': '插入 null',
  'json.cmd.insertNumber': '插入数字',
  'json.cmd.insertString': '插入字符串',
  'json.cmd.insertBoolean': '插入布尔值',
  'json.cmd.insertArray': '插入数组',
  'json.cmd.insertVarray': '插入纵向数组',
  'json.cmd.insertObject': '插入对象',
  'json.cmd.insertHobject': '插入横向对象',
  'json.cmd.insertAfter': '在后方插入',
  'json.cmd.insertBefore': '在前方插入',
  'json.cmd.typeSelector': '类型选择器',
  'json.cmd.restructArray': '转为数组',
  'json.cmd.restructObject': '转为对象',
  'json.cmd.extract': '原地展开',
  'json.cmd.restructRows': '重排矩阵行',
  'json.cmd.switchType': '切换类型',
  'json.cmd.clear': '清空',
  'json.cmd.toggleBoolean': '切换布尔值',
  'json.cmd.delete': '删除',
  'json.cmd.duplicate': '创建副本',
  'json.cmd.moveUp': '上移项',
  'json.cmd.moveDown': '下移项',
  'json.cmd.copy': '复制',
  'json.cmd.cut': '剪切',
  'json.cmd.paste': '粘贴',
  'json.cmd.copyJsonPath': '复制 JSONPath',
  'json.cmd.copyJsonPointer': '复制 JSON Pointer',
  'json.cmd.search': '搜索',
  'json.cmd.jsTransform': 'JS 变换',
  'json.cmd.undo': '撤销',
  'json.cmd.redo': '重做',

  'json.search.placeholder': '搜索键和值…',
  'json.search.jsonpath': 'JSONPath',
  'json.search.jsonpathFilter': 'JSONPath 筛选…',
  'json.search.regex': '正则表达式',
  'json.search.caseSensitive': '区分大小写',
  'json.search.keysOnly': '仅键',
  'json.search.valuesOnly': '仅值',
  'json.search.noResults': '无匹配结果',
  'json.search.matches': '匹配项',

  'json.transform.js.label': 'JS 变换',
  'json.transform.js.description': '用 JavaScript 表达式转换所选值',
  'json.transform.js.placeholder': '例如 v * 2',
  'json.transform.js.apply': '应用',

  'json.menu.insertBefore': '在前方插入',
  'json.menu.insertAfter': '在后方插入',
  'json.menu.restructArray': '转为数组',
  'json.menu.restructObject': '转为对象',
  'json.menu.extract': '原地展开',
  'json.menu.switchType': '切换类型',
  'json.menu.duplicate': '创建副本',
  'json.menu.delete': '删除',
  'json.menu.clear': '清空',
  'json.menu.copy': '复制',
  'json.menu.cut': '剪切',
  'json.menu.paste': '粘贴',
  'json.menu.copyPath': '复制 JSONPath',
  'json.menu.copyPointer': '复制 JSON Pointer',
  'json.menu.jsTransform': 'JS 变换…',
  'json.menu.increaseCols': '增加列数',
  'json.menu.decreaseCols': '减少列数',
};

export const JSON_I18N_EN: Readonly<Record<string, string>> = {
  'json.matrix.increaseCols': 'Increase Columns',
  'json.matrix.decreaseCols': 'Decrease Columns',

  'json.type.null': 'Null',
  'json.type.number': 'Number',
  'json.type.string': 'String',
  'json.type.boolean': 'Boolean',
  'json.type.array': 'Array',
  'json.type.varray': 'Vertical Array',
  'json.type.object': 'Object',
  'json.type.hobject': 'Horizontal Object',

  'json.cmd.navUp': 'Move Up',
  'json.cmd.navDown': 'Move Down',
  'json.cmd.navLeft': 'Move Left',
  'json.cmd.navRight': 'Move Right',
  'json.cmd.navHome': 'Move to Start',
  'json.cmd.navEnd': 'Move to End',
  'json.cmd.navPageUp': 'Page Up',
  'json.cmd.navPageDown': 'Page Down',
  'json.cmd.navParent': 'Select Parent',
  'json.cmd.navChild': 'Enter Child',
  'json.cmd.navExtendUp': 'Extend Selection Up',
  'json.cmd.navExtendDown': 'Extend Selection Down',
  'json.cmd.navExtendLeft': 'Extend Selection Left',
  'json.cmd.navExtendRight': 'Extend Selection Right',
  'json.cmd.navEdgeUp': 'Move to Slot Above',
  'json.cmd.navEdgeDown': 'Move to Slot Below',
  'json.cmd.navEdgeLeft': 'Move to Slot Left',
  'json.cmd.navEdgeRight': 'Move to Slot Right',
  'json.cmd.selectAll': 'Select All Siblings',
  'json.cmd.insertNull': 'Insert null',
  'json.cmd.insertNumber': 'Insert Number',
  'json.cmd.insertString': 'Insert String',
  'json.cmd.insertBoolean': 'Insert Boolean',
  'json.cmd.insertArray': 'Insert Array',
  'json.cmd.insertVarray': 'Insert Vertical Array',
  'json.cmd.insertObject': 'Insert Object',
  'json.cmd.insertHobject': 'Insert Horizontal Object',
  'json.cmd.insertAfter': 'Insert After',
  'json.cmd.insertBefore': 'Insert Before',
  'json.cmd.typeSelector': 'Type Selector',
  'json.cmd.restructArray': 'Wrap in Array',
  'json.cmd.restructObject': 'Wrap in Object',
  'json.cmd.extract': 'Extract in Place',
  'json.cmd.restructRows': 'Restructure Matrix Rows',
  'json.cmd.switchType': 'Switch Type',
  'json.cmd.clear': 'Clear',
  'json.cmd.toggleBoolean': 'Toggle Boolean',
  'json.cmd.delete': 'Delete',
  'json.cmd.duplicate': 'Duplicate',
  'json.cmd.moveUp': 'Move Item Up',
  'json.cmd.moveDown': 'Move Item Down',
  'json.cmd.copy': 'Copy',
  'json.cmd.cut': 'Cut',
  'json.cmd.paste': 'Paste',
  'json.cmd.copyJsonPath': 'Copy JSONPath',
  'json.cmd.copyJsonPointer': 'Copy JSON Pointer',
  'json.cmd.search': 'Search',
  'json.cmd.jsTransform': 'JS Transform',
  'json.cmd.undo': 'Undo',
  'json.cmd.redo': 'Redo',

  'json.search.placeholder': 'Search keys and values…',
  'json.search.jsonpath': 'JSONPath',
  'json.search.jsonpathFilter': 'JSONPath Filter…',
  'json.search.regex': 'Regular Expression',
  'json.search.caseSensitive': 'Case Sensitive',
  'json.search.keysOnly': 'Keys Only',
  'json.search.valuesOnly': 'Values Only',
  'json.search.noResults': 'No Results',
  'json.search.matches': 'Matches',

  'json.transform.js.label': 'JS Transform',
  'json.transform.js.description':
    'Transform the selected value with a JavaScript expression',
  'json.transform.js.placeholder': 'e.g. v * 2',
  'json.transform.js.apply': 'Apply',

  'json.menu.insertBefore': 'Insert Before',
  'json.menu.insertAfter': 'Insert After',
  'json.menu.restructArray': 'Wrap in Array',
  'json.menu.restructObject': 'Wrap in Object',
  'json.menu.extract': 'Extract in Place',
  'json.menu.switchType': 'Switch Type',
  'json.menu.duplicate': 'Duplicate',
  'json.menu.delete': 'Delete',
  'json.menu.clear': 'Clear',
  'json.menu.copy': 'Copy',
  'json.menu.cut': 'Cut',
  'json.menu.paste': 'Paste',
  'json.menu.copyPath': 'Copy JSONPath',
  'json.menu.copyPointer': 'Copy JSON Pointer',
  'json.menu.jsTransform': 'JS Transform…',
  'json.menu.increaseCols': 'Increase Columns',
  'json.menu.decreaseCols': 'Decrease Columns',
};

// ---------------------------------------------------------------------------
// Command dependencies
// ---------------------------------------------------------------------------

export interface JsonCommandDeps {
  readonly getStore?: (cmdCtx: CommandContext) => DocStore | undefined;
  readonly getColumnsOf?: (seqId: NodeId) => number;
  readonly onOpenTypeSelector?: (cmdCtx: CommandContext) => void;
  readonly onOpenSearch?: (cmdCtx: CommandContext) => void;
  readonly onOpenJsTransform?: (cmdCtx: CommandContext) => void;
  readonly onCopyText?: (text: string, mime?: string) => void | Promise<void>;
  readonly onReadClipboard?: () => string | null | Promise<string | null>;
  readonly onAdjustMatrixColumns?: (
    store: DocStore,
    arrayId: NodeId,
    delta: 1 | -1,
  ) => boolean | void;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

type ArgsRecord = Readonly<Record<string, unknown>>;

const QUICK_INSERT_KINDS: readonly JsonQuickInsertKind[] = [
  'null',
  'number',
  'string',
  'boolean',
  'array',
  'varray',
  'object',
  'hobject',
];

const SWITCH_TARGET_KINDS: readonly JsonSwitchTargetKind[] = [
  'null',
  'boolean',
  'number',
  'string',
  'array',
  'object',
];

function argsRecord(args: unknown): ArgsRecord | undefined {
  if (typeof args === 'object' && args !== null && !Array.isArray(args)) {
    return args as ArgsRecord;
  }
  return undefined;
}

function isQuickInsertKind(value: unknown): value is JsonQuickInsertKind {
  return (
    typeof value === 'string' &&
    (QUICK_INSERT_KINDS as readonly string[]).includes(value)
  );
}

function isSwitchTargetKind(value: unknown): value is JsonSwitchTargetKind {
  return (
    typeof value === 'string' &&
    (SWITCH_TARGET_KINDS as readonly string[]).includes(value)
  );
}

function resolveStore(
  deps: JsonCommandDeps,
  cmdCtx: CommandContext,
): DocStore | undefined {
  return deps.getStore?.(cmdCtx) ?? cmdCtx.store;
}

function resolveColumns(
  deps: JsonCommandDeps,
  cmdCtx: CommandContext,
  store: DocStore,
  seqId: NodeId,
): number | undefined {
  const fromDeps = deps.getColumnsOf?.(seqId);
  if (fromDeps !== undefined) return fromDeps;
  const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
  const fromViewState = viewState?.getMatrixColumns(seqId);
  if (fromViewState !== undefined) return fromViewState;
  const raw = store.getViewState(seqId, VIEW_KEY_MATRIX_COLS);
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

function columnsOf(
  deps: JsonCommandDeps,
  cmdCtx: CommandContext,
  store: DocStore,
  seqId: NodeId,
): number {
  return resolveColumns(deps, cmdCtx, store, seqId) ?? 1;
}

function focusNodeId(selection: SemanticSelection | null): NodeId | undefined {
  if (selection === null) return undefined;
  switch (selection.type) {
    case 'nodes':
      return selection.focusId;
    case 'text':
      return selection.nodeId;
    case 'cells':
      return selection.focus.cellNodeId ?? selection.focus.rowId;
    case 'slot':
      return selection.parentId;
  }
}

function resolveFocusedArrayId(
  reader: DocReader,
  selection: SemanticSelection | null,
): NodeId | undefined {
  if (selection === null) return undefined;
  let candidates: NodeId[];
  switch (selection.type) {
    case 'nodes':
      candidates = [selection.focusId];
      break;
    case 'text':
      candidates = [selection.nodeId];
      break;
    case 'slot':
      candidates = [selection.parentId];
      break;
    case 'cells':
      candidates = [
        selection.containerId,
        selection.focus.cellNodeId ?? selection.focus.rowId,
      ];
      break;
  }
  for (const id of candidates) {
    if (id === NONE_ID || !reader.exists(id)) continue;
    if (isJsonArray(reader, id)) return id;
    const parentId = reader.parent(id);
    if (
      parentId !== NONE_ID &&
      reader.exists(parentId) &&
      isJsonArray(reader, parentId)
    ) {
      return parentId;
    }
  }
  return undefined;
}

function resolveActionNodeIds(
  reader: DocReader,
  selection: SemanticSelection | null,
): NodeId[] {
  if (selection === null) return [];
  switch (selection.type) {
    case 'nodes':
      return [...selection.nodeIds];
    case 'text':
      return [selection.nodeId];
    case 'cells':
      return resolveCellSelectionNodeIds(reader, selection);
    case 'slot':
      return [];
  }
}

function resolveKeyTargetValue(
  reader: DocReader,
  nodeId: NodeId,
): NodeId | undefined {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return undefined;
  if ((reader.flags(nodeId) & FLAG_IS_KEY) === 0) return nodeId;
  const parentId = reader.parent(nodeId);
  if (
    parentId === NONE_ID ||
    !reader.exists(parentId) ||
    !isJsonObject(reader, parentId)
  ) {
    return undefined;
  }
  const pair = mappingPairsOf(reader, parentId).find(
    (entry) => entry.keyId === nodeId,
  );
  return pair?.valueId;
}

function hasActionableSelection(
  reader: DocReader,
  selection: SemanticSelection | null,
): boolean {
  return resolveActionNodeIds(reader, selection).some(
    (id) => id !== NONE_ID && reader.exists(id),
  );
}

function hasNonRootActionableSelection(
  reader: DocReader,
  selection: SemanticSelection | null,
): boolean {
  return resolveActionNodeIds(reader, selection).some((id) => {
    if (id === NONE_ID || !reader.exists(id)) return false;
    const parentId = reader.parent(id);
    return parentId !== NONE_ID && reader.exists(parentId);
  });
}

function hasToggleableBooleanSelection(
  reader: DocReader,
  selection: SemanticSelection | null,
): boolean {
  const ids = resolveActionNodeIds(reader, selection);
  for (const id of ids) {
    const target = resolveKeyTargetValue(reader, id);
    if (target === undefined || !reader.exists(target)) continue;
    if (reader.kind(target) !== NodeKind.Scalar) continue;
    const sub = reader.subKind(target);
    if (sub === ScalarSubKind.BoolTrue || sub === ScalarSubKind.BoolFalse) {
      return true;
    }
  }
  return false;
}

function canExtractSelection(
  reader: DocReader,
  selection: SemanticSelection | null,
): boolean {
  if (selection === null || selection.type !== 'nodes') return false;
  const targetId = resolveKeyTargetValue(reader, selection.focusId);
  if (targetId === undefined || !reader.exists(targetId)) return false;
  const parentId = reader.parent(targetId);
  if (parentId === NONE_ID || !reader.exists(parentId)) return false;
  const targetIsContainer =
    isJsonArray(reader, targetId) || isJsonObject(reader, targetId);
  const parentIsContainer =
    isJsonArray(reader, parentId) || isJsonObject(reader, parentId);
  return targetIsContainer && parentIsContainer;
}

function dispatchIfPresent(store: DocStore, tx: Transaction | null): boolean {
  if (tx === null) return false;
  store.dispatch(tx);
  return true;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function createJsonCommands(
  deps: JsonCommandDeps = {},
): readonly CommandDefinition[] {
  const insert = (
    store: DocStore,
    kind: JsonQuickInsertKind,
    opts?: { before?: boolean; keyName?: string },
  ): boolean => {
    const tx = buildQuickInsertTransaction(
      store,
      store.selection.peek(),
      kind,
      opts,
    );
    return dispatchIfPresent(store, tx);
  };

  const insertFromArgs = (
    cmdCtx: CommandContext,
    fallbackKind: JsonQuickInsertKind,
    before: boolean,
  ): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    const rec = argsRecord(cmdCtx.args);
    const rawKind = rec?.kind;
    const kind = isQuickInsertKind(rawKind) ? rawKind : fallbackKind;
    const rawKeyName = rec?.keyName;
    const opts: { before?: boolean; keyName?: string } = {};
    if (before) opts.before = true;
    if (typeof rawKeyName === 'string') opts.keyName = rawKeyName;
    return insert(store, kind, opts);
  };

  const makeNavigation = (
    id: string,
    titleKey: string,
    direction: NavigationDirection,
    opts?: { extend?: boolean; edgeSlot?: boolean },
  ): CommandDefinition => ({
    id,
    titleKey,
    category: 'json',
    execute: (cmdCtx) => {
      const store = resolveStore(deps, cmdCtx);
      if (store === undefined) return false;
      const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
      const isDataTable = (nodeId: NodeId): boolean => {
        const mode = viewState?.get(nodeId)?.lensMode;
        if (mode === 'table') return true;
        if (mode === 'block' || mode === 'matrix' || mode === 'raw') {
          return false;
        }
        return detectTabularKind(store.reader, nodeId) !== null;
      };
      const navigateOptions: NavigateOptions = {
        ...(opts?.extend === true ? { extend: true } : {}),
        ...(opts?.edgeSlot === true ? { edgeSlot: true } : {}),
        columnsOf: (seqId) => columnsOf(deps, cmdCtx, store, seqId),
        isDataTable,
        ...(viewState !== undefined
          ? {
              viewState,
              isCollapsed: (nodeId: NodeId) => viewState.isCollapsed(nodeId),
            }
          : {}),
      };
      const current = store.selection.peek();
      if (
        viewState !== undefined &&
        opts?.extend !== true &&
        opts?.edgeSlot !== true &&
        (direction === 'left' || direction === 'right')
      ) {
        const result = navigateWithFoldAction(
          store.reader,
          current,
          direction,
          navigateOptions,
        );
        if (result.foldNodeId !== undefined) {
          viewState.setCollapsed(result.foldNodeId, true);
          if (result.selection !== null) store.setSelection(result.selection);
          return true;
        }
        if (result.unfoldNodeId !== undefined) {
          viewState.setCollapsed(result.unfoldNodeId, false);
          if (result.selection !== null) store.setSelection(result.selection);
          return true;
        }
        if (result.selection === null) return false;
        store.setSelection(result.selection);
        return true;
      }
      const next = navigateSelection(
        store.reader,
        current,
        direction,
        navigateOptions,
      );
      if (next === null) return false;
      store.setSelection(next);
      return true;
    },
  });

  const makeInsertKind = (
    id: string,
    titleKey: string,
    kind: JsonQuickInsertKind,
  ): CommandDefinition => ({
    id,
    titleKey,
    category: 'json',
    execute: (cmdCtx) => {
      const store = resolveStore(deps, cmdCtx);
      if (store === undefined) return false;
      return insert(store, kind);
    },
  });

  const makeSelectionEdit = (
    id: string,
    titleKey: string,
    build: (
      store: DocStore,
      selection: SemanticSelection | null,
      viewState: JsonViewStateStore | undefined,
    ) => Transaction | null,
    when?: (cmdCtx: CommandContext) => boolean,
  ): CommandDefinition => ({
    id,
    titleKey,
    category: 'json',
    ...(when !== undefined ? { when } : {}),
    execute: (cmdCtx) => {
      const store = resolveStore(deps, cmdCtx);
      if (store === undefined) return false;
      const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
      const tx = build(store, store.selection.peek(), viewState);
      return dispatchIfPresent(store, tx);
    },
  });

  const whenHasFocusNode = (cmdCtx: CommandContext): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    const focusId = focusNodeId(store.selection.peek());
    return (
      focusId !== undefined &&
      focusId !== NONE_ID &&
      store.reader.exists(focusId)
    );
  };

  const whenHasActionable = (cmdCtx: CommandContext): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    return hasActionableSelection(store.reader, store.selection.peek());
  };

  const whenHasNonRootActionable = (cmdCtx: CommandContext): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    return hasNonRootActionableSelection(store.reader, store.selection.peek());
  };

  const whenHasFocusedArray = (cmdCtx: CommandContext): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    return (
      resolveFocusedArrayId(store.reader, store.selection.peek()) !== undefined
    );
  };

  const whenCanToggleBoolean = (cmdCtx: CommandContext): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    return hasToggleableBooleanSelection(store.reader, store.selection.peek());
  };

  const whenCanExtract = (cmdCtx: CommandContext): boolean => {
    const store = resolveStore(deps, cmdCtx);
    if (store === undefined) return false;
    return canExtractSelection(store.reader, store.selection.peek());
  };

  const adjustMatrixColumns = (delta: 1 | -1) => {
    return (cmdCtx: CommandContext): boolean => {
      const store = resolveStore(deps, cmdCtx);
      if (store === undefined) return false;
      const arrayId = resolveFocusedArrayId(
        store.reader,
        store.selection.peek(),
      );
      if (arrayId === undefined) return false;

      if (deps.onAdjustMatrixColumns !== undefined) {
        const handled = deps.onAdjustMatrixColumns(store, arrayId, delta);
        return handled !== false;
      }

      const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
      const curCols =
        resolveColumns(deps, cmdCtx, store, arrayId) ?? 2;
      const nextCols = Math.max(1, curCols + delta);
      if (nextCols === curCols) return false;
      const tx = buildRestructRowsTransaction(
        store,
        arrayId,
        nextCols,
        curCols,
      );
      if (tx === null) return false;
      store.dispatch(tx);
      viewState?.setMatrixColumns(arrayId, nextCols);
      return true;
    };
  };

  const copySelection = async (
    cmdCtx: CommandContext,
    store: DocStore,
  ): Promise<boolean> => {
    const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
    const payload = buildClipboardPayload(
      store.reader,
      store.selection.peek(),
      viewState,
    );
    if (payload === null) return false;
    const rec = argsRecord(cmdCtx.args);
    const asPlainText =
      rec?.plain === true ||
      rec?.format === 'json' ||
      rec?.mime === 'text/plain';
    const text = asPlainText
      ? payload.jsonText
      : serializeClipboardPayload(payload);
    const mime = asPlainText ? 'text/plain' : TYPETREE_CLIPBOARD_MIME;
    await deps.onCopyText?.(text, mime);
    return true;
  };

  return [
    // Navigation
    makeNavigation('json.nav.up', 'json.cmd.navUp', 'up'),
    makeNavigation('json.nav.down', 'json.cmd.navDown', 'down'),
    makeNavigation('json.nav.left', 'json.cmd.navLeft', 'left'),
    makeNavigation('json.nav.right', 'json.cmd.navRight', 'right'),
    makeNavigation('json.nav.home', 'json.cmd.navHome', 'home'),
    makeNavigation('json.nav.end', 'json.cmd.navEnd', 'end'),
    makeNavigation('json.nav.pageUp', 'json.cmd.navPageUp', 'pageUp'),
    makeNavigation('json.nav.pageDown', 'json.cmd.navPageDown', 'pageDown'),
    makeNavigation('json.nav.parent', 'json.cmd.navParent', 'parent'),
    makeNavigation('json.nav.child', 'json.cmd.navChild', 'child'),
    makeNavigation('json.nav.extendUp', 'json.cmd.navExtendUp', 'up', {
      extend: true,
    }),
    makeNavigation('json.nav.extendDown', 'json.cmd.navExtendDown', 'down', {
      extend: true,
    }),
    makeNavigation('json.nav.extendLeft', 'json.cmd.navExtendLeft', 'left', {
      extend: true,
    }),
    makeNavigation(
      'json.nav.extendRight',
      'json.cmd.navExtendRight',
      'right',
      { extend: true },
    ),
    makeNavigation(
      'json.nav.extendPageUp',
      'json.cmd.navPageUp',
      'pageUp',
      { extend: true },
    ),
    makeNavigation(
      'json.nav.extendPageDown',
      'json.cmd.navPageDown',
      'pageDown',
      { extend: true },
    ),
    makeNavigation('json.nav.edgeUp', 'json.cmd.navEdgeUp', 'up', {
      edgeSlot: true,
    }),
    makeNavigation('json.nav.edgeDown', 'json.cmd.navEdgeDown', 'down', {
      edgeSlot: true,
    }),
    makeNavigation('json.nav.edgeLeft', 'json.cmd.navEdgeLeft', 'left', {
      edgeSlot: true,
    }),
    makeNavigation('json.nav.edgeRight', 'json.cmd.navEdgeRight', 'right', {
      edgeSlot: true,
    }),
    {
      id: 'json.nav.selectAll',
      titleKey: 'json.cmd.selectAll',
      category: 'json',
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
        const next = selectAllSiblings(
          store.reader,
          store.selection.peek(),
          viewState !== undefined ? { viewState } : undefined,
        );
        if (next === null) return false;
        store.setSelection(next);
        return true;
      },
    },

    // Quick Insert
    makeInsertKind('json.insert.null', 'json.cmd.insertNull', 'null'),
    makeInsertKind('json.insert.number', 'json.cmd.insertNumber', 'number'),
    makeInsertKind('json.insert.string', 'json.cmd.insertString', 'string'),
    makeInsertKind(
      'json.insert.boolean',
      'json.cmd.insertBoolean',
      'boolean',
    ),
    makeInsertKind('json.insert.array', 'json.cmd.insertArray', 'array'),
    makeInsertKind('json.insert.varray', 'json.cmd.insertVarray', 'varray'),
    makeInsertKind('json.insert.object', 'json.cmd.insertObject', 'object'),
    makeInsertKind(
      'json.insert.hobject',
      'json.cmd.insertHobject',
      'hobject',
    ),
    {
      id: 'json.insert.after',
      titleKey: 'json.cmd.insertAfter',
      category: 'json',
      execute: (cmdCtx) =>
        insertFromArgs(cmdCtx, 'string', false),
    },
    {
      id: 'json.insert.before',
      titleKey: 'json.cmd.insertBefore',
      category: 'json',
      execute: (cmdCtx) =>
        insertFromArgs(cmdCtx, 'string', true),
    },

    // Structural Editing
    makeSelectionEdit(
      'json.edit.restructArray',
      'json.cmd.restructArray',
      (store, selection) =>
        buildRestructTransaction(store, selection, 'array'),
      whenHasNonRootActionable,
    ),
    makeSelectionEdit(
      'json.edit.restructObject',
      'json.cmd.restructObject',
      (store, selection) =>
        buildRestructTransaction(store, selection, 'object'),
      whenHasNonRootActionable,
    ),
    makeSelectionEdit(
      'json.edit.extract',
      'json.cmd.extract',
      (store, selection) => buildExtractTransaction(store, selection),
      whenCanExtract,
    ),
    {
      id: 'json.edit.restructRows',
      titleKey: 'json.cmd.restructRows',
      category: 'json',
      when: whenHasFocusedArray,
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const rec = argsRecord(cmdCtx.args);
        const cols = rec?.cols;
        if (
          typeof cols !== 'number' ||
          !Number.isInteger(cols) ||
          cols < 1
        ) {
          return false;
        }
        const arrayId = resolveFocusedArrayId(
          store.reader,
          store.selection.peek(),
        );
        if (arrayId === undefined) return false;
        const prevCols = resolveColumns(deps, cmdCtx, store, arrayId);
        const tx = buildRestructRowsTransaction(
          store,
          arrayId,
          cols,
          prevCols,
        );
        if (!dispatchIfPresent(store, tx)) return false;
        cmdCtx.ctx.getService(JsonViewStateKey)?.setMatrixColumns(arrayId, cols);
        return true;
      },
    },
    {
      id: 'json.edit.switchType',
      titleKey: 'json.cmd.switchType',
      category: 'json',
      when: whenHasActionable,
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const rec = argsRecord(cmdCtx.args);
        const target = rec?.target;
        if (!isSwitchTargetKind(target)) return false;
        const nodeIds = resolveActionNodeIds(
          store.reader,
          store.selection.peek(),
        );
        if (nodeIds.length === 0) return false;
        const tx = buildSwitchTypeTransaction(store, nodeIds, target);
        return dispatchIfPresent(store, tx);
      },
    },
    makeSelectionEdit(
      'json.edit.clear',
      'json.cmd.clear',
      (store, selection, viewState) =>
        buildClearTransaction(store, selection, viewState),
      whenHasActionable,
    ),
    makeSelectionEdit(
      'json.edit.toggleBoolean',
      'json.cmd.toggleBoolean',
      (store, selection) => buildToggleBooleanTransaction(store, selection),
      whenCanToggleBoolean,
    ),
    makeSelectionEdit(
      'json.edit.delete',
      'json.cmd.delete',
      (store, selection, viewState) =>
        buildDeleteSelectionTransaction(store, selection, viewState),
      whenHasNonRootActionable,
    ),
    makeSelectionEdit(
      'json.edit.duplicate',
      'json.cmd.duplicate',
      (store, selection, viewState) =>
        buildDuplicateSelectionTransaction(store, selection, viewState),
      whenHasNonRootActionable,
    ),
    {
      id: 'json.edit.moveUp',
      titleKey: 'json.cmd.moveUp',
      category: 'json',
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
        const tx = buildMoveSiblingTransaction(
          store,
          store.selection.peek(),
          'up',
          viewState,
        );
        return dispatchIfPresent(store, tx);
      },
    },
    {
      id: 'json.edit.moveDown',
      titleKey: 'json.cmd.moveDown',
      category: 'json',
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
        const tx = buildMoveSiblingTransaction(
          store,
          store.selection.peek(),
          'down',
          viewState,
        );
        return dispatchIfPresent(store, tx);
      },
    },

    // Matrix Columns
    {
      id: 'json.matrix.increaseCols',
      titleKey: 'json.matrix.increaseCols',
      category: 'json',
      when: whenHasFocusedArray,
      execute: adjustMatrixColumns(1),
    },
    {
      id: 'json.matrix.decreaseCols',
      titleKey: 'json.matrix.decreaseCols',
      category: 'json',
      when: whenHasFocusedArray,
      execute: adjustMatrixColumns(-1),
    },

    // Clipboard & Paths
    {
      id: 'json.clipboard.copy',
      titleKey: 'json.cmd.copy',
      category: 'json',
      when: whenHasActionable,
      execute: async (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        return copySelection(cmdCtx, store);
      },
    },
    {
      id: 'json.clipboard.cut',
      titleKey: 'json.cmd.cut',
      category: 'json',
      when: whenHasNonRootActionable,
      execute: async (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const copied = await copySelection(cmdCtx, store);
        const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
        const tx = buildDeleteSelectionTransaction(
          store,
          store.selection.peek(),
          viewState,
        );
        const deleted = dispatchIfPresent(store, tx);
        return copied || deleted;
      },
    },
    {
      id: 'json.clipboard.paste',
      titleKey: 'json.cmd.paste',
      category: 'json',
      execute: async (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const rec = argsRecord(cmdCtx.args);
        let clipboardText: string | null | undefined;
        if (typeof cmdCtx.args === 'string') {
          clipboardText = cmdCtx.args;
        } else if (typeof rec?.text === 'string') {
          clipboardText = rec.text;
        } else {
          clipboardText = await deps.onReadClipboard?.();
        }
        if (typeof clipboardText !== 'string') return false;
        const viewState = cmdCtx.ctx.getService(JsonViewStateKey);
        const tx = buildPasteTransaction(
          store,
          store.selection.peek(),
          clipboardText,
          viewState,
        );
        return dispatchIfPresent(store, tx);
      },
    },
    {
      id: 'json.clipboard.copyJsonPath',
      titleKey: 'json.cmd.copyJsonPath',
      category: 'json',
      when: whenHasFocusNode,
      execute: async (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const focusId = focusNodeId(store.selection.peek());
        if (focusId === undefined || !store.reader.exists(focusId)) {
          return false;
        }
        const path = computeJsonPath(store.reader, focusId);
        await deps.onCopyText?.(path, 'text/plain');
        return true;
      },
    },
    {
      id: 'json.clipboard.copyJsonPointer',
      titleKey: 'json.cmd.copyJsonPointer',
      category: 'json',
      when: whenHasFocusNode,
      execute: async (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        const focusId = focusNodeId(store.selection.peek());
        if (focusId === undefined || !store.reader.exists(focusId)) {
          return false;
        }
        const pointer = computeJsonPointer(store.reader, focusId);
        await deps.onCopyText?.(pointer, 'text/plain');
        return true;
      },
    },

    // UI Overlays
    {
      id: 'json.ui.typeSelector',
      titleKey: 'json.cmd.typeSelector',
      category: 'json',
      execute: (cmdCtx) => {
        if (deps.onOpenTypeSelector === undefined) return false;
        deps.onOpenTypeSelector(cmdCtx);
        return true;
      },
    },
    {
      id: 'json.ui.search',
      titleKey: 'json.cmd.search',
      category: 'json',
      execute: (cmdCtx) => {
        if (deps.onOpenSearch === undefined) return false;
        deps.onOpenSearch(cmdCtx);
        return true;
      },
    },
    {
      id: 'json.ui.jsTransform',
      titleKey: 'json.cmd.jsTransform',
      category: 'json',
      execute: (cmdCtx) => {
        const rec = argsRecord(cmdCtx.args);
        if (rec !== undefined && typeof rec.expression === 'string') {
          const store = resolveStore(deps, cmdCtx);
          if (store === undefined) return false;
          const { tx } = buildJsTransformTransaction(
            store,
            store.selection.peek(),
            rec.expression,
          );
          return dispatchIfPresent(store, tx);
        }
        if (deps.onOpenJsTransform === undefined) return false;
        deps.onOpenJsTransform(cmdCtx);
        return true;
      },
    },

    // History
    {
      id: 'json.history.undo',
      titleKey: 'json.cmd.undo',
      category: 'json',
      when: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        return store !== undefined && store.history.canUndo.peek();
      },
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        return store.history.undo();
      },
    },
    {
      id: 'json.history.redo',
      titleKey: 'json.cmd.redo',
      category: 'json',
      when: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        return store !== undefined && store.history.canRedo.peek();
      },
      execute: (cmdCtx) => {
        const store = resolveStore(deps, cmdCtx);
        if (store === undefined) return false;
        return store.history.redo();
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Keymap bindings
// ---------------------------------------------------------------------------

function bind(
  key: string,
  commandId: string,
  layer: FocusLayer = FocusLayer.CanvasNav,
): KeymapBinding {
  return {
    key,
    commandId,
    layer,
    prec: Prec.Format,
  };
}

const QUICK_INSERT_KEYS: readonly (readonly [string, string])[] = [
  ['c', 'json.insert.null'],
  ['n', 'json.insert.number'],
  ['x', 'json.insert.string'],
  ['b', 'json.insert.boolean'],
  ['[', 'json.insert.array'],
  ['v', 'json.insert.varray'],
  ['{', 'json.insert.object'],
  ['h', 'json.insert.hobject'],
];

const QUICK_INSERT_BINDINGS: readonly KeymapBinding[] =
  QUICK_INSERT_KEYS.flatMap(([key, commandId]) => [
    bind(key, commandId, FocusLayer.CanvasNav),
    bind(key, commandId, FocusLayer.EdgeInsert),
  ]);

export const JSON_KEYMAP_BINDINGS: readonly KeymapBinding[] = [
  // Arrows & WASD navigation
  bind('ArrowUp', 'json.nav.up'),
  bind('ArrowDown', 'json.nav.down'),
  bind('ArrowLeft', 'json.nav.left'),
  bind('ArrowRight', 'json.nav.right'),
  bind('w', 'json.nav.up'),
  bind('s', 'json.nav.down'),
  bind('a', 'json.nav.left'),
  bind('d', 'json.nav.right'),

  // Ctrl+Arrow edge slot selection
  bind('Ctrl+Up', 'json.nav.edgeUp'),
  bind('Ctrl+Down', 'json.nav.edgeDown'),
  bind('Ctrl+Left', 'json.nav.edgeLeft'),
  bind('Ctrl+Right', 'json.nav.edgeRight'),

  // Shift+Arrow extend selection
  bind('Shift+Up', 'json.nav.extendUp'),
  bind('Shift+Down', 'json.nav.extendDown'),
  bind('Shift+Left', 'json.nav.extendLeft'),
  bind('Shift+Right', 'json.nav.extendRight'),

  // Navigation / traversal
  bind('Home', 'json.nav.home'),
  bind('End', 'json.nav.end'),
  bind('PageUp', 'json.nav.pageUp'),
  bind('PageDown', 'json.nav.pageDown'),
  bind('Shift+PageUp', 'json.nav.extendPageUp'),
  bind('Shift+PageDown', 'json.nav.extendPageDown'),
  bind('Enter', 'json.nav.child'),
  bind('Escape', 'json.nav.parent', FocusLayer.EdgeInsert),
  bind('Ctrl+A', 'json.nav.selectAll'),

  // Type selector & quick insert
  bind('Tab', 'json.ui.typeSelector'),
  bind('Insert', 'json.insert.after'),
  bind('Shift+Insert', 'json.insert.before'),

  // Structural editing
  bind('(', 'json.edit.restructArray'),
  bind(')', 'json.edit.extract'),
  bind('e', 'json.edit.extract'),
  bind('Delete', 'json.edit.delete'),
  bind('Backspace', 'json.edit.delete'),
  bind('Ctrl+D', 'json.edit.duplicate'),
  bind('Alt+Up', 'json.edit.moveUp'),
  bind('Alt+Down', 'json.edit.moveDown'),

  // Search & transform
  bind('Ctrl+F', 'json.ui.search'),
  bind('Ctrl+Shift+T', 'json.ui.jsTransform'),

  // Paths & clipboard
  bind('Ctrl+Shift+C', 'json.clipboard.copyJsonPath'),
  bind('Ctrl+Alt+C', 'json.clipboard.copyJsonPointer'),
  bind('Ctrl+C', 'json.clipboard.copy'),
  bind('Ctrl+X', 'json.clipboard.cut'),
  bind('Ctrl+V', 'json.clipboard.paste'),
  bind('Ctrl+Z', 'json.history.undo'),
  bind('Ctrl+Shift+Z', 'json.history.redo'),
  bind('Ctrl+Y', 'json.history.redo'),

  // Matrix columns
  bind('Alt+Right', 'json.matrix.increaseCols'),
  bind('Alt+Left', 'json.matrix.decreaseCols'),

  // Boolean toggle
  bind('Space', 'json.edit.toggleBoolean'),

  // Quick insert hotkeys on both CanvasNav and EdgeInsert
  ...QUICK_INSERT_BINDINGS,
];
