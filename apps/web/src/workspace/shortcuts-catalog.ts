export interface ShortcutEntry {
  readonly keys: string;
  readonly description: string;
  readonly group?: string;
}

const SHORTCUTS_EN: readonly ShortcutEntry[] = [
  // Navigation
  {
    keys: '↑ / ↓ / ← / →',
    description: 'Move selection, collapse or expand nodes',
    group: 'Navigation',
  },
  {
    keys: 'Tab / Shift+Tab',
    description: 'Move between fields or commit and advance',
    group: 'Navigation',
  },
  {
    keys: 'Enter / F2',
    description: 'Edit selected value or rename key',
    group: 'Navigation',
  },
  {
    keys: 'Space',
    description: 'Toggle boolean value',
    group: 'Navigation',
  },
  {
    keys: 'Esc',
    description: 'Close overlay, cancel edit, or clear selection',
    group: 'Navigation',
  },

  // Editing
  {
    keys: 'Ctrl/⌘ Z',
    description: 'Undo',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ Shift+Z',
    description: 'Redo',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ D',
    description: 'Duplicate selection',
    group: 'Editing',
  },
  {
    keys: 'Del / Backspace',
    description: 'Delete selection',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ C',
    description: 'Copy selection',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ V',
    description: 'Paste from clipboard',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ Shift+T',
    description: 'JS Transform selected nodes or cells',
    group: 'Editing',
  },
  {
    keys: 'Shift+Alt+F',
    description: 'Format document',
    group: 'Editing',
  },

  // View & Fold
  {
    keys: 'Alt+Click',
    description: 'Recursive fold / unfold subtree',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ +',
    description: 'Zoom in',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ -',
    description: 'Zoom out',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ 0',
    description: 'Reset zoom',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ I',
    description: 'Toggle inspector panel',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ B',
    description: 'Toggle sidebar',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ J',
    description: 'Toggle bottom panel',
    group: 'View & Fold',
  },
  {
    keys: 'Alt+Left / Alt+Right',
    description: 'Decrease or increase matrix columns',
    group: 'View & Fold',
  },

  // Find & Replace
  {
    keys: 'Ctrl/⌘ F',
    description: 'Find keys, values, or JSONPath',
    group: 'Find & Replace',
  },
  {
    keys: 'Ctrl/⌘ H',
    description: 'Find and replace',
    group: 'Find & Replace',
  },
  {
    keys: 'Ctrl/⌘ Shift+D',
    description: 'Dirty-Span Diff',
    group: 'Find & Replace',
  },

  // Files & Workbench
  {
    keys: 'Ctrl/⌘ K / Ctrl/⌘ Shift+P',
    description: 'Open command palette',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ O',
    description: 'Open file',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ S',
    description: 'Save',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Shift+S',
    description: 'Save As',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Alt+N',
    description: 'New tab',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ ,',
    description: 'Open settings',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Shift+X',
    description: 'Plugins',
    group: 'Files & Workbench',
  },
  {
    keys: '?',
    description: 'Show keyboard shortcuts',
    group: 'Files & Workbench',
  },
];

const SHORTCUTS_ZH: readonly ShortcutEntry[] = [
  // 导航
  {
    keys: '↑ / ↓ / ← / →',
    description: '移动选择、折叠或展开节点',
    group: '导航',
  },
  {
    keys: 'Tab / Shift+Tab',
    description: '在字段间切换或提交并前进',
    group: '导航',
  },
  {
    keys: 'Enter / F2',
    description: '编辑选中值或重命名键',
    group: '导航',
  },
  {
    keys: 'Space',
    description: '切换布尔值',
    group: '导航',
  },
  {
    keys: 'Esc',
    description: '关闭浮层、取消编辑或清除选择',
    group: '导航',
  },

  // 编辑
  {
    keys: 'Ctrl/⌘ Z',
    description: '撤销',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ Shift+Z',
    description: '重做',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ D',
    description: '复制选中项',
    group: '编辑',
  },
  {
    keys: 'Del / Backspace',
    description: '删除选中项',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ C',
    description: '复制到剪贴板',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ V',
    description: '从剪贴板粘贴',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ Shift+T',
    description: '对选中节点或单元格执行 JS 变换',
    group: '编辑',
  },
  {
    keys: 'Shift+Alt+F',
    description: '格式化文档',
    group: '编辑',
  },

  // 视图与折叠
  {
    keys: 'Alt+Click',
    description: '递归折叠 / 展开子树',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ +',
    description: '放大',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ -',
    description: '缩小',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ 0',
    description: '重置缩放',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ I',
    description: '切换检查器面板',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ B',
    description: '切换侧边栏',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ J',
    description: '切换底部面板',
    group: '视图与折叠',
  },
  {
    keys: 'Alt+Left / Alt+Right',
    description: '减少或增加矩阵列数',
    group: '视图与折叠',
  },

  // 查找与替换
  {
    keys: 'Ctrl/⌘ F',
    description: '查找键、值或 JSONPath',
    group: '查找与替换',
  },
  {
    keys: 'Ctrl/⌘ H',
    description: '查找并替换',
    group: '查找与替换',
  },
  {
    keys: 'Ctrl/⌘ Shift+D',
    description: 'Dirty-Span 差异对比',
    group: '查找与替换',
  },

  // 文件与工作台
  {
    keys: 'Ctrl/⌘ K / Ctrl/⌘ Shift+P',
    description: '打开命令面板',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ O',
    description: '打开文件',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ S',
    description: '保存',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Shift+S',
    description: '另存为',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Alt+N',
    description: '新建标签页',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ ,',
    description: '打开设置',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Shift+X',
    description: '插件',
    group: '文件与工作台',
  },
  {
    keys: '?',
    description: '显示键盘快捷键',
    group: '文件与工作台',
  },
];

export function getWorkbenchShortcuts(
  locale: string,
): readonly ShortcutEntry[] {
  const isZh = locale.toLowerCase().startsWith('zh');
  return isZh ? SHORTCUTS_ZH : SHORTCUTS_EN;
}
