import { signal, type FocusStack, type ReadonlySignal } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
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
import { createOverlayPortalManager } from './portal/overlay-portal.js';

export const SIDEBAR_DEFAULT_WIDTH = 220;
export const SIDEBAR_MIN_WIDTH = 160;
export const SIDEBAR_MAX_WIDTH = 420;
export const INSPECTOR_DEFAULT_WIDTH = 264;
export const INSPECTOR_MIN_WIDTH = 200;
export const INSPECTOR_MAX_WIDTH = 440;
export const DEFAULT_TOAST_DURATION_MS = 3200;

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

interface OrderedRegistration<T> {
  readonly item: T;
  readonly seq: number;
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
  const statusItems = signal<readonly StatusBarItem[]>([]);

  let commanderSeq = 0;
  let menuToken = 0;
  let modalToken = 0;
  let toastSeq = 0;
  let panelSeq = 0;
  let inspectorTabSeq = 0;
  let statusSeq = 0;
  let disposed = false;

  const panelRegistrations: OrderedRegistration<SidebarPanel>[] = [];
  const inspectorTabRegistrations: OrderedRegistration<InspectorTabDescriptor>[] = [];
  const statusRegistrations: OrderedRegistration<StatusBarItem>[] = [];
  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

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
    statusItems.set(sortedItems(statusRegistrations));
    let activeDisposer = true;
    return () => {
      if (!activeDisposer) return;
      activeDisposer = false;
      const index = statusRegistrations.indexOf(registration);
      if (index < 0) return;
      statusRegistrations.splice(index, 1);
      statusItems.set(sortedItems(statusRegistrations));
    };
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
    openCommander,
    openContextMenu,
    closeContextMenu,
    openModal,
    closeModal,
    registerSidebarPanel,
    registerInspectorTab,
    registerStatusItem,
    notify,
    internal,
  };

  internalStates.set(service, internal);
  return service;
}
