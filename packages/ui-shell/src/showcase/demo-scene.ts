import {
  DocStore,
  FLAG_HAS_ERROR,
  FLAG_IS_KEY,
  FocusStack,
  I18nRegistry,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  TraitBit,
  computed,
  serializeSubtree,
  signal,
  type DocChangeEvent,
  type DocReader,
  type NodeId,
  type ReadonlySignal,
  type SemanticSelection,
  type SerializedSubtree,
  type Step,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  AnchorRect,
  CommanderItem,
  ContextMenuItem,
  FileMenuAction,
  ThemeService,
  TimelineItemView,
} from '../contracts.js';
import {
  createUiShellService,
  type UiShellServiceWithState,
} from '../service.js';

const DEMO_FILE_NAME = 'demo.json';

const ZH_DICT: Readonly<Record<string, string>> = {
  'app.title': 'TypeTree',
  'app.subtitle': '精密 JSON 工作台',
  'menu.file': '文件',
  'menu.edit': '编辑',
  'menu.view': '视图',
  'toolbar.undo': '撤销',
  'toolbar.redo': '重做',
  'toolbar.sidebar': '侧边栏',
  'toolbar.locale': '语言',
  'view.tree': '树视图',
  'view.table': '表格视图',
  'view.raw': '源码视图',
  'selection.none': '未选择',
  'selection.node': '节点',
  'selection.nodes': '个节点',
  'selection.slot': '插入槽',
  'selection.cells': '单元格',
  'selection.text': '文本',
  'category.view': '视图',
  'category.history': '历史',
  'category.file': '文件',
  'category.selection': '选择',
  'command.view.tree': '切换到树视图',
  'command.view.table': '切换到表格视图',
  'command.view.raw': '切换到源码视图',
  'command.locale.toggle': '切换语言',
  'command.sidebar.toggle': '切换侧边栏',
  'command.history.undo': '撤销上一步',
  'command.history.redo': '重做下一步',
  'command.file.new': '新建空白文档',
  'command.file.resetDemo': '重置演示场景',
  'command.file.export': '导出 JSON',
  'command.file.paste': '粘贴 JSON',
  'command.file.save': '保存 JSON',
  'command.theme.toggle': '切换主题',
  'command.error.jump': '跳转到错误节点',
  'command.profiler.toggle': '切换慢插件探测',
  'command.help.shortcuts': '查看快捷键',
  'command.selection.clear': '清除选择',
  'category.tools': '工具',
  'category.overlays': '界面',
  'file.new': '新建',
  'file.open': '打开',
  'file.paste': '粘贴',
  'file.save': '保存',
  'file.saveAs': '另存为',
  'file.demo': '示例数据',
  'file.resetDemo': '重置演示场景',
  'file.export': '导出 JSON',
  'context.select': '选择节点',
  'context.copyPath': '复制 JSON 路径',
  'context.addChild': '添加子节点',
  'context.duplicate': '复制节点',
  'context.delete': '删除节点',
  'toast.exported': '已导出 {name}',
  'toast.saved': '已保存 {name}',
  'toast.savedAs': '已另存为 {name}',
  'toast.newDocument': '已新建空白文档',
  'toast.demoReset': '已重置为示例数据',
  'toast.opened': '已打开 {name}',
  'toast.openInvalid': 'JSON 解析失败，已作为错误节点载入',
  'toast.openUnavailable': '当前环境无法选择文件',
  'toast.openFailed': '读取文件失败',
  'toast.pasted': '已从粘贴内容载入',
  'toast.pasteInvalid': 'JSON 解析失败，已作为错误节点载入',
  'toast.noErrors': '没有错误',
  'toast.jumpedToError': '已跳转到错误 {path}',
  'toast.profilerOn': '已启用慢插件模拟：{id} ({ms} ms)',
  'toast.profilerOff': '已关闭慢插件模拟',
  'toast.pathCopied': '已复制路径 {path}',
  'modal.paste.title': '粘贴 JSON',
  'modal.paste.message': '粘贴或编辑 JSON 文本，确认后载入工作区。',
  'modal.shortcuts.title': '快捷键',
  'modal.confirm.title': '确认操作',
  'modal.confirm.ok': '确认',
  'modal.confirm.cancel': '取消',
  'placeholder.commander': '输入命令或搜索…',
  'empty.commander': '没有匹配的命令',
  'toolbar.command': '命令面板',
  'toolbar.paste': '粘贴 JSON',
  'toolbar.profiler': '慢插件探测',
  'raw.editPaste': '编辑 / 粘贴',
  'timeline.empty': '暂无历史记录',
  'sidebar.title': '侧边栏',
  'status.ready': '就绪',
};

const EN_DICT: Readonly<Record<string, string>> = {
  'app.title': 'TypeTree',
  'app.subtitle': 'Precision JSON Workbench',
  'menu.file': 'File',
  'menu.edit': 'Edit',
  'menu.view': 'View',
  'toolbar.undo': 'Undo',
  'toolbar.redo': 'Redo',
  'toolbar.sidebar': 'Sidebar',
  'toolbar.locale': 'Language',
  'view.tree': 'Tree',
  'view.table': 'Table',
  'view.raw': 'Raw',
  'selection.none': 'No selection',
  'selection.node': 'Node',
  'selection.nodes': 'nodes',
  'selection.slot': 'Slot',
  'selection.cells': 'Cells',
  'selection.text': 'Text',
  'category.view': 'View',
  'category.history': 'History',
  'category.file': 'File',
  'category.selection': 'Selection',
  'command.view.tree': 'Switch to tree view',
  'command.view.table': 'Switch to table view',
  'command.view.raw': 'Switch to raw source view',
  'command.locale.toggle': 'Toggle language',
  'command.sidebar.toggle': 'Toggle sidebar',
  'command.history.undo': 'Undo last change',
  'command.history.redo': 'Redo next change',
  'command.file.new': 'New empty document',
  'command.file.resetDemo': 'Reset demo scene',
  'command.file.export': 'Export JSON',
  'command.file.paste': 'Paste JSON',
  'command.file.save': 'Save JSON',
  'command.theme.toggle': 'Toggle theme',
  'command.error.jump': 'Jump to error node',
  'command.profiler.toggle': 'Toggle slow plugin probe',
  'command.help.shortcuts': 'Show keyboard shortcuts',
  'command.selection.clear': 'Clear selection',
  'category.tools': 'Tools',
  'category.overlays': 'Overlays',
  'file.new': 'New',
  'file.open': 'Open',
  'file.paste': 'Paste',
  'file.save': 'Save',
  'file.saveAs': 'Save As',
  'file.demo': 'Sample Data',
  'file.resetDemo': 'Reset demo scene',
  'file.export': 'Export JSON',
  'context.select': 'Select node',
  'context.copyPath': 'Copy JSON path',
  'context.addChild': 'Add child',
  'context.duplicate': 'Duplicate node',
  'context.delete': 'Delete node',
  'toast.exported': 'Exported {name}',
  'toast.saved': 'Saved {name}',
  'toast.savedAs': 'Saved as {name}',
  'toast.newDocument': 'New empty document created',
  'toast.demoReset': 'Sample data restored',
  'toast.opened': 'Opened {name}',
  'toast.openInvalid': 'Invalid JSON — loaded as an error node',
  'toast.openUnavailable': 'File picker unavailable in this environment',
  'toast.openFailed': 'Failed to read file',
  'toast.pasted': 'Loaded pasted JSON',
  'toast.pasteInvalid': 'Invalid JSON — loaded as an error node',
  'toast.noErrors': 'No errors',
  'toast.jumpedToError': 'Jumped to error {path}',
  'toast.profilerOn': 'Slow plugin simulation enabled: {id} ({ms} ms)',
  'toast.profilerOff': 'Slow plugin simulation disabled',
  'toast.pathCopied': 'Copied path {path}',
  'modal.paste.title': 'Paste JSON',
  'modal.paste.message': 'Paste or edit JSON text, then confirm to load it into the workspace.',
  'modal.shortcuts.title': 'Keyboard shortcuts',
  'modal.confirm.title': 'Confirm action',
  'modal.confirm.ok': 'Confirm',
  'modal.confirm.cancel': 'Cancel',
  'placeholder.commander': 'Type a command or search…',
  'empty.commander': 'No matching commands',
  'toolbar.command': 'Command palette',
  'toolbar.paste': 'Paste JSON',
  'toolbar.profiler': 'Slow plugin probe',
  'raw.editPaste': 'Edit / Paste',
  'timeline.empty': 'No history yet',
  'sidebar.title': 'Sidebar',
  'status.ready': 'Ready',
};

export type ShowcaseViewMode = 'tree' | 'table' | 'raw';

export interface ShowcaseSlowPluginInfo {
  readonly id: string;
  readonly ms: number;
}

export interface ShowcaseState {
  readonly store: ReadonlySignal<DocStore>;
  readonly rev: ReadonlySignal<number>;
  readonly selection: ReadonlySignal<SemanticSelection | null>;
  readonly focusStack: FocusStack;
  readonly i18n: I18nRegistry;
  readonly ui: UiShellServiceWithState;
  readonly timeline: ReadonlySignal<readonly TimelineItemView[]>;
  readonly fileName: ReadonlySignal<string>;
  readonly dirty: ReadonlySignal<boolean>;
  readonly diagnosticCount: ReadonlySignal<number>;
  readonly frameMs: ReadonlySignal<number>;
  readonly slowPlugin: ReadonlySignal<ShowcaseSlowPluginInfo | null>;
  readonly viewMode: ReadonlySignal<ShowcaseViewMode>;
  readonly selectedPath: ReadonlySignal<string>;
  readonly selectionSummary: ReadonlySignal<string>;
  readonly locale: ReadonlySignal<string>;
  setViewMode(mode: ShowcaseViewMode): void;
  toggleLocale(): void;
  selectNode(nodeId: NodeId | null): void;
  editScalar(nodeId: NodeId, nextValue: string, nextSubKind?: ScalarSubKind): void;
  addChildToContainer(parentId: NodeId, label?: string): void;
  deleteNode(nodeId: NodeId): void;
  duplicateNode(nodeId: NodeId): void;
  jumpHistory(rev: number, isRedo: boolean, steps: number): void;
  loadJsonText(text: string, name?: string): boolean;
  exportJsonText(): string;
  resetDemoScene(): void;
  newEmptyDocument(): void;
  setFrameSample(frameMs: number, slowPlugin?: ShowcaseSlowPluginInfo | null): void;
  openPasteModal(): void;
  openShortcutsModal(): void;
  openCommandPalette(anchor?: AnchorRect | null): void;
  executeCommanderItem(item: CommanderItem): void;
  jumpToFirstError(): void;
  toggleSlowPluginDemo(): void;
  getCommanderItems(): readonly CommanderItem[];
  getFileMenuActions(): readonly FileMenuAction[];
  getNodeContextMenu(nodeId: NodeId): readonly ContextMenuItem[];
  dispose(): void;
}

export type ShowcaseViewportRenderer = (
  host: HTMLElement,
  state: ShowcaseState,
) => Disposer;

function defineSafe(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function readKeyText(reader: DocReader, keyNodeId: NodeId): string {
  return reader.keyOf(keyNodeId) ?? reader.rawText(keyNodeId);
}

function childIdsOf(reader: DocReader, parentId: NodeId): NodeId[] {
  const ids: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) ids.push(child);
  return ids;
}

function findMappingValue(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): NodeId | undefined {
  const children = childIdsOf(reader, mappingId);
  for (let i = 0; i + 1 < children.length; i += 2) {
    const keyId = children[i]!;
    const valueId = children[i + 1]!;
    if (readKeyText(reader, keyId) === key) return valueId;
  }
  return undefined;
}

function makeUniqueMappingKey(
  reader: DocReader,
  mappingId: NodeId,
  base: string,
): string {
  const existing = new Set<string>();
  const children = childIdsOf(reader, mappingId);
  for (let i = 0; i + 1 < children.length; i += 2) {
    existing.add(readKeyText(reader, children[i]!));
  }
  const normalized = base.length > 0 ? base : 'newKey';
  if (!existing.has(normalized)) return normalized;
  let suffix = 2;
  while (existing.has(`${normalized}${suffix}`)) suffix++;
  return `${normalized}${suffix}`;
}

function formatPropertySegment(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `.${key}`
    : `[${JSON.stringify(key)}]`;
}

export function computeJsonPath(reader: DocReader, nodeId: NodeId): string {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return '$';
  const rootId = reader.rootId;
  if (nodeId === rootId) return '$';
  const segments: string[] = [];
  let current = nodeId;
  let guard = 0;
  while (current !== rootId && current !== NONE_ID && guard++ < 1_000_000) {
    const parent = reader.parent(current);
    if (parent === NONE_ID) break;
    const parentKind = reader.kind(parent);
    if (parentKind === NodeKind.Sequence) {
      const children = childIdsOf(reader, parent);
      const index = children.indexOf(current);
      segments.unshift(`[${index >= 0 ? index : 0}]`);
    } else if (
      parentKind === NodeKind.Mapping ||
      parentKind === NodeKind.Construct
    ) {
      const children = childIdsOf(reader, parent);
      let foundKey: string | undefined;
      for (let i = 0; i + 1 < children.length; i += 2) {
        const keyId = children[i]!;
        const valueId = children[i + 1]!;
        if (valueId === current || keyId === current) {
          foundKey = readKeyText(reader, keyId);
          break;
        }
      }
      segments.unshift(
        foundKey === undefined ? '[?]' : formatPropertySegment(foundKey),
      );
    } else {
      const children = childIdsOf(reader, parent);
      const index = children.indexOf(current);
      segments.unshift(`[${index >= 0 ? index : 0}]`);
    }
    current = parent;
  }
  return `$${segments.join('')}`;
}

function readJsonValue(reader: DocReader, nodeId: NodeId): unknown {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    const raw = reader.rawText(nodeId);
    const subKind = reader.subKind(nodeId);
    switch (subKind) {
      case ScalarSubKind.Null:
        return null;
      case ScalarSubKind.BoolFalse:
        return false;
      case ScalarSubKind.BoolTrue:
        return true;
      case ScalarSubKind.Number: {
        const parsed = Number(raw);
        return raw.trim().length > 0 && Number.isFinite(parsed) ? parsed : raw;
      }
      case ScalarSubKind.String:
        return raw;
      case ScalarSubKind.BigInt:
      case ScalarSubKind.Custom:
      default:
        return raw;
    }
  }
  if (kind === NodeKind.Sequence) {
    const out: unknown[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      out.push(readJsonValue(reader, child));
    }
    return out;
  }
  if (kind === NodeKind.Mapping) {
    const out: Record<string, unknown> = {};
    const children = childIdsOf(reader, nodeId);
    for (let i = 0; i + 1 < children.length; i += 2) {
      const key = readKeyText(reader, children[i]!);
      defineSafe(out, key, readJsonValue(reader, children[i + 1]!));
    }
    return out;
  }
  if (kind === NodeKind.Construct) {
    const traits = reader.traits(nodeId);
    if ((traits & TraitBit.Mapping) !== 0) {
      const out: Record<string, unknown> = {};
      const children = childIdsOf(reader, nodeId);
      for (let i = 0; i + 1 < children.length; i += 2) {
        const key = readKeyText(reader, children[i]!);
        defineSafe(out, key, readJsonValue(reader, children[i + 1]!));
      }
      return out;
    }
    if ((traits & TraitBit.Seq) !== 0) {
      const out: unknown[] = [];
      for (const child of reader.childrenOf(nodeId)) {
        out.push(readJsonValue(reader, child));
      }
      return out;
    }
  }
  if (kind === NodeKind.Error) return reader.rawText(nodeId);
  return null;
}

export function serializeDocToJson(reader: DocReader): string {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) return 'null';
  return JSON.stringify(readJsonValue(reader, rootId), null, 2) ?? 'null';
}

function allocScalarSubtree(
  store: DocStore,
  subKind: ScalarSubKind,
  raw: string,
  flags = 0,
): SerializedSubtree {
  return {
    id: store.allocId(),
    kind: NodeKind.Scalar,
    subKind,
    flags,
    typeExt: 0,
    raw,
    spanStart: 0,
    spanEnd: 0,
    children: [],
  };
}

function allocKeySubtree(store: DocStore, key: string): SerializedSubtree {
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

function allocMappingSubtree(
  store: DocStore,
  entries: readonly (readonly [string, SerializedSubtree])[],
): SerializedSubtree {
  const id = store.allocId();
  const children: SerializedSubtree[] = [];
  for (const [key, value] of entries) {
    children.push(allocKeySubtree(store, key), value);
  }
  return {
    id,
    kind: NodeKind.Mapping,
    subKind: 0,
    flags: 0,
    typeExt: 0,
    spanStart: 0,
    spanEnd: 0,
    children,
  };
}

function cloneSerializedSubtree(
  store: DocStore,
  sub: SerializedSubtree,
): SerializedSubtree {
  const id = store.allocId();
  const children = sub.children.map((child) =>
    cloneSerializedSubtree(store, child),
  );
  return {
    id,
    kind: sub.kind,
    subKind: sub.subKind,
    flags: sub.flags,
    typeExt: sub.typeExt,
    ...(sub.raw !== undefined ? { raw: sub.raw } : {}),
    ...(sub.keyId !== undefined ? { keyId: sub.keyId } : {}),
    ...(sub.attrs !== undefined ? { attrs: sub.attrs } : {}),
    ...(sub.trivia !== undefined ? { trivia: sub.trivia } : {}),
    spanStart: sub.spanStart,
    spanEnd: sub.spanEnd,
    children,
  };
}

export function buildStoreFromJsonValue(
  value: unknown,
  options: { includeSyntaxError?: boolean } = {},
): DocStore {
  const encoder = new TextEncoder();
  const builder = new TapeBuilder();
  const keys = new KeyInternTable();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  const appendText = (text: string): { start: number; end: number } => {
    const bytes = encoder.encode(text);
    const start = byteLength;
    chunks.push(bytes);
    byteLength += bytes.length;
    return { start, end: byteLength };
  };

  const makeKeyNode = (key: string): NodeId => {
    const span = appendText(key);
    return builder.addKey(keys.intern(key), span.start, span.end);
  };

  const makeScalarNode = (
    subKind: ScalarSubKind,
    raw: string,
    flags = 0,
  ): NodeId => {
    const span = appendText(raw);
    return builder.addScalar(subKind, span.start, span.end, flags);
  };

  const makeErrorNode = (raw: string): NodeId => {
    const span = appendText(raw);
    return builder.allocNode(
      NodeKind.Error,
      0,
      FLAG_HAS_ERROR,
      0,
      span.start,
      span.end,
    );
  };

  const buildValue = (input: unknown): NodeId => {
    if (input === null) {
      return makeScalarNode(ScalarSubKind.Null, 'null');
    }
    if (typeof input === 'boolean') {
      return makeScalarNode(
        input ? ScalarSubKind.BoolTrue : ScalarSubKind.BoolFalse,
        input ? 'true' : 'false',
      );
    }
    if (typeof input === 'number') {
      return makeScalarNode(ScalarSubKind.Number, String(input));
    }
    if (typeof input === 'string') {
      return makeScalarNode(ScalarSubKind.String, input);
    }
    if (Array.isArray(input)) {
      const sequence = builder.addContainer(
        NodeKind.Sequence,
        byteLength,
        byteLength,
      );
      for (const item of input) {
        builder.appendChild(sequence, buildValue(item));
      }
      return sequence;
    }
    if (typeof input === 'object') {
      const mapping = builder.addContainer(
        NodeKind.Mapping,
        byteLength,
        byteLength,
      );
      const record = input as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        builder.appendChild(mapping, makeKeyNode(key));
        builder.appendChild(mapping, buildValue(record[key]));
      }
      return mapping;
    }
    return makeScalarNode(ScalarSubKind.Null, 'null');
  };

  const rootId = buildValue(value);

  if (
    options.includeSyntaxError === true &&
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  ) {
    builder.appendChild(rootId, makeKeyNode('syntaxRecovery'));
    builder.appendChild(rootId, makeErrorNode('{"unclosed": [1, 2, }'));
  }

  const sourceBytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    sourceBytes.set(chunk, offset);
    offset += chunk.length;
  }
  const finished = builder.finish(rootId);
  return DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );
}

function buildFaultTolerantStore(rawText: string): DocStore {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(rawText);
  const builder = new TapeBuilder();
  const keys = new KeyInternTable();
  const rootId = builder.allocNode(
    NodeKind.Error,
    0,
    FLAG_HAS_ERROR,
    0,
    0,
    bytes.length,
  );
  const finished = builder.finish(rootId);
  return DocStore.fromTape(finished.tape, finished.rootId, bytes, keys);
}

export function createRichDemoStore(): DocStore {
  const matrix: number[][] = Array.from({ length: 9 }, (_, row) =>
    Array.from({ length: 9 }, (_, col) => (row + 1) * (col + 1)),
  );

  const services = [
    { id: 0, service: 'gateway', status: true, latencyMs: 12, tier: 'edge' },
    { id: 1, service: 'auth', status: true, latencyMs: 24, tier: 'core' },
    {
      id: 2,
      service: 'search',
      status: false,
      latencyMs: 48,
      tier: 'core',
      canary: true,
    },
    {
      id: 3,
      service: 'billing',
      status: true,
      latencyMs: 31,
      tier: 'core',
    },
    {
      id: 4,
      service: 'telemetry',
      status: true,
      latencyMs: 17,
      tier: 'edge',
    },
  ];

  const value: Record<string, unknown> = {
    null: null,
    boolean: [true, false],
    string: [
      '',
      '{',
      "'",
      '}',
      'some text',
      'TypeTree vNext\nMulti-line precision\n1px OKLCH micro-gutter',
    ],
    number: matrix,
    object: {
      name: 'TypeTree',
      version: 'v2.0-next',
      alias: 'Gson',
      density: 'ultra-compact',
    },
    array: services,
    emptyObject: {},
    emptyArray: [],
    unlicense:
      'This is free and unencumbered software released into the public domain.\n\nAnyone is free to copy, modify, publish, use, compile, sell, or\ndistribute this software, either in source code form or as a compiled\nbinary, for any purpose, commercial or non-commercial, and by any\nmeans.',
  };

  return buildStoreFromJsonValue(value, { includeSyntaxError: true });
}

function applyDemoHistory(store: DocStore): void {
  const at = (segments: readonly (string | number)[]): NodeId => {
    let current = store.reader.rootId;
    for (const segment of segments) {
      if (typeof segment === 'number') {
        current = store.reader.childAt(current, segment);
      } else {
        const found = findMappingValue(store.reader, current, segment);
        if (found === undefined) {
          throw new Error(`Missing demo path segment: ${segment}`);
        }
        current = found;
      }
      if (current === NONE_ID) {
        throw new Error('Missing demo node');
      }
    }
    return current;
  };

  const setScalar = (
    label: string,
    segments: readonly (string | number)[],
    value: string,
    subKind?: ScalarSubKind,
  ): void => {
    const nodeId = at(segments);
    const step: Step = {
      type: 'SetScalar',
      nodeId,
      value,
      ...(subKind !== undefined ? { subKind } : {}),
    };
    store.dispatch({ steps: [step], label });
  };

  setScalar(
    '编辑版本号 · Edit version',
    ['object', 'version'],
    'v2.1-wave-a',
    ScalarSubKind.String,
  );
  setScalar(
    '压缩密度值 · Compact density',
    ['object', 'density'],
    'compact',
    ScalarSubKind.String,
  );
  setScalar(
    '合并别名 · Merge alias',
    ['object', 'alias'],
    'TypeTree Gson',
    ScalarSubKind.String,
  );
  setScalar(
    '填充空字符串 · Fill empty string',
    ['string', 0],
    'hello',
    ScalarSubKind.String,
  );
  setScalar(
    '降低延迟值 · Lower latency',
    ['array', 2, 'latencyMs'],
    '36',
    ScalarSubKind.Number,
  );
  setScalar(
    '启用服务状态 · Enable status',
    ['array', 2, 'status'],
    'true',
    ScalarSubKind.BoolTrue,
  );
  {
    const objectId = at(['object']);
    const keyNode = allocKeySubtree(store, 'theme');
    const valueNode = allocScalarSubtree(
      store,
      ScalarSubKind.String,
      'oklch-dark',
    );
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: objectId,
          index: store.reader.childCount(objectId),
          deleteCount: 0,
          insert: [keyNode, valueNode],
        },
      ],
      label: '添加主题属性 · Add theme',
    });
  }
  {
    const arrayId = at(['array']);
    const row = allocMappingSubtree(store, [
      ['id', allocScalarSubtree(store, ScalarSubKind.Number, '5')],
      ['service', allocScalarSubtree(store, ScalarSubKind.String, 'cache')],
      ['status', allocScalarSubtree(store, ScalarSubKind.BoolTrue, 'true')],
      ['latencyMs', allocScalarSubtree(store, ScalarSubKind.Number, '9')],
      ['tier', allocScalarSubtree(store, ScalarSubKind.String, 'edge')],
    ]);
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: arrayId,
          index: store.reader.childCount(arrayId),
          deleteCount: 0,
          insert: [row],
        },
      ],
      label: '追加服务节点 · Append service',
    });
  }
  setScalar(
    '重命名服务 · Rename service',
    ['array', 4, 'service'],
    'observability',
    ScalarSubKind.String,
  );
  {
    const emptyObjectId = at(['emptyObject']);
    const keyNode = allocKeySubtree(store, 'ready');
    const valueNode = allocScalarSubtree(store, ScalarSubKind.BoolTrue, 'true');
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: emptyObjectId,
          index: 0,
          deleteCount: 0,
          insert: [keyNode, valueNode],
        },
      ],
      label: '初始化对象字段 · Seed object',
    });
  }
  {
    const emptyArrayId = at(['emptyArray']);
    const valueNode = allocScalarSubtree(
      store,
      ScalarSubKind.String,
      'tail',
    );
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: emptyArrayId,
          index: 0,
          deleteCount: 0,
          insert: [valueNode],
        },
      ],
      label: '追加数组元素 · Append array item',
    });
  }
  setScalar(
    '更新多行文案 · Update multiline copy',
    ['string', 5],
    'TypeTree v2.0\nMulti-line precision\n1px OKLCH micro-gutter',
    ScalarSubKind.String,
  );
  setScalar(
    '重命名产品 · Rename product',
    ['object', 'name'],
    'TypeTree Studio',
    ScalarSubKind.String,
  );
  {
    const rowId = at(['number', 0]);
    const valueNode = allocScalarSubtree(store, ScalarSubKind.Number, '10');
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: rowId,
          index: store.reader.childCount(rowId),
          deleteCount: 0,
          insert: [valueNode],
        },
      ],
      label: '追加矩阵列值 · Append matrix value',
    });
  }
  {
    const objectId = at(['object']);
    const keyNode = allocKeySubtree(store, 'stage');
    const valueNode = allocScalarSubtree(
      store,
      ScalarSubKind.String,
      'wave-a',
    );
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: objectId,
          index: store.reader.childCount(objectId),
          deleteCount: 0,
          insert: [keyNode, valueNode],
        },
      ],
      label: '添加阶段属性 · Add stage',
    });
  }

  store.history.undo(3);
}

interface TimelineRecord {
  readonly rev: number;
  readonly label: string;
  readonly detail?: string;
  readonly isRedo: boolean;
}

class TimelineTracker {
  private readonly _records: TimelineRecord[] = [];
  private readonly _redoStack: number[] = [];
  private readonly _unsubscribe: Disposer;
  private readonly _onChange: (items: readonly TimelineItemView[]) => void;
  private readonly _onEvent: (event: DocChangeEvent) => void;
  private _disposed = false;

  constructor(
    store: DocStore,
    onChange: (items: readonly TimelineItemView[]) => void,
    onEvent: (event: DocChangeEvent) => void,
  ) {
    this._onChange = onChange;
    this._onEvent = onEvent;
    this._unsubscribe = store.subscribe((event) => this._handle(event));
    this._publish();
  }

  private _handle(event: DocChangeEvent): void {
    if (this._disposed) return;
    this._onEvent(event);
    if (event.type === 'dispatch') {
      if (event.transaction.addToHistory !== false) {
        while (
          this._records.length > 0 &&
          this._records[this._records.length - 1]!.isRedo
        ) {
          this._records.pop();
        }
        this._redoStack.length = 0;
        this._records.push({
          rev: event.rev,
          label: event.label,
          detail: `rev #${event.rev}`,
          isRedo: false,
        });
      }
    } else if (event.type === 'undo') {
      for (let i = this._records.length - 1; i >= 0; i--) {
        const record = this._records[i]!;
        if (record.isRedo) continue;
        this._records[i] = { ...record, isRedo: true };
        this._redoStack.push(i);
        break;
      }
    } else {
      const index = this._redoStack.pop();
      if (index !== undefined) {
        const record = this._records[index];
        if (record !== undefined) {
          this._records[index] = { ...record, isRedo: false };
        }
      } else {
        for (let i = 0; i < this._records.length; i++) {
          const record = this._records[i]!;
          if (!record.isRedo) continue;
          this._records[i] = { ...record, isRedo: false };
          break;
        }
      }
    }
    this._publish();
  }

  private _publish(): void {
    let currentIndex = -1;
    for (let i = this._records.length - 1; i >= 0; i--) {
      if (!this._records[i]!.isRedo) {
        currentIndex = i;
        break;
      }
    }
    const views: TimelineItemView[] = this._records.map((record, index) => {
      const isCurrent = index === currentIndex;
      let shortcutHint: string | undefined;
      if (isCurrent) {
        shortcutHint = 'Ctrl+Z';
      } else if (index === currentIndex + 1 && record.isRedo) {
        shortcutHint = 'Ctrl+Y';
      }
      return {
        rev: record.rev,
        label: record.label,
        detail: record.detail ?? `rev #${record.rev}`,
        isRedo: record.isRedo,
        isCurrent,
        ...(shortcutHint !== undefined ? { shortcutHint } : {}),
      };
    });
    this._onChange(views);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._unsubscribe();
    this._records.length = 0;
    this._redoStack.length = 0;
  }
}

function countDiagnostics(reader: DocReader): number {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) return 0;
  let count = 0;
  const stack: NodeId[] = [rootId];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (
      reader.kind(id) === NodeKind.Error ||
      (reader.flags(id) & FLAG_HAS_ERROR) !== 0
    ) {
      count++;
    }
    for (const child of reader.childrenOf(id)) stack.push(child);
  }
  return count;
}

function describeNodeKind(reader: DocReader, nodeId: NodeId): string {
  const kind = reader.kind(nodeId);
  if (kind === NodeKind.Scalar) {
    switch (reader.subKind(nodeId)) {
      case ScalarSubKind.Null:
        return 'null';
      case ScalarSubKind.BoolFalse:
      case ScalarSubKind.BoolTrue:
        return 'boolean';
      case ScalarSubKind.Number:
        return 'number';
      case ScalarSubKind.String:
        return 'string';
      default:
        return 'scalar';
    }
  }
  switch (kind) {
    case NodeKind.Sequence:
      return 'array';
    case NodeKind.Mapping:
      return 'object';
    case NodeKind.Construct:
      return 'construct';
    case NodeKind.AliasRef:
      return 'alias';
    case NodeKind.Error:
      return 'error';
    default:
      return 'node';
  }
}

function selectionPath(reader: DocReader, selection: SemanticSelection): string {
  switch (selection.type) {
    case 'nodes': {
      const focusId = selection.focusId;
      if (reader.exists(focusId)) return computeJsonPath(reader, focusId);
      const fallback = selection.nodeIds.find((id) => reader.exists(id));
      return fallback === undefined ? '$' : computeJsonPath(reader, fallback);
    }
    case 'slot': {
      if (!reader.exists(selection.parentId)) return '$';
      return `${computeJsonPath(reader, selection.parentId)}[${selection.index}]`;
    }
    case 'cells': {
      const cellNodeId = selection.focus.cellNodeId;
      const nodeId =
        cellNodeId !== undefined && reader.exists(cellNodeId)
          ? cellNodeId
          : selection.focus.rowId;
      return reader.exists(nodeId) ? computeJsonPath(reader, nodeId) : '$';
    }
    case 'text':
      return reader.exists(selection.nodeId)
        ? computeJsonPath(reader, selection.nodeId)
        : '$';
  }
}

export function createShowcaseState(theme: ThemeService): ShowcaseState {
  const focusStack = new FocusStack();
  const i18n = new I18nRegistry('zh-CN');
  const i18nDisposers: Disposer[] = [
    i18n.register('zh-CN', ZH_DICT),
    i18n.register('en-US', EN_DICT),
  ];
  const ui = createUiShellService(focusStack, theme);

  const initialStore = createRichDemoStore();
  const storeSignal = signal<DocStore>(initialStore);
  const timelineSignal = signal<readonly TimelineItemView[]>([]);
  const fileNameSignal = signal(DEMO_FILE_NAME);
  const dirtySignal = signal(false);
  const frameMsSignal = signal(0);
  const slowPluginSignal = signal<ShowcaseSlowPluginInfo | null>(null);
  const viewModeSignal = signal<ShowcaseViewMode>('tree');

  const revSignal = computed<number>(() => {
    const active = storeSignal();
    return active.revSignal();
  });

  const selectionSignal = computed<SemanticSelection | null>(() => {
    const active = storeSignal();
    return active.selection();
  });

  const diagnosticCountSignal = computed<number>(() => {
    const active = storeSignal();
    active.revSignal();
    return countDiagnostics(active.reader);
  });

  const selectedPathSignal = computed<string>(() => {
    const active = storeSignal();
    active.revSignal();
    const sel = active.selection();
    return sel === null ? '$' : selectionPath(active.reader, sel);
  });

  const selectionSummarySignal = computed<string>(() => {
    const active = storeSignal();
    active.revSignal();
    const sel = active.selection();
    if (sel === null) return i18n.t('selection.none');
    const reader = active.reader;
    switch (sel.type) {
      case 'nodes': {
        const ids = sel.nodeIds.filter((id) => reader.exists(id));
        if (ids.length === 0) return i18n.t('selection.none');
        const primary = reader.exists(sel.focusId) ? sel.focusId : ids[0]!;
        const path = computeJsonPath(reader, primary);
        if (ids.length === 1) {
          return `${i18n.t('selection.node')} ${path} · ${describeNodeKind(reader, primary)}`;
        }
        return `${ids.length} ${i18n.t('selection.nodes')} · ${path}`;
      }
      case 'slot':
        return `${i18n.t('selection.slot')} ${computeJsonPath(reader, sel.parentId)}[${sel.index}]`;
      case 'cells': {
        const nodeId = sel.focus.cellNodeId ?? sel.focus.rowId;
        return `${i18n.t('selection.cells')} ${sel.focus.colKey} · ${computeJsonPath(reader, nodeId)}`;
      }
      case 'text':
        return `${i18n.t('selection.text')} ${computeJsonPath(reader, sel.nodeId)} · ${sel.focusOffset - sel.anchorOffset}`;
    }
  });

  const localeSignal = i18n.locale;

  let activeTracker: TimelineTracker | null = null;
  let disposed = false;

  const replaceActiveStore = (
    nextStore: DocStore,
    name: string,
    runScenario: boolean,
  ): void => {
    activeTracker?.dispose();
    activeTracker = new TimelineTracker(
      nextStore,
      (items) => timelineSignal.set(items),
      () => dirtySignal.set(true),
    );
    storeSignal.set(nextStore);
    fileNameSignal.set(name);
    if (runScenario) applyDemoHistory(nextStore);
    dirtySignal.set(false);
  };

  replaceActiveStore(initialStore, DEMO_FILE_NAME, true);

  function setViewMode(mode: ShowcaseViewMode): void {
    if (mode === 'tree' || mode === 'table' || mode === 'raw') {
      viewModeSignal.set(mode);
    }
  }

  function toggleLocale(): void {
    const current = i18n.locale.peek();
    i18n.setLocale(current === 'zh-CN' ? 'en-US' : 'zh-CN');
  }

  function selectNode(nodeId: NodeId | null): void {
    const active = storeSignal.peek();
    if (nodeId === null) {
      active.setSelection(null);
      return;
    }
    if (!active.reader.exists(nodeId)) return;
    active.setSelection({
      type: 'nodes',
      anchorId: nodeId,
      focusId: nodeId,
      nodeIds: [nodeId],
    });
  }

  function editScalar(
    nodeId: NodeId,
    nextValue: string,
    nextSubKind?: ScalarSubKind,
  ): void {
    const active = storeSignal.peek();
    const reader = active.reader;
    if (!reader.exists(nodeId) || reader.kind(nodeId) !== NodeKind.Scalar) return;
    const path = computeJsonPath(reader, nodeId);
    const step: Step = {
      type: 'SetScalar',
      nodeId,
      value: nextValue,
      ...(nextSubKind !== undefined ? { subKind: nextSubKind } : {}),
    };
    active.dispatch({
      steps: [step],
      label: `编辑标量 · Edit ${path}`,
    });
  }

  function addChildToContainer(parentId: NodeId, label?: string): void {
    const active = storeSignal.peek();
    const reader = active.reader;
    if (!reader.exists(parentId)) return;
    const traits = reader.traits(parentId);
    if ((traits & TraitBit.Container) === 0) return;
    const isSequence = (traits & TraitBit.Seq) !== 0;
    const isMapping = (traits & TraitBit.Mapping) !== 0;
    if (!isSequence && !isMapping) return;

    const index = reader.childCount(parentId);
    let insert: SerializedSubtree[];
    let newId: NodeId;
    if (isSequence) {
      const child = allocScalarSubtree(
        active,
        ScalarSubKind.String,
        label ?? 'new',
      );
      newId = child.id;
      insert = [child];
    } else {
      const baseKey = label !== undefined && label.length > 0 ? label : 'newKey';
      const key = makeUniqueMappingKey(reader, parentId, baseKey);
      const keyNode = allocKeySubtree(active, key);
      const valueNode = allocScalarSubtree(active, ScalarSubKind.String, '');
      newId = valueNode.id;
      insert = [keyNode, valueNode];
    }
    const path = computeJsonPath(reader, parentId);
    active.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId,
          index,
          deleteCount: 0,
          insert,
        },
      ],
      label: `添加子节点 · Add child to ${path}`,
      selectionAfter: {
        type: 'nodes',
        anchorId: newId,
        focusId: newId,
        nodeIds: [newId],
      },
    });
  }

  function deleteNode(nodeId: NodeId): void {
    const active = storeSignal.peek();
    const reader = active.reader;
    if (!reader.exists(nodeId) || nodeId === reader.rootId) return;
    const parentId = reader.parent(nodeId);
    if (parentId === NONE_ID || !reader.exists(parentId)) return;
    const parentTraits = reader.traits(parentId);
    const childIds = childIdsOf(reader, parentId);
    let spliceIndex = -1;
    let deleteCount = 1;

    if ((parentTraits & TraitBit.Mapping) !== 0) {
      for (let i = 0; i + 1 < childIds.length; i += 2) {
        if (childIds[i] === nodeId || childIds[i + 1] === nodeId) {
          spliceIndex = i;
          deleteCount = 2;
          break;
        }
      }
    } else {
      spliceIndex = childIds.indexOf(nodeId);
    }
    if (spliceIndex < 0) return;

    const path = computeJsonPath(reader, nodeId);
    active.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId,
          index: spliceIndex,
          deleteCount,
          insert: [],
        },
      ],
      label: `移除节点 · Remove ${path}`,
      selectionAfter: {
        type: 'nodes',
        anchorId: parentId,
        focusId: parentId,
        nodeIds: [parentId],
      },
    });
  }

  function duplicateNode(nodeId: NodeId): void {
    const active = storeSignal.peek();
    const reader = active.reader;
    if (!reader.exists(nodeId) || nodeId === reader.rootId) return;
    const parentId = reader.parent(nodeId);
    if (parentId === NONE_ID || !reader.exists(parentId)) return;
    const parentTraits = reader.traits(parentId);
    const childIds = childIdsOf(reader, parentId);
    const path = computeJsonPath(reader, nodeId);

    if ((parentTraits & TraitBit.Seq) !== 0) {
      const index = childIds.indexOf(nodeId);
      if (index < 0) return;
      const original = serializeSubtree(reader, nodeId);
      const clone = cloneSerializedSubtree(active, original);
      active.dispatch({
        steps: [
          {
            type: 'SpliceChildren',
            parentId,
            index: index + 1,
            deleteCount: 0,
            insert: [clone],
          },
        ],
        label: `复制节点 · Duplicate ${path}`,
        selectionAfter: {
          type: 'nodes',
          anchorId: clone.id,
          focusId: clone.id,
          nodeIds: [clone.id],
        },
      });
      return;
    }

    if ((parentTraits & TraitBit.Mapping) !== 0) {
      let pairStart = -1;
      let valueId: NodeId = NONE_ID;
      for (let i = 0; i + 1 < childIds.length; i += 2) {
        const keyId = childIds[i]!;
        const candidateValueId = childIds[i + 1]!;
        if (keyId === nodeId || candidateValueId === nodeId) {
          pairStart = i;
          valueId = candidateValueId;
          break;
        }
      }
      if (pairStart < 0 || valueId === NONE_ID) return;
      const originalKey = readKeyText(reader, childIds[pairStart]!);
      const baseKey = originalKey.length > 0 ? `${originalKey}Copy` : 'copy';
      const nextKey = makeUniqueMappingKey(reader, parentId, baseKey);
      const keyNode = allocKeySubtree(active, nextKey);
      const cloned = cloneSerializedSubtree(
        active,
        serializeSubtree(reader, valueId),
      );
      active.dispatch({
        steps: [
          {
            type: 'SpliceChildren',
            parentId,
            index: pairStart + 2,
            deleteCount: 0,
            insert: [keyNode, cloned],
          },
        ],
        label: `复制属性 · Duplicate ${path}`,
        selectionAfter: {
          type: 'nodes',
          anchorId: cloned.id,
          focusId: cloned.id,
          nodeIds: [cloned.id],
        },
      });
    }
  }

  function jumpHistory(rev: number, isRedo: boolean, steps: number): void {
    void rev;
    const active = storeSignal.peek();
    const count = Number.isInteger(steps) && steps > 0 ? steps : 1;
    if (isRedo) active.history.redo(count);
    else active.history.undo(count);
  }

  function loadJsonText(text: string, name?: string): boolean {
    let valid = true;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      valid = false;
      parsed = null;
    }
    const nextStore = valid
      ? buildStoreFromJsonValue(parsed)
      : buildFaultTolerantStore(text);
    const nextName =
      name !== undefined && name.length > 0
        ? name
        : fileNameSignal.peek();
    replaceActiveStore(nextStore, nextName, false);
    return valid;
  }

  function exportJsonText(): string {
    return serializeDocToJson(storeSignal.peek().reader);
  }

  function resetDemoScene(): void {
    replaceActiveStore(createRichDemoStore(), DEMO_FILE_NAME, true);
    viewModeSignal.set('tree');
    frameMsSignal.set(0);
    slowPluginSignal.set(null);
  }

  function newEmptyDocument(): void {
    replaceActiveStore(buildStoreFromJsonValue({}), 'untitled.json', false);
  }

  function setFrameSample(
    frameMs: number,
    slowPlugin?: ShowcaseSlowPluginInfo | null,
  ): void {
    frameMsSignal.set(Number.isFinite(frameMs) ? Math.max(0, frameMs) : 0);
    slowPluginSignal.set(slowPlugin ?? null);
  }

  function handleNewDocument(): void {
    newEmptyDocument();
    ui.notify(i18n.t('toast.newDocument'), { hue: 'green' });
  }

  function handleResetDemo(): void {
    resetDemoScene();
    ui.notify(i18n.t('toast.demoReset'), { hue: 'green' });
  }

  function getCommanderItems(): readonly CommanderItem[] {
    const active = storeSignal.peek();
    const canUndo = active.history.undoCount > 0;
    const canRedo = active.history.redoCount > 0;
    const hasSelection = active.selection.peek() !== null;
    return [
      {
        id: 'theme.toggle',
        label: i18n.t('command.theme.toggle'),
        category: i18n.t('category.view'),
        icon: 'sun',
        shortcut: 'T',
        keywords: ['theme', 'dark', 'light', '主题', '暗色', '亮色'],
      },
      {
        id: 'file.paste',
        label: i18n.t('command.file.paste'),
        category: i18n.t('category.file'),
        icon: 'clipboard',
        shortcut: 'Ctrl+Shift+V',
        keywords: ['paste', 'json', '粘贴'],
      },
      {
        id: 'view.tree',
        label: i18n.t('command.view.tree'),
        category: i18n.t('category.view'),
        icon: 'blocks',
        shortcut: 'G T',
        keywords: ['tree', '结构', 'json'],
      },
      {
        id: 'view.table',
        label: i18n.t('command.view.table'),
        category: i18n.t('category.view'),
        icon: 'table',
        shortcut: 'G B',
        keywords: ['table', '表格', 'grid'],
      },
      {
        id: 'view.raw',
        label: i18n.t('command.view.raw'),
        category: i18n.t('category.view'),
        icon: 'code',
        shortcut: 'G R',
        keywords: ['raw', 'source', '源码'],
      },
      {
        id: 'sidebar.toggle',
        label: i18n.t('command.sidebar.toggle'),
        category: i18n.t('category.view'),
        icon: 'sidebar',
        shortcut: 'Ctrl+B',
        keywords: ['sidebar', 'panel', '侧边栏'],
      },
      {
        id: 'locale.toggle',
        label: i18n.t('command.locale.toggle'),
        category: i18n.t('category.view'),
        icon: 'switch',
        shortcut: 'L',
        keywords: ['language', 'locale', '语言', 'zh', 'en'],
      },
      {
        id: 'history.undo',
        label: i18n.t('command.history.undo'),
        category: i18n.t('category.history'),
        icon: 'arrow-back',
        shortcut: 'Ctrl+Z',
        keywords: ['undo', '撤销'],
        disabled: !canUndo,
      },
      {
        id: 'history.redo',
        label: i18n.t('command.history.redo'),
        category: i18n.t('category.history'),
        icon: 'arrow-forward',
        shortcut: 'Ctrl+Y',
        keywords: ['redo', '重做'],
        disabled: !canRedo,
      },
      {
        id: 'file.new',
        label: i18n.t('command.file.new'),
        category: i18n.t('category.file'),
        icon: 'file-plus',
        shortcut: 'Ctrl+N',
        keywords: ['new', 'empty', '新建'],
      },
      {
        id: 'file.save',
        label: i18n.t('command.file.save'),
        category: i18n.t('category.file'),
        icon: 'save',
        shortcut: 'Ctrl+S',
        keywords: ['export', 'save', 'json', '保存', '导出'],
      },
      {
        id: 'file.resetDemo',
        label: i18n.t('command.file.resetDemo'),
        category: i18n.t('category.file'),
        icon: 'sparkles',
        keywords: ['reset', 'demo', '重置', '演示'],
      },
      {
        id: 'error.jump',
        label: i18n.t('command.error.jump'),
        category: i18n.t('category.tools'),
        icon: 'alert',
        shortcut: 'F8',
        keywords: ['error', 'diagnostic', '错误', '诊断'],
      },
      {
        id: 'profiler.toggle',
        label: i18n.t('command.profiler.toggle'),
        category: i18n.t('category.tools'),
        icon: 'sliders',
        keywords: ['profiler', 'slow', 'plugin', '性能', '探测'],
      },
      {
        id: 'help.shortcuts',
        label: i18n.t('command.help.shortcuts'),
        category: i18n.t('category.tools'),
        icon: 'info',
        shortcut: '?',
        keywords: ['help', 'shortcuts', '快捷键', '帮助'],
      },
      {
        id: 'selection.clear',
        label: i18n.t('command.selection.clear'),
        category: i18n.t('category.selection'),
        icon: 'x',
        shortcut: 'Esc',
        keywords: ['clear', 'selection', '清除', '选择'],
        disabled: !hasSelection,
      },
    ];
  }

  function tryCopyToClipboard(text: string): void {
    if (typeof navigator === 'undefined') return;
    const clipboard = (
      navigator as Navigator & {
        readonly clipboard?: { writeText?: (value: string) => Promise<void> };
      }
    ).clipboard;
    if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
      return;
    }
    try {
      void clipboard.writeText(text).catch(() => {});
    } catch {
      // clipboard access can be denied by the environment
    }
  }

  function handleExport(nameOverride?: string): void {
    const text = exportJsonText();
    const baseName = fileNameSignal.peek();
    const name = nameOverride ?? baseName;
    let delivered = false;
    if (
      typeof document !== 'undefined' &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      try {
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        delivered = true;
      } catch {
        delivered = false;
      }
    }
    if (!delivered) tryCopyToClipboard(text);
    dirtySignal.set(false);
    ui.notify(
      i18n.t(nameOverride !== undefined ? 'toast.savedAs' : 'toast.saved', {
        name,
      }),
      { hue: 'green' },
    );
  }

  function handleExportAs(): void {
    handleExport(`copy-${fileNameSignal.peek()}`);
  }

  function pickAndLoadFile(): void {
    if (
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function'
    ) {
      ui.notify(i18n.t('toast.openUnavailable'), { hue: 'amber' });
      return;
    }
    let input: HTMLInputElement;
    try {
      input = document.createElement('input');
    } catch {
      ui.notify(i18n.t('toast.openUnavailable'), { hue: 'amber' });
      return;
    }
    input.type = 'file';
    input.accept = '.json,.txt';
    if (input.style !== undefined) input.style.display = 'none';
    const cleanup = (): void => {
      try {
        input.remove();
      } catch {
        // ignore detached inputs
      }
    };
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file === undefined) {
        cleanup();
        return;
      }
      const finish = (text: string): void => {
        const valid = loadJsonText(text, file.name);
        if (valid) {
          ui.notify(i18n.t('toast.opened', { name: file.name }), {
            hue: 'green',
          });
        } else {
          ui.notify(i18n.t('toast.openInvalid'), { hue: 'amber' });
        }
        cleanup();
      };
      const fail = (): void => {
        ui.notify(i18n.t('toast.openFailed'), { hue: 'red' });
        cleanup();
      };
      if (typeof file.text === 'function') {
        void file.text().then(finish).catch(fail);
        return;
      }
      if (typeof FileReader !== 'undefined') {
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result;
          finish(typeof result === 'string' ? result : String(result ?? ''));
        };
        reader.onerror = fail;
        reader.readAsText(file);
        return;
      }
      fail();
    });
    try {
      const parent = document.body ?? document.documentElement;
      parent?.appendChild(input);
    } catch {
      // ignore non-attachable document mocks
    }
    try {
      input.click();
    } catch {
      cleanup();
      ui.notify(i18n.t('toast.openUnavailable'), { hue: 'amber' });
    }
  }

  function openPasteModal(): void {
    ui.openModal({
      id: 'paste-json',
      kind: 'paste',
      title: i18n.t('modal.paste.title'),
      message: i18n.t('modal.paste.message'),
      initialText: exportJsonText(),
      confirmLabel: i18n.t('modal.confirm.ok'),
      cancelLabel: i18n.t('modal.confirm.cancel'),
      onConfirm: (payload?: string) => {
        const text = payload ?? '';
        const valid = loadJsonText(text, 'pasted.json');
        if (valid) {
          ui.notify(i18n.t('toast.pasted'), { hue: 'green' });
        } else {
          ui.notify(i18n.t('toast.pasteInvalid'), { hue: 'amber' });
        }
      },
    });
  }

  function openShortcutsModal(): void {
    ui.openModal({
      id: 'shortcuts',
      kind: 'shortcuts',
      title: i18n.t('modal.shortcuts.title'),
    });
  }

  function executeCommanderItem(item: CommanderItem): void {
    switch (item.id) {
      case 'theme.toggle':
        theme.toggleMode();
        break;
      case 'file.paste':
        openPasteModal();
        break;
      case 'view.tree':
        setViewMode('tree');
        break;
      case 'view.table':
        setViewMode('table');
        break;
      case 'view.raw':
        setViewMode('raw');
        break;
      case 'sidebar.toggle':
        ui.toggleSidebar();
        break;
      case 'locale.toggle':
        toggleLocale();
        break;
      case 'history.undo':
        jumpHistory(revSignal.peek(), false, 1);
        break;
      case 'history.redo':
        jumpHistory(revSignal.peek(), true, 1);
        break;
      case 'file.new':
        handleNewDocument();
        break;
      case 'file.save':
      case 'file.export':
        handleExport();
        break;
      case 'file.saveAs':
        handleExportAs();
        break;
      case 'file.resetDemo':
        handleResetDemo();
        break;
      case 'error.jump':
        jumpToFirstError();
        break;
      case 'profiler.toggle':
        toggleSlowPluginDemo();
        break;
      case 'help.shortcuts':
        openShortcutsModal();
        break;
      case 'selection.clear':
        selectNode(null);
        break;
      default:
        break;
    }
  }

  function openCommandPalette(anchor?: AnchorRect | null): void {
    void ui
      .openCommander(getCommanderItems(), {
        anchor: anchor ?? null,
        placeholder: i18n.t('placeholder.commander'),
        emptyText: i18n.t('empty.commander'),
      })
      .then((item) => {
        if (item !== null) executeCommanderItem(item);
      });
  }

  function jumpToFirstError(): void {
    const active = storeSignal.peek();
    const reader = active.reader;
    const rootId = reader.rootId;
    if (rootId === NONE_ID || !reader.exists(rootId)) {
      ui.notify(i18n.t('toast.noErrors'), { hue: 'green' });
      return;
    }
    const stack: NodeId[] = [rootId];
    const seen = new Set<NodeId>();
    let found: NodeId | null = null;
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (
        reader.kind(id) === NodeKind.Error ||
        (reader.flags(id) & FLAG_HAS_ERROR) !== 0
      ) {
        found = id;
        break;
      }
      const children: NodeId[] = [];
      for (const child of reader.childrenOf(id)) children.push(child);
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]!);
      }
    }
    if (found === null) {
      ui.notify(i18n.t('toast.noErrors'), { hue: 'green' });
      return;
    }
    selectNode(found);
    const path = computeJsonPath(reader, found);
    ui.notify(i18n.t('toast.jumpedToError', { path }), { hue: 'amber' });
  }

  function toggleSlowPluginDemo(): void {
    const current = slowPluginSignal.peek();
    if (current === null) {
      const slowPlugin: ShowcaseSlowPluginInfo = {
        id: 'json-schema-lens',
        ms: 24.8,
      };
      setFrameSample(24.8, slowPlugin);
      ui.notify(
        i18n.t('toast.profilerOn', {
          id: slowPlugin.id,
          ms: slowPlugin.ms,
        }),
        { hue: 'amber' },
      );
    } else {
      setFrameSample(1.4, null);
      ui.notify(i18n.t('toast.profilerOff'), { hue: 'green' });
    }
  }

  function getFileMenuActions(): readonly FileMenuAction[] {
    return [
      {
        id: 'file.new',
        label: i18n.t('file.new'),
        icon: 'file-plus',
        shortcut: 'Ctrl+N',
        onSelect: () => handleNewDocument(),
      },
      {
        id: 'file.open',
        label: i18n.t('file.open'),
        icon: 'folder-open',
        shortcut: 'Ctrl+O',
        onSelect: () => pickAndLoadFile(),
      },
      {
        id: 'file.paste',
        label: i18n.t('file.paste'),
        icon: 'clipboard',
        shortcut: 'Ctrl+Shift+V',
        onSelect: () => openPasteModal(),
      },
      {
        id: 'file.save',
        label: i18n.t('file.save'),
        icon: 'save',
        shortcut: 'Ctrl+S',
        onSelect: () => handleExport(),
      },
      {
        id: 'file.saveAs',
        label: i18n.t('file.saveAs'),
        icon: 'copy',
        shortcut: 'Ctrl+Shift+S',
        onSelect: () => handleExportAs(),
      },
      {
        id: 'file.demo',
        label: i18n.t('file.demo'),
        icon: 'sparkles',
        onSelect: () => handleResetDemo(),
      },
    ];
  }

  function getNodeContextMenu(nodeId: NodeId): readonly ContextMenuItem[] {
    const active = storeSignal.peek();
    const reader = active.reader;
    if (!reader.exists(nodeId)) return [];
    const isRoot = nodeId === reader.rootId;
    const isContainer = (reader.traits(nodeId) & TraitBit.Container) !== 0;
    return [
      {
        id: 'node.select',
        label: i18n.t('context.select'),
        icon: 'check',
        onSelect: () => selectNode(nodeId),
      },
      {
        id: 'node.copyPath',
        label: i18n.t('context.copyPath'),
        icon: 'copy',
        shortcut: 'Ctrl+Shift+C',
        onSelect: () => {
          const path = computeJsonPath(storeSignal.peek().reader, nodeId);
          tryCopyToClipboard(path);
          ui.notify(i18n.t('toast.pathCopied', { path }), {
            hue: 'cyan',
          });
        },
      },
      { id: 'node.separator', label: '', separator: true },
      {
        id: 'node.addChild',
        label: i18n.t('context.addChild'),
        icon: 'plus',
        disabled: !isContainer,
        onSelect: () => addChildToContainer(nodeId),
      },
      {
        id: 'node.duplicate',
        label: i18n.t('context.duplicate'),
        icon: 'copy',
        shortcut: 'Ctrl+D',
        disabled: isRoot,
        onSelect: () => duplicateNode(nodeId),
      },
      {
        id: 'node.delete',
        label: i18n.t('context.delete'),
        icon: 'trash',
        shortcut: 'Delete',
        disabled: isRoot,
        danger: true,
        onSelect: () => deleteNode(nodeId),
      },
    ];
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    activeTracker?.dispose();
    activeTracker = null;
    for (const disposer of i18nDisposers) disposer();
    i18nDisposers.length = 0;
    ui.internal.dispose();
  }

  return {
    store: storeSignal,
    rev: revSignal,
    selection: selectionSignal,
    focusStack,
    i18n,
    ui,
    timeline: timelineSignal,
    fileName: fileNameSignal,
    dirty: dirtySignal,
    diagnosticCount: diagnosticCountSignal,
    frameMs: frameMsSignal,
    slowPlugin: slowPluginSignal,
    viewMode: viewModeSignal,
    selectedPath: selectedPathSignal,
    selectionSummary: selectionSummarySignal,
    locale: localeSignal,
    setViewMode,
    toggleLocale,
    selectNode,
    editScalar,
    addChildToContainer,
    deleteNode,
    duplicateNode,
    jumpHistory,
    loadJsonText,
    exportJsonText,
    resetDemoScene,
    newEmptyDocument,
    setFrameSample,
    openPasteModal,
    openShortcutsModal,
    openCommandPalette,
    executeCommanderItem,
    jumpToFirstError,
    toggleSlowPluginDemo,
    getCommanderItems,
    getFileMenuActions,
    getNodeContextMenu,
    dispose,
  };
}
