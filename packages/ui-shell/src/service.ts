import {
  computed,
  signal,
  type FocusStack,
  type ReadonlySignal,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import {
  LEGACY_SIDEBAR_CONTAINER_ID,
  mergeStatusBarItem,
  sidebarPanelToViewDescriptor,
  type ExtensionMenuItemDescriptor,
  type ExtensionStatusBarItem,
  type ExtensionStatusBarItemPatch,
  type ExtensionViewDescriptor,
  type ViewContainerDescriptor,
  type WorkbenchExtensionHost,
} from '@typetree/plugin-sdk';
import type {
  CommanderItem,
  CommanderOptions,
  ContextMenuRequest,
  InspectorTabDescriptor,
  ModalRequest,
  SidebarPanel,
  StatusBarItem,
  ThemeService,
  ToastNotice,
  UiShellService,
} from './contracts.js';
import { createMenuRegistry, type MenuRegistry } from './menus/menu-registry.js';
import { createOverlayPortalManager } from './portal/overlay-portal.js';

export const SIDEBAR_DEFAULT_WIDTH = 220;
export const SIDEBAR_MIN_WIDTH = 160;
export const SIDEBAR_MAX_WIDTH = 420;
export const INSPECTOR_DEFAULT_WIDTH = 264;
export const INSPECTOR_MIN_WIDTH = 200;
export const INSPECTOR_MAX_WIDTH = 440;
export const DEFAULT_TOAST_DURATION_MS = 3200;
export const BOTTOM_PANEL_DEFAULT_HEIGHT = 180;
export const BOTTOM_PANEL_MIN_HEIGHT = 100;
export const BOTTOM_PANEL_MAX_HEIGHT = 600;

const MAX_TOASTS = 5;

export interface ActiveCommanderState {
  readonly id: number;
  readonly items: readonly CommanderItem[];
  readonly options: CommanderOptions;
  readonly resolve: (item: CommanderItem | null) => void;
}

export interface UiShellInternalState {
  readonly sidebarOpen: ReadonlySignal<boolean>;
  readonly sidebarWidth: ReadonlySignal<number>;
  readonly commander: ReadonlySignal<ActiveCommanderState | null>;
  readonly contextMenu: ReadonlySignal<ContextMenuRequest | null>;
  readonly modal: ReadonlySignal<ModalRequest | null>;
  readonly toasts: ReadonlySignal<readonly ToastNotice[]>;
  readonly sidebarPanels: ReadonlySignal<readonly SidebarPanel[]>;
  readonly inspectorOpen: ReadonlySignal<boolean>;
  readonly inspectorWidth: ReadonlySignal<number>;
  readonly inspectorActiveTab: ReadonlySignal<string>;
  readonly inspectorTabs: ReadonlySignal<readonly InspectorTabDescriptor[]>;
  readonly statusItems: ReadonlySignal<readonly StatusBarItem[]>;
  readonly activeActivityId: ReadonlySignal<string>;
  readonly activeSecondaryContainerId: ReadonlySignal<string>;
  readonly collapsedPanes: ReadonlySignal<Readonly<Record<string, boolean>>>;
  readonly hiddenViews: ReadonlySignal<Readonly<Record<string, boolean>>>;
  readonly paneWeights: ReadonlySignal<Readonly<Record<string, number>>>;
  readonly bottomPanelOpen: ReadonlySignal<boolean>;
  readonly bottomPanelHeight: ReadonlySignal<number>;
  readonly bottomPanelMaximized: ReadonlySignal<boolean>;
  readonly activeBottomViewId: ReadonlySignal<string>;
  readonly viewContainers: ReadonlySignal<readonly ViewContainerDescriptor[]>;
  readonly views: ReadonlySignal<readonly ExtensionViewDescriptor[]>;
  readonly menuItems: ReadonlySignal<readonly ExtensionMenuItemDescriptor[]>;
  readonly menuRegistry: MenuRegistry;
  readonly lastRevealedViewId: ReadonlySignal<string | null>;
  resolveCommander(item: CommanderItem | null): void;
  clearContextMenu(): void;
  dismissToast(id: string): void;
  dispose(): void;
}

export interface UiShellServiceWithState extends UiShellService {
  readonly internal: UiShellInternalState;
}

const internalStates = new WeakMap<UiShellService, UiShellInternalState>();

export function getUiShellInternalState(service: UiShellService): UiShellInternalState {
  const internal = internalStates.get(service);
  if (internal === undefined) {
    throw new Error(
      'getUiShellInternalState: service was not created by createUiShellService',
    );
  }
  return internal;
}

function clampSidebarWidth(width: number): number {
  const rounded = Math.round(width);
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, rounded));
}

export function clampInspectorWidth(width: number): number {
  const rounded = Math.round(width);
  return Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, rounded));
}

export function clampBottomPanelHeight(
  height: number,
  maxHeight = BOTTOM_PANEL_MAX_HEIGHT,
): number {
  const rounded = Math.round(height);
  const upper = Math.max(BOTTOM_PANEL_MIN_HEIGHT, maxHeight);
  return Math.min(upper, Math.max(BOTTOM_PANEL_MIN_HEIGHT, rounded));
}

const DANGEROUS_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeRecordKey(key: string): boolean {
  return key.trim().length > 0 && !DANGEROUS_RECORD_KEYS.has(key);
}

interface OrderedRegistration<T> {
  item: T;
  readonly seq: number;
}

interface HostAttachment {
  readonly host: WorkbenchExtensionHost;
}

interface PrioritizedItem<T> {
  readonly item: T;
  readonly priority: number;
}

function mergeDedupedByOrder<T extends { readonly id: string; readonly order?: number }>(
  entries: readonly PrioritizedItem<T>[],
): readonly T[] {
  const slotIds: string[] = [];
  const slots = new Map<
    string,
    { item: T; readonly seq: number; priority: number }
  >();
  let seq = 0;
  for (const entry of entries) {
    const existing = slots.get(entry.item.id);
    if (existing === undefined) {
      const nextSeq = ++seq;
      slotIds.push(entry.item.id);
      slots.set(entry.item.id, {
        item: entry.item,
        seq: nextSeq,
        priority: entry.priority,
      });
    } else if (entry.priority <= existing.priority) {
      existing.item = entry.item;
      existing.priority = entry.priority;
    }
  }
  const merged: { item: T; seq: number }[] = [];
  for (const id of slotIds) {
    const slot = slots.get(id);
    if (slot !== undefined) merged.push({ item: slot.item, seq: slot.seq });
  }
  merged.sort((a, b) => {
    const orderA = a.item.order ?? 0;
    const orderB = b.item.order ?? 0;
    return orderA - orderB || a.seq - b.seq;
  });
  return merged.map((entry) => entry.item);
}

function sortedItems<T extends { readonly order?: number }>(
  registrations: readonly OrderedRegistration<T>[],
): readonly T[] {
  return registrations
    .slice()
    .sort((a, b) => {
      const orderA = a.item.order ?? 0;
      const orderB = b.item.order ?? 0;
      return orderA - orderB || a.seq - b.seq;
    })
    .map((registration) => registration.item);
}

export function createUiShellService(
  focusStack: FocusStack,
  theme: ThemeService,
): UiShellServiceWithState {
  const portal = createOverlayPortalManager(focusStack);
  const sidebarOpen = signal(true);
  const sidebarWidth = signal(SIDEBAR_DEFAULT_WIDTH);
  const inspectorOpen = signal(true);
  const inspectorWidth = signal(INSPECTOR_DEFAULT_WIDTH);
  const inspectorActiveTab = signal('inspector');
  const inspectorTabs = signal<readonly InspectorTabDescriptor[]>([]);
  const commander = signal<ActiveCommanderState | null>(null);
  const contextMenu = signal<ContextMenuRequest | null>(null);
  const modal = signal<ModalRequest | null>(null);
  const toasts = signal<readonly ToastNotice[]>([]);
  const sidebarPanels = signal<readonly SidebarPanel[]>([]);
  const activeActivityId = signal<string>(LEGACY_SIDEBAR_CONTAINER_ID);
  const activeSecondaryContainerId = signal<string>('');
  const collapsedPanes = signal<Readonly<Record<string, boolean>>>({});
  const hiddenViews = signal<Readonly<Record<string, boolean>>>({});
  const paneWeights = signal<Readonly<Record<string, number>>>({});
  const bottomPanelOpen = signal(false);
  const bottomPanelHeight = signal(BOTTOM_PANEL_DEFAULT_HEIGHT);
  const bottomPanelMaximized = signal(false);
  const activeBottomViewId = signal('');
  const lastRevealedViewId = signal<string | null>(null);
  const menuRegistry = createMenuRegistry();
  const menuItems = menuRegistry.items;
  const hostAttachments = signal<readonly HostAttachment[]>([]);
  const viewContainerVersion = signal(0);
  const viewVersion = signal(0);
  const statusVersion = signal(0);

  let commanderSeq = 0;
  let menuToken = 0;
  let modalToken = 0;
  let toastSeq = 0;
  let panelSeq = 0;
  let inspectorTabSeq = 0;
  let statusSeq = 0;
  let viewContainerSeq = 0;
  let viewSeq = 0;
  let revealListenerSeq = 0;
  let disposed = false;
  let revealingView = false;

  const panelRegistrations: OrderedRegistration<SidebarPanel>[] = [];
  const inspectorTabRegistrations: OrderedRegistration<InspectorTabDescriptor>[] = [];
  const statusRegistrations: OrderedRegistration<StatusBarItem>[] = [];
  const viewContainerRegistrations: OrderedRegistration<ViewContainerDescriptor>[] = [];
  const viewRegistrations: OrderedRegistration<ExtensionViewDescriptor>[] = [];
  const revealListeners = new Map<number, (viewId: string) => void>();
  const hostCleanups = new Set<Disposer>();
  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const viewContainers = computed<readonly ViewContainerDescriptor[]>(() => {
    viewContainerVersion();
    const entries: PrioritizedItem<ViewContainerDescriptor>[] = [];
    for (const registration of viewContainerRegistrations) {
      entries.push({ item: registration.item, priority: 0 });
    }
    for (const attachment of hostAttachments()) {
      for (const item of attachment.host.viewContainers()) {
        entries.push({ item, priority: 1 });
      }
    }
    return mergeDedupedByOrder(entries);
  });

  const adaptedPanelViews = new WeakMap<SidebarPanel, ExtensionViewDescriptor>();

  function adaptSidebarPanel(panel: SidebarPanel): ExtensionViewDescriptor {
    let adapted = adaptedPanelViews.get(panel);
    if (adapted === undefined) {
      adapted = sidebarPanelToViewDescriptor(panel);
      adaptedPanelViews.set(panel, adapted);
    }
    return adapted;
  }

  const views = computed<readonly ExtensionViewDescriptor[]>(() => {
    viewVersion();
    const legacyPanels = sidebarPanels();
    const entries: PrioritizedItem<ExtensionViewDescriptor>[] = [];
    for (const registration of viewRegistrations) {
      entries.push({ item: registration.item, priority: 0 });
    }
    for (const attachment of hostAttachments()) {
      for (const item of attachment.host.views()) {
        entries.push({ item, priority: 1 });
      }
    }
    for (const panel of legacyPanels) {
      entries.push({ item: adaptSidebarPanel(panel), priority: 2 });
    }
    return mergeDedupedByOrder(entries);
  });

  const statusItems = computed<readonly StatusBarItem[]>(() => {
    statusVersion();
    const entries: PrioritizedItem<StatusBarItem>[] = [];
    for (const registration of statusRegistrations) {
      entries.push({ item: registration.item, priority: 0 });
    }
    for (const attachment of hostAttachments()) {
      for (const item of attachment.host.statusItems()) {
        entries.push({ item, priority: 1 });
      }
    }
    return mergeDedupedByOrder(entries);
  });

  const openCommander = (
    items: readonly CommanderItem[],
    options: CommanderOptions = {},
  ): Promise<CommanderItem | null> => {
    closeContextMenu();
    const previous = commander.peek();
    if (previous !== null) previous.resolve(null);

    const id = ++commanderSeq;
    return new Promise<CommanderItem | null>((resolvePromise) => {
      let settled = false;
      const state: ActiveCommanderState = {
        id,
        items,
        options,
        resolve: (item) => {
          if (settled) return;
          settled = true;
          if (commander.peek()?.id === id) commander.set(null);
          resolvePromise(item);
        },
      };
      commander.set(state);
    });
  };

  const resolveCommander = (item: CommanderItem | null): void => {
    const active = commander.peek();
    if (active !== null) active.resolve(item);
  };

  function closeContextMenu(): void {
    menuToken++;
    const current = contextMenu.peek();
    if (current === null) return;
    contextMenu.set(null);
    current.onClose?.();
  }

  function clearContextMenu(): void {
    menuToken++;
    if (contextMenu.peek() !== null) contextMenu.set(null);
  }

  function openContextMenu(req: ContextMenuRequest): Disposer {
    closeContextMenu();
    const token = ++menuToken;
    contextMenu.set(req);
    let activeDisposer = true;
    return () => {
      if (!activeDisposer || menuToken !== token) return;
      activeDisposer = false;
      menuToken++;
      if (contextMenu.peek() === req) {
        contextMenu.set(null);
        req.onClose?.();
      }
    };
  }

  function closeModal(): void {
    modalToken++;
    if (modal.peek() !== null) modal.set(null);
  }

  function openModal(req: ModalRequest): Disposer {
    const token = ++modalToken;
    modal.set(req);
    let activeDisposer = true;
    return () => {
      if (!activeDisposer || modalToken !== token) return;
      activeDisposer = false;
      modalToken++;
      if (modal.peek() === req) modal.set(null);
    };
  }

  function registerSidebarPanel(panel: SidebarPanel): Disposer {
    const registration: OrderedRegistration<SidebarPanel> = {
      item: panel,
      seq: ++panelSeq,
    };
    panelRegistrations.push(registration);
    sidebarPanels.set(sortedItems(panelRegistrations));
    let activeDisposer = true;
    return () => {
      if (!activeDisposer) return;
      activeDisposer = false;
      const index = panelRegistrations.indexOf(registration);
      if (index < 0) return;
      panelRegistrations.splice(index, 1);
      sidebarPanels.set(sortedItems(panelRegistrations));
    };
  }

  function registerInspectorTab(tab: InspectorTabDescriptor): Disposer {
    const registration: OrderedRegistration<InspectorTabDescriptor> = {
      item: tab,
      seq: ++inspectorTabSeq,
    };
    inspectorTabRegistrations.push(registration);
    inspectorTabs.set(sortedItems(inspectorTabRegistrations));
    let activeDisposer = true;
    return () => {
      if (!activeDisposer) return;
      activeDisposer = false;
      const index = inspectorTabRegistrations.indexOf(registration);
      if (index < 0) return;
      inspectorTabRegistrations.splice(index, 1);
      const next = sortedItems(inspectorTabRegistrations);
      inspectorTabs.set(next);
      if (
        inspectorActiveTab.peek() === tab.id &&
        !next.some((item) => item.id === tab.id)
      ) {
        inspectorActiveTab.set(next[0]?.id ?? 'inspector');
      }
    };
  }

  function registerStatusItem(item: StatusBarItem): Disposer {
    const registration: OrderedRegistration<StatusBarItem> = {
      item,
      seq: ++statusSeq,
    };
    statusRegistrations.push(registration);
    statusVersion.set(statusVersion.peek() + 1);
    let activeDisposer = true;
    return () => {
      if (!activeDisposer) return;
      activeDisposer = false;
      const index = statusRegistrations.indexOf(registration);
      if (index < 0) return;
      statusRegistrations.splice(index, 1);
      statusVersion.set(statusVersion.peek() + 1);
    };
  }

  function registerViewContainer(desc: ViewContainerDescriptor): Disposer {
    const registration: OrderedRegistration<ViewContainerDescriptor> = {
      item: desc,
      seq: ++viewContainerSeq,
    };
    viewContainerRegistrations.push(registration);
    viewContainerVersion.set(viewContainerVersion.peek() + 1);
    if (desc.location === 'sidebar') {
      const activeId = activeActivityId.peek();
      const hasActiveSidebar = viewContainers
        .peek()
        .some(
          (container) =>
            container.id === activeId && container.location === 'sidebar',
        );
      if (!hasActiveSidebar) {
        activeActivityId.set(desc.id);
      }
    } else if (desc.location === 'secondary') {
      const activeId = activeSecondaryContainerId.peek();
      const hasActiveSecondary = viewContainers
        .peek()
        .some(
          (container) =>
            container.id === activeId && container.location === 'secondary',
        );
      if (!hasActiveSecondary) {
        activeSecondaryContainerId.set(desc.id);
      }
    }
    let activeDisposer = true;
    return () => {
      if (!activeDisposer) return;
      activeDisposer = false;
      const index = viewContainerRegistrations.indexOf(registration);
      if (index < 0) return;
      viewContainerRegistrations.splice(index, 1);
      viewContainerVersion.set(viewContainerVersion.peek() + 1);
      if (
        desc.location === 'secondary' &&
        activeSecondaryContainerId.peek() === desc.id
      ) {
        const next = viewContainers
          .peek()
          .find((container) => container.location === 'secondary');
        activeSecondaryContainerId.set(next?.id ?? '');
      }
    };
  }

  function registerView(desc: ExtensionViewDescriptor): Disposer {
    const registration: OrderedRegistration<ExtensionViewDescriptor> = {
      item: desc,
      seq: ++viewSeq,
    };
    viewRegistrations.push(registration);
    viewVersion.set(viewVersion.peek() + 1);
    const container = viewContainers
      .peek()
      .find((item) => item.id === desc.containerId);
    const isBottom =
      desc.containerId === 'bottom' || container?.location === 'bottom';
    if (isBottom && activeBottomViewId.peek() === '') {
      activeBottomViewId.set(desc.id);
    }
    let activeDisposer = true;
    return () => {
      if (!activeDisposer) return;
      activeDisposer = false;
      const index = viewRegistrations.indexOf(registration);
      if (index < 0) return;
      viewRegistrations.splice(index, 1);
      viewVersion.set(viewVersion.peek() + 1);
      if (activeBottomViewId.peek() === desc.id) {
        const nextBottom = views.peek().find((view) => {
          const c = viewContainers
            .peek()
            .find((item) => item.id === view.containerId);
          return view.containerId === 'bottom' || c?.location === 'bottom';
        });
        activeBottomViewId.set(nextBottom?.id ?? '');
      }
    };
  }

  function registerMenuItem(desc: ExtensionMenuItemDescriptor): Disposer {
    return menuRegistry.register(desc);
  }

  function setActiveActivityId(id: string): void {
    if (id.length === 0) return;
    activeActivityId.set(id);
  }

  function setActiveSecondaryContainer(id: string): void {
    if (typeof id !== 'string' || id.trim().length === 0) return;
    activeSecondaryContainerId.set(id);
  }

  function setPaneCollapsed(viewId: string, collapsed: boolean): void {
    if (typeof viewId !== 'string' || !isSafeRecordKey(viewId)) return;
    if (typeof collapsed !== 'boolean') return;
    const current = collapsedPanes.peek();
    if (current[viewId] === collapsed) return;
    collapsedPanes.set({ ...current, [viewId]: collapsed });
  }

  function setViewHidden(viewId: string, hidden: boolean): void {
    if (typeof viewId !== 'string' || !isSafeRecordKey(viewId)) return;
    if (typeof hidden !== 'boolean') return;
    const current = hiddenViews.peek();
    if (current[viewId] === hidden) return;
    hiddenViews.set({ ...current, [viewId]: hidden });
  }

  function setPaneWeight(viewId: string, weight: number): void {
    if (typeof viewId !== 'string' || !isSafeRecordKey(viewId)) return;
    if (!Number.isFinite(weight) || weight <= 0) return;
    const current = paneWeights.peek();
    if (current[viewId] === weight) return;
    paneWeights.set({ ...current, [viewId]: weight });
  }

  function restoreAllViewsInContainer(containerId: string): void {
    if (typeof containerId !== 'string' || containerId.trim().length === 0) {
      return;
    }
    const containerViewIds = views
      .peek()
      .filter((view) => view.containerId === containerId)
      .map((view) => view.id);
    if (containerViewIds.length === 0) return;
    const current = hiddenViews.peek();
    let changed = false;
    const next: Record<string, boolean> = { ...current };
    for (const viewId of containerViewIds) {
      if (!isSafeRecordKey(viewId)) continue;
      if (next[viewId] !== false) {
        next[viewId] = false;
        changed = true;
      }
    }
    if (changed) hiddenViews.set(next);
  }

  function selectActivity(id: string): void {
    if (id.length === 0) return;
    if (activeActivityId.peek() === id && sidebarOpen.peek()) {
      sidebarOpen.set(false);
      return;
    }
    activeActivityId.set(id);
    sidebarOpen.set(true);
  }

  function setBottomPanelOpen(open: boolean): void {
    bottomPanelOpen.set(open);
  }

  function toggleBottomPanel(): void {
    bottomPanelOpen.set(!bottomPanelOpen.peek());
  }

  function setBottomPanelHeight(height: number): void {
    if (!Number.isFinite(height)) return;
    bottomPanelHeight.set(clampBottomPanelHeight(height));
  }

  function setBottomPanelMaximized(maximized: boolean): void {
    bottomPanelMaximized.set(maximized);
  }

  function toggleBottomPanelMaximized(): void {
    bottomPanelMaximized.set(!bottomPanelMaximized.peek());
  }

  function setActiveBottomViewId(viewId: string): void {
    if (viewId.length === 0) return;
    activeBottomViewId.set(viewId);
  }

  function revealView(viewId: string): void {
    if (disposed) return;
    if (typeof viewId !== 'string' || viewId.trim().length === 0) return;
    if (revealingView) return;
    revealingView = true;
    try {
      const view = views.peek().find((item) => item.id === viewId);
      if (view !== undefined) {
        const container = viewContainers
          .peek()
          .find((item) => item.id === view.containerId);
        if (container?.location === 'bottom' || view.containerId === 'bottom') {
          activeBottomViewId.set(view.id);
          bottomPanelOpen.set(true);
        } else if (
          container?.location === 'secondary' ||
          view.containerId === 'secondary' ||
          view.containerId === 'inspector'
        ) {
          if (container?.location === 'secondary') {
            activeSecondaryContainerId.set(container.id);
          } else if (
            view.containerId === 'secondary' ||
            view.containerId === 'inspector'
          ) {
            activeSecondaryContainerId.set(view.containerId);
          }
          inspectorOpen.set(true);
        } else {
          activeActivityId.set(view.containerId);
          sidebarOpen.set(true);
        }
      } else {
        const tab = inspectorTabs.peek().find((item) => item.id === viewId);
        if (tab !== undefined) {
          inspectorActiveTab.set(viewId);
          inspectorOpen.set(true);
        } else {
          const container = viewContainers
            .peek()
            .find((item) => item.id === viewId);
          if (container !== undefined) {
            if (container.location === 'sidebar') {
              activeActivityId.set(container.id);
              sidebarOpen.set(true);
            } else if (container.location === 'secondary') {
              activeSecondaryContainerId.set(container.id);
              inspectorOpen.set(true);
            } else if (container.location === 'bottom') {
              bottomPanelOpen.set(true);
            }
          }
        }
      }
      lastRevealedViewId.set(viewId);
      for (const listener of [...revealListeners.values()]) {
        listener(viewId);
      }
    } finally {
      revealingView = false;
    }
  }

  function onRevealView(listener: (viewId: string) => void): Disposer {
    if (disposed) return () => {};
    const token = ++revealListenerSeq;
    revealListeners.set(token, listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      revealListeners.delete(token);
    };
  }

  function updateStatusItem(
    id: string,
    patch: ExtensionStatusBarItemPatch,
    _item?: ExtensionStatusBarItem,
  ): void {
    for (let index = statusRegistrations.length - 1; index >= 0; index--) {
      const registration = statusRegistrations[index];
      if (registration === undefined) continue;
      if (registration.item.id !== id) continue;
      registration.item = mergeStatusBarItem(registration.item, patch);
      statusVersion.set(statusVersion.peek() + 1);
      return;
    }
  }

  function attachExtensionHost(host: WorkbenchExtensionHost): Disposer {
    if (disposed) return () => {};
    const disposeMenu = menuRegistry.attachHost(host);
    const attachment: HostAttachment = { host };
    hostAttachments.set([...hostAttachments.peek(), attachment]);
    const disposeReveal = host.onRevealView((id) => {
      revealView(id);
    });
    let active = true;
    const cleanup: Disposer = () => {
      if (!active) return;
      active = false;
      hostCleanups.delete(cleanup);
      disposeReveal();
      disposeMenu();
      const current = hostAttachments.peek();
      const index = current.indexOf(attachment);
      if (index < 0) return;
      const next = current.slice();
      next.splice(index, 1);
      hostAttachments.set(next);
    };
    hostCleanups.add(cleanup);
    return cleanup;
  }

  function clearToastTimer(id: string): void {
    const timer = toastTimers.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    toastTimers.delete(id);
  }

  function removeToast(id: string): void {
    clearToastTimer(id);
    const current = toasts.peek();
    if (!current.some((toast) => toast.id === id)) return;
    toasts.set(current.filter((toast) => toast.id !== id));
  }

  function dismissToast(id: string): void {
    removeToast(id);
  }

  function notify(
    message: string,
    opts?: Omit<ToastNotice, 'id' | 'message'>,
  ): void {
    if (disposed) return;
    const id = `toast-${++toastSeq}`;
    const toast: ToastNotice = {
      ...(opts ?? {}),
      id,
      message,
    };
    const next = [...toasts.peek(), toast];
    while (next.length > MAX_TOASTS) {
      const evicted = next.shift();
      if (evicted !== undefined) clearToastTimer(evicted.id);
    }
    toasts.set(next);
    const timer = setTimeout(() => {
      toastTimers.delete(id);
      removeToast(id);
    }, DEFAULT_TOAST_DURATION_MS);
    toastTimers.set(id, timer);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const cleanup of [...hostCleanups]) cleanup();
    hostCleanups.clear();
    revealListeners.clear();
    for (const timer of toastTimers.values()) clearTimeout(timer);
    toastTimers.clear();
    if (toasts.peek().length > 0) toasts.set([]);
    resolveCommander(null);
    closeContextMenu();
    closeModal();
    portal.dispose();
  }

  const internal: UiShellInternalState = {
    sidebarOpen,
    sidebarWidth,
    inspectorOpen,
    inspectorWidth,
    inspectorActiveTab,
    inspectorTabs,
    commander,
    contextMenu,
    modal,
    toasts,
    sidebarPanels,
    statusItems,
    activeActivityId,
    activeSecondaryContainerId,
    collapsedPanes,
    hiddenViews,
    paneWeights,
    bottomPanelOpen,
    bottomPanelHeight,
    bottomPanelMaximized,
    activeBottomViewId,
    viewContainers,
    views,
    menuItems,
    menuRegistry,
    lastRevealedViewId,
    resolveCommander,
    clearContextMenu,
    dismissToast,
    dispose,
  };

  const service: UiShellServiceWithState = {
    focusStack,
    theme,
    portal,
    sidebarOpen,
    sidebarWidth,
    inspectorOpen,
    inspectorWidth,
    inspectorActiveTab,
    activeActivityId,
    activeSecondaryContainerId,
    collapsedPanes,
    hiddenViews,
    paneWeights,
    bottomPanelOpen,
    bottomPanelHeight,
    bottomPanelMaximized,
    activeBottomViewId,
    viewContainers,
    views,
    menuItems,
    menuRegistry,
    lastRevealedViewId,
    setSidebarOpen(open: boolean): void {
      sidebarOpen.set(open);
    },
    toggleSidebar(): void {
      sidebarOpen.set(!sidebarOpen.peek());
    },
    setSidebarWidth(width: number): void {
      if (!Number.isFinite(width)) return;
      sidebarWidth.set(clampSidebarWidth(width));
    },
    setInspectorOpen(open: boolean): void {
      inspectorOpen.set(open);
    },
    toggleInspector(): void {
      inspectorOpen.set(!inspectorOpen.peek());
    },
    setInspectorWidth(width: number): void {
      if (!Number.isFinite(width)) return;
      inspectorWidth.set(clampInspectorWidth(width));
    },
    setInspectorActiveTab(tabId: string): void {
      if (tabId.length === 0) return;
      inspectorActiveTab.set(tabId);
    },
    setActiveActivityId,
    selectActivity,
    setActiveSecondaryContainer,
    setPaneCollapsed,
    setViewHidden,
    setPaneWeight,
    restoreAllViewsInContainer,
    setBottomPanelOpen,
    toggleBottomPanel,
    setBottomPanelHeight,
    setBottomPanelMaximized,
    toggleBottomPanelMaximized,
    setActiveBottomViewId,
    openCommander,
    openContextMenu,
    closeContextMenu,
    openModal,
    closeModal,
    registerSidebarPanel,
    registerInspectorTab,
    registerStatusItem,
    registerViewContainer,
    registerView,
    registerMenuItem,
    revealView,
    onRevealView,
    updateStatusItem,
    attachExtensionHost,
    notify,
    internal,
  };

  internalStates.set(service, internal);
  return service;
}
