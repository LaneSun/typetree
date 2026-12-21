import { describe, expect, it, vi } from 'vitest';
import {
  Context,
  DocStore,
  FacetRegistry,
  FacetRegistryKey,
  FocusStack,
  FocusStackKey,
  I18nRegistry,
  I18nRegistryKey,
  NodeKind,
  Prec,
  WorkbenchServiceKey,
  defineExtension,
  extensionSdkHelpers,
  onRevealView,
  onStatusItemUpdate,
  resolveLocalizedText,
  signal,
  type Disposer,
  type DynamicSchemaRegistration,
  type ExtensionAPI,
  type ExtensionHostElement,
  type ExtensionMenuItemDescriptor,
  type ExtensionSidebarPanel,
  type ExtensionStatusBarItem,
  type ExtensionStatusBarItemPatch,
  type ExtensionUiShellHost,
  type ExtensionViewDescriptor,
  type FrameMetricSample,
  type LocalizedText,
  type MenuLocation,
  type OpenDocumentOptions,
  type SemanticSelection,
  type StatusItemUpdateEvent,
  type ViewContainerDescriptor,
  type WorkbenchService,
} from '@typetree/plugin-sdk';
import {
  LEGACY_SIDEBAR_CONTAINER_ID,
  MenuFacet,
  SidebarPanelFacet,
  StatusBarFacet,
  UiShellHostKey,
  ViewContainerFacet,
  ViewFacet,
  WorkbenchExtensionHostKey,
  createWorkbenchExtensionHost,
  ensureWorkbenchExtensionHost,
  mergeStatusBarItem,
  sidebarPanelToViewDescriptor,
} from '@typetree/plugin-sdk';

function createHost() {
  const rootCtx = new Context('root');
  const facets = new FacetRegistry(rootCtx);
  const i18n = new I18nRegistry();
  const focus = new FocusStack();
  rootCtx.provideService(FacetRegistryKey, facets);
  rootCtx.provideService(I18nRegistryKey, i18n);
  rootCtx.provideService(FocusStackKey, focus);
  return { rootCtx, facets, i18n, focus };
}

function createElementMock(): ExtensionHostElement {
  const attrs = new Map<string, string>();
  const el: ExtensionHostElement = {
    textContent: null,
    innerHTML: '',
    className: '',
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    replaceChildren(...nodes) {
      el.textContent = nodes.join('');
    },
  };
  return el;
}

const ALL_MENU_LOCATIONS: readonly MenuLocation[] = [
  'menubar/file',
  'menubar/edit',
  'menubar/view',
  'menubar/transform',
  'menubar/help',
  'editor/title',
  'editor/context',
  'tab/context',
  'table/toolbar',
  'view/title',
  'container/more',
];

describe('registerViewContainer', () => {
  it('registers containers across all locations, honors order, badge, Prec, and UI bridge', () => {
    const { rootCtx, facets } = createHost();
    const uiContainers = new Map<string, ViewContainerDescriptor>();
    const ui: ExtensionUiShellHost = {
      registerViewContainer(desc) {
        uiContainers.set(desc.id, desc);
        return () => {
          if (uiContainers.get(desc.id) === desc) uiContainers.delete(desc.id);
        };
      },
    };
    rootCtx.provideService(UiShellHostKey, ui);

    const badge = () => ({ count: 3, text: '3', tone: 'accent' as const });
    const sidebarDesc: ViewContainerDescriptor = {
      id: 'c.sidebar',
      title: 'Sidebar',
      icon: 'panel-left',
      location: 'sidebar',
      order: 20,
      badge,
    };
    const secondaryDesc: ViewContainerDescriptor = {
      id: 'c.secondary',
      title: 'Secondary',
      icon: 'panel-right',
      location: 'secondary',
      order: 10,
    };
    const bottomDesc: ViewContainerDescriptor = {
      id: 'c.bottom',
      title: 'Bottom',
      icon: 'panel-bottom',
      location: 'bottom',
      order: 30,
    };

    let disposeSidebar!: Disposer;
    let capturedApi!: ExtensionAPI;
    const ext = defineExtension({
      id: 'containers.ext',
      activate(api) {
        capturedApi = api;
        disposeSidebar = api.registerViewContainer(sidebarDesc);
        api.registerViewContainer(secondaryDesc);
        api.registerViewContainer(bottomDesc, Prec.UserProfile);
      },
    });

    const mounted = ext.mount(rootCtx);
    expect(capturedApi).toBeDefined();
    const queried = facets.query(ViewContainerFacet, NodeKind.None);
    expect(queried).toHaveLength(3);
    expect(queried).toContain(sidebarDesc);
    expect(queried).toContain(secondaryDesc);
    expect(queried).toContain(bottomDesc);
    expect(queried[0]).toBe(bottomDesc);
    expect(uiContainers.get('c.sidebar')).toBe(sidebarDesc);
    expect(uiContainers.get('c.secondary')).toBe(secondaryDesc);
    expect(uiContainers.get('c.bottom')).toBe(bottomDesc);
    expect(sidebarDesc.badge?.()).toEqual({
      count: 3,
      text: '3',
      tone: 'accent',
    });
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toHaveLength(3);

    disposeSidebar();
    expect(facets.query(ViewContainerFacet, NodeKind.None)).not.toContain(
      sidebarDesc,
    );
    expect(uiContainers.has('c.sidebar')).toBe(false);
    disposeSidebar();
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toHaveLength(2);

    mounted.dispose();
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toEqual([]);
    expect(uiContainers.size).toBe(0);
  });

  it('requires a facet registry or a UI registerViewContainer hook', () => {
    const bareCtx = new Context('bare-containers');
    const needsHost = defineExtension({
      id: 'needs-host.container',
      activate(api) {
        api.registerViewContainer({
          id: 'c',
          title: 'C',
          icon: 'i',
          location: 'sidebar',
        });
      },
    });
    expect(() => needsHost.mount(bareCtx)).toThrow(/FacetRegistry/);

    const uiCtx = new Context('ui-no-container');
    uiCtx.provideService(UiShellHostKey, {});
    expect(() => needsHost.mount(uiCtx)).toThrow(/FacetRegistry/);

    const uiOnlyCtx = new Context('ui-only-containers');
    const seen: string[] = [];
    const disposed: string[] = [];
    uiOnlyCtx.provideService(UiShellHostKey, {
      registerViewContainer(desc) {
        seen.push(desc.id);
        return () => {
          disposed.push(desc.id);
        };
      },
    });
    let off!: Disposer;
    const uiOnly = defineExtension({
      id: 'ui-only-container.ext',
      activate(api) {
        off = api.registerViewContainer({
          id: 'c.ui',
          title: 'UI',
          icon: 'i',
          location: 'sidebar',
        });
      },
    }).mount(uiOnlyCtx);
    expect(seen).toEqual(['c.ui']);
    expect(uiOnly.capabilities.panels).toBe(0);
    off();
    expect(disposed).toEqual(['c.ui']);
    uiOnly.dispose();
  });

  it('rolls back container registrations on activate throw and mid-boot disposal', async () => {
    const { rootCtx, facets } = createHost();
    const uiContainers = new Map<string, ViewContainerDescriptor>();
    rootCtx.provideService(UiShellHostKey, {
      registerViewContainer(desc) {
        uiContainers.set(desc.id, desc);
        return () => {
          if (uiContainers.get(desc.id) === desc) uiContainers.delete(desc.id);
        };
      },
    });

    const failing = defineExtension({
      id: 'containers.fail',
      activate(api) {
        api.registerViewContainer({
          id: 'c.partial',
          title: 'Partial',
          icon: 'i',
          location: 'sidebar',
        });
        throw new Error('container boom');
      },
    });
    expect(() => failing.mount(rootCtx)).toThrow('container boom');
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toEqual([]);
    expect(uiContainers.size).toBe(0);

    let releaseBoot!: () => void;
    const bootGate = new Promise<void>((resolve) => {
      releaseBoot = resolve;
    });
    let capturedScope: Context['scope'] | undefined;
    const slow = defineExtension({
      id: 'containers.mid-boot',
      async activate(api) {
        capturedScope = api.scope;
        api.registerViewContainer({
          id: 'c.pre',
          title: 'Pre',
          icon: 'i',
          location: 'sidebar',
        });
        await bootGate;
        api.registerViewContainer({
          id: 'c.post',
          title: 'Post',
          icon: 'i',
          location: 'bottom',
        });
      },
    });
    const pending = slow.mountAsync(rootCtx);
    await Promise.resolve();
    expect(capturedScope).toBeDefined();
    expect(uiContainers.has('c.pre')).toBe(true);
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toHaveLength(1);

    capturedScope!.dispose();
    expect(uiContainers.size).toBe(0);
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toEqual([]);

    releaseBoot();
    await expect(pending).rejects.toThrow(/disposed during activation/i);
    expect(uiContainers.size).toBe(0);
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toEqual([]);
  });
});

describe('registerView', () => {
  it('preserves exact descriptor references, supports all fields and mount arities, and counts panels once', () => {
    const { rootCtx, facets } = createHost();
    const uiViews = new Map<string, ExtensionViewDescriptor>();
    let uiRegisterCalls = 0;
    rootCtx.provideService(UiShellHostKey, {
      registerView(desc) {
        uiRegisterCalls++;
        uiViews.set(desc.id, desc);
        return () => {
          if (uiViews.get(desc.id) === desc) uiViews.delete(desc.id);
        };
      },
    });

    const badge = () => ({ text: '!', tone: 'warning' as const });
    const mountCalls: Array<{
      el: ExtensionHostElement;
      ctx: Context | undefined;
    }> = [];
    let mountCleanup = 0;
    const viewDesc: ExtensionViewDescriptor = {
      id: 'view.main',
      containerId: 'main',
      title: 'Main',
      icon: 'code',
      order: 5,
      collapsible: true,
      defaultCollapsed: false,
      defaultHeight: 240,
      keepAlive: true,
      badge,
      mount(el, ctx) {
        mountCalls.push({ el, ctx });
        return () => {
          mountCleanup++;
        };
      },
    };
    const domFreeView: ExtensionViewDescriptor = {
      id: 'view.domfree',
      containerId: 'main',
      title: 'Dom Free',
      mount(_el: ExtensionHostElement) {
        return () => {};
      },
    };

    let disposeMain!: Disposer;
    const ext = defineExtension({
      id: 'views.ext',
      activate(api) {
        disposeMain = api.registerView(viewDesc);
        api.registerView(domFreeView);
        expect(api.capabilities.panels).toBe(2);
      },
    });
    const mounted = ext.mount(rootCtx);
    expect(mounted.capabilities.panels).toBe(2);
    expect(uiRegisterCalls).toBe(2);
    expect(facets.query(ViewFacet, NodeKind.None)).toHaveLength(2);
    expect(facets.query(ViewFacet, NodeKind.None)).toContain(viewDesc);
    expect(facets.query(ViewFacet, NodeKind.None)).toContain(domFreeView);
    expect(uiViews.get('view.main')).toBe(viewDesc);
    expect(uiViews.get('view.domfree')).toBe(domFreeView);
    expect(viewDesc.collapsible).toBe(true);
    expect(viewDesc.defaultCollapsed).toBe(false);
    expect(viewDesc.defaultHeight).toBe(240);
    expect(viewDesc.keepAlive).toBe(true);
    expect(viewDesc.badge?.()).toEqual({ text: '!', tone: 'warning' });

    const el = createElementMock();
    const returned = viewDesc.mount(el, mounted.context);
    expect(mountCalls).toHaveLength(1);
    expect(mountCalls[0]!.el).toBe(el);
    expect(mountCalls[0]!.ctx).toBe(mounted.context);
    expect(typeof returned).toBe('function');
    if (typeof returned === 'function') returned();
    expect(mountCleanup).toBe(1);
    expect(typeof domFreeView.mount(el)).toBe('function');

    disposeMain();
    expect(facets.query(ViewFacet, NodeKind.None)).not.toContain(viewDesc);
    expect(uiViews.has('view.main')).toBe(false);
    expect(mounted.capabilities.panels).toBe(1);
    disposeMain();
    expect(mounted.capabilities.panels).toBe(1);

    mounted.dispose();
    expect(facets.query(ViewFacet, NodeKind.None)).toEqual([]);
    expect(uiViews.size).toBe(0);
    expect(mounted.capabilities.panels).toBe(0);
  });

  it('requires a facet registry or a UI registerView hook and supports UI-only hosts', () => {
    const bareCtx = new Context('bare-views');
    const needsHost = defineExtension({
      id: 'needs-host.view',
      activate(api) {
        api.registerView({
          id: 'v',
          containerId: 'main',
          title: 'V',
          mount() {},
        });
      },
    });
    expect(() => needsHost.mount(bareCtx)).toThrow(/FacetRegistry/);

    const uiOnlyCtx = new Context('ui-only-views');
    const seen: ExtensionViewDescriptor[] = [];
    const disposed: string[] = [];
    uiOnlyCtx.provideService(UiShellHostKey, {
      registerView(desc) {
        seen.push(desc);
        return () => {
          disposed.push(desc.id);
        };
      },
    });
    const desc: ExtensionViewDescriptor = {
      id: 'v.ui',
      containerId: 'main',
      title: 'UI View',
      mount() {},
    };
    let off!: Disposer;
    const mounted = defineExtension({
      id: 'ui-only-view.ext',
      activate(api) {
        off = api.registerView(desc);
        expect(api.capabilities.panels).toBe(1);
      },
    }).mount(uiOnlyCtx);
    expect(seen).toEqual([desc]);
    expect(mounted.capabilities.panels).toBe(1);
    off();
    expect(disposed).toEqual(['v.ui']);
    expect(mounted.capabilities.panels).toBe(0);
    mounted.dispose();
  });
});

describe('registerMenuItem', () => {
  it('registers all 11 locations, dynamic callbacks, and cleans up without touching capabilities', async () => {
    const { rootCtx, facets } = createHost();
    const uiMenuItems = new Map<string, ExtensionMenuItemDescriptor>();
    let uiRegisterCalls = 0;
    rootCtx.provideService(UiShellHostKey, {
      registerMenuItem(desc) {
        uiRegisterCalls++;
        uiMenuItems.set(desc.id, desc);
        return () => {
          if (uiMenuItems.get(desc.id) === desc) uiMenuItems.delete(desc.id);
        };
      },
    });

    const subItems: readonly ExtensionMenuItemDescriptor[] = [
      {
        id: 'menu.sub.one',
        location: 'editor/context',
        group: 'sub',
        label: 'Sub One',
      },
    ];
    let runCalls = 0;
    const dynamicDesc: ExtensionMenuItemDescriptor = {
      id: 'menu.dynamic',
      location: 'editor/title',
      group: 'actions',
      order: 100,
      label: (ctx) =>
        (ctx as { name?: string } | undefined)?.name ?? 'Action',
      detail: (ctx) => (ctx === undefined ? undefined : 'has-ctx'),
      shortcut: 'Mod+Shift+P',
      icon: 'bolt',
      submenuId: 'sub.menu',
      submenu: (ctx) => (ctx === undefined ? [] : subItems),
      when: (ctx) => ctx !== undefined,
      checked: (ctx) =>
        (ctx as { checked?: boolean } | undefined)?.checked === true,
      disabled: () => false,
      danger: true,
      run: () => {
        runCalls++;
        return Promise.resolve();
      },
    };

    const descriptors: ExtensionMenuItemDescriptor[] = [
      ...ALL_MENU_LOCATIONS.map(
        (location, index): ExtensionMenuItemDescriptor => ({
          id: `menu.${index}.${location}`,
          location,
          group: 'g',
          order: index,
          label: `Item ${index}`,
          icon: 'dot',
        }),
      ),
      dynamicDesc,
    ];

    const dynamicLabel = dynamicDesc.label;
    const dynamicDetail = dynamicDesc.detail;
    const dynamicSubmenu = dynamicDesc.submenu;
    const dynamicWhen = dynamicDesc.when;
    const dynamicChecked = dynamicDesc.checked;
    const dynamicDisabled = dynamicDesc.disabled;
    expect(typeof dynamicLabel).toBe('function');
    expect(typeof dynamicDetail).toBe('function');
    expect(typeof dynamicSubmenu).toBe('function');
    expect(typeof dynamicWhen).toBe('function');
    expect(typeof dynamicChecked).toBe('function');
    expect(typeof dynamicDisabled).toBe('function');
    if (
      typeof dynamicLabel === 'function' &&
      typeof dynamicDetail === 'function' &&
      typeof dynamicSubmenu === 'function' &&
      typeof dynamicWhen === 'function' &&
      typeof dynamicChecked === 'function' &&
      typeof dynamicDisabled === 'function'
    ) {
      expect(dynamicLabel({ name: 'Run' })).toBe('Run');
      expect(dynamicLabel()).toBe('Action');
      expect(dynamicDetail({})).toBe('has-ctx');
      expect(dynamicDetail()).toBeUndefined();
      expect(dynamicSubmenu({})).toBe(subItems);
      expect(dynamicSubmenu()).toEqual([]);
      expect(dynamicWhen({})).toBe(true);
      expect(dynamicWhen()).toBe(false);
      expect(dynamicChecked({ checked: true })).toBe(true);
      expect(dynamicChecked({ checked: false })).toBe(false);
      expect(dynamicDisabled({})).toBe(false);
    }
    expect(dynamicDesc.danger).toBe(true);
    expect(dynamicDesc.shortcut).toBe('Mod+Shift+P');
    expect(dynamicDesc.submenuId).toBe('sub.menu');
    const runResult = dynamicDesc.run?.();
    expect(runResult).toBeInstanceOf(Promise);
    await runResult;
    expect(runCalls).toBe(1);

    let disposeFirst!: Disposer;
    const ext = defineExtension({
      id: 'menus.ext',
      activate(api) {
        descriptors.forEach((desc, index) => {
          const dispose =
            index === 0
              ? api.registerMenuItem(desc, Prec.UserProfile)
              : api.registerMenuItem(desc);
          if (index === 0) disposeFirst = dispose;
        });
      },
    });
    const mounted = ext.mount(rootCtx);
    expect(uiRegisterCalls).toBe(12);
    const queried = facets.query(MenuFacet, NodeKind.None);
    expect(queried).toHaveLength(12);
    expect(queried[0]).toBe(descriptors[0]);
    expect(new Set(queried.map((item) => item.location))).toEqual(
      new Set(ALL_MENU_LOCATIONS),
    );
    expect(uiMenuItems.get(dynamicDesc.id)).toBe(dynamicDesc);
    expect(uiMenuItems.get(descriptors[0]!.id)).toBe(descriptors[0]);
    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });

    disposeFirst();
    expect(facets.query(MenuFacet, NodeKind.None)).not.toContain(
      descriptors[0],
    );
    expect(uiMenuItems.has(descriptors[0]!.id)).toBe(false);
    disposeFirst();
    expect(facets.query(MenuFacet, NodeKind.None)).toHaveLength(11);

    mounted.dispose();
    expect(facets.query(MenuFacet, NodeKind.None)).toEqual([]);
    expect(uiMenuItems.size).toBe(0);
    expect(mounted.capabilities).toEqual({
      codecs: 0,
      lenses: 0,
      commands: 0,
      panels: 0,
      statusItems: 0,
    });
  });

  it('requires a facet registry or a UI registerMenuItem hook', () => {
    const bareCtx = new Context('bare-menus');
    const ext = defineExtension({
      id: 'needs-host.menu',
      activate(api) {
        api.registerMenuItem({
          id: 'menu',
          location: 'menubar/file',
          group: 'g',
          label: 'Menu',
        });
      },
    });
    expect(() => ext.mount(bareCtx)).toThrow(/FacetRegistry/);
  });
});

describe('revealView', () => {
  it('dispatches to host listeners before and after mount, updates lastRevealedViewId, and is snapshot-safe', () => {
    const { rootCtx } = createHost();
    const host = ensureWorkbenchExtensionHost(rootCtx);
    const callsBefore: string[] = [];
    const callsAfter: string[] = [];
    const offBefore = onRevealView(rootCtx, (id) => callsBefore.push(id));
    expect(host.revealListenerCount).toBe(1);

    let capturedApi!: ExtensionAPI;
    const mounted = defineExtension({
      id: 'reveal.ext',
      activate(api) {
        capturedApi = api;
      },
    }).mount(rootCtx);
    const offAfter = onRevealView(rootCtx, (id) => callsAfter.push(id));
    expect(host.revealListenerCount).toBe(2);

    capturedApi.revealView('view.one');
    expect(callsBefore).toEqual(['view.one']);
    expect(callsAfter).toEqual(['view.one']);
    expect(host.lastRevealedViewId()).toBe('view.one');

    const order: string[] = [];
    let offSelf!: Disposer;
    offSelf = onRevealView(rootCtx, (id) => {
      order.push(`self:${id}`);
      offSelf();
    });
    onRevealView(rootCtx, (id) => {
      order.push(`peer:${id}`);
    });
    capturedApi.revealView('view.two');
    expect(order).toEqual(['self:view.two', 'peer:view.two']);
    capturedApi.revealView('view.three');
    expect(order).toEqual([
      'self:view.two',
      'peer:view.two',
      'peer:view.three',
    ]);
    expect(host.revealListenerCount).toBe(3);

    offBefore();
    offAfter();
    expect(host.revealListenerCount).toBe(1);

    const countBefore = order.length;
    capturedApi.revealView('');
    capturedApi.revealView('   ');
    expect(order.length).toBe(countBefore);
    expect(host.lastRevealedViewId()).toBe('view.three');

    mounted.dispose();
    capturedApi.revealView('view.after');
    expect(host.lastRevealedViewId()).toBe('view.three');
    expect(order.length).toBe(countBefore);

    const offDisposed = onRevealView(mounted.context, () => {});
    expect(typeof offDisposed).toBe('function');
    offDisposed();

    host.dispose();
    expect(host.revealListenerCount).toBe(0);
  });

  it('uses ui.revealView and only falls back to setSidebarOpen when unhandled', () => {
    {
      const { rootCtx } = createHost();
      const revealCalls: string[] = [];
      const sidebarOpen: boolean[] = [];
      rootCtx.provideService(UiShellHostKey, {
        revealView(viewId) {
          revealCalls.push(viewId);
        },
        setSidebarOpen(open) {
          sidebarOpen.push(open);
        },
      });
      const host = ensureWorkbenchExtensionHost(rootCtx);
      let api!: ExtensionAPI;
      const mounted = defineExtension({
        id: 'ui.reveal',
        activate(a) {
          api = a;
        },
      }).mount(rootCtx);
      api.revealView('modern.view');
      expect(revealCalls).toEqual(['modern.view']);
      expect(sidebarOpen).toEqual([]);
      expect(host.lastRevealedViewId()).toBe('modern.view');

      const off = onRevealView(rootCtx, () => {});
      api.revealView('modern.view2');
      expect(revealCalls).toEqual(['modern.view', 'modern.view2']);
      expect(sidebarOpen).toEqual([]);
      expect(host.lastRevealedViewId()).toBe('modern.view2');
      off();

      mounted.dispose();
      api.revealView('after.dispose');
      expect(revealCalls).toEqual(['modern.view', 'modern.view2']);
      host.dispose();
    }

    {
      const { rootCtx } = createHost();
      const sidebarOpen: boolean[] = [];
      rootCtx.provideService(UiShellHostKey, {
        setSidebarOpen(open) {
          sidebarOpen.push(open);
        },
      });
      const host = ensureWorkbenchExtensionHost(rootCtx);
      let api!: ExtensionAPI;
      const mounted = defineExtension({
        id: 'legacy.reveal',
        activate(a) {
          api = a;
        },
      }).mount(rootCtx);
      api.revealView('legacy.view');
      expect(sidebarOpen).toEqual([true]);
      expect(host.lastRevealedViewId()).toBe('legacy.view');
      expect(host.revealListenerCount).toBe(0);
      mounted.dispose();
    }

    {
      const { rootCtx } = createHost();
      const sidebarOpen: boolean[] = [];
      const seen: string[] = [];
      rootCtx.provideService(UiShellHostKey, {
        setSidebarOpen(open) {
          sidebarOpen.push(open);
        },
      });
      onRevealView(rootCtx, (id) => seen.push(id));
      const host = ensureWorkbenchExtensionHost(rootCtx);
      let api!: ExtensionAPI;
      const mounted = defineExtension({
        id: 'handled.reveal',
        activate(a) {
          api = a;
        },
      }).mount(rootCtx);
      api.revealView('handled.view');
      expect(seen).toEqual(['handled.view']);
      expect(sidebarOpen).toEqual([]);
      expect(host.revealListenerCount).toBe(1);
      mounted.dispose();
    }
  });

  it('safely no-ops in headless hosts', () => {
    const ctx = new Context('headless-reveal');
    let api!: ExtensionAPI;
    const mounted = defineExtension({
      id: 'headless.reveal',
      activate(a) {
        api = a;
      },
    }).mount(ctx);
    expect(() => api.revealView('view.x')).not.toThrow();
    expect(() => api.revealView('')).not.toThrow();
    expect(() => api.revealView('   ')).not.toThrow();
    mounted.dispose();
    expect(() => api.revealView('view.after')).not.toThrow();
  });

  it('implements direct host listener snapshots and disposal', () => {
    const host = createWorkbenchExtensionHost();
    const calls: string[] = [];
    const off = host.onRevealView((id) => calls.push(id));
    expect(host.revealListenerCount).toBe(1);
    host.revealView('direct');
    expect(calls).toEqual(['direct']);
    expect(host.lastRevealedViewId()).toBe('direct');
    host.revealView('');
    host.revealView('   ');
    expect(host.lastRevealedViewId()).toBe('direct');
    off();
    off();
    expect(host.revealListenerCount).toBe(0);
    host.revealView('ignored');
    expect(calls).toEqual(['direct']);
    expect(host.lastRevealedViewId()).toBe('ignored');

    host.dispose();
    host.dispose();
    const afterDispose = host.onRevealView(() => {});
    expect(typeof afterDispose).toBe('function');
    afterDispose();
    host.revealView('disposed');
    expect(host.lastRevealedViewId()).toBe('ignored');
  });
});

describe('updateStatusItem', () => {
  it('updates a modern ui in place, recompiles facets once, emits events, and keeps counters', () => {
    const { rootCtx, facets } = createHost();
    const host = ensureWorkbenchExtensionHost(rootCtx);
    const registered = new Map<string, ExtensionStatusBarItem>();
    let registerCalls = 0;
    const updates: Array<{
      id: string;
      patch: ExtensionStatusBarItemPatch;
      item: ExtensionStatusBarItem | undefined;
    }> = [];
    rootCtx.provideService(UiShellHostKey, {
      registerStatusItem(item) {
        registerCalls++;
        registered.set(item.id, item);
        return () => {
          registered.delete(item.id);
        };
      },
      updateStatusItem(id, patch, item) {
        updates.push({ id, patch, item });
        if (item !== undefined) registered.set(id, item);
      },
    });
    const events: StatusItemUpdateEvent[] = [];
    const offEvents = onStatusItemUpdate(rootCtx, (event) => events.push(event));

    const base: ExtensionStatusBarItem = {
      id: 'status.modern',
      align: 'right',
      order: 10,
      text: 'Init',
      icon: 'sparkle',
      title: 'Title',
      hue: 'green',
      onClick: () => {},
    };
    let api!: ExtensionAPI;
    const mounted = defineExtension({
      id: 'status.modern.ext',
      activate(a) {
        api = a;
        a.registerStatusItem(base);
      },
    }).mount(rootCtx);
    expect(mounted.capabilities.statusItems).toBe(1);
    expect(registerCalls).toBe(1);
    expect(registered.get(base.id)).toBe(base);
    expect(host.statusItems()).toHaveLength(1);

    const compileBase = facets.compileCount;
    const patch: ExtensionStatusBarItemPatch = {
      text: 'Running',
      hue: 'accent',
      order: 15,
    };
    api.updateStatusItem(base.id, patch);
    expect(registerCalls).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.id).toBe(base.id);
    expect(updates[0]!.patch).toBe(patch);
    const merged = updates[0]!.item!;
    expect(merged).toEqual({
      id: base.id,
      align: 'right',
      text: 'Running',
      order: 15,
      icon: 'sparkle',
      title: 'Title',
      hue: 'accent',
      onClick: base.onClick,
    });
    expect(merged).not.toBe(base);
    expect(registered.get(base.id)).toBe(merged);
    expect(facets.compileCount - compileBase).toBe(1);
    const facetItems = facets.query(StatusBarFacet, NodeKind.None);
    expect(facetItems).toHaveLength(1);
    expect(facetItems[0]).toEqual(merged);
    expect(events).toEqual([{ id: base.id, patch, item: merged }]);
    expect(host.statusItems()).toHaveLength(1);
    expect(host.statusItems()[0]).toEqual(merged);
    expect(host.getStatusItem(base.id)).toEqual(merged);
    expect(mounted.capabilities.statusItems).toBe(1);

    api.updateStatusItem(base.id, {
      hue: undefined,
      icon: undefined,
      title: undefined,
    });
    expect(updates).toHaveLength(2);
    const cleared = updates[1]!.item!;
    expect(cleared.id).toBe(base.id);
    expect(cleared.align).toBe('right');
    expect(cleared.text).toBe('Running');
    expect(cleared.order).toBe(15);
    expect(cleared.onClick).toBe(base.onClick);
    expect('hue' in cleared).toBe(false);
    expect('icon' in cleared).toBe(false);
    expect('title' in cleared).toBe(false);
    expect('order' in cleared).toBe(true);
    expect(merged.hue).toBe('accent');

    mounted.dispose();
    expect(mounted.capabilities.statusItems).toBe(0);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    expect(registered.size).toBe(0);
    expect(host.statusItems()).toEqual([]);
    offEvents();
  });

  it('updates a legacy ui through transparent re-registration while preserving the original disposer', () => {
    const { rootCtx, facets } = createHost();
    const uiItems = new Map<string, ExtensionStatusBarItem>();
    let registerCalls = 0;
    rootCtx.provideService(UiShellHostKey, {
      registerStatusItem(item) {
        registerCalls++;
        uiItems.set(item.id, item);
        return () => {
          if (uiItems.get(item.id) === item) uiItems.delete(item.id);
        };
      },
    });

    const onClick = () => {};
    const base: ExtensionStatusBarItem = {
      id: 'status.legacy',
      align: 'left',
      text: 'Old',
      order: 5,
      icon: 'disk',
      title: 'Old title',
      hue: 'green',
      onClick,
    };
    let disposeLegacy!: Disposer;
    let api!: ExtensionAPI;
    const mounted = defineExtension({
      id: 'status.legacy.ext',
      activate(a) {
        api = a;
        disposeLegacy = a.registerStatusItem(base);
      },
    }).mount(rootCtx);
    expect(mounted.capabilities.statusItems).toBe(1);
    expect(registerCalls).toBe(1);
    expect(uiItems.get(base.id)).toBe(base);

    api.updateStatusItem(base.id, { text: 'New', hue: 'red' });
    expect(registerCalls).toBe(2);
    expect(mounted.capabilities.statusItems).toBe(1);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toHaveLength(1);
    const updated = uiItems.get(base.id);
    expect(updated).toBeDefined();
    expect(updated).not.toBe(base);
    expect(updated).toEqual({
      id: base.id,
      align: 'left',
      text: 'New',
      order: 5,
      icon: 'disk',
      title: 'Old title',
      hue: 'red',
      onClick,
    });
    expect(facets.query(StatusBarFacet, NodeKind.None)[0]).toEqual(updated);

    disposeLegacy();
    expect(uiItems.size).toBe(0);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    expect(mounted.capabilities.statusItems).toBe(0);
    disposeLegacy();
    api.updateStatusItem(base.id, { text: 'After dispose' });
    expect(uiItems.size).toBe(0);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    mounted.dispose();
  });

  it('merges patches immutably and ignores id overrides and prototype pollution', () => {
    const onClick = () => {};
    const current: ExtensionStatusBarItem = {
      id: 'stable',
      align: 'left',
      order: 7,
      text: 'Base',
      icon: 'a',
      title: 'T',
      hue: 'blue',
      onClick,
    };
    const merged = mergeStatusBarItem(current, {
      text: 'Next',
      hue: undefined,
      icon: undefined,
    });
    expect(merged).toEqual({
      id: 'stable',
      align: 'left',
      order: 7,
      text: 'Next',
      title: 'T',
      onClick,
    });
    expect(merged.onClick).toBe(onClick);
    expect(current.text).toBe('Base');
    expect(current.hue).toBe('blue');
    expect(current.icon).toBe('a');

    const idPatch = {
      id: 'hijack',
      text: 'Still',
      align: undefined,
    } as unknown as ExtensionStatusBarItemPatch;
    const mergedId = mergeStatusBarItem(current, idPatch);
    expect(mergedId.id).toBe('stable');
    expect(mergedId.align).toBe('left');
    expect(mergedId.text).toBe('Still');

    const inheritedPatch = Object.create({
      text: 'Proto',
      hue: 'pwn',
    }) as Record<string, unknown>;
    inheritedPatch['align'] = 'right';
    const mergedInherited = mergeStatusBarItem(
      current,
      inheritedPatch as ExtensionStatusBarItemPatch,
    );
    expect(mergedInherited.text).toBe('Base');
    expect(mergedInherited.hue).toBe('blue');
    expect(mergedInherited.align).toBe('right');

    const pollutedPatch = JSON.parse(
      '{"__proto__":{"polluted":true},"text":"Own"}',
    ) as ExtensionStatusBarItemPatch;
    const mergedPolluted = mergeStatusBarItem(current, pollutedPatch);
    expect(mergedPolluted.text).toBe('Own');
    expect(
      ({} as Record<string, unknown>)['polluted'],
    ).toBeUndefined();
    expect(
      Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted'),
    ).toBe(false);
  });

  it('safely handles unknown ids, disposed ids, unsafe patches, and duplicate registrations', () => {
    const { rootCtx, facets } = createHost();
    const host = ensureWorkbenchExtensionHost(rootCtx);
    const updates: Array<{
      id: string;
      patch: ExtensionStatusBarItemPatch;
      item: ExtensionStatusBarItem | undefined;
    }> = [];
    rootCtx.provideService(UiShellHostKey, {
      registerStatusItem() {
        return () => {};
      },
      updateStatusItem(id, patch, item) {
        updates.push({ id, patch, item });
      },
    });
    const events: StatusItemUpdateEvent[] = [];
    const off = onStatusItemUpdate(rootCtx, (event) => events.push(event));

    let disposeOlder!: Disposer;
    let disposeNewer!: Disposer;
    let api!: ExtensionAPI;
    const mounted = defineExtension({
      id: 'status.safety',
      activate(a) {
        api = a;
        disposeOlder = a.registerStatusItem({
          id: 'dup',
          align: 'right',
          text: 'Older',
          hue: 'green',
        });
        disposeNewer = a.registerStatusItem({
          id: 'dup',
          align: 'left',
          text: 'Newer',
        });
        a.registerStatusItem({
          id: 'stable',
          align: 'left',
          text: 'Base',
          icon: 'i',
          hue: 'h',
        });
      },
    }).mount(rootCtx);
    expect(mounted.capabilities.statusItems).toBe(3);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toHaveLength(3);

    api.updateStatusItem('missing', { text: 'Nope' });
    expect(updates).toHaveLength(0);
    expect(events).toHaveLength(0);

    disposeOlder();
    expect(mounted.capabilities.statusItems).toBe(2);
    expect(
      facets
        .query(StatusBarFacet, NodeKind.None)
        .filter((item) => item.id === 'dup'),
    ).toHaveLength(1);

    api.updateStatusItem('dup', { text: 'Updated newer' });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.id).toBe('dup');
    expect(updates[0]!.item).toMatchObject({
      id: 'dup',
      align: 'left',
      text: 'Updated newer',
    });
    expect(events).toHaveLength(1);
    expect(
      facets
        .query(StatusBarFacet, NodeKind.None)
        .filter((item) => item.id === 'dup'),
    ).toHaveLength(1);
    expect(
      facets
        .query(StatusBarFacet, NodeKind.None)
        .find((item) => item.id === 'dup')?.text,
    ).toBe('Updated newer');

    const pollutedPatch = JSON.parse(
      '{"id":"hacked","text":"Safe","__proto__":{"polluted":true}}',
    ) as ExtensionStatusBarItemPatch;
    api.updateStatusItem('stable', pollutedPatch);
    const pollutedUpdate = updates[updates.length - 1]!;
    expect(pollutedUpdate.id).toBe('stable');
    expect(pollutedUpdate.item?.id).toBe('stable');
    expect(pollutedUpdate.item?.text).toBe('Safe');
    expect(
      ({} as Record<string, unknown>)['polluted'],
    ).toBeUndefined();
    expect(
      facets
        .query(StatusBarFacet, NodeKind.None)
        .find((item) => item.id === 'stable')?.id,
    ).toBe('stable');

    api.updateStatusItem('stable', { icon: undefined });
    const iconCleared = updates[updates.length - 1]!.item!;
    expect('icon' in iconCleared).toBe(false);
    expect(iconCleared.hue).toBe('h');
    expect(events.length).toBe(updates.length);

    disposeNewer();
    expect(mounted.capabilities.statusItems).toBe(1);
    const updatesBeforeDisposedId = updates.length;
    api.updateStatusItem('dup', { text: 'After dispose' });
    expect(updates.length).toBe(updatesBeforeDisposedId);
    expect(events.length).toBe(updatesBeforeDisposedId);

    mounted.dispose();
    expect(mounted.capabilities.statusItems).toBe(0);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    expect(host.statusItems()).toEqual([]);
    api.updateStatusItem('stable', { text: 'After scope' });
    expect(updates.length).toBe(updatesBeforeDisposedId);
    off();
  });

  it('handles 500 consecutive updates with one live item and clean disposal', () => {
    const { rootCtx, facets } = createHost();
    const host = ensureWorkbenchExtensionHost(rootCtx);
    let registerCalls = 0;
    let updateCalls = 0;
    const active = new Map<string, ExtensionStatusBarItem>();
    rootCtx.provideService(UiShellHostKey, {
      registerStatusItem(item) {
        registerCalls++;
        active.set(item.id, item);
        return () => {
          active.delete(item.id);
        };
      },
      updateStatusItem(_id, _patch, item) {
        updateCalls++;
        if (item !== undefined) active.set(item.id, item);
      },
    });

    let api!: ExtensionAPI;
    const mounted = defineExtension({
      id: 'status.freq',
      activate(a) {
        api = a;
        a.registerStatusItem({ id: 'freq', align: 'right', text: '0' });
      },
    }).mount(rootCtx);
    const baseline = facets.compileCount;
    expect(mounted.capabilities.statusItems).toBe(1);

    for (let i = 1; i <= 500; i++) {
      api.updateStatusItem('freq', { text: `t${i}`, order: i });
    }
    expect(registerCalls).toBe(1);
    expect(updateCalls).toBe(500);
    expect(mounted.capabilities.statusItems).toBe(1);
    const items = facets.query(StatusBarFacet, NodeKind.None);
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe('freq');
    expect(items[0]?.text).toBe('t500');
    expect(items[0]?.order).toBe(500);
    expect(host.statusItems()).toHaveLength(1);
    expect(host.statusItems()[0]?.text).toBe('t500');
    expect(active.size).toBe(1);
    expect(active.get('freq')?.text).toBe('t500');
    expect(facets.compileCount - baseline).toBe(500);

    mounted.dispose();
    expect(mounted.capabilities.statusItems).toBe(0);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    expect(host.statusItems()).toEqual([]);
    expect(active.size).toBe(0);
  });
});

describe('registerSidebarPanel backward compatibility', () => {
  it('preserves legacy UI registration while populating both facets and counting panels once', () => {
    const { rootCtx, facets } = createHost();
    const uiPanels = new Map<string, ExtensionSidebarPanel>();
    let uiRegisterCalls = 0;
    rootCtx.provideService(UiShellHostKey, {
      registerSidebarPanel(panel) {
        uiRegisterCalls++;
        uiPanels.set(panel.id, panel);
        return () => {
          if (uiPanels.get(panel.id) === panel) uiPanels.delete(panel.id);
        };
      },
    });

    const mountEl = createElementMock();
    const mountedPanels: string[] = [];
    let mountDisposeCalls = 0;
    const panel: ExtensionSidebarPanel = {
      id: 'panel.legacy',
      title: 'Legacy Panel',
      icon: 'list',
      grow: true,
      order: 12,
      mount(el) {
        mountedPanels.push(el === mountEl ? 'same' : 'other');
        return () => {
          mountDisposeCalls++;
        };
      },
    };
    let disposePanel!: Disposer;
    const mounted = defineExtension({
      id: 'panel.legacy.ext',
      activate(api) {
        disposePanel = api.registerSidebarPanel(panel);
        api.registerSidebarPanel({
          id: 'panel.nomount',
          title: 'No Mount',
        });
      },
    }).mount(rootCtx);
    expect(mounted.capabilities.panels).toBe(2);
    expect(uiRegisterCalls).toBe(2);
    expect(uiPanels.get(panel.id)).toBe(panel);

    const sidebarItems = facets.query(SidebarPanelFacet, NodeKind.None);
    expect(sidebarItems).toHaveLength(2);
    expect(sidebarItems).toContain(panel);
    const views = facets.query(ViewFacet, NodeKind.None);
    expect(views).toHaveLength(2);
    const adapted = views.find((view) => view.id === panel.id);
    expect(adapted).toBeDefined();
    expect(adapted).not.toBe(panel);
    expect(adapted?.containerId).toBe(LEGACY_SIDEBAR_CONTAINER_ID);
    expect(adapted?.title).toBe(panel.title);
    expect(adapted?.icon).toBe('list');
    expect(adapted?.order).toBe(12);
    expect(adapted?.collapsible).toBe(true);

    const cleanup = adapted?.mount(mountEl);
    expect(mountedPanels).toEqual(['same']);
    expect(typeof cleanup).toBe('function');
    if (typeof cleanup === 'function') cleanup();
    expect(mountDisposeCalls).toBe(1);
    const adaptedNoMount = views.find((view) => view.id === 'panel.nomount');
    expect(adaptedNoMount).toBeDefined();
    expect(adaptedNoMount?.mount(mountEl)).toBeUndefined();

    disposePanel();
    expect(mounted.capabilities.panels).toBe(1);
    expect(uiPanels.has(panel.id)).toBe(false);
    expect(facets.query(SidebarPanelFacet, NodeKind.None)).not.toContain(panel);
    expect(
      facets
        .query(ViewFacet, NodeKind.None)
        .some((view) => view.id === panel.id),
    ).toBe(false);
    disposePanel();
    expect(mounted.capabilities.panels).toBe(1);

    mounted.dispose();
    expect(mounted.capabilities.panels).toBe(0);
    expect(uiPanels.size).toBe(0);
    expect(facets.query(SidebarPanelFacet, NodeKind.None)).toEqual([]);
    expect(facets.query(ViewFacet, NodeKind.None)).toEqual([]);
  });

  it('falls back to ui.registerView when a modern UI omits registerSidebarPanel', () => {
    const { rootCtx, facets } = createHost();
    const uiViews = new Map<string, ExtensionViewDescriptor>();
    rootCtx.provideService(UiShellHostKey, {
      registerView(desc) {
        uiViews.set(desc.id, desc);
        return () => {
          if (uiViews.get(desc.id) === desc) uiViews.delete(desc.id);
        };
      },
    });

    const panel: ExtensionSidebarPanel = {
      id: 'panel.modern',
      title: 'Modern Panel',
      icon: 'gauge',
      order: 4,
    };
    let disposePanel!: Disposer;
    const mounted = defineExtension({
      id: 'panel.modern.ext',
      activate(api) {
        disposePanel = api.registerSidebarPanel(panel);
      },
    }).mount(rootCtx);
    expect(mounted.capabilities.panels).toBe(1);
    const uiView = uiViews.get(panel.id);
    expect(uiView).toBeDefined();
    expect(uiView?.containerId).toBe(LEGACY_SIDEBAR_CONTAINER_ID);
    expect(uiView?.title).toBe('Modern Panel');
    expect(uiView?.icon).toBe('gauge');
    expect(uiView?.order).toBe(4);
    expect(facets.query(SidebarPanelFacet, NodeKind.None)).toContain(panel);
    expect(
      facets
        .query(ViewFacet, NodeKind.None)
        .some((view) => view.id === panel.id),
    ).toBe(true);

    disposePanel();
    expect(mounted.capabilities.panels).toBe(0);
    expect(uiViews.size).toBe(0);
    expect(facets.query(SidebarPanelFacet, NodeKind.None)).toEqual([]);
    expect(facets.query(ViewFacet, NodeKind.None)).toEqual([]);
    mounted.dispose();
  });

  it('works with UI registerView only and with bare headless contexts', () => {
    const uiCtx = new Context('ui-only-panels');
    const seen: ExtensionViewDescriptor[] = [];
    const disposed: string[] = [];
    uiCtx.provideService(UiShellHostKey, {
      registerView(desc) {
        seen.push(desc);
        return () => {
          disposed.push(desc.id);
        };
      },
    });
    let off!: Disposer;
    const mounted = defineExtension({
      id: 'ui-only-panel.ext',
      activate(api) {
        off = api.registerSidebarPanel({ id: 'ui.only', title: 'UI Only' });
        expect(api.capabilities.panels).toBe(1);
      },
    }).mount(uiCtx);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.containerId).toBe(LEGACY_SIDEBAR_CONTAINER_ID);
    off();
    expect(disposed).toEqual(['ui.only']);
    expect(mounted.capabilities.panels).toBe(0);
    mounted.dispose();

    const bareCtx = new Context('bare-panels');
    const mountedBare = defineExtension({
      id: 'bare-panel.ext',
      activate(api) {
        const dispose = api.registerSidebarPanel({
          id: 'bare',
          title: 'Bare',
        });
        expect(typeof dispose).toBe('function');
        expect(api.capabilities.panels).toBe(0);
        dispose();
        expect(api.capabilities.panels).toBe(0);
      },
    }).mount(bareCtx);
    expect(mountedBare.capabilities.panels).toBe(0);
    mountedBare.dispose();
  });

  it('adapts panels with default and override container ids', () => {
    const adapted = sidebarPanelToViewDescriptor({ id: 'p', title: 'P' });
    expect(adapted.containerId).toBe('explorer');
    expect('icon' in adapted).toBe(false);
    expect('order' in adapted).toBe(false);
    expect(adapted.collapsible).toBe(true);
    const custom = sidebarPanelToViewDescriptor(
      { id: 'p2', title: 'P2', icon: 'i', order: 3 },
      'custom',
    );
    expect(custom.containerId).toBe('custom');
    expect(custom.icon).toBe('i');
    expect(custom.order).toBe(3);
  });
});

describe('WorkbenchExtensionHost reactive snapshots', () => {
  it('exposes reactive sorted snapshots, filtered lookups, and status updates', () => {
    const { rootCtx } = createHost();
    const host = createWorkbenchExtensionHost(rootCtx);
    expect(host.viewContainers()).toEqual([]);
    expect(Object.isFrozen(host.viewContainers())).toBe(true);
    expect(host.views()).toEqual([]);
    expect(host.menuItems()).toEqual([]);
    expect(host.sidebarPanels()).toEqual([]);
    expect(host.statusItems()).toEqual([]);
    expect(host.lastRevealedViewId()).toBeNull();
    expect(host.getViewsForContainer('main')).toEqual([]);
    expect(host.getMenuItemsForLocation('editor/title')).toEqual([]);
    expect(host.getStatusItem('missing')).toBeUndefined();

    const containerA: ViewContainerDescriptor = {
      id: 'c.a',
      title: 'A',
      icon: 'a',
      location: 'sidebar',
      order: 20,
    };
    const containerB: ViewContainerDescriptor = {
      id: 'c.b',
      title: 'B',
      icon: 'b',
      location: 'bottom',
      order: 5,
    };
    const containerC: ViewContainerDescriptor = {
      id: 'c.c',
      title: 'C',
      icon: 'c',
      location: 'secondary',
    };
    const viewMain1: ExtensionViewDescriptor = {
      id: 'v.main.1',
      containerId: 'main',
      title: 'Main 1',
      order: 10,
      mount() {},
    };
    const viewMain1b: ExtensionViewDescriptor = {
      id: 'v.main.1b',
      containerId: 'main',
      title: 'Main 1b',
      order: 10,
      mount() {},
    };
    const viewMain2: ExtensionViewDescriptor = {
      id: 'v.main.2',
      containerId: 'main',
      title: 'Main 2',
      order: 20,
      mount() {},
    };
    const viewSide: ExtensionViewDescriptor = {
      id: 'v.side',
      containerId: 'side',
      title: 'Side',
      order: 15,
      mount() {},
    };
    const menu1: ExtensionMenuItemDescriptor = {
      id: 'm.1',
      location: 'editor/title',
      group: 'g',
      order: 2,
      label: 'M1',
    };
    const menu2: ExtensionMenuItemDescriptor = {
      id: 'm.2',
      location: 'editor/title',
      group: 'g',
      order: 1,
      label: 'M2',
    };
    const menu3: ExtensionMenuItemDescriptor = {
      id: 'm.3',
      location: 'view/title',
      group: 'g',
      label: 'M3',
    };
    const panel1: ExtensionSidebarPanel = {
      id: 'p.1',
      title: 'P1',
      order: 9,
    };
    const status1: ExtensionStatusBarItem = {
      id: 's.1',
      align: 'right',
      text: 'S1',
      order: 8,
    };
    const status2: ExtensionStatusBarItem = {
      id: 's.2',
      align: 'left',
      text: 'S2',
      order: 3,
    };

    let api!: ExtensionAPI;
    const ext = defineExtension({
      id: 'workbench.host.ext',
      activate(a) {
        api = a;
        a.registerViewContainer(containerA);
        a.registerViewContainer(containerB);
        a.registerViewContainer(containerC);
        a.registerView(viewMain1);
        a.registerView(viewMain1b);
        a.registerView(viewMain2);
        a.registerView(viewSide);
        a.registerMenuItem(menu1);
        a.registerMenuItem(menu2);
        a.registerMenuItem(menu3);
        a.registerSidebarPanel(panel1);
        a.registerStatusItem(status1);
        a.registerStatusItem(status2);
      },
    });
    const mounted = ext.mount(rootCtx);

    expect(host.viewContainers().map((c) => c.id)).toEqual([
      containerC.id,
      containerB.id,
      containerA.id,
    ]);
    expect(Object.isFrozen(host.viewContainers())).toBe(true);
    expect(host.views().map((v) => v.id)).toEqual([
      panel1.id,
      viewMain1.id,
      viewMain1b.id,
      viewSide.id,
      viewMain2.id,
    ]);
    expect(host.menuItems().map((m) => m.id)).toEqual([
      menu3.id,
      menu2.id,
      menu1.id,
    ]);
    expect(host.sidebarPanels().map((p) => p.id)).toEqual(['p.1']);
    expect(host.statusItems().map((s) => s.id)).toEqual([
      status2.id,
      status1.id,
    ]);
    expect(host.getViewsForContainer('main').map((v) => v.id)).toEqual([
      viewMain1.id,
      viewMain1b.id,
      viewMain2.id,
    ]);
    expect(host.getViewsForContainer('side').map((v) => v.id)).toEqual([
      viewSide.id,
    ]);
    expect(host.getViewsForContainer('none')).toEqual([]);
    expect(host.getMenuItemsForLocation('editor/title').map((m) => m.id)).toEqual(
      [menu2.id, menu1.id],
    );
    expect(host.getMenuItemsForLocation('view/title').map((m) => m.id)).toEqual(
      [menu3.id],
    );
    expect(host.getMenuItemsForLocation('menubar/file')).toEqual([]);
    expect(host.getStatusItem(status1.id)).toBe(status1);

    api.updateStatusItem(status1.id, { text: 'S1-updated', order: 1 });
    expect(host.statusItems().map((s) => s.id)).toEqual([
      status1.id,
      status2.id,
    ]);
    expect(host.statusItems()[0]?.text).toBe('S1-updated');
    expect(host.getStatusItem(status1.id)?.text).toBe('S1-updated');
    expect(host.getStatusItem(status1.id)?.order).toBe(1);

    const lateView: ExtensionViewDescriptor = {
      id: 'v.late',
      containerId: 'main',
      title: 'Late',
      order: 1,
      mount() {},
    };
    api.registerView(lateView);
    expect(host.getViewsForContainer('main').map((v) => v.id)).toEqual([
      lateView.id,
      viewMain1.id,
      viewMain1b.id,
      viewMain2.id,
    ]);

    mounted.dispose();
    expect(host.viewContainers()).toEqual([]);
    expect(host.views()).toEqual([]);
    expect(host.menuItems()).toEqual([]);
    expect(host.sidebarPanels()).toEqual([]);
    expect(host.statusItems()).toEqual([]);
    expect(host.getStatusItem(status1.id)).toBeUndefined();
    host.dispose();
  });

  it('connects reactively to a late FacetRegistry attachment and disposes with ctx', () => {
    const ctx = new Context('late.facets');
    const host = createWorkbenchExtensionHost(ctx);
    expect(host.views()).toEqual([]);

    const facets = new FacetRegistry(ctx);
    ctx.provideService(FacetRegistryKey, facets);
    const mounted = defineExtension({
      id: 'late.views.ext',
      activate(api) {
        api.registerView({
          id: 'late.view',
          containerId: 'main',
          title: 'Late',
          order: 1,
          mount() {},
        });
      },
    }).mount(ctx);
    expect(host.views().map((v) => v.id)).toEqual(['late.view']);
    expect(host.getViewsForContainer('main').map((v) => v.id)).toEqual([
      'late.view',
    ]);

    const directContainer: ViewContainerDescriptor = {
      id: 'late.container',
      title: 'Late',
      icon: 'x',
      location: 'bottom',
      order: 1,
    };
    const disposeContainer = facets.register(
      ViewContainerFacet,
      directContainer,
    );
    expect(host.viewContainers().map((c) => c.id)).toEqual([
      'late.container',
    ]);
    disposeContainer();
    expect(host.viewContainers()).toEqual([]);

    mounted.dispose();
    expect(host.views()).toEqual([]);
    ctx.scope.dispose();
    const listener = vi.fn();
    const off = host.onRevealView(listener);
    expect(typeof off).toBe('function');
    host.revealView('late.reveal');
    expect(listener).not.toHaveBeenCalled();
    expect(host.lastRevealedViewId()).toBeNull();
    off();
  });

  it('ensures a singleton host via WorkbenchExtensionHostKey typed in ServiceMap', () => {
    const { rootCtx } = createHost();
    expect(WorkbenchExtensionHostKey.id).toBe('typetree.workbench.host');
    expect(UiShellHostKey.id).toBe('typetree.ui');
    const host = ensureWorkbenchExtensionHost(rootCtx);
    expect(rootCtx.getService(WorkbenchExtensionHostKey)).toBe(host);
    const byString = rootCtx.getService('typetree.workbench.host');
    expect(byString).toBe(host);
    expect(ensureWorkbenchExtensionHost(rootCtx)).toBe(host);

    const seen: string[] = [];
    const statusSeen: string[] = [];
    const off = onRevealView(rootCtx, (id) => seen.push(id));
    const offStatus = onStatusItemUpdate(rootCtx, (event) =>
      statusSeen.push(event.item.text),
    );
    host.revealView('x');
    expect(seen).toEqual(['x']);
    expect(host.revealListenerCount).toBe(1);
    off();
    expect(host.revealListenerCount).toBe(0);
    off();
    host.notifyStatusItemUpdate({
      id: 's',
      patch: { text: 'T' },
      item: { id: 's', align: 'left', text: 'T' },
    });
    expect(statusSeen).toEqual(['T']);

    const offLate = onRevealView(rootCtx, (id) => seen.push(`late:${id}`));
    expect(host.revealListenerCount).toBe(1);
    rootCtx.scope.dispose();
    expect(host.revealListenerCount).toBe(0);
    host.revealView('after-ctx-dispose');
    expect(seen).toEqual(['x']);
    offLate();
    offStatus();

    const custom = createWorkbenchExtensionHost();
    const existingCtx = new Context('existing.host');
    existingCtx.provideService(WorkbenchExtensionHostKey, custom);
    expect(ensureWorkbenchExtensionHost(existingCtx)).toBe(custom);
    existingCtx.scope.dispose();
    custom.dispose();
  });

  it('exposes workbench facets, keys, and helpers through extensionSdkHelpers', () => {
    expect(extensionSdkHelpers.ViewContainerFacet).toBe(ViewContainerFacet);
    expect(extensionSdkHelpers.ViewFacet).toBe(ViewFacet);
    expect(extensionSdkHelpers.MenuFacet).toBe(MenuFacet);
    expect(extensionSdkHelpers.SidebarPanelFacet).toBe(SidebarPanelFacet);
    expect(extensionSdkHelpers.StatusBarFacet).toBe(StatusBarFacet);
    expect(extensionSdkHelpers.UiShellHostKey).toBe(UiShellHostKey);
    expect(extensionSdkHelpers.WorkbenchExtensionHostKey).toBe(
      WorkbenchExtensionHostKey,
    );
    expect(extensionSdkHelpers.LEGACY_SIDEBAR_CONTAINER_ID).toBe('explorer');
    expect(extensionSdkHelpers.resolveLocalizedText).toBe(resolveLocalizedText);
    expect(extensionSdkHelpers.sidebarPanelToViewDescriptor).toBe(
      sidebarPanelToViewDescriptor,
    );
    const adapted = extensionSdkHelpers.sidebarPanelToViewDescriptor({
      id: 'p',
      title: 'P',
    });
    expect(adapted.containerId).toBe(LEGACY_SIDEBAR_CONTAINER_ID);
  });

  it('rolls back facet entries when UI registration or UI disposal throws', () => {
    const { rootCtx, facets } = createHost();
    rootCtx.provideService(UiShellHostKey, {
      registerViewContainer() {
        throw new Error('ui container fail');
      },
      registerView() {
        throw new Error('ui view fail');
      },
      registerMenuItem() {
        throw new Error('ui menu fail');
      },
      registerStatusItem() {
        return () => {
          throw new Error('ui status dispose fail');
        };
      },
    });

    expect(() =>
      defineExtension({
        id: 'tx.container',
        activate(api) {
          api.registerViewContainer({
            id: 'c.fail',
            title: 'Fail',
            icon: 'x',
            location: 'sidebar',
          });
        },
      }).mount(rootCtx),
    ).toThrow('ui container fail');
    expect(facets.query(ViewContainerFacet, NodeKind.None)).toEqual([]);

    expect(() =>
      defineExtension({
        id: 'tx.view',
        activate(api) {
          api.registerView({
            id: 'v.fail',
            containerId: 'explorer',
            title: 'Fail',
            mount() {},
          });
        },
      }).mount(rootCtx),
    ).toThrow('ui view fail');
    expect(facets.query(ViewFacet, NodeKind.None)).toEqual([]);

    expect(() =>
      defineExtension({
        id: 'tx.menu',
        activate(api) {
          api.registerMenuItem({
            id: 'm.fail',
            location: 'editor/title',
            group: 'g',
            label: 'Fail',
          });
        },
      }).mount(rootCtx),
    ).toThrow('ui menu fail');
    expect(facets.query(MenuFacet, NodeKind.None)).toEqual([]);

    const mountedStatus = defineExtension({
      id: 'tx.status.dispose',
      activate(api) {
        api.registerStatusItem({ id: 's.throw', align: 'right', text: 'T' });
      },
    }).mount(rootCtx);
    expect(facets.query(StatusBarFacet, NodeKind.None)).toHaveLength(1);
    mountedStatus.dispose();
    expect(facets.query(StatusBarFacet, NodeKind.None)).toEqual([]);
    expect(mountedStatus.capabilities.statusItems).toBe(0);
  });
});

describe('dynamic localized titles and resolveLocalizedText', () => {
  it('resolves static strings, dynamic getters, and falls back to empty string on errors', () => {
    expect(resolveLocalizedText('Explorer')).toBe('Explorer');
    expect(resolveLocalizedText('')).toBe('');
    expect(resolveLocalizedText('资源管理器')).toBe('资源管理器');

    let locale: 'en' | 'zh' = 'en';
    const dynamicTitle: LocalizedText = () =>
      locale === 'en' ? 'Inspector' : '检查器';

    expect(resolveLocalizedText(dynamicTitle)).toBe('Inspector');
    locale = 'zh';
    expect(resolveLocalizedText(dynamicTitle)).toBe('检查器');

    const throwingTitle = (): string => {
      throw new Error('i18n lookup failed');
    };
    expect(resolveLocalizedText(throwingTitle)).toBe('');

    const malformedGetter = (() => undefined) as unknown as () => string;
    expect(resolveLocalizedText(malformedGetter)).toBe('');

    const malformedValue = 42 as unknown as string;
    expect(resolveLocalizedText(malformedValue)).toBe('');
  });

  it('supports () => string titles across ViewContainerDescriptor, ExtensionViewDescriptor, and ExtensionSidebarPanel', () => {
    const { rootCtx } = createHost();
    const host = createWorkbenchExtensionHost(rootCtx);

    let lang: 'en' | 'zh' = 'en';
    const containerTitle = vi.fn(() =>
      lang === 'en' ? 'Fixtures' : '测试夹具',
    );
    const viewTitle = vi.fn(() => (lang === 'en' ? 'Datasets' : '数据集'));
    const panelTitle = vi.fn(() => (lang === 'en' ? 'Profiler' : '性能分析'));

    const containerDesc: ViewContainerDescriptor = {
      id: 'c.localized',
      title: containerTitle,
      icon: 'flask',
      location: 'sidebar',
      order: 10,
    };
    const viewDesc: ExtensionViewDescriptor = {
      id: 'v.localized',
      containerId: 'c.localized',
      title: viewTitle,
      order: 10,
      mount() {},
    };
    const panelDesc: ExtensionSidebarPanel = {
      id: 'p.localized',
      title: panelTitle,
      order: 20,
    };

    const adapted = sidebarPanelToViewDescriptor(panelDesc, 'c.localized');
    expect(adapted.title).toBe(panelTitle);
    expect(panelTitle).not.toHaveBeenCalled();

    const mounted = defineExtension({
      id: 'localized.workbench.ext',
      activate(api) {
        api.registerViewContainer(containerDesc);
        api.registerView(viewDesc);
        api.registerSidebarPanel(panelDesc);
      },
    }).mount(rootCtx);

    const registeredContainer = host.viewContainers()[0];
    const registeredView = host
      .views()
      .find((item) => item.id === 'v.localized');
    const registeredAdaptedPanel = host
      .views()
      .find((item) => item.id === 'p.localized');
    const registeredLegacyPanel = host.sidebarPanels()[0];

    expect(registeredContainer?.title).toBe(containerTitle);
    expect(registeredView?.title).toBe(viewTitle);
    expect(registeredAdaptedPanel?.title).toBe(panelTitle);
    expect(registeredLegacyPanel?.title).toBe(panelTitle);

    expect(resolveLocalizedText(registeredContainer!.title)).toBe('Fixtures');
    expect(resolveLocalizedText(registeredView!.title)).toBe('Datasets');
    expect(resolveLocalizedText(registeredAdaptedPanel!.title)).toBe(
      'Profiler',
    );

    lang = 'zh';
    expect(resolveLocalizedText(registeredContainer!.title)).toBe('测试夹具');
    expect(resolveLocalizedText(registeredView!.title)).toBe('数据集');
    expect(resolveLocalizedText(registeredAdaptedPanel!.title)).toBe(
      '性能分析',
    );

    mounted.dispose();
    host.dispose();
  });
});

describe('WorkbenchService optional commercial capabilities', () => {
  it('supports OpenDocumentOptions, DynamicSchemaRegistration, and FrameMetricSample while keeping legacy services compatible', () => {
    const { rootCtx } = createHost();
    const storeSig = signal(new DocStore());
    const revSig = signal(0);
    const selSig = signal<SemanticSelection | null>(null);
    const fileNameSig = signal('initial.json');
    const activeCodecSig = signal('json');

    // Backward compatibility: a minimal WorkbenchService without optional methods still satisfies the contract.
    const minimalService: WorkbenchService = {
      store: storeSig,
      rev: revSig,
      selection: selSig,
      fileName: fileNameSig,
      activeCodecId: activeCodecSig,
      loadDocumentBytes() {},
      exportDocumentBytes: () => new Uint8Array(),
      jumpToNode() {},
    };
    expect(minimalService.openDocument).toBeUndefined();
    expect(minimalService.registerSchema).toBeUndefined();
    expect(minimalService.subscribeFrameMetrics).toBeUndefined();

    const openedDocs: OpenDocumentOptions[] = [];
    const activeSchemas = new Map<string, DynamicSchemaRegistration>();
    const metricSubscribers = new Set<(sample: FrameMetricSample) => void>();

    const commercialService: WorkbenchService = {
      ...minimalService,
      openDocument(opts: OpenDocumentOptions) {
        openedDocs.push(opts);
        fileNameSig.set(opts.fileName);
        if (opts.codecId !== undefined) activeCodecSig.set(opts.codecId);
      },
      registerSchema(reg: DynamicSchemaRegistration): Disposer {
        activeSchemas.set(reg.uri, reg);
        return () => {
          if (activeSchemas.get(reg.uri) === reg) {
            activeSchemas.delete(reg.uri);
          }
        };
      },
      subscribeFrameMetrics(cb: (sample: FrameMetricSample) => void): Disposer {
        metricSubscribers.add(cb);
        return () => {
          metricSubscribers.delete(cb);
        };
      },
    };

    rootCtx.provideService(WorkbenchServiceKey, commercialService);
    const resolved = rootCtx.getService('typetree.workbench');
    expect(resolved).toBe(commercialService);

    const openOptsMinimal: OpenDocumentOptions = {
      fileName: 'bench.json',
      bytes: new Uint8Array([123, 125]),
    };
    const openOptsFull: OpenDocumentOptions = {
      fileName: 'fixture.yaml',
      bytes: new Uint8Array([97, 58, 32, 49]),
      codecId: 'yaml',
      schemaUri: 'typetree://schemas/fixture.json',
      viewMode: 'tree',
      openInNewTab: true,
    };
    const openOptsNoSchema: OpenDocumentOptions = {
      fileName: 'raw.json',
      bytes: new Uint8Array([91, 93]),
      schemaUri: null,
      openInNewTab: false,
    };

    resolved?.openDocument?.(openOptsMinimal);
    resolved?.openDocument?.(openOptsFull);
    resolved?.openDocument?.(openOptsNoSchema);
    expect(openedDocs).toEqual([openOptsMinimal, openOptsFull, openOptsNoSchema]);
    expect(fileNameSig()).toBe('raw.json');
    expect(activeCodecSig()).toBe('yaml');

    const schemaReg: DynamicSchemaRegistration = {
      uri: 'typetree://schemas/orders.json',
      name: 'Orders Schema',
      schema: {
        type: 'object',
        properties: { orderId: { type: 'string' } },
      },
      fileMatch: ['*orders*.json'],
    };
    const schemaRegMinimal: DynamicSchemaRegistration = {
      uri: 'typetree://schemas/minimal.json',
      name: 'Minimal',
      schema: { type: 'array' },
    };
    const disposeOrdersSchema = resolved?.registerSchema?.(schemaReg);
    const disposeMinimalSchema = resolved?.registerSchema?.(schemaRegMinimal);
    expect(activeSchemas.get(schemaReg.uri)).toBe(schemaReg);
    expect(activeSchemas.get(schemaRegMinimal.uri)).toBe(schemaRegMinimal);
    disposeOrdersSchema?.();
    expect(activeSchemas.has(schemaReg.uri)).toBe(false);
    expect(activeSchemas.has(schemaRegMinimal.uri)).toBe(true);
    disposeMinimalSchema?.();
    expect(activeSchemas.size).toBe(0);

    const receivedSamples: FrameMetricSample[] = [];
    const stopMetrics = resolved?.subscribeFrameMetrics?.((sample) => {
      receivedSamples.push(sample);
    });
    for (const cb of metricSubscribers) {
      cb({ frameMs: 4.2 });
    }
    expect(receivedSamples).toEqual([{ frameMs: 4.2 }]);
    stopMetrics?.();
    for (const cb of metricSubscribers) {
      cb({ frameMs: 16.7 });
    }
    expect(receivedSamples).toEqual([{ frameMs: 4.2 }]);
  });
});
