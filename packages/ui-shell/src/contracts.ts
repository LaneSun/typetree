import type {
  FocusKeyEvent,
  FocusStack,
  ReadonlySignal,
} from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import { createServiceKey } from '@typetree/kernel';
import type {
  BuiltinHueName,
  ColorSpec,
  FrameCamera,
  Rect,
  ResolvedHueColors,
  ThemePaletteSnapshot,
} from '@typetree/layout-renderer';
import type {
  ExtensionMenuItemDescriptor,
  ExtensionStatusBarItem,
  ExtensionStatusBarItemPatch,
  ExtensionViewDescriptor,
  MenuLocation,
  ViewContainerDescriptor,
  WorkbenchExtensionHost,
} from '@typetree/plugin-sdk';
import type { MenuRegistry, ResolvedMenuEntry } from './menus/menu-registry.js';

export type ThemeMode = 'dark' | 'light' | 'system';

export interface ThemeService {
  readonly mode: ReadonlySignal<ThemeMode>;
  readonly resolvedMode: ReadonlySignal<'dark' | 'light'>;
  readonly palette: ReadonlySignal<ThemePaletteSnapshot>;
  setMode(mode: ThemeMode): void;
  toggleMode(): void;
  registerHue(name: string, spec: ColorSpec): Disposer;
  resolveHue(name: BuiltinHueName | string): ResolvedHueColors;
}

export interface AnchorRect {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
}

export interface CommanderItem {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly categoryKey?: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly data?: unknown;
}

export interface CommanderOptions {
  readonly placeholder?: string;
  readonly anchor?: AnchorRect | null; // null = centered top palette; AnchorRect = anchored popup
  readonly initialQuery?: string;
  readonly emptyText?: string;
}

export interface ContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly separator?: boolean;
  readonly danger?: boolean;
  readonly checked?: boolean;
  readonly detail?: string;
  readonly submenu?: readonly ContextMenuItem[];
  readonly onSelect?: () => void;
}

export interface ContextMenuRequest {
  readonly x: number;
  readonly y: number;
  readonly items?: readonly ContextMenuItem[];
  readonly entries?: readonly ResolvedMenuEntry[];
  readonly descriptors?: readonly ExtensionMenuItemDescriptor[];
  readonly location?: MenuLocation;
  readonly context?: unknown;
  readonly anchor?: AnchorRect;
  readonly onClose?: () => void;
}

export type CodeLanguage = 'plain' | 'jsonc' | 'js' | (string & {});

export interface ModalRequest {
  readonly id: string;
  readonly title: string;
  readonly kind: 'paste' | 'shortcuts' | 'confirm' | 'custom' | 'code' | 'input' | 'diff';
  readonly message?: string;
  readonly initialText?: string;
  readonly placeholder?: string;
  readonly language?: CodeLanguage;
  readonly width?: number;
  readonly validate?: (text: string) => string | null;
  readonly diffBefore?: string;
  readonly diffAfter?: string;
  readonly diffFileName?: string;
  readonly diffSummaryTags?: readonly string[];
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly extraLabel?: string;
  readonly mountContent?: (el: HTMLElement) => void | Disposer;
  readonly onConfirm?: (payload?: string) => void;
  readonly onExtra?: () => void;
  readonly onCancel?: () => void;
}

export interface SidebarPanel {
  readonly id: string;
  readonly title: string | (() => string);
  readonly icon?: string;
  readonly grow?: boolean;
  readonly order?: number;
  readonly mount?: (el: HTMLElement) => void | Disposer;
}

export interface InspectorTabDescriptor {
  readonly id: string;
  readonly title: string | (() => string);
  readonly icon?: string;
  readonly badge?: string | number;
  readonly badgeHue?: BuiltinHueName;
  readonly order?: number;
  readonly mount: (el: HTMLElement) => void | Disposer;
}

export interface StatusBarItem {
  readonly id: string;
  readonly align: 'left' | 'right';
  readonly order?: number;
  readonly text: string;
  readonly icon?: string;
  readonly title?: string;
  readonly hue?: BuiltinHueName | (string & {});
  readonly onClick?: () => void;
}

export interface TimelineItemView {
  readonly rev: number;
  readonly label: string;
  readonly detail?: string;
  readonly isRedo: boolean;
  readonly isCurrent?: boolean;
  readonly shortcutHint?: string;
}

export interface FileMenuAction {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface ToastNotice {
  readonly id: string;
  readonly message: string;
  readonly hue?: BuiltinHueName | (string & {});
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

// ---------------------------------------------------------------------------
// Portal / Floating Popover Infrastructure (Escapes FlatDomPool contain/overflow)
// ---------------------------------------------------------------------------

export type PortalLayer =
  | 'inline-error'
  | 'completion'
  | 'popover'
  | 'modal-popover';

export type PortalCloseReason =
  | 'escape'
  | 'outside'
  | 'scroll'
  | 'anchor-lost'
  | 'unmount'
  | 'programmatic'
  | 'commit';

export type PortalAnchor =
  | { readonly kind: 'dom'; readonly el: HTMLElement }
  | { readonly kind: 'rect'; readonly rect: AnchorRect }
  | {
      readonly kind: 'world';
      readonly getWorldRect: () => Rect | null;
      readonly host: HTMLElement;
      readonly getCamera: () => FrameCamera;
    };

export interface PortalOpenOptions {
  readonly id: string;
  readonly anchor: PortalAnchor;
  readonly layer?: PortalLayer;
  readonly preferredPlacement?:
    | 'bottom-start'
    | 'bottom-end'
    | 'top-start'
    | 'top-end'
    | 'right-start'
    | 'left-start';
  readonly offset?: number;
  readonly matchAnchorWidth?: boolean;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly scrollBehavior?: 'dismiss' | 'reposition' | 'none';
  readonly outsideClick?: 'swallow' | 'passthrough' | 'none';
  readonly parentPortalId?: string;
  readonly clipBoundaryEl?: HTMLElement | null;
  readonly restoreFocusEl?: HTMLElement | null;
  readonly subscribeCamera?: (cb: () => void) => Disposer;
  readonly focusLayer?: 'popover' | 'none';
  readonly onKey?: (ev: FocusKeyEvent) => boolean;
  readonly onClose?: (reason: PortalCloseReason) => void;
  readonly render: (
    panelEl: HTMLElement,
    close: (reason?: PortalCloseReason) => void,
  ) => void | Disposer;
}

export interface PortalHandle {
  readonly id: string;
  readonly panelEl: HTMLElement;
  readonly isOpen: boolean;
  reposition(): void;
  close(reason?: PortalCloseReason): void;
  dispose(): void;
}

export interface OverlayPortalManager {
  readonly rootEl: HTMLElement | null;
  open(options: PortalOpenOptions): PortalHandle;
  closeAll(reason?: PortalCloseReason): void;
  containsOwnedNode(target: EventTarget | null, ownerId?: string): boolean;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Custom Combobox / Multi-Tab / Breadcrumb View Contracts
// ---------------------------------------------------------------------------

export interface ComboboxOption<T = string> {
  readonly id: string;
  readonly value: T;
  readonly label: string;
  readonly detail?: string;
  readonly badge?: string;
  readonly badgeHue?: BuiltinHueName;
  readonly group?: string;
  readonly icon?: string;
  readonly dotColor?: string;
  readonly keywords?: readonly string[];
  readonly disabled?: boolean;
  readonly invalidCurrent?: boolean;
}

export interface WorkbenchTabView {
  readonly id: string;
  readonly title: string;
  readonly filePath?: string;
  readonly dirty: boolean;
  readonly formatBadge?: string; // e.g. '{}', '[]', 'CSV'
  readonly isActive: boolean;
  readonly diagnosticCount?: number;
}

export interface WorkbenchTabPreset {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly icon?: string;
}

export interface BreadcrumbSegmentView {
  readonly id: string;
  readonly label: string;
  readonly kind?: 'object' | 'array' | 'scalar' | 'error';
  readonly isDrillRoot?: boolean;
  readonly childCount?: number;
}

export interface BreadcrumbSiblingView {
  readonly id: string;
  readonly label: string;
  readonly active?: boolean;
}

export interface WorkbenchLayoutSnapshot {
  readonly activeActivityId: string;
  readonly sidebarOpen: boolean;
  readonly sidebarWidth: number;
  readonly inspectorOpen: boolean;
  readonly inspectorWidth: number;
  readonly bottomPanelOpen: boolean;
  readonly bottomPanelHeight: number;
  readonly bottomPanelMaximized: boolean;
  readonly activeBottomViewId: string;
  readonly activeSecondaryContainerId: string;
  readonly collapsedPanes: Readonly<Record<string, boolean>>;
  readonly hiddenViews: Readonly<Record<string, boolean>>;
  readonly paneWeights: Readonly<Record<string, number>>;
}

export interface UiShellService {
  readonly focusStack: FocusStack;
  readonly theme: ThemeService;
  readonly portal: OverlayPortalManager;
  readonly sidebarOpen: ReadonlySignal<boolean>;
  readonly sidebarWidth: ReadonlySignal<number>;
  readonly inspectorOpen: ReadonlySignal<boolean>;
  readonly inspectorWidth: ReadonlySignal<number>;
  readonly inspectorActiveTab: ReadonlySignal<string>;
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
  setSidebarOpen(open: boolean): void;
  toggleSidebar(): void;
  setSidebarWidth(width: number): void;
  setInspectorOpen(open: boolean): void;
  toggleInspector(): void;
  setInspectorWidth(width: number): void;
  setInspectorActiveTab(tabId: string): void;
  setActiveActivityId(id: string): void;
  selectActivity(id: string): void;
  setActiveSecondaryContainer(id: string): void;
  setPaneCollapsed(viewId: string, collapsed: boolean): void;
  setViewHidden(viewId: string, hidden: boolean): void;
  setPaneWeight(viewId: string, weight: number): void;
  restoreAllViewsInContainer(containerId: string): void;
  setBottomPanelOpen(open: boolean): void;
  toggleBottomPanel(): void;
  setBottomPanelHeight(height: number): void;
  setBottomPanelMaximized(maximized: boolean): void;
  toggleBottomPanelMaximized(): void;
  setActiveBottomViewId(viewId: string): void;
  openCommander(
    items: readonly CommanderItem[],
    options?: CommanderOptions,
  ): Promise<CommanderItem | null>;
  openContextMenu(req: ContextMenuRequest): Disposer;
  closeContextMenu(): void;
  openModal(req: ModalRequest): Disposer;
  closeModal(): void;
  registerSidebarPanel(panel: SidebarPanel): Disposer;
  registerInspectorTab(tab: InspectorTabDescriptor): Disposer;
  registerStatusItem(item: StatusBarItem): Disposer;
  registerViewContainer(desc: ViewContainerDescriptor): Disposer;
  registerView(desc: ExtensionViewDescriptor): Disposer;
  registerMenuItem(desc: ExtensionMenuItemDescriptor): Disposer;
  revealView(viewId: string): void;
  onRevealView(listener: (viewId: string) => void): Disposer;
  updateStatusItem(
    id: string,
    patch: ExtensionStatusBarItemPatch,
    item?: ExtensionStatusBarItem,
  ): void;
  attachExtensionHost(host: WorkbenchExtensionHost): Disposer;
  notify(message: string, opts?: Omit<ToastNotice, 'id' | 'message'>): void;
}

export const ThemeServiceKey = createServiceKey<ThemeService>('typetree.theme');
export const UiShellServiceKey = createServiceKey<UiShellService>('typetree.ui');

declare module '@typetree/kernel' {
  interface ServiceMap {
    'typetree.theme': ThemeService;
    'typetree.ui': UiShellService;
  }
}
