import type { ExtensionMenuItemDescriptor } from '@typetree/plugin-sdk';
import type { WorkbenchTabView } from '../contracts.js';

export interface TabContextMenuActions {
  readonly onSaveTab?: (tabId: string) => void;
  readonly onSave?: (tabId: string) => void;
  readonly onCloseTab?: (tabId: string) => void;
  readonly onClose?: (tabId: string) => void;
  readonly onCloseOtherTabs?: (tabId: string) => void;
  readonly onCloseOthers?: (tabId: string) => void;
  readonly onCloseOther?: (tabId: string) => void;
  readonly onCloseTabsToRight?: (tabId: string) => void;
  readonly onCloseToRight?: (tabId: string) => void;
  readonly onCloseRightTabs?: (tabId: string) => void;
  readonly onCloseRight?: (tabId: string) => void;
  readonly onCloseSavedTabs?: (tabId?: string) => void;
  readonly onCloseSaved?: (tabId?: string) => void;
  readonly onCloseAllTabs?: () => void;
  readonly onDuplicateTab?: (tabId: string) => void;
  readonly onCopyTabPath?: (tabId: string) => void;
  readonly onCopyPath?: (tabId: string) => void;
  readonly onRevealInFolder?: (tabId: string) => void;
  readonly onRevealInFileManager?: (tabId: string) => void;
}

function resolveSaveAction(
  actions: TabContextMenuActions,
): ((tabId: string) => void) | undefined {
  return actions.onSaveTab ?? actions.onSave;
}

function resolveCloseAction(
  actions: TabContextMenuActions,
): ((tabId: string) => void) | undefined {
  return actions.onCloseTab ?? actions.onClose;
}

function resolveCloseOthersAction(
  actions: TabContextMenuActions,
): ((tabId: string) => void) | undefined {
  return (
    actions.onCloseOtherTabs ?? actions.onCloseOthers ?? actions.onCloseOther
  );
}

function resolveCloseToRightAction(
  actions: TabContextMenuActions,
): ((tabId: string) => void) | undefined {
  return (
    actions.onCloseTabsToRight ??
    actions.onCloseToRight ??
    actions.onCloseRightTabs ??
    actions.onCloseRight
  );
}

function resolveCloseSavedAction(
  actions: TabContextMenuActions,
): ((tabId?: string) => void) | undefined {
  return actions.onCloseSavedTabs ?? actions.onCloseSaved;
}

function resolveCopyPathAction(
  actions: TabContextMenuActions,
): ((tabId: string) => void) | undefined {
  return actions.onCopyTabPath ?? actions.onCopyPath;
}

function resolveRevealAction(
  actions: TabContextMenuActions,
): ((tabId: string) => void) | undefined {
  return actions.onRevealInFolder ?? actions.onRevealInFileManager;
}

export function buildTabContextMenuEntries(
  tab: WorkbenchTabView,
  tabs: readonly WorkbenchTabView[],
  actions: TabContextMenuActions,
  isEn: boolean,
): readonly ExtensionMenuItemDescriptor[] {
  const entries: ExtensionMenuItemDescriptor[] = [];

  const saveAction = resolveSaveAction(actions);
  entries.push({
    id: 'tt-tab-save',
    location: 'tab/context',
    group: '0_save',
    order: 0,
    label: isEn ? 'Save' : '保存',
    icon: 'save',
    disabled: () => saveAction === undefined,
    run: () => {
      saveAction?.(tab.id);
    },
  });

  const closeAction = resolveCloseAction(actions);
  entries.push({
    id: 'tt-tab-close',
    location: 'tab/context',
    group: '1_close',
    order: 0,
    label: isEn ? 'Close' : '关闭',
    icon: 'x',
    disabled: () => closeAction === undefined,
    run: () => {
      closeAction?.(tab.id);
    },
  });

  const closeOthersAction = resolveCloseOthersAction(actions);
  entries.push({
    id: 'tt-tab-close-others',
    location: 'tab/context',
    group: '1_close',
    order: 1,
    label: isEn ? 'Close Others' : '关闭其他',
    icon: 'x',
    disabled: () => closeOthersAction === undefined || tabs.length <= 1,
    run: () => {
      closeOthersAction?.(tab.id);
    },
  });

  const tabIndex = tabs.findIndex((candidate) => candidate.id === tab.id);
  const hasTabsToRight =
    tabIndex >= 0 ? tabIndex < tabs.length - 1 : false;
  const closeToRightAction = resolveCloseToRightAction(actions);
  entries.push({
    id: 'tt-tab-close-to-right',
    location: 'tab/context',
    group: '1_close',
    order: 2,
    label: isEn ? 'Close to the Right' : '关闭右侧',
    icon: 'x',
    disabled: () => closeToRightAction === undefined || !hasTabsToRight,
    run: () => {
      closeToRightAction?.(tab.id);
    },
  });

  const hasSavedTabs = tabs.some((candidate) => candidate.dirty === false);
  const closeSavedAction = resolveCloseSavedAction(actions);
  entries.push({
    id: 'tt-tab-close-saved',
    location: 'tab/context',
    group: '1_close',
    order: 3,
    label: isEn ? 'Close Saved' : '关闭已保存',
    icon: 'trash',
    disabled: () => closeSavedAction === undefined || !hasSavedTabs,
    run: () => {
      closeSavedAction?.();
    },
  });

  entries.push({
    id: 'tt-tab-close-all',
    location: 'tab/context',
    group: '1_close',
    order: 4,
    label: isEn ? 'Close All' : '关闭全部',
    icon: 'trash',
    disabled: () => actions.onCloseAllTabs === undefined || tabs.length === 0,
    run: () => {
      actions.onCloseAllTabs?.();
    },
  });

  if (actions.onDuplicateTab !== undefined) {
    entries.push({
      id: 'tt-tab-duplicate',
      location: 'tab/context',
      group: '2_actions',
      order: 0,
      label: isEn ? 'Duplicate' : '复制标签页',
      icon: 'copy',
      disabled: () => false,
      run: () => {
        actions.onDuplicateTab?.(tab.id);
      },
    });
  }

  const copyPathAction = resolveCopyPathAction(actions);
  entries.push({
    id: 'tt-tab-copy-path',
    location: 'tab/context',
    group: '2_actions',
    order: 1,
    label: isEn ? 'Copy Path' : '复制路径',
    icon: 'clipboard',
    disabled: () => false,
    run: () => {
      if (copyPathAction !== undefined) {
        copyPathAction(tab.id);
        return;
      }
      const value = tab.filePath ?? tab.title;
      const clipboard = (
        globalThis as {
          readonly navigator?: {
            readonly clipboard?: {
              writeText?: (text: string) => Promise<void>;
            };
          };
        }
      ).navigator?.clipboard;
      void clipboard?.writeText?.(value)?.catch(() => {});
    },
  });

  const revealAction = resolveRevealAction(actions);
  if (
    tab.filePath !== undefined &&
    tab.filePath.length > 0 &&
    revealAction !== undefined
  ) {
    entries.push({
      id: 'tt-tab-reveal-in-folder',
      location: 'tab/context',
      group: '2_actions',
      order: 2,
      label: isEn ? 'Reveal in File Manager' : '在文件管理器中显示',
      icon: 'folder-open',
      disabled: () => false,
      run: () => {
        revealAction(tab.id);
      },
    });
  }

  return entries;
}
