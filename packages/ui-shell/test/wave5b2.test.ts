import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { FocusStack, effect } from '@typetree/core';
import type {
  ExtensionViewDescriptor,
  ViewContainerDescriptor,
} from '@typetree/plugin-sdk';
import type { WorkbenchTabView } from '../src/contracts.js';
import {
  createUiShellService,
  type UiShellInternalState,
} from '../src/service.js';
import { createThemeService } from '../src/tokens/theme-service.js';
import {
  buildTabContextMenuEntries,
  type TabContextMenuActions,
} from '../src/workbench/tab-context-menu.js';

function createService(): {
  readonly service: ReturnType<typeof createUiShellService>;
  readonly internal: UiShellInternalState;
} {
  const focus = new FocusStack();
  const theme = createThemeService('dark');
  const service = createUiShellService(focus, theme);
  return { service, internal: service.internal };
}

function container(
  id: string,
  location: ViewContainerDescriptor['location'],
  order = 0,
): ViewContainerDescriptor {
  return { id, title: id, icon: 'files', location, order };
}

function view(
  id: string,
  containerId: string,
  order = 0,
): ExtensionViewDescriptor {
  return {
    id,
    containerId,
    title: id,
    order,
    mount() {},
  };
}

function tab(
  id: string,
  overrides: Partial<WorkbenchTabView> = {},
): WorkbenchTabView {
  return {
    id,
    title: id,
    dirty: false,
    isActive: false,
    ...overrides,
  };
}

function readComponent(relativePath: string): string {
  return readFileSync(
    new URL(`../src/${relativePath}`, import.meta.url),
    'utf8',
  );
}

describe('Wave 5B-2 UiShellService persistent pane layout state', () => {
  it('persists collapsed panes, hidden views, and pane weights immutably with validation', () => {
    const { service } = createService();
    const collapsedSnapshots: Readonly<Record<string, boolean>>[] = [];
    const hiddenSnapshots: Readonly<Record<string, boolean>>[] = [];
    const weightSnapshots: Readonly<Record<string, number>>[] = [];
    const stopCollapsed = effect(() => {
      collapsedSnapshots.push(service.collapsedPanes());
    });
    const stopHidden = effect(() => {
      hiddenSnapshots.push(service.hiddenViews());
    });
    const stopWeights = effect(() => {
      weightSnapshots.push(service.paneWeights());
    });

    try {
      expect(service.collapsedPanes()).toEqual({});
      expect(service.hiddenViews()).toEqual({});
      expect(service.paneWeights()).toEqual({});

      service.setPaneCollapsed('explorer.editors', true);
      expect(service.collapsedPanes()).toEqual({ 'explorer.editors': true });
      expect(collapsedSnapshots).toHaveLength(2);

      // Explicit false overrides defaultCollapsed semantics and stays persisted.
      service.setPaneCollapsed('explorer.editors', false);
      expect(service.collapsedPanes()).toEqual({ 'explorer.editors': false });
      service.setPaneCollapsed('explorer.editors', false);
      expect(collapsedSnapshots).toHaveLength(3);

      service.setPaneCollapsed('', true);
      service.setPaneCollapsed('__proto__', true);
      expect(service.collapsedPanes()).toEqual({ 'explorer.editors': false });

      service.setViewHidden('explorer.outline', true);
      expect(service.hiddenViews()).toEqual({ 'explorer.outline': true });
      service.setViewHidden('explorer.outline', false);
      expect(service.hiddenViews()).toEqual({ 'explorer.outline': false });
      service.setViewHidden('   ', true);
      expect(hiddenSnapshots.at(-1)).toEqual({ 'explorer.outline': false });

      service.setPaneWeight('explorer.editors', 240);
      expect(service.paneWeights()).toEqual({ 'explorer.editors': 240 });
      service.setPaneWeight('explorer.editors', 0);
      service.setPaneWeight('explorer.editors', -10);
      service.setPaneWeight('explorer.editors', Number.NaN);
      service.setPaneWeight('explorer.editors', Number.POSITIVE_INFINITY);
      expect(service.paneWeights()).toEqual({ 'explorer.editors': 240 });
      expect(weightSnapshots.at(-1)).toEqual({ 'explorer.editors': 240 });
    } finally {
      stopCollapsed();
      stopHidden();
      stopWeights();
    }
  });

  it('restores all hidden views only in the requested container', () => {
    const { service } = createService();
    service.registerViewContainer(container('left', 'sidebar', 1));
    service.registerViewContainer(container('right', 'secondary', 2));
    service.registerView(view('left.a', 'left', 1));
    service.registerView(view('left.b', 'left', 2));
    service.registerView(view('right.a', 'right', 1));

    service.setViewHidden('left.a', true);
    service.setViewHidden('left.b', true);
    service.setViewHidden('right.a', true);

    service.restoreAllViewsInContainer('left');
    expect(service.hiddenViews()['left.a']).toBe(false);
    expect(service.hiddenViews()['left.b']).toBe(false);
    expect(service.hiddenViews()['right.a']).toBe(true);

    service.restoreAllViewsInContainer('missing');
    expect(service.hiddenViews()['right.a']).toBe(true);
    service.restoreAllViewsInContainer('right');
    expect(service.hiddenViews()['right.a']).toBe(false);
  });

  it('tracks the active secondary container, auto-selects it, and falls back on disposal', () => {
    const { service } = createService();
    expect(service.activeSecondaryContainerId()).toBe('');

    const disposePrimary = service.registerViewContainer(
      container('secondary.primary', 'secondary', 1),
    );
    expect(service.activeSecondaryContainerId()).toBe('secondary.primary');
    const disposeSecondary = service.registerViewContainer(
      container('secondary.secondary', 'secondary', 2),
    );
    expect(service.activeSecondaryContainerId()).toBe('secondary.primary');

    service.setActiveSecondaryContainer('secondary.secondary');
    expect(service.activeSecondaryContainerId()).toBe('secondary.secondary');
    service.setActiveSecondaryContainer('   ');
    expect(service.activeSecondaryContainerId()).toBe('secondary.secondary');

    disposeSecondary();
    expect(service.activeSecondaryContainerId()).toBe('secondary.primary');
    disposePrimary();
    expect(service.activeSecondaryContainerId()).toBe('');
  });

  it('selects the owning secondary container when revealing a secondary view', () => {
    const { service } = createService();
    service.registerViewContainer(container('secondary.a', 'secondary', 1));
    service.registerViewContainer(container('secondary.b', 'secondary', 2));
    service.registerView(view('view.in.b', 'secondary.b', 1));

    service.setActiveSecondaryContainer('secondary.a');
    service.setInspectorOpen(false);
    service.revealView('view.in.b');
    expect(service.activeSecondaryContainerId()).toBe('secondary.b');
    expect(service.inspectorOpen()).toBe(true);
  });
});

describe('Wave 5B-2 buildTabContextMenuEntries', () => {
  const tabOne = tab('tab-1', {
    title: 'alpha.json',
    filePath: '/project/alpha.json',
    dirty: true,
  });
  const tabTwo = tab('tab-2', { title: 'beta.json', dirty: false });
  const tabThree = tab('tab-3', {
    title: 'gamma.json',
    dirty: false,
    isActive: true,
  });
  const tabs = [tabOne, tabTwo, tabThree];

  function fullActions(): {
    readonly actions: Required<
      Pick<
        TabContextMenuActions,
        | 'onSaveTab'
        | 'onCloseTab'
        | 'onCloseOtherTabs'
        | 'onCloseTabsToRight'
        | 'onCloseSavedTabs'
        | 'onCloseAllTabs'
        | 'onDuplicateTab'
        | 'onCopyTabPath'
        | 'onRevealInFolder'
      >
    >;
    readonly mocks: Record<string, ReturnType<typeof vi.fn>>;
  } {
    const mocks = {
      onSaveTab: vi.fn(),
      onCloseTab: vi.fn(),
      onCloseOtherTabs: vi.fn(),
      onCloseTabsToRight: vi.fn(),
      onCloseSavedTabs: vi.fn(),
      onCloseAllTabs: vi.fn(),
      onDuplicateTab: vi.fn(),
      onCopyTabPath: vi.fn(),
      onRevealInFolder: vi.fn(),
    };
    return { actions: mocks, mocks };
  }

  it('builds Save, Close, Close Others, Close to the Right, Close Saved, Copy Path, and Reveal in File Manager entries', () => {
    const { actions, mocks } = fullActions();
    const entries = buildTabContextMenuEntries(tabOne, tabs, actions, true);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));

    expect(byId.get('tt-tab-save')?.label).toBe('Save');
    expect(byId.get('tt-tab-close')?.label).toBe('Close');
    expect(byId.get('tt-tab-close-others')?.label).toBe('Close Others');
    expect(byId.get('tt-tab-close-to-right')?.label).toBe('Close to the Right');
    expect(byId.get('tt-tab-close-saved')?.label).toBe('Close Saved');
    expect(byId.get('tt-tab-copy-path')?.label).toBe('Copy Path');
    expect(byId.get('tt-tab-reveal-in-folder')?.label).toBe(
      'Reveal in File Manager',
    );

    for (const entry of entries) {
      expect(entry.location).toBe('tab/context');
      expect(entry.disabled?.()).toBe(false);
      expect(typeof entry.run).toBe('function');
    }

    byId.get('tt-tab-save')?.run?.();
    byId.get('tt-tab-close')?.run?.();
    byId.get('tt-tab-close-others')?.run?.();
    byId.get('tt-tab-close-to-right')?.run?.();
    byId.get('tt-tab-close-saved')?.run?.();
    byId.get('tt-tab-copy-path')?.run?.();
    byId.get('tt-tab-reveal-in-folder')?.run?.();

    expect(mocks.onSaveTab).toHaveBeenCalledWith('tab-1');
    expect(mocks.onCloseTab).toHaveBeenCalledWith('tab-1');
    expect(mocks.onCloseOtherTabs).toHaveBeenCalledWith('tab-1');
    expect(mocks.onCloseTabsToRight).toHaveBeenCalledWith('tab-1');
    expect(mocks.onCloseSavedTabs).toHaveBeenCalledTimes(1);
    expect(mocks.onCopyTabPath).toHaveBeenCalledWith('tab-1');
    expect(mocks.onRevealInFolder).toHaveBeenCalledWith('tab-1');
  });

  it('localizes labels and disables context-sensitive entries', () => {
    const { actions } = fullActions();
    const lastTab = tabs[2]!;
    const zhTab = { ...lastTab, filePath: '/project/gamma.json' };
    const singleTabEntries = buildTabContextMenuEntries(
      zhTab,
      [zhTab],
      actions,
      false,
    );
    const byId = new Map(singleTabEntries.map((entry) => [entry.id, entry]));
    expect(byId.get('tt-tab-save')?.label).toBe('保存');
    expect(byId.get('tt-tab-close-others')?.label).toBe('关闭其他');
    expect(byId.get('tt-tab-close-to-right')?.label).toBe('关闭右侧');
    expect(byId.get('tt-tab-close-saved')?.label).toBe('关闭已保存');
    expect(byId.get('tt-tab-copy-path')?.label).toBe('复制路径');
    expect(byId.get('tt-tab-reveal-in-folder')?.label).toBe(
      '在文件管理器中显示',
    );

    expect(byId.get('tt-tab-close-others')?.disabled?.()).toBe(true);
    expect(byId.get('tt-tab-close-to-right')?.disabled?.()).toBe(true);
    expect(byId.get('tt-tab-close-saved')?.disabled?.()).toBe(false);

    const rightmost = buildTabContextMenuEntries(lastTab, tabs, actions, true);
    expect(
      rightmost
        .find((entry) => entry.id === 'tt-tab-close-to-right')
        ?.disabled?.(),
    ).toBe(true);

    const allDirty = tabs.map((item) => ({ ...item, dirty: true }));
    const noSaved = buildTabContextMenuEntries(
      allDirty[0]!,
      allDirty,
      actions,
      true,
    );
    expect(
      noSaved.find((entry) => entry.id === 'tt-tab-close-saved')?.disabled?.(),
    ).toBe(true);
  });

  it('shows Reveal in File Manager only when filePath and onRevealInFolder exist', () => {
    const { actions } = fullActions();
    const withoutPath = buildTabContextMenuEntries(
      { ...tabOne, filePath: undefined },
      tabs,
      actions,
      true,
    );
    expect(
      withoutPath.some((entry) => entry.id === 'tt-tab-reveal-in-folder'),
    ).toBe(false);

    const emptyPath = buildTabContextMenuEntries(
      { ...tabOne, filePath: '' },
      tabs,
      actions,
      true,
    );
    expect(
      emptyPath.some((entry) => entry.id === 'tt-tab-reveal-in-folder'),
    ).toBe(false);

    const { onRevealInFolder: _omitted, ...actionsWithoutReveal } = actions;
    const withoutHandler = buildTabContextMenuEntries(
      tabOne,
      tabs,
      actionsWithoutReveal,
      true,
    );
    expect(
      withoutHandler.some((entry) => entry.id === 'tt-tab-reveal-in-folder'),
    ).toBe(false);
  });

  it('supports callback aliases and disables Save/Close when handlers are absent', () => {
    const aliases = {
      onSave: vi.fn(),
      onClose: vi.fn(),
      onCloseOthers: vi.fn(),
      onCloseRightTabs: vi.fn(),
      onCloseSaved: vi.fn(),
      onCopyPath: vi.fn(),
      onRevealInFileManager: vi.fn(),
    };
    const entries = buildTabContextMenuEntries(tabOne, tabs, aliases, true);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    byId.get('tt-tab-save')?.run?.();
    byId.get('tt-tab-close')?.run?.();
    byId.get('tt-tab-close-others')?.run?.();
    byId.get('tt-tab-close-to-right')?.run?.();
    byId.get('tt-tab-close-saved')?.run?.();
    byId.get('tt-tab-copy-path')?.run?.();
    byId.get('tt-tab-reveal-in-folder')?.run?.();
    expect(aliases.onSave).toHaveBeenCalledWith('tab-1');
    expect(aliases.onClose).toHaveBeenCalledWith('tab-1');
    expect(aliases.onCloseOthers).toHaveBeenCalledWith('tab-1');
    expect(aliases.onCloseRightTabs).toHaveBeenCalledWith('tab-1');
    expect(aliases.onCloseSaved).toHaveBeenCalledTimes(1);
    expect(aliases.onCopyPath).toHaveBeenCalledWith('tab-1');
    expect(aliases.onRevealInFileManager).toHaveBeenCalledWith('tab-1');

    const emptyEntries = buildTabContextMenuEntries(tabOne, tabs, {}, true);
    const emptyById = new Map(emptyEntries.map((entry) => [entry.id, entry]));
    expect(emptyById.get('tt-tab-save')?.disabled?.()).toBe(true);
    expect(emptyById.get('tt-tab-close')?.disabled?.()).toBe(true);
    expect(emptyById.get('tt-tab-close-others')?.disabled?.()).toBe(true);
    expect(emptyById.get('tt-tab-close-to-right')?.disabled?.()).toBe(true);
    expect(emptyById.get('tt-tab-close-saved')?.disabled?.()).toBe(true);
  });
});

describe('Wave 5B-2 Svelte surface regressions', () => {
  it('guards TimelinePanel current-entry clicks against triggering Undo', () => {
    const source = readComponent('workbench/TimelinePanel.svelte');
    expect(source).toContain('if (index === current) return;');
    expect(source).not.toContain('onJump?.(item.rev, false, 1)');
    expect(source).toContain('if (item.isCurrent === true) return;');
    expect(source).toContain('baselineLabel?: string;');
    expect(source).toContain('onJumpBaseline?: () => void;');
    expect(source).toContain('onDiffEntry?: (rev: number) => void;');
    expect(source).toContain('item.detail');
    expect(source).toContain('tt-tl-diff');
  });

  it('resolves Commander icons via categoryKey/category including Chinese fallbacks', () => {
    const source = readComponent('overlays/Commander.svelte');
    expect(source).toMatch(/item\.categoryKey\s*\?\?\s*item\.category/);
    const cases: readonly (readonly [string, string])[] = [
      ['文件', 'file'],
      ['编辑', 'edit'],
      ['视图', 'eye'],
      ['工具', 'sliders'],
      ['导航', 'search'],
      ['扩展', 'extensions'],
    ];
    for (const [category, icon] of cases) {
      const pattern = new RegExp(
        `case '${category}':[\\s\\S]*?return '${icon}';`,
      );
      expect(source, `missing Chinese category ${category} -> ${icon}`).toMatch(
        pattern,
      );
    }
    for (const canonical of [
      'tools',
      'workspace',
      'matrix',
      'extensions',
    ]) {
      expect(source).toContain(`case '${canonical}':`);
    }
  });

  it('splits StatusBar error and warning counts with distinct colors', () => {
    const source = readComponent('workbench/StatusBar.svelte');
    expect(source).toContain('errorCount?: number;');
    expect(source).toContain('warningCount?: number;');
    expect(source).toMatch(/errorCount\s*\?\?\s*diagnosticCount/);
    expect(source).toMatch(/warningCount\s*\?\?\s*0/);
    expect(source).toContain('tt-status-diag--warning');
    expect(source).toContain('var(--tt-hue-amber-fg)');
    expect(source).toContain('var(--tt-hue-red-fg)');
    expect(source).toContain('tt-status-diag-warning');
    expect(source).toContain('tt-status-diag-error');
    expect(source).not.toContain(
      "hasDiagnostics ? ' tt-status-diag--error'",
    );
  });

  it('formats Header shortcuts per platform and keeps existing optional props', () => {
    const source = readComponent('workbench/Header.svelte');
    expect(source).toContain('formatShortcutHint');
    expect(source).toContain('⌘');
    expect(source).toContain('Ctrl');
    expect(source).toContain('detectMacPlatform');
    for (const prop of [
      'fileName?: string;',
      'dirty?: boolean;',
      'resolvedTheme?:',
      'onToggleTheme?: () => void;',
      'overflowActions?:',
      'focusStack?: FocusStack;',
    ]) {
      expect(source).toContain(prop);
    }
  });

  it('adds MenuBar mnemonic underlines and Alt+mnemonic handling guarded for editable inputs', () => {
    const source = readComponent('menus/MenuBar.svelte');
    expect(source).toContain('tt-menubar-mnemonic');
    expect(source).toContain('text-decoration: underline;');
    expect(source).toMatch(/ev\.altKey/);
    expect(source).toContain('isEditableEventTarget(ev)');
    expect(source).toContain("window.addEventListener('keydown'");
  });

  it('wires TabBar overflow, active auto-scroll, filePath tooltip, and drag reorder', () => {
    const source = readComponent('workbench/TabBar.svelte');
    expect(source).toContain('ResizeObserver');
    expect(source).toContain("el.addEventListener('scroll'");
    expect(source).toContain("target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })");
    expect(source).toContain("draggable={onReorderTab !== undefined ? 'true' : undefined}");
    expect(source).toContain('onReorderTab');
    expect(source).toContain('tab.filePath ?? tab.title');
    expect(source).toContain('tt-tb-tab--drop-before');
    expect(source).toContain('tt-tb-tab--drop-after');
    expect(source).toContain('All Open Tabs');
  });

  it('opens BreadcrumbBar sibling picker through PortalManager and consumes density tokens', () => {
    const breadcrumbSource = readComponent('workbench/BreadcrumbBar.svelte');
    expect(breadcrumbSource).toContain('onGetSiblings');
    expect(breadcrumbSource).toContain('onSelectSibling');
    expect(breadcrumbSource).toContain('portal.open(');
    expect(breadcrumbSource).toContain('el.scrollLeft = el.scrollWidth;');
    expect(breadcrumbSource).toContain('tt-bc-siblings-popover');

    const tokensCss = readComponent('tokens/tokens.css');
    expect(tokensCss).toContain('--tt-row-height: 21px;');
    expect(tokensCss).toContain("[data-density='compact']");
    expect(tokensCss).toContain("[data-density='comfortable']");
    expect(tokensCss).toContain("[data-density='spacious']");
    expect(tokensCss).toContain('min-height: var(--tt-row-height');
    expect(tokensCss).toContain('.tt-tree-row');
    expect(tokensCss).toContain('.tt-list-row');
    expect(tokensCss).toContain('.tt-tab-row');
    expect(tokensCss).toContain('--tt-window-border-size: 3px;');
    expect(tokensCss).toContain('--tt-window-border:');
  });

  it('implements TypeTree frameless thick outer border and fused window controls', () => {
    const workbenchSource = readComponent('workbench/Workbench.svelte');
    expect(workbenchSource).toContain('tt-workbench--frameless');
    expect(workbenchSource).toContain('tt-workbench--maximized');
    expect(workbenchSource).toContain('var(--tt-window-border-size, 3px) solid var(--tt-window-border)');
    expect(workbenchSource).toContain('overflow: visible;');

    const headerSource = readComponent('workbench/Header.svelte');
    expect(headerSource).toContain('tt-header--frameless');
    expect(headerSource).toContain('tt-header--maximized');
    expect(headerSource).toContain('--tt-win-bleed');
    expect(headerSource).toContain('margin-top: calc(0px - var(--tt-win-bleed, 3px))');
    expect(headerSource).toContain('margin-right: calc(0px - var(--tt-win-bleed, 3px))');
    expect(headerSource).toContain('-webkit-app-region: drag');
    expect(headerSource).toContain('-webkit-app-region: no-drag');
    expect(headerSource).toContain('tt-win-controls');
    expect(headerSource).toContain('data-window-control="minimize"');
    expect(headerSource).toContain('data-window-control="maximize"');
    expect(headerSource).toContain('data-window-control="close"');
    expect(headerSource).toContain('window-minimize');
    expect(headerSource).toContain('window-maximize');
    expect(headerSource).toContain('window-restore');
  });
});
