<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import type { Disposer } from '@typetree/kernel';
  import {
    resolveLocalizedText,
    type ExtensionViewDescriptor,
    type PluginContext,
    type WorkbenchExtensionHost,
  } from '@typetree/plugin-sdk';
  import type {
    AnchorRect,
    BreadcrumbSegmentView,
    BreadcrumbSiblingView,
    FileMenuAction,
    TimelineItemView,
    UiShellService,
    WorkbenchTabPreset,
    WorkbenchTabView,
  } from '../contracts.js';
  import { getUiShellInternalState } from '../service.js';
  import { resolveMenuEntries } from '../menus/menu-registry.js';
  import { bindGlobalKeyboardToFocusStack } from '../overlays/focus-bridge.js';
  import Commander from '../overlays/Commander.svelte';
  import ContextMenu from '../overlays/ContextMenu.svelte';
  import ModalHost from '../overlays/ModalHost.svelte';
  import ToastHost from '../overlays/ToastHost.svelte';
  import type { ShortcutEntry } from '../overlays/ModalHost.svelte';
  import { fromSignal } from './signal-bridge.svelte.js';
  import Header from './Header.svelte';
  import Sidebar from './Sidebar.svelte';
  import TabBar from './TabBar.svelte';
  import BreadcrumbBar from './BreadcrumbBar.svelte';
  import InspectorDock from './InspectorDock.svelte';
  import StatusBar from './StatusBar.svelte';
  import MenuBar, { type MenuBarEntry } from '../menus/MenuBar.svelte';
  import ActivityBar, {
    type ActivityBarUtilityAction,
  } from './ActivityBar.svelte';
  import ViewContainerHost from './ViewContainerHost.svelte';
  import PanelDock from './PanelDock.svelte';

  interface Props {
    service: UiShellService;
    fileName?: string;
    dirty?: boolean;
    formatLabel?: string;
    selectedPath?: string;
    selectionSummary?: string;
    diagnosticCount?: number;
    errorCount?: number;
    warningCount?: number;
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
    tabs?: readonly WorkbenchTabView[];
    tabPresets?: readonly WorkbenchTabPreset[];
    onSelectTab?: (tabId: string) => void;
    onCloseTab?: (tabId: string) => void;
    onNewTab?: () => void;
    onOpenFile?: () => void;
    onSelectPreset?: (presetId: string) => void;
    onClickTabDirty?: (tabId: string) => void;
    onSaveTab?: (tabId: string) => void;
    onCloseTabsToRight?: (tabId: string) => void;
    onCloseSavedTabs?: () => void;
    onRevealInFolder?: (tabId: string) => void;
    onReorderTab?: (
      fromTabId: string,
      toTabId: string,
      position?: 'before' | 'after',
    ) => void;
    breadcrumbs?: readonly BreadcrumbSegmentView[];
    drillLabel?: string | null;
    onSelectBreadcrumb?: (id: string) => void;
    onGetBreadcrumbSiblings?: (segmentId: string) => readonly BreadcrumbSiblingView[];
    onSelectBreadcrumbSibling?: (
      segmentId: string,
      siblingId: string,
    ) => void;
    onExitDrill?: () => void;
    onCopyBreadcrumbPath?: () => void;
    breadcrumbRightActions?: Snippet;
    tableToolbar?: Snippet;
    zoomPercent?: number;
    onZoomIn?: () => void;
    onZoomOut?: () => void;
    onZoomReset?: () => void;
    onZoomFit?: () => void;
    extensionHost?: WorkbenchExtensionHost;
    pluginContext?: PluginContext;
    menubar?: Snippet;
    showMenuBar?: boolean;
    menuBarEntries?: readonly MenuBarEntry[];
    menuContext?: unknown | (() => unknown);
    activityBar?: Snippet;
    activityBarBottomActions?: readonly ActivityBarUtilityAction[];
    activityBarBottomSlot?: Snippet;
    showActivityBar?: boolean;
    sidebar?: Snippet;
    secondarySidebar?: Snippet;
    bottomPanel?: Snippet;
    renderView?: Snippet<[ExtensionViewDescriptor]>;
    onTabContextMenu?: (tabId: string, ev: MouseEvent) => void;
    onCloseOtherTabs?: (tabId: string) => void;
    onCloseAllTabs?: () => void;
    onDuplicateTab?: (tabId: string) => void;
    onCopyTabPath?: (tabId: string) => void;
    showHeaderPanelToggles?: boolean;
    hideBreadcrumbTreeControls?: boolean;
    hideStatusZoom?: boolean;
    showFrameBudget?: boolean;
    showStatusSelectedPath?: boolean;
    showStatusLayoutToggles?: boolean;
    framelessWindow?: boolean;
    windowMaximized?: boolean;
    windowFocused?: boolean;
    onMinimizeWindow?: () => void;
    onToggleMaximizeWindow?: () => void;
    onCloseWindow?: () => void;
  }

  let {
    service,
    fileName,
    dirty = false,
    formatLabel,
    selectedPath,
    selectionSummary,
    diagnosticCount = 0,
    errorCount,
    warningCount,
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
    tabs,
    tabPresets,
    onSelectTab,
    onCloseTab,
    onNewTab,
    onOpenFile,
    onSelectPreset,
    onClickTabDirty,
    onSaveTab,
    onCloseTabsToRight,
    onCloseSavedTabs,
    onRevealInFolder,
    onReorderTab,
    breadcrumbs,
    drillLabel,
    onSelectBreadcrumb,
    onGetBreadcrumbSiblings,
    onSelectBreadcrumbSibling,
    onExitDrill,
    onCopyBreadcrumbPath,
    breadcrumbRightActions,
    tableToolbar,
    zoomPercent,
    onZoomIn,
    onZoomOut,
    onZoomReset,
    onZoomFit,
    extensionHost,
    pluginContext,
    menubar,
    showMenuBar,
    menuBarEntries,
    menuContext,
    activityBar,
    activityBarBottomActions,
    activityBarBottomSlot,
    showActivityBar,
    sidebar,
    secondarySidebar,
    bottomPanel,
    renderView,
    onTabContextMenu,
    onCloseOtherTabs,
    onCloseAllTabs,
    onDuplicateTab,
    onCopyTabPath,
    showHeaderPanelToggles = true,
    hideBreadcrumbTreeControls = false,
    hideStatusZoom = false,
    showFrameBudget = false,
    showStatusSelectedPath = false,
    showStatusLayoutToggles,
    framelessWindow = false,
    windowMaximized = false,
    windowFocused = true,
    onMinimizeWindow,
    onToggleMaximizeWindow,
    onCloseWindow,
  }: Props = $props();

  const internal = untrack(() => getUiShellInternalState(service));

  const sidebarOpen = fromSignal(internal.sidebarOpen);
  const sidebarWidth = fromSignal(internal.sidebarWidth);
  const inspectorOpen = fromSignal(internal.inspectorOpen);
  const inspectorWidth = fromSignal(internal.inspectorWidth);
  const inspectorActiveTab = fromSignal(internal.inspectorActiveTab);
  const inspectorTabs = fromSignal(internal.inspectorTabs);
  const resolvedTheme = fromSignal(untrack(() => service.theme.resolvedMode));
  const commander = fromSignal(internal.commander);
  const contextMenu = fromSignal(internal.contextMenu);
  const modal = fromSignal(internal.modal);
  const toasts = fromSignal(internal.toasts);
  const sidebarPanels = fromSignal(internal.sidebarPanels);
  const statusItems = fromSignal(internal.statusItems);
  const activeActivityId = fromSignal(internal.activeActivityId);
  const activeSecondaryContainerId = fromSignal(
    internal.activeSecondaryContainerId,
  );
  const bottomPanelOpen = fromSignal(internal.bottomPanelOpen);
  const bottomPanelHeight = fromSignal(internal.bottomPanelHeight);
  const bottomPanelMaximized = fromSignal(internal.bottomPanelMaximized);
  const activeBottomViewId = fromSignal(internal.activeBottomViewId);
  const viewContainers = fromSignal(internal.viewContainers);
  const views = fromSignal(internal.views);
  const menuItems = fromSignal(internal.menuItems);
  const lastRevealedViewId = fromSignal(internal.lastRevealedViewId);

  const activeCommander = $derived(commander());
  const activeContextMenu = $derived(contextMenu());
  const activeModal = $derived(modal());
  const activeToasts = $derived(toasts());

  const sidebarContainers = $derived(
    viewContainers().filter((c) => c.location === 'sidebar'),
  );
  const secondaryContainers = $derived(
    viewContainers().filter((c) => c.location === 'secondary'),
  );
  const bottomContainerIds = $derived(
    new Set(
      viewContainers()
        .filter((c) => c.location === 'bottom')
        .map((c) => c.id),
    ),
  );
  const activeSidebarContainer = $derived(
    sidebarContainers.find((c) => c.id === activeActivityId()) ??
      sidebarContainers[0] ??
      null,
  );
  const activeSidebarViews = $derived(
    activeSidebarContainer !== null
      ? views().filter((v) => v.containerId === activeSidebarContainer.id)
      : [],
  );
  const activeSecondaryContainer = $derived(
    secondaryContainers.find((c) => c.id === activeSecondaryContainerId()) ??
      secondaryContainers[0] ??
      null,
  );
  const activeSecondaryViews = $derived(
    activeSecondaryContainer !== null
      ? views().filter((v) => v.containerId === activeSecondaryContainer.id)
      : [],
  );
  const secondarySwitcherItems = $derived.by(() => {
    void locale;
    return secondaryContainers.map((container) => ({
      id: container.id,
      title: resolveLocalizedText(container.title),
    }));
  });
  const bottomViews = $derived(
    views().filter(
      (v) => v.containerId === 'bottom' || bottomContainerIds.has(v.containerId),
    ),
  );
  const hasRightSidebar = $derived(
    secondarySidebar !== undefined ||
      secondaryContainers.length > 0 ||
      inspectorTabs().length > 0,
  );
  const hasBottomPanel = $derived(
    bottomPanel !== undefined || bottomViews.length > 0,
  );
  const resolvedMenuCtx = $derived(
    typeof menuContext === 'function'
      ? (menuContext as () => unknown)()
      : menuContext,
  );
  const editorTitleActions = $derived(
    resolveMenuEntries(menuItems(), 'editor/title', resolvedMenuCtx),
  );

  const MIN_VIEWPORT_WIDTH = 320;
  const activityBarVisible = $derived(
    activityBar !== undefined ||
      showActivityBar === true ||
      sidebarContainers.length > 0,
  );

  let viewportEl: HTMLElement | undefined = $state();
  let bodyEl: HTMLDivElement | undefined = $state();
  let bodyWidth = $state(0);

  const clampedPaneWidths = $derived.by(() => {
    const wantedSidebar = sidebarOpen() ? sidebarWidth() : 0;
    const wantedInspector =
      hasRightSidebar && inspectorOpen() ? inspectorWidth() : 0;
    const total = bodyWidth;
    if (!(total > 0) || wantedSidebar + wantedInspector <= 0) {
      return {
        sidebar: sidebarWidth(),
        inspector: inspectorWidth(),
      };
    }
    const activityWidth = activityBarVisible ? 32 : 0;
    const budget = Math.max(
      0,
      total - activityWidth - MIN_VIEWPORT_WIDTH,
    );
    const combined = wantedSidebar + wantedInspector;
    if (combined <= budget) {
      return {
        sidebar: sidebarWidth(),
        inspector: inspectorWidth(),
      };
    }
    const ratio = budget / combined;
    let nextSidebar = Math.floor(wantedSidebar * ratio);
    let nextInspector = Math.floor(wantedInspector * ratio);
    const used = nextSidebar + nextInspector;
    if (used < budget) {
      if (wantedInspector >= wantedSidebar) nextInspector += budget - used;
      else nextSidebar += budget - used;
    }
    return {
      sidebar: Math.max(0, nextSidebar),
      inspector: Math.max(0, nextInspector),
    };
  });

  const effectiveSidebarWidth = $derived(
    sidebarOpen() ? clampedPaneWidths.sidebar : sidebarWidth(),
  );
  const effectiveInspectorWidth = $derived(
    hasRightSidebar && inspectorOpen()
      ? clampedPaneWidths.inspector
      : inspectorWidth(),
  );

  $effect(() => {
    const el = bodyEl;
    if (el === undefined) return;
    const measure = (): void => {
      const rectWidth = el.getBoundingClientRect().width;
      const nextWidth = rectWidth > 0 ? rectWidth : el.clientWidth;
      if (Number.isFinite(nextWidth) && nextWidth > 0) {
        bodyWidth = nextWidth;
      }
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const entryWidth = entries[0]?.contentRect.width;
        if (
          typeof entryWidth === 'number' &&
          Number.isFinite(entryWidth) &&
          entryWidth > 0
        ) {
          bodyWidth = entryWidth;
        } else {
          measure();
        }
      });
      observer.observe(el);
    }
    const view =
      el.ownerDocument?.defaultView ??
      (typeof window !== 'undefined' ? window : null);
    view?.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      view?.removeEventListener('resize', measure);
    };
  });

  $effect(() => {
    const dispose = bindGlobalKeyboardToFocusStack(service.focusStack);
    return () => {
      dispose();
    };
  });

  $effect(() => {
    if (extensionHost === undefined) return;
    const dispose = service.attachExtensionHost(extensionHost);
    return () => {
      dispose();
    };
  });

  $effect(() => {
    if (!hasBottomPanel) return;
    if (typeof window === 'undefined') return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (
        (ev.ctrlKey || ev.metaKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 'j' &&
        !ev.defaultPrevented
      ) {
        ev.preventDefault();
        service.toggleBottomPanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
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

{#snippet defaultMenubar()}
  <MenuBar
    menus={menuBarEntries}
    registry={service.menuRegistry}
    context={menuContext}
    focusStack={service.focusStack}
    {locale}
  />
{/snippet}

{#snippet secondarySwitcher()}
  <div
    class="tt-wb-secondary-switcher"
    role="tablist"
    aria-label={locale !== undefined && locale.toLowerCase().startsWith('zh')
      ? '右侧视图容器'
      : 'Secondary view containers'}
  >
    {#each secondarySwitcherItems as item (item.id)}
      <button
        type="button"
        role="tab"
        class={`tt-wb-sec-switch-btn${item.id === activeSecondaryContainer?.id ? ' tt-wb-sec-switch-btn--active' : ''}`}
        aria-selected={item.id === activeSecondaryContainer?.id}
        title={item.title}
        onclick={() => service.setActiveSecondaryContainer(item.id)}
      >{item.title}</button>
    {/each}
  </div>
{/snippet}

<div
  class={`tt-workbench${framelessWindow ? ' tt-workbench--frameless' : ''}${framelessWindow && windowMaximized ? ' tt-workbench--maximized' : ''}${framelessWindow && !windowFocused ? ' tt-workbench--unfocused' : ''}`}
>
  <Header
    {fileName}
    {dirty}
    {locale}
    sidebarOpen={sidebarOpen()}
    bottomPanelOpen={bottomPanelOpen()}
    inspectorOpen={inspectorOpen()}
    showPanelToggles={showHeaderPanelToggles}
    resolvedTheme={resolvedTheme()}
    onToggleSidebar={() => service.toggleSidebar()}
    onToggleBottomPanel={hasBottomPanel
      ? () => service.toggleBottomPanel()
      : undefined}
    onToggleInspector={hasRightSidebar
      ? () => service.toggleInspector()
      : undefined}
    onToggleTheme={() => service.theme.toggleMode()}
    onOpenCommander={(anchor) => onOpenCommander?.(anchor)}
    leftActions={headerLeftActions}
    rightActions={headerRightActions}
    editorTitleActions={editorTitleActions}
    actionContext={resolvedMenuCtx}
    focusStack={service.focusStack}
    {framelessWindow}
    {windowMaximized}
    {windowFocused}
    {onMinimizeWindow}
    {onToggleMaximizeWindow}
    {onCloseWindow}
    menubar={menubar ??
      (showMenuBar === true || menuBarEntries !== undefined
        ? defaultMenubar
        : undefined)}
  />

  <div class="tt-wb-body" bind:this={bodyEl}>
    {#if activityBar !== undefined}
      {@render activityBar()}
    {:else if showActivityBar === true || sidebarContainers.length > 0}
      <ActivityBar
        containers={sidebarContainers}
        activeId={activeSidebarContainer?.id ?? activeActivityId()}
        {locale}
        sidebarOpen={sidebarOpen()}
        onSelect={(id) => service.selectActivity(id)}
        bottomActions={activityBarBottomActions}
        bottomSlot={activityBarBottomSlot}
      />
    {/if}

    {#if sidebar !== undefined}
      {@render sidebar()}
    {:else if sidebarContainers.length > 0}
      <ViewContainerHost
        side="left"
        {locale}
        {service}
        open={sidebarOpen()}
        width={effectiveSidebarWidth}
        container={activeSidebarContainer}
        views={activeSidebarViews}
        menuRegistry={service.menuRegistry}
        {menuContext}
        focusStack={service.focusStack}
        {pluginContext}
        revealedViewId={lastRevealedViewId()}
        onWidthChange={(w) => service.setSidebarWidth(w)}
        {renderView}
      />
    {:else}
      <Sidebar
        open={sidebarOpen()}
        width={effectiveSidebarWidth}
        {locale}
        {timeline}
        {timelineEmptyText}
        {fileActions}
        panels={sidebarPanels()}
        onWidthChange={(width) => service.setSidebarWidth(width)}
        {onJumpHistory}
      />
    {/if}

    <div class="tt-wb-center">
      {#if tabs && tabs.length > 0}
        <TabBar
          {tabs}
          presets={tabPresets}
          {locale}
          focusStack={service.focusStack}
          menuRegistry={service.menuRegistry}
          {menuContext}
          {onSelectTab}
          {onCloseTab}
          {onNewTab}
          {onOpenFile}
          {onSelectPreset}
          onClickDirty={onClickTabDirty}
          {onTabContextMenu}
          {onSaveTab}
          {onCloseOtherTabs}
          {onCloseAllTabs}
          {onCloseTabsToRight}
          {onCloseSavedTabs}
          {onDuplicateTab}
          {onCopyTabPath}
          {onRevealInFolder}
          {onReorderTab}
        />
      {/if}

      {#if (breadcrumbs && breadcrumbs.length > 0) || (drillLabel !== undefined && drillLabel !== null && drillLabel !== '')}
        <BreadcrumbBar
          segments={breadcrumbs ?? []}
          {drillLabel}
          {locale}
          portal={service.portal}
          onSelectSegment={onSelectBreadcrumb}
          onGetSiblings={onGetBreadcrumbSiblings}
          onSelectSibling={onSelectBreadcrumbSibling}
          {onExitDrill}
          onCopyPath={onCopyBreadcrumbPath}
          rightActions={breadcrumbRightActions}
          hideTreeControls={hideBreadcrumbTreeControls}
        />
      {/if}

      <div class="tt-wb-viewport-stage">
        <main
          class="tt-wb-viewport"
          bind:this={viewportEl}
          aria-label="Viewport"
        ></main>
        {#if tableToolbar}
          <div
            class="tt-wb-viewport-overlay"
            data-tt-viewport-top-overlay
          >
            {@render tableToolbar()}
          </div>
        {/if}
      </div>

      {#if bottomPanel !== undefined}
        {@render bottomPanel()}
      {:else if bottomViews.length > 0}
        <PanelDock
          open={bottomPanelOpen()}
          height={bottomPanelHeight()}
          maximized={bottomPanelMaximized()}
          {locale}
          views={bottomViews}
          activeViewId={activeBottomViewId()}
          menuRegistry={service.menuRegistry}
          {menuContext}
          {pluginContext}
          onHeightChange={(h) => service.setBottomPanelHeight(h)}
          onSelectView={(id) => service.setActiveBottomViewId(id)}
          onToggleMaximize={() => service.toggleBottomPanelMaximized()}
          onClose={() => service.setBottomPanelOpen(false)}
          {renderView}
        />
      {/if}
    </div>

    {#if secondarySidebar !== undefined}
      {@render secondarySidebar()}
    {:else if secondaryContainers.length > 0}
      <ViewContainerHost
        side="right"
        {locale}
        {service}
        open={inspectorOpen()}
        width={effectiveInspectorWidth}
        container={activeSecondaryContainer}
        views={activeSecondaryViews}
        menuRegistry={service.menuRegistry}
        {menuContext}
        focusStack={service.focusStack}
        {pluginContext}
        switcher={secondaryContainers.length > 1
          ? secondarySwitcher
          : undefined}
        revealedViewId={lastRevealedViewId()}
        onWidthChange={(w) => service.setInspectorWidth(w)}
        onClose={() => service.setInspectorOpen(false)}
        {renderView}
      />
    {:else if inspectorTabs().length > 0}
      <InspectorDock
        open={inspectorOpen()}
        width={effectiveInspectorWidth}
        tabs={inspectorTabs()}
        activeTabId={inspectorActiveTab()}
        {locale}
        onWidthChange={(w) => service.setInspectorWidth(w)}
        onSelectTab={(id) => service.setInspectorActiveTab(id)}
        onClose={() => service.setInspectorOpen(false)}
      />
    {/if}
  </div>

  <StatusBar
    {formatLabel}
    {selectedPath}
    {selectionSummary}
    {diagnosticCount}
    {errorCount}
    {warningCount}
    {frameMs}
    {slowPlugin}
    resolvedTheme={resolvedTheme()}
    {locale}
    hideZoom={hideStatusZoom}
    {showFrameBudget}
    showSelectedPath={showStatusSelectedPath}
    showLayoutToggles={showStatusLayoutToggles ?? !showHeaderPanelToggles}
    items={statusItems()}
    {onDiagnosticClick}
    onToggleTheme={() => service.theme.toggleMode()}
    {onToggleLocale}
    {zoomPercent}
    {onZoomIn}
    {onZoomOut}
    {onZoomReset}
    {onZoomFit}
    inspectorOpen={inspectorOpen()}
    onToggleInspector={hasRightSidebar
      ? () => service.toggleInspector()
      : undefined}
    bottomPanelOpen={bottomPanelOpen()}
    onToggleBottomPanel={hasBottomPanel
      ? () => service.toggleBottomPanel()
      : undefined}
  />

  <Commander
    open={activeCommander !== null}
    items={activeCommander?.items ?? []}
    options={activeCommander?.options}
    focusStack={service.focusStack}
    {locale}
    onResolve={(item) => internal.resolveCommander(item)}
  />

  <ContextMenu
    request={activeContextMenu}
    focusStack={service.focusStack}
    {locale}
    onClose={() => internal.clearContextMenu()}
  />

  <ModalHost
    request={activeModal}
    focusStack={service.focusStack}
    {shortcuts}
    {locale}
    onClose={() => service.closeModal()}
  />

  <ToastHost
    notices={activeToasts}
    {locale}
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

  .tt-workbench--frameless {
    border: var(--tt-window-border-size, 3px) solid var(--tt-window-border);
    overflow: visible;
  }

  .tt-workbench--frameless.tt-workbench--unfocused {
    border-color: var(--tt-window-border-inactive, var(--tt-window-border));
  }

  .tt-workbench--frameless.tt-workbench--maximized {
    border-width: 0;
  }

  .tt-wb-body {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .tt-wb-center {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .tt-wb-viewport-stage {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .tt-wb-viewport {
    position: relative;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    box-sizing: border-box;
    background: var(--tt-bg);
    color: var(--tt-fg);
    box-shadow: none;
  }

  .tt-wb-viewport-overlay {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 25;
    display: flex;
    flex-direction: column;
    pointer-events: none;
  }

  .tt-wb-viewport-overlay > :global(*) {
    pointer-events: auto;
  }
</style>
