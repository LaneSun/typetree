import type { Disposer } from '@typetree/kernel';
import type { DocChangeEvent, DocStore } from '@typetree/core';
import { JSON_I18N_EN, JSON_I18N_ZH } from '@typetree/plugin-json';
import type { TimelineItemView } from '@typetree/ui-shell';

export const APP_ZH_DICT: Readonly<Record<string, string>> = {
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
  'view.toggleWordWrap': '视图：切换字符串自动换行',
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

export const APP_EN_DICT: Readonly<Record<string, string>> = {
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
  'view.toggleWordWrap': 'View: Toggle String Word Wrap',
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

export interface TimelineRecord {
  readonly rev: number;
  readonly label: string;
  readonly timeText: string;
}

export function formatClock(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
}

export function normalizeShortcut(value: string): string {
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

export const SUPERSEDED_PLUGIN_COMMAND_IDS: ReadonlySet<string> = new Set([
  'json.ui.jsTransform',
  'json.ui.search',
  'json.edit.restructArray',
  'json.edit.extract',
  'json.matrix.increaseCols',
  'json.matrix.decreaseCols',
]);

export type CommanderCategoryKey =
  | 'file'
  | 'edit'
  | 'view'
  | 'tools'
  | 'table'
  | 'navigation'
  | 'extensions';

export const COMMANDER_CATEGORY_EN: Readonly<Record<CommanderCategoryKey, string>> = {
  file: 'File',
  edit: 'Edit',
  view: 'View',
  tools: 'Tools',
  table: 'Table',
  navigation: 'Navigation',
  extensions: 'Extensions',
};

export const COMMANDER_CATEGORY_ZH: Readonly<Record<CommanderCategoryKey, string>> = {
  file: '文件',
  edit: '编辑',
  view: '视图',
  tools: '工具',
  table: '表格',
  navigation: '导航',
  extensions: '扩展',
};

export function normalizeCommanderCategory(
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

export class TimelineTracker {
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
