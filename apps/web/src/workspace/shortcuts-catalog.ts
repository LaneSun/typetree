import { formatKeyChordForPlatform } from '@typetree/plugin-sdk';
import type { CommandDefinition, KeymapBinding } from '@typetree/plugin-sdk';

export interface ShortcutEntry {
  readonly keys: string;
  readonly description: string;
  readonly group?: string;
}

export interface ShortcutsCatalogOptions {
  readonly bindings?: readonly KeymapBinding[];
  readonly commands?: readonly CommandDefinition[];
  readonly resolveLabel?: (command: CommandDefinition) => string;
  readonly isMac?: boolean;
}

function detectIsMacPlatform(): boolean {
  try {
    const nav = (
      globalThis as {
        readonly navigator?: {
          readonly platform?: string;
          readonly userAgent?: string;
          readonly userAgentData?: { readonly platform?: string };
        };
      }
    ).navigator;
    if (nav === undefined || nav === null) return false;
    const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? '';
    return /mac|iphone|ipad|ipod|darwin/i.test(platform);
  } catch {
    return false;
  }
}

function formatShortcutSegment(segment: string, isMac: boolean): string {
  const trimmed = segment.trim();
  if (trimmed.length === 0) return segment;

  let chord: string | null = null;
  if (trimmed.startsWith('Ctrl/⌘')) {
    const rest = trimmed.slice('Ctrl/⌘'.length).trim();
    chord = rest.length > 0 ? `Mod+${rest}` : 'Mod';
  } else if (/^(Ctrl|Control)\+/i.test(trimmed)) {
    chord = trimmed.replace(/^(Ctrl|Control)\+/i, 'Mod+');
  } else if (/(^|\+)(Ctrl|Control)\+/i.test(trimmed)) {
    chord = trimmed.replace(/(^|\+)(Ctrl|Control)\+/gi, '$1Mod+');
  } else if (trimmed.startsWith('Mod+')) {
    chord = trimmed;
  } else if (trimmed.includes('+') && !trimmed.includes(' ')) {
    chord = trimmed;
  }

  if (chord === null) return segment;
  const formatted = formatKeyChordForPlatform(chord, isMac);
  if (formatted !== chord) return formatted;
  if (chord.startsWith('Mod+')) {
    const rest = chord.slice(4);
    return isMac ? `⌘${rest}` : `Ctrl+${rest}`;
  }
  return formatted;
}

export function formatShortcutForPlatform(
  keys: string,
  isMac: boolean = detectIsMacPlatform(),
): string {
  if (keys.length === 0) return keys;
  return keys
    .split(' / ')
    .map((segment) => formatShortcutSegment(segment, isMac))
    .join(' / ');
}

const ARROW_TOKEN_ALIASES: Readonly<Record<string, string>> = {
  '↑': 'arrowup',
  '↓': 'arrowdown',
  '←': 'arrowleft',
  '→': 'arrowright',
};

function normalizeChordPart(part: string): string[] {
  let normalized = part.trim().toLowerCase();
  if (normalized.length === 0) return [];
  normalized = normalized
    .replace(/ctrl\/⌘/g, 'mod+')
    .replace(/ctrl\/cmd/g, 'mod+')
    .replace(/\s+/g, '');
  const symbol = ARROW_TOKEN_ALIASES[normalized];
  if (symbol !== undefined) return [symbol];

  const rangeMatch = /^mod\+(\d)\.\.(\d)$/.exec(normalized);
  if (rangeMatch !== null) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    const expanded: string[] = [];
    if (Number.isInteger(start) && Number.isInteger(end)) {
      for (let digit = start; digit <= end; digit++) {
        expanded.push(`${digit}+mod`);
      }
    }
    if (expanded.length > 0) return expanded;
  }

  const tokens = normalized
    .split('+')
    .filter((token) => token.length > 0)
    .map((token) => {
      const arrow = ARROW_TOKEN_ALIASES[token];
      if (arrow !== undefined) return arrow;
      if (
        token === 'ctrl' ||
        token === 'control' ||
        token === 'mod' ||
        token === 'cmd' ||
        token === 'command' ||
        token === 'meta'
      ) {
        return 'mod';
      }
      if (token === 'option') return 'alt';
      if (token === 'esc' || token === 'escape') return 'esc';
      if (token === 'del' || token === 'delete') return 'delete';
      return token;
    })
    .sort();
  return [tokens.join('+')];
}

function normalizeChordKeys(chord: string): string[] {
  const result: string[] = [];
  for (const part of chord.split(' / ')) {
    result.push(...normalizeChordPart(part));
  }
  return result;
}

function normalizeChordKey(chord: string): string {
  return normalizeChordKeys(chord).join('/');
}

const STATIC_GESTURE_KEYS: ReadonlySet<string> = new Set([
  '↑ / ↓ / ← / →',
  'Tab / Shift+Tab',
  'Alt+Click',
  'Esc',
  'Ctrl/⌘ 1..9',
  '?',
]);

function getStaticGestureShortcuts(locale: string): readonly ShortcutEntry[] {
  return getWorkbenchShortcuts(locale).filter((entry) =>
    STATIC_GESTURE_KEYS.has(entry.keys),
  );
}

export function buildShortcutsCatalog(
  locale: string,
  options: ShortcutsCatalogOptions = {},
): readonly ShortcutEntry[] {
  const isMac = options.isMac ?? detectIsMacPlatform();
  const isZh = locale.toLowerCase().startsWith('zh');
  const entries: ShortcutEntry[] = [];
  const seenEntries = new Set<string>();

  const pushEntry = (entry: ShortcutEntry): void => {
    const identity = `${entry.description}|${normalizeChordKey(entry.keys)}`;
    if (seenEntries.has(identity)) return;
    seenEntries.add(identity);
    entries.push(entry);
  };

  const hasCommandInputs =
    options.bindings !== undefined && options.commands !== undefined;
  const baseEntries = hasCommandInputs
    ? getStaticGestureShortcuts(locale)
    : getWorkbenchShortcuts(locale);
  const staticGestureSignatures = new Set<string>();
  if (hasCommandInputs) {
    for (const gesture of baseEntries) {
      for (const signature of normalizeChordKeys(gesture.keys)) {
        staticGestureSignatures.add(signature);
      }
    }
  }

  for (const entry of baseEntries) {
    pushEntry({
      ...entry,
      keys: formatShortcutForPlatform(entry.keys, isMac),
    });
  }

  const bindings = options.bindings ?? [];
  const commands = options.commands ?? [];
  if (bindings.length > 0 && commands.length > 0) {
    const commandById = new Map<string, CommandDefinition>();
    for (const command of commands) {
      commandById.set(command.id, command);
    }

    const grouped = new Map<
      string,
      {
        readonly command: CommandDefinition;
        readonly keys: string[];
        readonly seenKeys: Set<string>;
      }
    >();
    const seenCommandKeys = new Set<string>();

    for (const binding of bindings) {
      const command = commandById.get(binding.commandId);
      if (command === undefined) continue;
      if (typeof binding.key !== 'string') continue;
      const rawKey = binding.key.trim();
      if (rawKey.length === 0) continue;
      const signatures = normalizeChordKeys(rawKey).filter(
        (signature) => !staticGestureSignatures.has(signature),
      );
      if (signatures.length === 0) continue;
      const normalizedKey = signatures.join('/');
      const dedupeKey = `${command.id}::${normalizedKey}`;
      if (seenCommandKeys.has(dedupeKey)) continue;
      seenCommandKeys.add(dedupeKey);

      let group = grouped.get(command.id);
      if (group === undefined) {
        group = { command, keys: [], seenKeys: new Set<string>() };
        grouped.set(command.id, group);
      }
      if (group.seenKeys.has(normalizedKey)) continue;
      group.seenKeys.add(normalizedKey);
      group.keys.push(formatShortcutForPlatform(rawKey, isMac));
    }

    for (const group of grouped.values()) {
      const label =
        options.resolveLabel !== undefined
          ? options.resolveLabel(group.command)
          : group.command.titleKey.length > 0
            ? group.command.titleKey
            : group.command.id;
      const category = group.command.category;
      const groupLabel =
        category !== undefined && category.length > 0
          ? category
          : isZh
            ? '插件'
            : 'Plugins';
      pushEntry({
        keys: group.keys.join(' / '),
        description: label,
        group: groupLabel,
      });
    }
  }

  return entries;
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
    description: 'Commit and advance (while editing) / Insert type selector',
    group: 'Navigation',
  },
  {
    keys: 'Enter / F2',
    description: 'Edit selected value, activate widget, or rename key',
    group: 'Navigation',
  },
  {
    keys: 'Space',
    description: 'Toggle boolean value or activate widget',
    group: 'Navigation',
  },
  {
    keys: 'F8 / Shift+F8',
    description: 'Jump to next / previous problem',
    group: 'Navigation',
  },
  {
    keys: 'PageUp / PageDown',
    description: 'Move selection by page',
    group: 'Navigation',
  },
  {
    keys: 'Alt+↑ / Alt+↓',
    description: 'Move item up or down',
    group: 'Navigation',
  },
  {
    keys: 'Ctrl/⌘ A',
    description: 'Select all siblings',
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
    keys: 'Ctrl/⌘ X',
    description: 'Cut selection',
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
    keys: 'Ctrl/⌘ Shift+T',
    description: 'JS expression transform',
    group: 'Editing',
  },
  {
    keys: 'Shift+Alt+F',
    description: 'Format document',
    group: 'Editing',
  },
  {
    keys: 'e / )',
    description: 'Extract in place',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ Shift+C',
    description: 'Copy JSONPath',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ Alt+C',
    description: 'Copy JSON Pointer',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ /',
    description: 'Add / Edit Comment',
    group: 'Editing',
  },
  {
    keys: 'Ctrl/⌘ Shift+/',
    description: 'Add / Edit Inline Comment',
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
    keys: 'Ctrl/⌘ B',
    description: 'Toggle sidebar',
    group: 'View & Fold',
  },
  {
    keys: 'Ctrl/⌘ I',
    description: 'Toggle inspector panel',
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
  {
    keys: 'Alt+Z',
    description: 'Toggle string word wrap',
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
    description: 'Review changes',
    group: 'Find & Replace',
  },
  {
    keys: 'F3 / Shift+F3',
    description: 'Find next / previous match',
    group: 'Find & Replace',
  },

  // Files & Workbench
  {
    keys: 'Ctrl/⌘ K / Ctrl/⌘ Shift+P',
    description: 'Open command palette',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Alt+N',
    description: 'New document',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ O',
    description: 'Open file',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Shift+V',
    description: 'New from clipboard',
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
    keys: 'Ctrl/⌘ ,',
    description: 'Open settings',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Shift+X',
    description: 'Extensions',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ W',
    description: 'Close tab',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ Tab',
    description: 'Switch to next tab',
    group: 'Files & Workbench',
  },
  {
    keys: 'Ctrl/⌘ 1..9',
    description: 'Switch to tab 1–9',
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
    description: '提交并前进（编辑时）/ 插入类型选择器',
    group: '导航',
  },
  {
    keys: 'Enter / F2',
    description: '编辑选中值、激活控件或重命名键',
    group: '导航',
  },
  {
    keys: 'Space',
    description: '切换布尔值或激活控件',
    group: '导航',
  },
  {
    keys: 'F8 / Shift+F8',
    description: '跳到下一个 / 上一个问题',
    group: '导航',
  },
  {
    keys: 'PageUp / PageDown',
    description: '按页移动选择',
    group: '导航',
  },
  {
    keys: 'Alt+↑ / Alt+↓',
    description: '上移或下移项',
    group: '导航',
  },
  {
    keys: 'Ctrl/⌘ A',
    description: '全选同级',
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
    keys: 'Ctrl/⌘ X',
    description: '剪切选中项',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ C',
    description: '复制选中项',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ V',
    description: '从剪贴板粘贴',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ D',
    description: '创建副本',
    group: '编辑',
  },
  {
    keys: 'Del / Backspace',
    description: '删除选中项',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ Shift+T',
    description: 'JS 表达式变换',
    group: '编辑',
  },
  {
    keys: 'Shift+Alt+F',
    description: '格式化文档',
    group: '编辑',
  },
  {
    keys: 'e / )',
    description: '原地展开',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ Shift+C',
    description: '复制 JSONPath',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ Alt+C',
    description: '复制 JSON Pointer',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ /',
    description: '添加或编辑注释',
    group: '编辑',
  },
  {
    keys: 'Ctrl/⌘ Shift+/',
    description: '添加或编辑行内注释',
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
    keys: 'Ctrl/⌘ B',
    description: '切换侧边栏',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ I',
    description: '切换检查器面板',
    group: '视图与折叠',
  },
  {
    keys: 'Ctrl/⌘ J',
    description: '切换底部面板',
    group: '视图与折叠',
  },
  {
    keys: 'Alt+Z',
    description: '切换字符串自动换行',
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
    description: '查看更改',
    group: '查找与替换',
  },
  {
    keys: 'F3 / Shift+F3',
    description: '查找下一个 / 上一个匹配项',
    group: '查找与替换',
  },

  // 文件与工作台
  {
    keys: 'Ctrl/⌘ K / Ctrl/⌘ Shift+P',
    description: '打开命令面板',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Alt+N',
    description: '新建文档',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ O',
    description: '打开文件',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Shift+V',
    description: '从剪贴板新建',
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
    keys: 'Ctrl/⌘ ,',
    description: '打开设置',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Shift+X',
    description: '扩展',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ W',
    description: '关闭标签页',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ Tab',
    description: '切换到下一个标签页',
    group: '文件与工作台',
  },
  {
    keys: 'Ctrl/⌘ 1..9',
    description: '切换到第 1–9 个标签页',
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
