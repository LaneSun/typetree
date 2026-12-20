<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import type { Disposer } from '@typetree/kernel';
  import type {
    AnchorRect,
    FileMenuAction,
    TimelineItemView,
    UiShellService,
  } from '../contracts.js';
  import { getUiShellInternalState } from '../service.js';
  import { bindGlobalKeyboardToFocusStack } from '../overlays/focus-bridge.js';
  import Commander from '../overlays/Commander.svelte';
  import ContextMenu from '../overlays/ContextMenu.svelte';
  import ModalHost from '../overlays/ModalHost.svelte';
  import ToastHost from '../overlays/ToastHost.svelte';
  import type { ShortcutEntry } from '../overlays/ModalHost.svelte';
  import { fromSignal } from './signal-bridge.svelte.js';
  import Header from './Header.svelte';
  import Sidebar from './Sidebar.svelte';
  import StatusBar from './StatusBar.svelte';

  interface Props {
    service: UiShellService;
    fileName?: string;
    dirty?: boolean;
    formatLabel?: string;
    selectedPath?: string;
    selectionSummary?: string;
    diagnosticCount?: number;
    frameMs?: number;
    slowPlugin?: { readonly id: string; readonly ms: number } | null;
    locale?: string;
    timeline?: readonly TimelineItemView[];
    timelineEmptyText?: string;
    fileActions?: readonly FileMenuAction[];
    shortcuts?: readonly ShortcutEntry[];
    mountViewport: (host: HTMLElement) => void | Disposer;
    onJumpHistory?: (rev: number, isRedo: boolean, steps: number) => void;
    onOpenCommander?: (anchor?: AnchorRect | null) => void;
    onDiagnosticClick?: () => void;
    onToggleLocale?: () => void;
    headerLeftActions?: Snippet;
    headerRightActions?: Snippet;
  }

  let {
    service,
    fileName,
    dirty = false,
    formatLabel,
    selectedPath,
    selectionSummary,
    diagnosticCount = 0,
    frameMs = 0,
    slowPlugin = null,
    locale,
    timeline = [],
    timelineEmptyText,
    fileActions = [],
    shortcuts,
    mountViewport,
    onJumpHistory,
    onOpenCommander,
    onDiagnosticClick,
    onToggleLocale,
    headerLeftActions,
    headerRightActions,
  }: Props = $props();

  const internal = untrack(() => getUiShellInternalState(service));

  const sidebarOpen = fromSignal(internal.sidebarOpen);
  const sidebarWidth = fromSignal(internal.sidebarWidth);
  const resolvedTheme = fromSignal(untrack(() => service.theme.resolvedMode));
  const commander = fromSignal(internal.commander);
  const contextMenu = fromSignal(internal.contextMenu);
  const modal = fromSignal(internal.modal);
  const toasts = fromSignal(internal.toasts);
  const sidebarPanels = fromSignal(internal.sidebarPanels);
  const statusItems = fromSignal(internal.statusItems);

  const activeCommander = $derived(commander());
  const activeContextMenu = $derived(contextMenu());
  const activeModal = $derived(modal());
  const activeToasts = $derived(toasts());

  let viewportEl: HTMLElement | undefined = $state();

  $effect(() => {
    const dispose = bindGlobalKeyboardToFocusStack(service.focusStack);
    return () => {
      dispose();
    };
  });

  $effect(() => {
    const host = viewportEl;
    if (host === undefined) return;
    const disposer = mountViewport(host);
    return () => {
      if (typeof disposer === 'function') disposer();
      host.replaceChildren();
    };
  });
</script>

<div class="tt-workbench">
  <Header
    {fileName}
    {dirty}
    sidebarOpen={sidebarOpen()}
    resolvedTheme={resolvedTheme()}
    onToggleSidebar={() => service.toggleSidebar()}
    onToggleTheme={() => service.theme.toggleMode()}
    onOpenCommander={(anchor) => onOpenCommander?.(anchor)}
    leftActions={headerLeftActions}
    rightActions={headerRightActions}
  />

  <div class="tt-wb-body">
    <Sidebar
      open={sidebarOpen()}
      width={sidebarWidth()}
      {locale}
      {timeline}
      {timelineEmptyText}
      {fileActions}
      panels={sidebarPanels()}
      onWidthChange={(width) => service.setSidebarWidth(width)}
      {onJumpHistory}
    />

    <main
      class="tt-wb-viewport"
      bind:this={viewportEl}
      aria-label="Viewport"
    ></main>
  </div>

  <StatusBar
    {formatLabel}
    {selectedPath}
    {selectionSummary}
    {diagnosticCount}
    {frameMs}
    {slowPlugin}
    resolvedTheme={resolvedTheme()}
    {locale}
    items={statusItems()}
    {onDiagnosticClick}
    onToggleTheme={() => service.theme.toggleMode()}
    {onToggleLocale}
  />

  <Commander
    open={activeCommander !== null}
    items={activeCommander?.items ?? []}
    options={activeCommander?.options}
    focusStack={service.focusStack}
    onResolve={(item) => internal.resolveCommander(item)}
  />

  <ContextMenu
    request={activeContextMenu}
    focusStack={service.focusStack}
    onClose={() => internal.clearContextMenu()}
  />

  <ModalHost
    request={activeModal}
    focusStack={service.focusStack}
    {shortcuts}
    onClose={() => service.closeModal()}
  />

  <ToastHost
    notices={activeToasts}
    onDismiss={(id) => internal.dismissToast(id)}
  />
</div>

<style>
  .tt-workbench {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    box-sizing: border-box;
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size, 12px);
    box-shadow: none;
  }

  .tt-wb-body {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .tt-wb-viewport {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    box-sizing: border-box;
    background: var(--tt-bg);
    color: var(--tt-fg);
    box-shadow: none;
  }
</style>
