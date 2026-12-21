import type { Context, Disposer } from '@typetree/kernel';
import { createServiceKey } from '@typetree/kernel';
import type {
  FacetRegistry,
  GlobalFacet,
  ReadonlySignal,
} from '@typetree/core';
import {
  computed,
  defineGlobalFacet,
  signal,
} from '@typetree/core';

export type PluginContext = Context;

export interface ExtensionHostElement {
  textContent: string | null;
  innerHTML: string;
  className: string;
  getAttribute(qualifiedName: string): string | null;
  setAttribute(qualifiedName: string, value: string): void;
  removeAttribute(qualifiedName: string): void;
  replaceChildren(...nodes: string[]): void;
}

export type LocalizedText = string | (() => string);

export function resolveLocalizedText(value: string | (() => string)): string {
  if (typeof value === 'function') {
    try {
      const resolved = value();
      return typeof resolved === 'string' ? resolved : '';
    } catch {
      return '';
    }
  }
  return typeof value === 'string' ? value : '';
}

export interface ExtensionSidebarPanel {
  readonly id: string;
  readonly title: string | (() => string);
  readonly icon?: string;
  readonly grow?: boolean;
  readonly order?: number;
  mount?(el: ExtensionHostElement): void | Disposer;
}

export interface ExtensionStatusBarItem {
  readonly id: string;
  readonly align: 'left' | 'right';
  readonly order?: number;
  readonly text: string;
  readonly icon?: string;
  readonly title?: string;
  readonly hue?: string;
  readonly onClick?: () => void;
}

export type ExtensionStatusBarItemPatch = Partial<
  Omit<ExtensionStatusBarItem, 'id'>
>;

export interface ExtensionNotifyOptions {
  readonly hue?: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export type ViewLocation = 'sidebar' | 'secondary' | 'bottom';

export type MenuLocation =
  | 'menubar/file'
  | 'menubar/edit'
  | 'menubar/view'
  | 'menubar/transform'
  | 'menubar/help'
  | 'editor/title'
  | 'editor/context'
  | 'tab/context'
  | 'table/toolbar'
  | 'view/title'
  | 'container/more';

export interface ViewBadgeState {
  readonly count?: number;
  readonly text?: string;
  readonly tone?: 'neutral' | 'accent' | 'warning' | 'error';
}

export interface ViewContainerDescriptor {
  readonly id: string;
  readonly title: string | (() => string);
  readonly icon: string;
  readonly location: ViewLocation;
  readonly order?: number;
  readonly badge?: () => ViewBadgeState | undefined;
}

export interface ExtensionViewDescriptor {
  readonly id: string;
  readonly containerId: string;
  readonly title: string | (() => string);
  readonly icon?: string;
  readonly order?: number;
  readonly collapsible?: boolean;
  readonly defaultCollapsed?: boolean;
  readonly defaultHeight?: number;
  readonly keepAlive?: boolean;
  readonly badge?: () => ViewBadgeState | undefined;
  mount(el: ExtensionHostElement, ctx?: PluginContext): void | Disposer;
}

export interface ExtensionMenuItemDescriptor {
  readonly id: string;
  readonly location: MenuLocation;
  readonly group: string;
  readonly order?: number;
  readonly label: string | ((ctx?: unknown) => string);
  readonly detail?: string | ((ctx?: unknown) => string | undefined);
  readonly shortcut?: string;
  readonly icon?: string;
  readonly submenuId?: string;
  readonly submenu?:
    | readonly ExtensionMenuItemDescriptor[]
    | ((ctx?: unknown) => readonly ExtensionMenuItemDescriptor[]);
  readonly when?: (ctx?: unknown) => boolean;
  readonly checked?: (ctx?: unknown) => boolean;
  readonly disabled?: (ctx?: unknown) => boolean;
  readonly danger?: boolean;
  readonly run?: (ctx?: unknown) => void | Promise<void>;
}

export const ViewContainerFacet = defineGlobalFacet<ViewContainerDescriptor>(
  'typetree.viewContainer',
);
export const ViewFacet = defineGlobalFacet<ExtensionViewDescriptor>(
  'typetree.view',
);
export const MenuFacet = defineGlobalFacet<ExtensionMenuItemDescriptor>(
  'typetree.menu',
);
export const SidebarPanelFacet = defineGlobalFacet<ExtensionSidebarPanel>(
  'typetree.sidebarPanel',
);
export const StatusBarFacet = defineGlobalFacet<ExtensionStatusBarItem>(
  'typetree.statusBar',
);

export const LEGACY_SIDEBAR_CONTAINER_ID = 'explorer' as const;

export function sidebarPanelToViewDescriptor(
  panel: ExtensionSidebarPanel,
  containerId: string = LEGACY_SIDEBAR_CONTAINER_ID,
): ExtensionViewDescriptor {
  return {
    id: panel.id,
    containerId,
    title: panel.title,
    ...(panel.icon !== undefined ? { icon: panel.icon } : {}),
    ...(panel.order !== undefined ? { order: panel.order } : {}),
    collapsible: true,
    mount(el: ExtensionHostElement): void | Disposer {
      return panel.mount?.(el);
    },
  };
}

export function mergeStatusBarItem(
  current: ExtensionStatusBarItem,
  patch: ExtensionStatusBarItemPatch,
): ExtensionStatusBarItem {
  const hasOwn = (key: keyof ExtensionStatusBarItemPatch): boolean =>
    Object.prototype.hasOwnProperty.call(patch, key);

  const align =
    hasOwn('align') && patch.align !== undefined
      ? patch.align
      : current.align;
  const text =
    hasOwn('text') && patch.text !== undefined ? patch.text : current.text;

  const optional = <
    K extends 'order' | 'icon' | 'title' | 'hue' | 'onClick',
  >(
    key: K,
  ): ExtensionStatusBarItem[K] | undefined => {
    if (hasOwn(key)) {
      return patch[key];
    }
    return current[key];
  };

  const order = optional('order');
  const icon = optional('icon');
  const title = optional('title');
  const hue = optional('hue');
  const onClick = optional('onClick');

  return {
    id: current.id,
    align,
    text,
    ...(order !== undefined ? { order } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(hue !== undefined ? { hue } : {}),
    ...(onClick !== undefined ? { onClick } : {}),
  };
}

export interface ExtensionUiShellHost {
  registerSidebarPanel?(panel: ExtensionSidebarPanel): Disposer;
  registerStatusItem?(item: ExtensionStatusBarItem): Disposer;
  updateStatusItem?(
    id: string,
    patch: ExtensionStatusBarItemPatch,
    item?: ExtensionStatusBarItem,
  ): void;
  registerViewContainer?(desc: ViewContainerDescriptor): Disposer;
  registerView?(desc: ExtensionViewDescriptor): Disposer;
  registerMenuItem?(desc: ExtensionMenuItemDescriptor): Disposer;
  revealView?(viewId: string): void;
  setSidebarOpen?(open: boolean): void;
  notify?(message: string, opts?: ExtensionNotifyOptions): void;
}

export const UiShellHostKey = createServiceKey<ExtensionUiShellHost>(
  'typetree.ui',
);

export interface StatusItemUpdateEvent {
  readonly id: string;
  readonly patch: ExtensionStatusBarItemPatch;
  readonly item: ExtensionStatusBarItem;
}

export type RevealViewListener = (viewId: string) => void;

export type StatusItemUpdateListener = (event: StatusItemUpdateEvent) => void;

export interface WorkbenchExtensionHost {
  readonly viewContainers: ReadonlySignal<
    readonly ViewContainerDescriptor[]
  >;
  readonly views: ReadonlySignal<readonly ExtensionViewDescriptor[]>;
  readonly menuItems: ReadonlySignal<readonly ExtensionMenuItemDescriptor[]>;
  readonly sidebarPanels: ReadonlySignal<readonly ExtensionSidebarPanel[]>;
  readonly statusItems: ReadonlySignal<readonly ExtensionStatusBarItem[]>;
  readonly lastRevealedViewId: ReadonlySignal<string | null>;
  readonly revealListenerCount: number;
  getViewsForContainer(
    containerId: string,
  ): readonly ExtensionViewDescriptor[];
  getMenuItemsForLocation(
    location: MenuLocation,
  ): readonly ExtensionMenuItemDescriptor[];
  getStatusItem(id: string): ExtensionStatusBarItem | undefined;
  revealView(viewId: string): void;
  notifyStatusItemUpdate(event: StatusItemUpdateEvent): void;
  onRevealView(listener: RevealViewListener): Disposer;
  onStatusItemUpdate(listener: StatusItemUpdateListener): Disposer;
  dispose(): void;
}

export const WorkbenchExtensionHostKey =
  createServiceKey<WorkbenchExtensionHost>('typetree.workbench.host');

const EMPTY: readonly never[] = Object.freeze([]);

function sortByOrder<T extends { readonly order?: number }>(
  items: readonly T[],
): readonly T[] {
  const sorted = [...items].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  return Object.freeze(sorted);
}

export function createWorkbenchExtensionHost(
  ctx?: Context,
): WorkbenchExtensionHost {
  const facetsKey = createServiceKey<FacetRegistry>('typetree.facets');
  const facetRegistrySignal = signal<FacetRegistry | undefined>(
    ctx?.getService(facetsKey),
  );

  const computedFacet = <T extends { readonly order?: number }>(
    facet: GlobalFacet<T>,
  ): ReadonlySignal<readonly T[]> =>
    computed(() => {
      const registry = facetRegistrySignal();
      if (registry === undefined) return EMPTY as readonly T[];
      registry.version();
      return sortByOrder(registry.queryGlobal(facet));
    });

  const viewContainers = computedFacet(ViewContainerFacet);
  const views = computedFacet(ViewFacet);
  const menuItems = computedFacet(MenuFacet);
  const sidebarPanels = computedFacet(SidebarPanelFacet);
  const statusItems = computedFacet(StatusBarFacet);
  const lastRevealedViewIdSignal = signal<string | null>(null);

  const revealListeners = new Set<RevealViewListener>();
  const statusUpdateListeners = new Set<StatusItemUpdateListener>();
  let disposed = false;
  let stopFacetsChange: Disposer | undefined;

  const host: WorkbenchExtensionHost = {
    viewContainers,
    views,
    menuItems,
    sidebarPanels,
    statusItems,
    lastRevealedViewId: lastRevealedViewIdSignal,
    get revealListenerCount(): number {
      return revealListeners.size;
    },
    getViewsForContainer(containerId: string): readonly ExtensionViewDescriptor[] {
      return views().filter((view) => view.containerId === containerId);
    },
    getMenuItemsForLocation(
      location: MenuLocation,
    ): readonly ExtensionMenuItemDescriptor[] {
      return menuItems().filter((item) => item.location === location);
    },
    getStatusItem(id: string): ExtensionStatusBarItem | undefined {
      return statusItems().find((item) => item.id === id);
    },
    revealView(viewId: string): void {
      if (disposed) return;
      if (typeof viewId !== 'string' || viewId.trim().length === 0) return;
      lastRevealedViewIdSignal.set(viewId);
      for (const listener of [...revealListeners]) {
        listener(viewId);
      }
    },
    notifyStatusItemUpdate(event: StatusItemUpdateEvent): void {
      if (disposed) return;
      for (const listener of [...statusUpdateListeners]) {
        listener(event);
      }
    },
    onRevealView(listener: RevealViewListener): Disposer {
      if (disposed) return () => {};
      revealListeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        revealListeners.delete(listener);
      };
    },
    onStatusItemUpdate(listener: StatusItemUpdateListener): Disposer {
      if (disposed) return () => {};
      statusUpdateListeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        statusUpdateListeners.delete(listener);
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      revealListeners.clear();
      statusUpdateListeners.clear();
      const stop = stopFacetsChange;
      stopFacetsChange = undefined;
      stop?.();
    },
  };

  if (ctx !== undefined) {
    stopFacetsChange = ctx.onServiceChange(facetsKey, (next) => {
      facetRegistrySignal.set(next);
    });
    ctx.scope.effect(() => host.dispose());
  }

  return host;
}

export function ensureWorkbenchExtensionHost(
  ctx: Context,
): WorkbenchExtensionHost {
  const existing = ctx.getService(WorkbenchExtensionHostKey);
  if (existing !== undefined) return existing;
  const host = createWorkbenchExtensionHost(ctx);
  if (!ctx.scope.disposed) {
    ctx.provideService(WorkbenchExtensionHostKey, host);
  }
  return host;
}

export function onRevealView(
  ctx: Context,
  listener: RevealViewListener,
): Disposer {
  if (ctx.scope.disposed) return () => {};
  const remove = ensureWorkbenchExtensionHost(ctx).onRevealView(listener);
  return ctx.scope.effect(remove);
}

export function onStatusItemUpdate(
  ctx: Context,
  listener: StatusItemUpdateListener,
): Disposer {
  if (ctx.scope.disposed) return () => {};
  const remove = ensureWorkbenchExtensionHost(ctx).onStatusItemUpdate(listener);
  return ctx.scope.effect(remove);
}
