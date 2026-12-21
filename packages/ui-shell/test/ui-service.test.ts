import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Component } from 'svelte';
import { Context } from '@typetree/kernel';
import {
  FacetRegistry,
  FocusStack,
  effect,
  signal,
  type ReadonlySignal,
} from '@typetree/core';
import {
  FacetRegistryKey,
  LEGACY_SIDEBAR_CONTAINER_ID,
  MenuFacet,
  StatusBarFacet,
  ViewContainerFacet,
  ViewFacet,
  createWorkbenchExtensionHost,
  resolveLocalizedText,
  type ExtensionMenuItemDescriptor,
  type ExtensionStatusBarItem,
  type ExtensionViewDescriptor,
  type ViewContainerDescriptor,
  type ViewLocation,
  type WorkbenchExtensionHost,
} from '@typetree/plugin-sdk';
import type {
  InspectorTabDescriptor,
  SidebarPanel,
  StatusBarItem,
} from '../src/contracts.js';
import { createThemeService } from '../src/tokens/theme-service.js';
import {
  BOTTOM_PANEL_DEFAULT_HEIGHT,
  BOTTOM_PANEL_MAX_HEIGHT,
  BOTTOM_PANEL_MIN_HEIGHT,
  DEFAULT_TOAST_DURATION_MS,
  createUiShellService,
  getUiShellInternalState,
} from '../src/service.js';

function createService() {
  const focus = new FocusStack();
  const theme = createThemeService('dark');
  const service = createUiShellService(focus, theme);
  return { focus, theme, service, internal: service.internal };
}

function createHostFixture(): {
  readonly ctx: Context;
  readonly facets: FacetRegistry;
  readonly host: WorkbenchExtensionHost;
} {
  const ctx = new Context('ui-service-host');
  const facets = new FacetRegistry(ctx);
  ctx.provideService(FacetRegistryKey, facets);
  const host = createWorkbenchExtensionHost(ctx);
  return { ctx, facets, host };
}

function containerDescriptor(
  id: string,
  location: ViewLocation,
  order?: number,
): ViewContainerDescriptor {
  return {
    id,
    title: id,
    icon: 'files',
    location,
    ...(order !== undefined ? { order } : {}),
  };
}

function viewDescriptor(
  id: string,
  containerId: string,
  order?: number,
  title = id,
): ExtensionViewDescriptor {
  return {
    id,
    containerId,
    title,
    ...(order !== undefined ? { order } : {}),
    mount() {},
  };
}

function menuDescriptor(
  id: string,
  group = '1_file',
  order?: number,
): ExtensionMenuItemDescriptor {
  return {
    id,
    location: 'menubar/file',
    group,
    label: id,
    ...(order !== undefined ? { order } : {}),
  };
}

function statusDescriptor(
  id: string,
  align: 'left' | 'right',
  order: number,
  text = id,
): StatusBarItem {
  return { id, align, order, text };
}

function viewById(
  views: readonly ExtensionViewDescriptor[],
  id: string,
): ExtensionViewDescriptor {
  const found = views.find((view) => view.id === id);
  if (found === undefined) {
    throw new Error(`View not found: ${id}`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// 1. Registration APIs
// ---------------------------------------------------------------------------

describe('registerViewContainer', () => {
  it('sorts by order + sequence, disposes idempotently, and auto-selects the first sidebar container', () => {
    const { service, internal } = createService();
    expect(getUiShellInternalState(service)).toBe(internal);
    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(service.viewContainers().map((container) => container.id));
    });

    try {
      expect(service.activeActivityId()).toBe(LEGACY_SIDEBAR_CONTAINER_ID);
      expect(LEGACY_SIDEBAR_CONTAINER_ID).toBe('explorer');

      const disposeBottom = service.registerViewContainer(
        containerDescriptor('bottom-dock', 'bottom', 0),
      );
      expect(service.activeActivityId()).toBe('explorer');

      const disposeSide20 = service.registerViewContainer(
        containerDescriptor('side-20', 'sidebar', 20),
      );
      expect(service.activeActivityId()).toBe('side-20');

      const disposeSide5 = service.registerViewContainer(
        containerDescriptor('side-5', 'sidebar', 5),
      );
      const disposeSide5b = service.registerViewContainer(
        containerDescriptor('side-5b', 'sidebar', 5),
      );
      expect(service.activeActivityId()).toBe('side-20');
      expect(service.viewContainers().map((container) => container.id)).toEqual(
        ['bottom-dock', 'side-5', 'side-5b', 'side-20'],
      );
      expect(snapshots.at(-1)).toEqual([
        'bottom-dock',
        'side-5',
        'side-5b',
        'side-20',
      ]);

      disposeSide5();
      expect(service.viewContainers().map((container) => container.id)).toEqual(
        ['bottom-dock', 'side-5b', 'side-20'],
      );
      const snapshotsAfterDispose = snapshots.length;
      disposeSide5();
      expect(snapshots).toHaveLength(snapshotsAfterDispose);
      expect(service.viewContainers().map((container) => container.id)).toEqual(
        ['bottom-dock', 'side-5b', 'side-20'],
      );

      disposeSide5b();
      disposeSide20();
      disposeBottom();
      expect(service.viewContainers()).toEqual([]);
      expect(snapshots.at(-1)).toEqual([]);
    } finally {
      stop();
    }
  });
});

describe('registerView', () => {
  it('sorts by order + sequence, disposes idempotently, and manages activeBottomViewId fallback', () => {
    const { service } = createService();
    service.registerViewContainer(containerDescriptor('dock', 'bottom', 1));
    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(service.views().map((view) => view.id));
    });

    try {
      const disposeMain = service.registerView(
        viewDescriptor('main-view', 'main', 5),
      );
      expect(service.activeBottomViewId()).toBe('');

      const disposeBottomTwo = service.registerView(
        viewDescriptor('bottom-two', 'dock', 20),
      );
      expect(service.activeBottomViewId()).toBe('bottom-two');

      const disposeDirect = service.registerView(
        viewDescriptor('direct-bottom', 'bottom', 10),
      );
      expect(service.activeBottomViewId()).toBe('bottom-two');

      const disposeTie = service.registerView(
        viewDescriptor('tie-bottom', 'bottom', 10),
      );
      expect(service.views().map((view) => view.id)).toEqual([
        'main-view',
        'direct-bottom',
        'tie-bottom',
        'bottom-two',
      ]);
      expect(snapshots.at(-1)).toEqual([
        'main-view',
        'direct-bottom',
        'tie-bottom',
        'bottom-two',
      ]);

      disposeBottomTwo();
      expect(service.views().map((view) => view.id)).toEqual([
        'main-view',
        'direct-bottom',
        'tie-bottom',
      ]);
      expect(service.activeBottomViewId()).toBe('direct-bottom');

      const snapshotsAfterDispose = snapshots.length;
      disposeBottomTwo();
      expect(snapshots).toHaveLength(snapshotsAfterDispose);
      expect(service.activeBottomViewId()).toBe('direct-bottom');

      disposeDirect();
      expect(service.activeBottomViewId()).toBe('tie-bottom');
      disposeTie();
      expect(service.activeBottomViewId()).toBe('');
      disposeMain();
      expect(service.views()).toEqual([]);
      expect(service.activeBottomViewId()).toBe('');

      const snapshotsAfterMainDispose = snapshots.length;
      disposeMain();
      expect(snapshots).toHaveLength(snapshotsAfterMainDispose);
    } finally {
      stop();
    }
  });
});

describe('registerMenuItem', () => {
  it('registers into menuRegistry, reflects in menuItems, and disposes idempotently', () => {
    const { service, internal } = createService();
    const desc = menuDescriptor('menu-one', '1_file', 5);
    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(service.menuItems().map((item) => item.id));
    });

    try {
      expect(snapshots).toEqual([[]]);
      const dispose = service.registerMenuItem(desc);

      expect(service.menuItems()).toEqual([desc]);
      expect(internal.menuItems()).toEqual([desc]);
      expect(service.menuRegistry.getForLocation('menubar/file')).toEqual([
        desc,
      ]);
      const resolved = service.menuRegistry.resolve('menubar/file');
      expect(resolved).toHaveLength(1);
      expect(resolved[0]?.kind).toBe('item');
      expect(snapshots.at(-1)).toEqual(['menu-one']);

      dispose();
      expect(service.menuItems()).toEqual([]);
      expect(internal.menuItems()).toEqual([]);
      expect(service.menuRegistry.getForLocation('menubar/file')).toEqual([]);
      expect(service.menuRegistry.resolve('menubar/file')).toEqual([]);

      const snapshotsAfterDispose = snapshots.length;
      dispose();
      expect(snapshots).toHaveLength(snapshotsAfterDispose);
      expect(service.menuItems()).toEqual([]);
    } finally {
      stop();
    }
  });
});

describe('registerSidebarPanel backward compatibility', () => {
  it('mirrors panels into legacy state and explorer views with stable identity, precedence, and dual cleanup', () => {
    const { service, internal } = createService();
    expect(service.views()).toEqual([]);

    const panelOutline: SidebarPanel = {
      id: 'outline',
      title: 'Outline',
      order: 1,
    };
    const panelFiles: SidebarPanel = {
      id: 'files',
      title: 'Files',
      icon: 'files',
      grow: true,
      order: 5,
    };

    const disposeOutline = service.registerSidebarPanel(panelOutline);
    const disposeFiles = service.registerSidebarPanel(panelFiles);

    expect(internal.sidebarPanels().map((panel) => panel.id)).toEqual([
      'outline',
      'files',
    ]);
    const initialViews = service.views();
    expect(initialViews.map((view) => view.id)).toEqual(['outline', 'files']);

    const adaptedFiles = viewById(initialViews, 'files');
    const adaptedOutline = viewById(initialViews, 'outline');
    expect(adaptedFiles.containerId).toBe(LEGACY_SIDEBAR_CONTAINER_ID);
    expect(adaptedFiles.containerId).toBe('explorer');
    expect(adaptedFiles.title).toBe('Files');
    expect(adaptedFiles.icon).toBe('files');
    expect(adaptedFiles.order).toBe(5);
    expect(adaptedFiles.collapsible).toBe(true);
    expect(adaptedOutline.containerId).toBe('explorer');

    const disposeUnrelated = service.registerView(
      viewDescriptor('main-view', 'main', 1),
    );
    expect(viewById(service.views(), 'files')).toBe(adaptedFiles);
    expect(viewById(service.views(), 'outline')).toBe(adaptedOutline);
    expect(service.views().map((view) => view.id)).toContain('main-view');

    const explicitFiles = viewDescriptor('files', 'main', 0, 'Explicit Files');
    const disposeExplicit = service.registerView(explicitFiles);
    const withExplicit = service.views();
    expect(withExplicit.filter((view) => view.id === 'files')).toHaveLength(1);
    expect(viewById(withExplicit, 'files')).toBe(explicitFiles);
    expect(viewById(withExplicit, 'files').title).toBe('Explicit Files');
    expect(viewById(withExplicit, 'files').containerId).toBe('main');
    expect(internal.sidebarPanels().some((panel) => panel.id === 'files')).toBe(
      true,
    );

    disposeExplicit();
    expect(viewById(service.views(), 'files')).toBe(adaptedFiles);

    disposeFiles();
    expect(internal.sidebarPanels().map((panel) => panel.id)).toEqual([
      'outline',
    ]);
    expect(service.views().some((view) => view.id === 'files')).toBe(false);

    disposeFiles();
    expect(internal.sidebarPanels().map((panel) => panel.id)).toEqual([
      'outline',
    ]);
    expect(service.views().some((view) => view.id === 'files')).toBe(false);

    disposeOutline();
    disposeUnrelated();
    expect(internal.sidebarPanels()).toEqual([]);
    expect(service.views()).toEqual([]);
  });
});

describe('dynamic LocalizedText titles', () => {
  it('resolves dynamic () => string titles across containers, views, sidebar panels, and inspector tabs without re-registration', () => {
    const { service, internal } = createService();
    let locale: 'en' | 'zh-CN' = 'en';

    const containerTitle = () =>
      locale === 'zh-CN' ? '资源管理器' : 'Explorer';
    const viewTitle = () => (locale === 'zh-CN' ? '文件列表' : 'Files');
    const panelTitle = () => (locale === 'zh-CN' ? '大纲' : 'Outline');
    const inspectorTitle = () =>
      locale === 'zh-CN' ? '检查器' : 'Inspector';

    const container: ViewContainerDescriptor = {
      id: 'localized.container',
      title: containerTitle,
      icon: 'files',
      location: 'sidebar',
      order: 1,
    };
    const view: ExtensionViewDescriptor = {
      id: 'localized.view',
      containerId: container.id,
      title: viewTitle,
      order: 1,
      mount() {},
    };
    const panel: SidebarPanel = {
      id: 'localized.panel',
      title: panelTitle,
      order: 2,
    };
    const tab: InspectorTabDescriptor = {
      id: 'localized.tab',
      title: inspectorTitle,
      mount() {},
    };

    const disposeContainer = service.registerViewContainer(container);
    const disposeView = service.registerView(view);
    const disposePanel = service.registerSidebarPanel(panel);
    const disposeTab = service.registerInspectorTab(tab);

    try {
      const initialContainer = service.viewContainers()[0];
      const initialView = viewById(service.views(), 'localized.view');
      const initialAdaptedPanel = viewById(service.views(), 'localized.panel');
      const initialLegacyPanel = internal.sidebarPanels()[0];
      const initialTab = internal.inspectorTabs()[0];
      expect(initialContainer?.id).toBe('localized.container');
      expect(initialView.id).toBe('localized.view');
      expect(initialAdaptedPanel.containerId).toBe('explorer');
      expect(initialAdaptedPanel.title).toBe(panelTitle);
      expect(initialLegacyPanel?.title).toBe(panelTitle);
      expect(initialTab?.id).toBe('localized.tab');
      expect(initialContainer?.title).toBe(containerTitle);
      expect(initialView.title).toBe(viewTitle);
      expect(initialTab?.title).toBe(inspectorTitle);

      expect(resolveLocalizedText(initialContainer!.title)).toBe('Explorer');
      expect(resolveLocalizedText(initialView.title)).toBe('Files');
      expect(resolveLocalizedText(initialAdaptedPanel.title)).toBe('Outline');
      expect(resolveLocalizedText(initialTab!.title)).toBe('Inspector');

      locale = 'zh-CN';
      const zhContainer = service.viewContainers()[0];
      const zhView = viewById(service.views(), 'localized.view');
      const zhAdaptedPanel = viewById(service.views(), 'localized.panel');
      const zhLegacyPanel = internal.sidebarPanels()[0];
      const zhTab = internal.inspectorTabs()[0];
      expect(zhContainer).toBe(initialContainer);
      expect(zhView).toBe(initialView);
      expect(zhAdaptedPanel).toBe(initialAdaptedPanel);
      expect(zhLegacyPanel).toBe(initialLegacyPanel);
      expect(zhTab).toBe(initialTab);
      expect(zhAdaptedPanel.title).toBe(panelTitle);

      expect(resolveLocalizedText(zhContainer!.title)).toBe('资源管理器');
      expect(resolveLocalizedText(zhView.title)).toBe('文件列表');
      expect(resolveLocalizedText(zhAdaptedPanel.title)).toBe('大纲');
      expect(resolveLocalizedText(zhTab!.title)).toBe('检查器');
    } finally {
      disposeTab();
      disposePanel();
      disposeView();
      disposeContainer();
      internal.dispose();
    }
  });
});

describe('updateStatusItem', () => {
  it('merges text, hue, icon, title, and order reactively and safely ignores unknown ids', () => {
    const { service, internal } = createService();
    const itemA: StatusBarItem = {
      id: 'a',
      align: 'left',
      order: 20,
      text: 'Alpha',
      hue: 'neutral',
      icon: 'info',
      title: 'A title',
    };
    const itemB: StatusBarItem = {
      id: 'b',
      align: 'right',
      order: 10,
      text: 'Beta',
    };
    const disposeA = service.registerStatusItem(itemA);
    const disposeB = service.registerStatusItem(itemB);

    expect(internal.statusItems().map((item) => item.id)).toEqual(['b', 'a']);

    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(
        internal.statusItems().map(
          (item) =>
            `${item.id}|${item.order ?? 0}|${item.text}|${item.hue ?? ''}|${item.icon ?? ''}|${item.title ?? ''}|${item.align}`,
        ),
      );
    });

    try {
      expect(snapshots.at(-1)).toEqual([
        'b|10|Beta||||right',
        'a|20|Alpha|neutral|info|A title|left',
      ]);

      service.updateStatusItem('a', {
        text: 'Alpha Updated',
        hue: 'red',
        icon: 'alert',
        title: 'Updated title',
        order: 1,
      });
      expect(internal.statusItems().map((item) => item.id)).toEqual(['a', 'b']);
      const updatedA = internal.statusItems()[0];
      expect(updatedA).toMatchObject({
        id: 'a',
        align: 'left',
        order: 1,
        text: 'Alpha Updated',
        hue: 'red',
        icon: 'alert',
        title: 'Updated title',
      });
      expect(snapshots.at(-1)).toEqual([
        'a|1|Alpha Updated|red|alert|Updated title|left',
        'b|10|Beta||||right',
      ]);

      service.updateStatusItem('b', { text: 'Beta Updated' });
      expect(internal.statusItems()[1]).toEqual({
        id: 'b',
        align: 'right',
        order: 10,
        text: 'Beta Updated',
      });

      service.updateStatusItem('a', { icon: undefined, title: undefined });
      const clearedA = internal.statusItems()[0];
      expect(clearedA).toBeDefined();
      if (clearedA !== undefined) {
        expect('icon' in clearedA).toBe(false);
        expect('title' in clearedA).toBe(false);
        expect(clearedA.hue).toBe('red');
        expect(clearedA.text).toBe('Alpha Updated');
      }

      const snapshotsBeforeUnknown = snapshots.length;
      const itemsBeforeUnknown = internal.statusItems();
      expect(() =>
        service.updateStatusItem('missing', { text: 'Nope' }),
      ).not.toThrow();
      expect(internal.statusItems()).toEqual(itemsBeforeUnknown);
      expect(snapshots).toHaveLength(snapshotsBeforeUnknown);
    } finally {
      stop();
      disposeA();
      disposeB();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Activity and bottom panel state
// ---------------------------------------------------------------------------

describe('selectActivity and setActiveActivityId', () => {
  it('implements VSCode-style toggle collapse and re-open semantics', () => {
    const { service } = createService();
    expect(service.sidebarOpen()).toBe(true);
    expect(service.activeActivityId()).toBe(LEGACY_SIDEBAR_CONTAINER_ID);

    service.setActiveActivityId('');
    expect(service.activeActivityId()).toBe('explorer');

    service.setActiveActivityId('alpha');
    expect(service.activeActivityId()).toBe('alpha');
    expect(service.sidebarOpen()).toBe(true);

    service.setSidebarOpen(false);
    service.setActiveActivityId('beta');
    expect(service.activeActivityId()).toBe('beta');
    expect(service.sidebarOpen()).toBe(false);

    service.selectActivity('');
    expect(service.activeActivityId()).toBe('beta');
    expect(service.sidebarOpen()).toBe(false);

    // Selecting an inactive activity while closed opens the sidebar.
    service.selectActivity('gamma');
    expect(service.activeActivityId()).toBe('gamma');
    expect(service.sidebarOpen()).toBe(true);

    // Clicking the already-active activity while open collapses the sidebar.
    service.selectActivity('gamma');
    expect(service.activeActivityId()).toBe('gamma');
    expect(service.sidebarOpen()).toBe(false);

    // Clicking the already-active activity while closed re-opens the sidebar.
    service.selectActivity('gamma');
    expect(service.activeActivityId()).toBe('gamma');
    expect(service.sidebarOpen()).toBe(true);

    // Switching to another activity keeps the sidebar open.
    service.selectActivity('delta');
    expect(service.activeActivityId()).toBe('delta');
    expect(service.sidebarOpen()).toBe(true);
  });
});

describe('bottom panel state', () => {
  it('toggles open/maximized, clamps height, and guards active bottom view ids', () => {
    const { service } = createService();
    expect(service.bottomPanelOpen()).toBe(false);
    expect(service.bottomPanelHeight()).toBe(BOTTOM_PANEL_DEFAULT_HEIGHT);
    expect(service.bottomPanelMaximized()).toBe(false);
    expect(service.activeBottomViewId()).toBe('');
    expect(BOTTOM_PANEL_MIN_HEIGHT).toBe(100);
    expect(BOTTOM_PANEL_MAX_HEIGHT).toBe(600);

    service.setBottomPanelOpen(true);
    expect(service.bottomPanelOpen()).toBe(true);
    service.toggleBottomPanel();
    expect(service.bottomPanelOpen()).toBe(false);
    service.toggleBottomPanel();
    expect(service.bottomPanelOpen()).toBe(true);

    service.setBottomPanelHeight(BOTTOM_PANEL_MIN_HEIGHT - 50);
    expect(service.bottomPanelHeight()).toBe(BOTTOM_PANEL_MIN_HEIGHT);
    service.setBottomPanelHeight(BOTTOM_PANEL_MAX_HEIGHT + 50);
    expect(service.bottomPanelHeight()).toBe(BOTTOM_PANEL_MAX_HEIGHT);
    service.setBottomPanelHeight(BOTTOM_PANEL_MIN_HEIGHT);
    expect(service.bottomPanelHeight()).toBe(BOTTOM_PANEL_MIN_HEIGHT);
    service.setBottomPanelHeight(BOTTOM_PANEL_MAX_HEIGHT);
    expect(service.bottomPanelHeight()).toBe(BOTTOM_PANEL_MAX_HEIGHT);
    service.setBottomPanelHeight(250.6);
    expect(service.bottomPanelHeight()).toBe(251);
    service.setBottomPanelHeight(Number.NaN);
    expect(service.bottomPanelHeight()).toBe(251);
    service.setBottomPanelHeight(Number.POSITIVE_INFINITY);
    expect(service.bottomPanelHeight()).toBe(251);
    service.setBottomPanelHeight(-100);
    expect(service.bottomPanelHeight()).toBe(BOTTOM_PANEL_MIN_HEIGHT);

    service.setBottomPanelMaximized(true);
    expect(service.bottomPanelMaximized()).toBe(true);
    service.toggleBottomPanelMaximized();
    expect(service.bottomPanelMaximized()).toBe(false);
    service.toggleBottomPanelMaximized();
    expect(service.bottomPanelMaximized()).toBe(true);
    service.setBottomPanelMaximized(false);
    expect(service.bottomPanelMaximized()).toBe(false);

    service.setActiveBottomViewId('');
    expect(service.activeBottomViewId()).toBe('');
    service.setActiveBottomViewId('view-bottom');
    expect(service.activeBottomViewId()).toBe('view-bottom');
    service.setActiveBottomViewId('');
    expect(service.activeBottomViewId()).toBe('view-bottom');
  });
});

// ---------------------------------------------------------------------------
// 3. revealView and onRevealView
// ---------------------------------------------------------------------------

describe('revealView', () => {
  it('reveals sidebar, bottom, secondary, inspector, and legacy tab targets into their zones', () => {
    const { service, internal } = createService();
    service.registerViewContainer(containerDescriptor('left', 'sidebar', 1));
    service.registerViewContainer(containerDescriptor('right', 'secondary', 2));
    service.registerViewContainer(containerDescriptor('dock', 'bottom', 3));
    service.registerView(viewDescriptor('left.view', 'left', 1));
    service.registerView(viewDescriptor('right.view', 'right', 2));
    service.registerView(viewDescriptor('inspector.view', 'inspector', 3));
    service.registerView(viewDescriptor('dock.view', 'dock', 4));
    service.registerView(viewDescriptor('bottom.direct', 'bottom', 5));
    service.registerInspectorTab({
      id: 'legacy.tab',
      title: 'Legacy',
      mount() {},
    });

    service.setSidebarOpen(false);
    service.setActiveActivityId('other');
    service.revealView('left.view');
    expect(service.activeActivityId()).toBe('left');
    expect(service.sidebarOpen()).toBe(true);
    expect(service.lastRevealedViewId()).toBe('left.view');

    service.setBottomPanelOpen(false);
    service.setActiveBottomViewId('other-bottom');
    service.revealView('dock.view');
    expect(service.activeBottomViewId()).toBe('dock.view');
    expect(service.bottomPanelOpen()).toBe(true);
    expect(service.lastRevealedViewId()).toBe('dock.view');

    service.setBottomPanelOpen(false);
    service.revealView('bottom.direct');
    expect(service.activeBottomViewId()).toBe('bottom.direct');
    expect(service.bottomPanelOpen()).toBe(true);

    service.setInspectorOpen(false);
    service.revealView('right.view');
    expect(service.inspectorOpen()).toBe(true);
    expect(service.activeActivityId()).toBe('left');
    expect(service.lastRevealedViewId()).toBe('right.view');

    service.setInspectorOpen(false);
    service.revealView('inspector.view');
    expect(service.inspectorOpen()).toBe(true);

    service.setInspectorOpen(false);
    service.setInspectorActiveTab('inspector');
    service.revealView('legacy.tab');
    expect(service.inspectorActiveTab()).toBe('legacy.tab');
    expect(service.inspectorOpen()).toBe(true);
    expect(service.lastRevealedViewId()).toBe('legacy.tab');

    internal.dispose();
  });

  it('reveals view containers by id into their corresponding zone', () => {
    const { service, internal } = createService();
    service.registerViewContainer(containerDescriptor('left', 'sidebar', 1));
    service.registerViewContainer(containerDescriptor('right', 'secondary', 2));
    service.registerViewContainer(containerDescriptor('dock', 'bottom', 3));

    service.setSidebarOpen(false);
    service.setActiveActivityId('other');
    service.revealView('left');
    expect(service.activeActivityId()).toBe('left');
    expect(service.sidebarOpen()).toBe(true);
    expect(service.lastRevealedViewId()).toBe('left');

    service.setInspectorOpen(false);
    service.revealView('right');
    expect(service.inspectorOpen()).toBe(true);
    expect(service.lastRevealedViewId()).toBe('right');

    service.setBottomPanelOpen(false);
    service.revealView('dock');
    expect(service.bottomPanelOpen()).toBe(true);
    expect(service.lastRevealedViewId()).toBe('dock');

    internal.dispose();
  });

  it('updates lastRevealedViewId, notifies listeners with idempotent disposal and a re-entrancy guard', () => {
    const { service, internal } = createService();
    service.registerViewContainer(containerDescriptor('left', 'sidebar', 1));
    service.registerViewContainer(containerDescriptor('dock', 'bottom', 2));
    service.registerView(viewDescriptor('left.view', 'left', 1));
    service.registerView(viewDescriptor('dock.view', 'dock', 2));

    const calls: string[] = [];
    const disposeFirst = service.onRevealView((id) => {
      calls.push(`first:${id}`);
    });
    const disposeSecond = service.onRevealView((id) => {
      calls.push(`second:${id}`);
    });

    service.revealView('left.view');
    expect(calls).toEqual(['first:left.view', 'second:left.view']);
    expect(service.lastRevealedViewId()).toBe('left.view');

    disposeFirst();
    disposeFirst();
    service.revealView('dock.view');
    expect(calls).toEqual([
      'first:left.view',
      'second:left.view',
      'second:dock.view',
    ]);
    expect(service.lastRevealedViewId()).toBe('dock.view');

    service.revealView('unknown-view');
    expect(calls).toEqual([
      'first:left.view',
      'second:left.view',
      'second:dock.view',
      'second:unknown-view',
    ]);
    expect(service.lastRevealedViewId()).toBe('unknown-view');

    disposeSecond();
    disposeSecond();
    const callsBeforeNoListener = calls.length;
    service.revealView('dock');
    expect(service.lastRevealedViewId()).toBe('dock');
    expect(calls).toHaveLength(callsBeforeNoListener);

    const reentrantCalls: string[] = [];
    const disposeOuter = service.onRevealView((id) => {
      reentrantCalls.push(`outer:${id}`);
      service.revealView('inner-reentrant');
    });
    const disposePeer = service.onRevealView((id) => {
      reentrantCalls.push(`peer:${id}`);
    });
    service.revealView('left.view');
    expect(reentrantCalls).toEqual(['outer:left.view', 'peer:left.view']);
    expect(service.lastRevealedViewId()).toBe('left.view');
    expect(calls).toHaveLength(callsBeforeNoListener);
    disposeOuter();
    disposePeer();

    const lastBeforeInvalid = service.lastRevealedViewId();
    service.revealView('');
    service.revealView('   ');
    expect(service.lastRevealedViewId()).toBe(lastBeforeInvalid);
    expect(calls).toHaveLength(callsBeforeNoListener);

    internal.dispose();
  });
});

// ---------------------------------------------------------------------------
// 4. Extension host attachment
// ---------------------------------------------------------------------------

describe('attachExtensionHost', () => {
  it('reactively merges ViewContainerFacet, ViewFacet, MenuFacet, and StatusBarFacet items', () => {
    const { service, internal } = createService();
    const { facets, host } = createHostFixture();
    const detach = service.attachExtensionHost(host);
    const containerSnapshots: string[][] = [];
    const viewSnapshots: string[][] = [];
    const menuSnapshots: string[][] = [];
    const statusSnapshots: string[][] = [];
    const stopContainers = effect(() => {
      containerSnapshots.push(
        service.viewContainers().map((container) => container.id),
      );
    });
    const stopViews = effect(() => {
      viewSnapshots.push(service.views().map((view) => view.id));
    });
    const stopMenus = effect(() => {
      menuSnapshots.push(service.menuItems().map((item) => item.id));
    });
    const stopStatuses = effect(() => {
      statusSnapshots.push(internal.statusItems().map((item) => item.id));
    });

    try {
      expect(containerSnapshots.at(-1)).toEqual([]);
      expect(viewSnapshots.at(-1)).toEqual([]);
      expect(menuSnapshots.at(-1)).toEqual([]);
      expect(statusSnapshots.at(-1)).toEqual([]);

      const hostContainer = containerDescriptor('host-container', 'sidebar', 10);
      const hostView = viewDescriptor('host-view', 'host-container', 10);
      const hostMenu = menuDescriptor('host-menu', '1_file', 10);
      const hostStatus: ExtensionStatusBarItem = {
        id: 'host-status',
        align: 'left',
        order: 10,
        text: 'Host status',
      };

      const disposeContainer = facets.register(
        ViewContainerFacet,
        hostContainer,
      );
      const disposeView = facets.register(ViewFacet, hostView);
      const disposeMenu = facets.register(MenuFacet, hostMenu);
      const disposeStatus = facets.register(StatusBarFacet, hostStatus);

      expect(service.viewContainers()).toEqual([hostContainer]);
      expect(service.views()).toEqual([hostView]);
      expect(service.menuItems()).toEqual([hostMenu]);
      expect(internal.statusItems()).toEqual([hostStatus]);
      expect(containerSnapshots.at(-1)).toEqual(['host-container']);
      expect(viewSnapshots.at(-1)).toEqual(['host-view']);
      expect(menuSnapshots.at(-1)).toEqual(['host-menu']);
      expect(statusSnapshots.at(-1)).toEqual(['host-status']);

      disposeContainer();
      disposeView();
      disposeMenu();
      disposeStatus();

      expect(service.viewContainers()).toEqual([]);
      expect(service.views()).toEqual([]);
      expect(service.menuItems()).toEqual([]);
      expect(internal.statusItems()).toEqual([]);
      expect(containerSnapshots.at(-1)).toEqual([]);
      expect(viewSnapshots.at(-1)).toEqual([]);
      expect(menuSnapshots.at(-1)).toEqual([]);
      expect(statusSnapshots.at(-1)).toEqual([]);
    } finally {
      stopContainers();
      stopViews();
      stopMenus();
      stopStatuses();
      detach();
      host.dispose();
    }
  });

  it('deduplicates entries registered both locally and on the host, bridges revealView, and detaches cleanly', () => {
    const { service, internal } = createService();
    const { facets, host } = createHostFixture();
    const detach = service.attachExtensionHost(host);
    expect(host.revealListenerCount).toBe(1);

    const localContainer = {
      ...containerDescriptor('shared-container', 'sidebar', 5),
      title: 'Local Container',
    };
    const localView = {
      ...viewDescriptor('shared-view', 'shared-container', 5),
      title: 'Local View',
    };
    const localMenu = {
      ...menuDescriptor('shared-menu', '1_file', 5),
      label: 'Local Menu',
    };
    const localStatus: StatusBarItem = {
      id: 'shared-status',
      align: 'right',
      order: 5,
      text: 'Local status',
    };
    const disposeLocalContainer = service.registerViewContainer(localContainer);
    const disposeLocalView = service.registerView(localView);
    const disposeLocalMenu = service.registerMenuItem(localMenu);
    const disposeLocalStatus = service.registerStatusItem(localStatus);

    const hostContainer = {
      ...containerDescriptor('shared-container', 'sidebar', 4),
      title: 'Host Container',
    };
    const hostView = {
      ...viewDescriptor('shared-view', 'host-container', 4),
      title: 'Host View',
    };
    const hostMenu = {
      ...menuDescriptor('shared-menu', '1_file', 4),
      label: 'Host Menu',
    };
    const hostStatus: ExtensionStatusBarItem = {
      id: 'shared-status',
      align: 'left',
      order: 4,
      text: 'Host status',
    };
    const disposeHostContainer = facets.register(
      ViewContainerFacet,
      hostContainer,
    );
    const disposeHostView = facets.register(ViewFacet, hostView);
    const disposeHostMenu = facets.register(MenuFacet, hostMenu);
    const disposeHostStatus = facets.register(StatusBarFacet, hostStatus);

    expect(
      service.viewContainers().filter((item) => item.id === 'shared-container'),
    ).toHaveLength(1);
    expect(
      service.viewContainers().find((item) => item.id === 'shared-container'),
    ).toBe(localContainer);
    expect(
      service.views().filter((item) => item.id === 'shared-view'),
    ).toHaveLength(1);
    expect(service.views().find((item) => item.id === 'shared-view')).toBe(
      localView,
    );
    expect(
      service.menuItems().filter((item) => item.id === 'shared-menu'),
    ).toHaveLength(1);
    expect(service.menuItems().find((item) => item.id === 'shared-menu')).toBe(
      hostMenu,
    );
    expect(
      internal.statusItems().filter((item) => item.id === 'shared-status'),
    ).toHaveLength(1);
    expect(
      internal.statusItems().find((item) => item.id === 'shared-status'),
    ).toBe(localStatus);

    const disposeRevealContainer = service.registerViewContainer(
      containerDescriptor('reveal-side', 'sidebar', 1),
    );
    const disposeRevealView = service.registerView(
      viewDescriptor('reveal-view', 'reveal-side', 1),
    );
    service.setSidebarOpen(false);
    service.setActiveActivityId('somewhere');
    expect(service.lastRevealedViewId()).toBeNull();

    host.revealView('reveal-view');
    expect(host.lastRevealedViewId()).toBe('reveal-view');
    expect(service.lastRevealedViewId()).toBe('reveal-view');
    expect(service.activeActivityId()).toBe('reveal-side');
    expect(service.sidebarOpen()).toBe(true);

    detach();
    expect(host.revealListenerCount).toBe(0);
    expect(
      service.viewContainers().find((item) => item.id === 'shared-container'),
    ).toBe(localContainer);
    expect(service.views().find((item) => item.id === 'shared-view')).toBe(
      localView,
    );
    expect(service.menuItems().find((item) => item.id === 'shared-menu')).toBe(
      localMenu,
    );
    expect(
      internal.statusItems().find((item) => item.id === 'shared-status'),
    ).toBe(localStatus);

    const lastBeforeDetachedReveal = service.lastRevealedViewId();
    host.revealView('after-detach');
    expect(service.lastRevealedViewId()).toBe(lastBeforeDetachedReveal);

    const listenersAfterDetach = host.revealListenerCount;
    detach();
    expect(host.revealListenerCount).toBe(listenersAfterDetach);

    disposeLocalContainer();
    disposeLocalView();
    disposeLocalMenu();
    disposeLocalStatus();
    disposeHostContainer();
    disposeHostView();
    disposeHostMenu();
    disposeHostStatus();
    disposeRevealContainer();
    disposeRevealView();
    host.dispose();
  });
});

// ---------------------------------------------------------------------------
// 5. dispose cleanup
// ---------------------------------------------------------------------------

describe('dispose', () => {
  it('cleans up hosts, reveal listeners, toasts, commander, contextMenu, modal, and portal', async () => {
    vi.useFakeTimers();
    try {
      const { service, internal } = createService();
      const { facets, host } = createHostFixture();
      service.attachExtensionHost(host);
      expect(host.revealListenerCount).toBe(1);

      const disposeHostContainer = facets.register(
        ViewContainerFacet,
        containerDescriptor('host-container', 'sidebar', 1),
      );
      const disposeHostView = facets.register(
        ViewFacet,
        viewDescriptor('host-view', 'host-container', 1),
      );
      const disposeHostMenu = facets.register(
        MenuFacet,
        menuDescriptor('host-menu'),
      );
      const hostStatus: ExtensionStatusBarItem = {
        id: 'host-status',
        align: 'left',
        order: 1,
        text: 'Host status',
      };
      const disposeHostStatus = facets.register(StatusBarFacet, hostStatus);

      expect(service.viewContainers()).toHaveLength(1);
      expect(service.views()).toHaveLength(1);
      expect(service.menuItems()).toHaveLength(1);
      expect(internal.statusItems()).toHaveLength(1);

      const revealCalls: string[] = [];
      service.onRevealView((id) => {
        revealCalls.push(id);
      });
      service.notify('Hello toast');
      expect(internal.toasts()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(1);

      const commanderPromise = service.openCommander([
        { id: 'cmd', label: 'Command' },
      ]);
      expect(internal.commander()).not.toBeNull();

      const onClose = vi.fn();
      service.openContextMenu({ x: 10, y: 20, items: [], onClose });
      expect(internal.contextMenu()).not.toBeNull();

      service.openModal({ id: 'modal-1', title: 'Modal', kind: 'confirm' });
      expect(internal.modal()).not.toBeNull();

      const portalDispose = vi.spyOn(service.portal, 'dispose');

      internal.dispose();

      expect(host.revealListenerCount).toBe(0);
      expect(service.viewContainers()).toEqual([]);
      expect(service.views()).toEqual([]);
      expect(service.menuItems()).toEqual([]);
      expect(internal.statusItems()).toEqual([]);
      expect(internal.toasts()).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS * 2);
      expect(internal.toasts()).toEqual([]);
      expect(internal.commander()).toBeNull();
      await expect(commanderPromise).resolves.toBeNull();
      expect(internal.contextMenu()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(internal.modal()).toBeNull();
      expect(portalDispose).toHaveBeenCalledTimes(1);

      service.revealView('after-dispose');
      expect(service.lastRevealedViewId()).toBeNull();
      expect(revealCalls).toEqual([]);
      expect(service.lastRevealedViewId()).toBeNull();

      const afterDisposeListener = service.onRevealView((id) => {
        revealCalls.push(id);
      });
      afterDisposeListener();
      const noopAttach = service.attachExtensionHost(host);
      noopAttach();
      service.notify('Ignored after dispose');
      expect(internal.toasts()).toEqual([]);

      internal.dispose();
      expect(portalDispose).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(host.revealListenerCount).toBe(0);

      disposeHostContainer();
      disposeHostView();
      disposeHostMenu();
      disposeHostStatus();
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// 6. mountSvelteView unified reactive view mounting (Wave 2B Decision 4A)
// ---------------------------------------------------------------------------

describe('mountSvelteView', () => {
  it('is exported from @typetree/ui-shell and mounts a component-scoped reactive host', async () => {
    const indexSource = readFileSync(
      new URL('../src/index.ts', import.meta.url),
      'utf8',
    );
    expect(indexSource).toContain(
      "export * from './workbench/mount-svelte-view.svelte.js';",
    );

    const hostSource = readFileSync(
      new URL('../src/workbench/MountedSvelteViewHost.svelte', import.meta.url),
      'utf8',
    );
    // Reactive props are derived directly from alien-signals via fromSignal
    // readers cached per signal inside the mounted host component.
    expect(hostSource).toContain('new WeakMap');
    expect(hostSource).toContain('fromSignal');
    expect(hostSource).toContain('$derived.by');
    expect(hostSource).toContain('readProps(read)');
    expect(hostSource).toMatch(/<View\s+\{\.\.\.resolvedProps\}\s*\/>/);

    const mountSource = readFileSync(
      new URL('../src/workbench/mount-svelte-view.svelte.ts', import.meta.url),
      'utf8',
    );
    expect(mountSource).toContain('unmount(instance)');
    expect(mountSource).toContain("from './MountedSvelteViewHost.svelte'");

    const mountMock = vi.fn(() => ({ instanceId: 'mounted-host' }));
    const unmountMock = vi.fn(() => Promise.resolve());
    vi.doMock('svelte', () => ({
      mount: mountMock,
      unmount: unmountMock,
    }));
    vi.doMock('../src/workbench/MountedSvelteViewHost.svelte', () => ({
      default: function MockMountedSvelteViewHost() {},
    }));

    try {
      const { mountSvelteView } = await import(
        '../src/workbench/mount-svelte-view.svelte.js'
      );
      const SampleComponent = function SampleComponent() {} as unknown as Component<{
        readonly label: string;
      }>;
      const labelSignal = signal('alpha');
      const readProps = vi.fn(
        (read: <T>(sig: ReadonlySignal<T>) => T) => ({
          label: `${read(labelSignal)}!`,
        }),
      );
      const mountView = mountSvelteView(SampleComponent, readProps);
      const target = {} as HTMLElement;

      const dispose = mountView(target);
      expect(mountMock).toHaveBeenCalledTimes(1);
      const mountCall = mountMock.mock.calls[0]?.[1] as {
        readonly target: HTMLElement;
        readonly props: {
          readonly component: unknown;
          readonly readProps: unknown;
        };
      };
      expect(mountCall.target).toBe(target);
      expect(mountCall.props.component).toBe(SampleComponent);
      expect(mountCall.props.readProps).toBe(readProps);

      dispose();
      expect(unmountMock).toHaveBeenCalledTimes(1);
      expect(unmountMock).toHaveBeenCalledWith({ instanceId: 'mounted-host' });
      dispose();
      expect(unmountMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock('svelte');
      vi.doUnmock('../src/workbench/MountedSvelteViewHost.svelte');
    }
  });
});
