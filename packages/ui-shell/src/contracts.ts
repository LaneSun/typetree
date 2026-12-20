import type { FocusStack, ReadonlySignal } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import { createServiceKey } from '@typetree/kernel';
import type {
  BuiltinHueName,
  ColorSpec,
  ResolvedHueColors,
  ThemePaletteSnapshot,
} from '@typetree/layout-renderer';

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
  readonly onSelect?: () => void;
}

export interface ContextMenuRequest {
  readonly x: number;
  readonly y: number;
  readonly items: readonly ContextMenuItem[];
  readonly onClose?: () => void;
}

export interface ModalRequest {
  readonly id: string;
  readonly title: string;
  readonly kind: 'paste' | 'shortcuts' | 'confirm' | 'custom';
  readonly message?: string;
  readonly initialText?: string;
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
  readonly title: string;
  readonly icon?: string;
  readonly grow?: boolean;
  readonly order?: number;
  readonly mount?: (el: HTMLElement) => void | Disposer;
}

export interface StatusBarItem {
  readonly id: string;
  readonly align: 'left' | 'right';
  readonly order?: number;
  readonly text: string;
  readonly icon?: string;
  readonly title?: string;
  readonly hue?: BuiltinHueName;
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
  readonly hue?: BuiltinHueName;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export interface UiShellService {
  readonly focusStack: FocusStack;
  readonly theme: ThemeService;
  readonly sidebarOpen: ReadonlySignal<boolean>;
  readonly sidebarWidth: ReadonlySignal<number>;
  setSidebarOpen(open: boolean): void;
  toggleSidebar(): void;
  setSidebarWidth(width: number): void;
  openCommander(
    items: readonly CommanderItem[],
    options?: CommanderOptions,
  ): Promise<CommanderItem | null>;
  openContextMenu(req: ContextMenuRequest): Disposer;
  closeContextMenu(): void;
  openModal(req: ModalRequest): Disposer;
  closeModal(): void;
  registerSidebarPanel(panel: SidebarPanel): Disposer;
  registerStatusItem(item: StatusBarItem): Disposer;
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
