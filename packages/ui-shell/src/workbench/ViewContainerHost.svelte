<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import type { FocusStack } from '@typetree/core';
  import type {
    ExtensionMenuItemDescriptor,
    ExtensionViewDescriptor,
    MenuLocation,
    PluginContext,
    ViewContainerDescriptor,
  } from '@typetree/plugin-sdk';
  import { resolveLocalizedText } from '@typetree/plugin-sdk';
  import type { AnchorRect, UiShellService } from '../contracts.js';
  import {
    INSPECTOR_DEFAULT_WIDTH,
    INSPECTOR_MAX_WIDTH,
    INSPECTOR_MIN_WIDTH,
    SIDEBAR_DEFAULT_WIDTH,
    SIDEBAR_MAX_WIDTH,
    SIDEBAR_MIN_WIDTH,
  } from '../service.js';
  import MenuSurface from '../menus/MenuSurface.svelte';
  import {
    resolveMenuEntries,
    type MenuRegistry,
    type ResolvedMenuEntry,
  } from '../menus/menu-registry.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import { fromSignal } from './signal-bridge.svelte.js';
  import ViewPane from './ViewPane.svelte';

  interface Props {
    open: boolean;
    width: number;
    side?: 'left' | 'right';
    locale?: string;
    service?: UiShellService;
    container: ViewContainerDescriptor | null;
    views: readonly ExtensionViewDescriptor[];
    menuRegistry?: MenuRegistry;
    menuContext?: unknown | (() => unknown);
    focusStack?: FocusStack;
    pluginContext?: PluginContext;
    minWidth?: number;
    maxWidth?: number;
    defaultWidth?: number;
    revealedViewId?: string | null;
    onWidthChange?: (width: number) => void;
    onClose?: () => void;
    headerActions?: Snippet;
    switcher?: Snippet;
    renderView?: Snippet<[ExtensionViewDescriptor]>;
  }

  let {
    open,
    width,
    side,
    locale,
    service,
    container,
    views,
    menuRegistry,
    menuContext,
    focusStack,
    pluginContext,
    minWidth,
    maxWidth,
    defaultWidth,
    revealedViewId,
    onWidthChange,
    onClose,
    headerActions,
    switcher,
    renderView,
  }: Props = $props();

  const boundService = untrack(() => service);

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const containerTitle = $derived.by(() => {
    void locale;
    return container !== null ? resolveLocalizedText(container.title) : '';
  });
  const hostLabel = $derived(
    containerTitle !== ''
      ? containerTitle
      : isZh
        ? '视图容器'
        : 'View container',
  );

  const resolvedSide = $derived(side === 'right' ? 'right' : 'left');
  const lowerWidth = $derived(
    minWidth ??
      (resolvedSide === 'right' ? INSPECTOR_MIN_WIDTH : SIDEBAR_MIN_WIDTH),
  );
  const upperWidth = $derived(
    Math.max(
      lowerWidth,
      maxWidth ??
        (resolvedSide === 'right' ? INSPECTOR_MAX_WIDTH : SIDEBAR_MAX_WIDTH),
    ),
  );
  const preferredWidth = $derived(
    defaultWidth ??
      (resolvedSide === 'right'
        ? INSPECTOR_DEFAULT_WIDTH
        : SIDEBAR_DEFAULT_WIDTH),
  );

  let localCollapsedMap = $state<Record<string, boolean>>({});
  let localHiddenMap = $state<Record<string, boolean>>({});
  let localWeightMap = $state<Record<string, number>>({});

  const readCollapsedMap =
    boundService !== undefined
      ? fromSignal(boundService.collapsedPanes)
      : () => localCollapsedMap;
  const readHiddenMap =
    boundService !== undefined
      ? fromSignal(boundService.hiddenViews)
      : () => localHiddenMap;
  const readWeightMap =
    boundService !== undefined
      ? fromSignal(boundService.paneWeights)
      : () => localWeightMap;

  function setCollapsedValue(viewId: string, collapsed: boolean): void {
    if (boundService !== undefined) {
      boundService.setPaneCollapsed(viewId, collapsed);
    } else {
      localCollapsedMap = { ...localCollapsedMap, [viewId]: collapsed };
    }
  }

  function setHiddenValue(viewId: string, hidden: boolean): void {
    if (boundService !== undefined) {
      boundService.setViewHidden(viewId, hidden);
    } else {
      localHiddenMap = { ...localHiddenMap, [viewId]: hidden };
    }
  }

  function setWeightValue(viewId: string, weight: number): void {
    if (boundService !== undefined) {
      boundService.setPaneWeight(viewId, weight);
    } else {
      localWeightMap = { ...localWeightMap, [viewId]: weight };
    }
  }

  let moreOpen = $state(false);
  let moreAnchor = $state<AnchorRect | null>(null);
  let moreButtonEl: HTMLButtonElement | undefined = $state();

  let panesEl: HTMLDivElement | undefined = $state();

  let edgeResizing = $state(false);
  let edgeDrag: {
    readonly pointerId: number;
    readonly startX: number;
    readonly startWidth: number;
  } | null = null;

  interface RowDrag {
    readonly pointerId: number;
    readonly startY: number;
    readonly upperId: string;
    readonly lowerId: string;
    readonly upperHeight: number;
    readonly lowerHeight: number;
    readonly upperWeight: number;
    readonly lowerWeight: number;
  }

  let rowDrag: RowDrag | null = null;
  let activeSplitterKey = $state<string | null>(null);

  const visibleViews = $derived(
    views.filter((view) => readHiddenMap()[view.id] !== true),
  );

  const registryReaders = new WeakMap<
    MenuRegistry,
    () => readonly ExtensionMenuItemDescriptor[]
  >();

  function readRegistryItems(
    registry: MenuRegistry,
  ): readonly ExtensionMenuItemDescriptor[] {
    let reader = registryReaders.get(registry);
    if (reader === undefined) {
      reader = fromSignal(registry.items);
      registryReaders.set(registry, reader);
    }
    return reader();
  }

  function resolveLocationEntries(
    location: MenuLocation,
    ctx: unknown,
  ): readonly ResolvedMenuEntry[] {
    const registry = menuRegistry;
    if (registry === undefined) return [];
    return resolveMenuEntries(readRegistryItems(registry), location, ctx);
  }

  function resolveBaseContext(): unknown {
    if (typeof menuContext === 'function') {
      return (menuContext as () => unknown)();
    }
    return menuContext;
  }

  function mergedContext(extra: Record<string, unknown>): Record<string, unknown> {
    const base = resolveBaseContext();
    const baseObject: Record<string, unknown> =
      typeof base === 'object' && base !== null
        ? { ...(base as Record<string, unknown>) }
        : {};
    return { ...baseObject, ...extra };
  }

  function clampWidth(value: number): number {
    const fallback = Number.isFinite(preferredWidth)
      ? preferredWidth
      : lowerWidth;
    const safe = Number.isFinite(value) ? value : fallback;
    const rounded = Math.round(safe);
    return Math.min(upperWidth, Math.max(lowerWidth, rounded));
  }

  function isCollapsed(view: ExtensionViewDescriptor): boolean {
    const stored = readCollapsedMap()[view.id];
    if (stored !== undefined) return stored;
    return view.defaultCollapsed === true;
  }

  function isHidden(view: ExtensionViewDescriptor): boolean {
    return readHiddenMap()[view.id] === true;
  }

  function getWeight(view: ExtensionViewDescriptor): number {
    const stored = readWeightMap()[view.id];
    if (stored !== undefined && Number.isFinite(stored) && stored > 0) {
      return stored;
    }
    if (view.defaultHeight !== undefined && view.defaultHeight > 0) {
      return view.defaultHeight;
    }
    return 100;
  }

  function paneFlexStyle(view: ExtensionViewDescriptor): string {
    return `flex: ${getWeight(view)} 1 0; min-height: 60px; overflow: hidden;`;
  }

  function toggleHidden(view: ExtensionViewDescriptor): void {
    setHiddenValue(view.id, !isHidden(view));
  }

  function restoreContainerViews(): void {
    const containerId = container?.id;
    if (containerId === undefined || containerId === '') return;
    if (boundService !== undefined) {
      boundService.restoreAllViewsInContainer(containerId);
      return;
    }
    const next = { ...localHiddenMap };
    for (const view of views) {
      next[view.id] = false;
    }
    localHiddenMap = next;
  }

  function buildViewContext(
    view: ExtensionViewDescriptor,
  ): Record<string, unknown> {
    return mergedContext({ viewId: view.id, containerId: container?.id });
  }

  const moreMenuContext = $derived.by((): unknown =>
    mergedContext({ containerId: container?.id }),
  );

  const moreEntries = $derived.by((): readonly ResolvedMenuEntry[] => {
    void locale;
    const entries: ResolvedMenuEntry[] = [];
    let order = 0;
    for (const view of views) {
      entries.push({
        kind: 'item',
        id: `tt-vc-toggle:${view.id}`,
        group: '1_views',
        order: order++,
        label: resolveLocalizedText(view.title),
        ...(view.icon !== undefined ? { icon: view.icon } : {}),
        checked: !isHidden(view),
        disabled: false,
        danger: false,
        run: () => {
          toggleHidden(view);
        },
      });
    }
    const extra = resolveLocationEntries('container/more', moreMenuContext);
    if (entries.length > 0 && extra.length > 0) {
      entries.push({ kind: 'separator', id: 'tt-vc-toggle-sep' });
    }
    for (const entry of extra) {
      entries.push(entry);
    }
    return entries;
  });

  interface ViewRenderState {
    readonly view: ExtensionViewDescriptor;
    readonly actionContext: Record<string, unknown>;
    readonly actions: readonly ResolvedMenuEntry[];
  }

  const visibleViewStates = $derived.by((): readonly ViewRenderState[] =>
    visibleViews.map((view) => {
      const actionContext = buildViewContext(view);
      return {
        view,
        actionContext,
        actions: resolveLocationEntries('view/title', actionContext),
      };
    }),
  );

  $effect(() => {
    if (!open) {
      moreOpen = false;
    }
  });

  $effect(() => {
    const targetId = revealedViewId;
    if (targetId === null || targetId === undefined || targetId === '') return;
    const match = views.find((view) => view.id === targetId);
    if (match === undefined) return;
    setHiddenValue(targetId, false);
    setCollapsedValue(targetId, false);
  });

  function toggleMoreMenu(): void {
    if (moreOpen) {
      moreOpen = false;
      return;
    }
    const el = moreButtonEl;
    if (el !== undefined) {
      const rect = el.getBoundingClientRect();
      moreAnchor = {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      };
    } else {
      moreAnchor = null;
    }
    moreOpen = true;
  }

  function hasExpandedAtOrAbove(index: number): boolean {
    for (let i = 0; i <= index; i++) {
      const view = visibleViews[i];
      if (view !== undefined && !isCollapsed(view)) return true;
    }
    return false;
  }

  function hasExpandedAtOrBelow(index: number): boolean {
    for (let i = index; i < visibleViews.length; i++) {
      const view = visibleViews[i];
      if (view !== undefined && !isCollapsed(view)) return true;
    }
    return false;
  }

  function splitterKey(index: number): string {
    const above = visibleViews[index]?.id ?? '';
    const below = visibleViews[index + 1]?.id ?? '';
    return `${above}:${below}`;
  }

  function nearestExpandedAbove(index: number): ExtensionViewDescriptor | null {
    for (let i = index; i >= 0; i--) {
      const view = visibleViews[i];
      if (view !== undefined && !isCollapsed(view)) return view;
    }
    return null;
  }

  function nearestExpandedBelow(index: number): ExtensionViewDescriptor | null {
    for (let i = index; i < visibleViews.length; i++) {
      const view = visibleViews[i];
      if (view !== undefined && !isCollapsed(view)) return view;
    }
    return null;
  }

  function findPaneElement(viewId: string): HTMLElement | null {
    const root = panesEl;
    if (root === undefined) return null;
    const panes = root.querySelectorAll<HTMLElement>('.tt-view-pane');
    for (const pane of panes) {
      if (pane.dataset['viewId'] === viewId) return pane;
    }
    return null;
  }

  function capturePointer(ev: PointerEvent): void {
    const target = ev.currentTarget;
    if (
      target instanceof HTMLElement &&
      typeof target.setPointerCapture === 'function'
    ) {
      try {
        target.setPointerCapture(ev.pointerId);
      } catch {
        // Synthetic pointer events may not own an active pointer.
      }
    }
  }

  function releasePointer(ev: PointerEvent): void {
    const target = ev.currentTarget;
    if (
      target instanceof HTMLElement &&
      typeof target.releasePointerCapture === 'function'
    ) {
      try {
        if (
          typeof target.hasPointerCapture !== 'function' ||
          target.hasPointerCapture(ev.pointerId)
        ) {
          target.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Synthetic pointer events may not own an active pointer.
      }
    }
  }

  function applyRowDragDelta(drag: RowDrag, rawDelta: number): void {
    const totalHeight = drag.upperHeight + drag.lowerHeight;
    if (!(totalHeight > 0)) return;
    const minDelta = 64 - drag.upperHeight;
    const maxDelta = drag.lowerHeight - 64;
    const clampedDelta =
      minDelta <= maxDelta
        ? Math.min(maxDelta, Math.max(minDelta, rawDelta))
        : 0;
    const pairTotalWeight = drag.upperWeight + drag.lowerWeight;
    if (!(pairTotalWeight > 0)) return;
    const ratio = (drag.upperHeight + clampedDelta) / totalHeight;
    const nextUpperWeight = Math.max(1, pairTotalWeight * ratio);
    const nextLowerWeight = Math.max(1, pairTotalWeight - nextUpperWeight);
    setWeightValue(drag.upperId, nextUpperWeight);
    setWeightValue(drag.lowerId, nextLowerWeight);
  }

  function resetViewWeights(): void {
    for (const view of views) {
      setWeightValue(view.id, 100);
    }
  }

  function handleRowPointerDown(ev: PointerEvent, index: number): void {
    const upper = nearestExpandedAbove(index);
    const lower = nearestExpandedBelow(index + 1);
    if (upper === null || lower === null) return;
    const upperEl = findPaneElement(upper.id);
    const lowerEl = findPaneElement(lower.id);
    let upperHeight = upperEl?.getBoundingClientRect().height ?? 0;
    let lowerHeight = lowerEl?.getBoundingClientRect().height ?? 0;
    if (!(upperHeight > 0)) upperHeight = getWeight(upper);
    if (!(lowerHeight > 0)) lowerHeight = getWeight(lower);
    if (!(upperHeight > 0) || !(lowerHeight > 0)) return;
    capturePointer(ev);
    ev.preventDefault();
    rowDrag = {
      pointerId: ev.pointerId,
      startY: ev.clientY,
      upperId: upper.id,
      lowerId: lower.id,
      upperHeight,
      lowerHeight,
      upperWeight: getWeight(upper),
      lowerWeight: getWeight(lower),
    };
    activeSplitterKey = splitterKey(index);
  }

  function handleRowPointerMove(ev: PointerEvent): void {
    const drag = rowDrag;
    if (drag === null) return;
    applyRowDragDelta(drag, ev.clientY - drag.startY);
  }

  function handleRowPointerEnd(ev: PointerEvent): void {
    if (rowDrag === null) return;
    rowDrag = null;
    activeSplitterKey = null;
    releasePointer(ev);
  }

  function handleRowDoubleClick(): void {
    resetViewWeights();
  }

  function handleRowKeyDown(ev: KeyboardEvent, index: number): void {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown' && ev.key !== 'Home') {
      return;
    }
    if (ev.key === 'Home') {
      ev.preventDefault();
      resetViewWeights();
      return;
    }
    const upper = nearestExpandedAbove(index);
    const lower = nearestExpandedBelow(index + 1);
    if (upper === null || lower === null) return;
    const upperEl = findPaneElement(upper.id);
    const lowerEl = findPaneElement(lower.id);
    let upperHeight = upperEl?.getBoundingClientRect().height ?? 0;
    let lowerHeight = lowerEl?.getBoundingClientRect().height ?? 0;
    if (!(upperHeight > 0)) upperHeight = getWeight(upper);
    if (!(lowerHeight > 0)) lowerHeight = getWeight(lower);
    if (!(upperHeight > 0) || !(lowerHeight > 0)) return;
    ev.preventDefault();
    const drag: RowDrag = {
      pointerId: -1,
      startY: 0,
      upperId: upper.id,
      lowerId: lower.id,
      upperHeight,
      lowerHeight,
      upperWeight: getWeight(upper),
      lowerWeight: getWeight(lower),
    };
    applyRowDragDelta(drag, ev.key === 'ArrowDown' ? 12 : -12);
  }

  function handleEdgePointerDown(ev: PointerEvent): void {
    capturePointer(ev);
    edgeDrag = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startWidth: width,
    };
    edgeResizing = true;
  }

  function handleEdgePointerMove(ev: PointerEvent): void {
    const drag = edgeDrag;
    if (drag === null) return;
    const delta = ev.clientX - drag.startX;
    const nextWidth =
      resolvedSide === 'right'
        ? drag.startWidth - delta
        : drag.startWidth + delta;
    onWidthChange?.(clampWidth(nextWidth));
  }

  function handleEdgePointerEnd(ev: PointerEvent): void {
    if (edgeDrag === null) return;
    edgeDrag = null;
    edgeResizing = false;
    releasePointer(ev);
  }

  function handleEdgeDoubleClick(): void {
    onWidthChange?.(clampWidth(preferredWidth));
  }

  function handleEdgeKeyDown(ev: KeyboardEvent): void {
    switch (ev.key) {
      case 'ArrowLeft':
        ev.preventDefault();
        onWidthChange?.(
          clampWidth(width + (resolvedSide === 'right' ? 12 : -12)),
        );
        break;
      case 'ArrowRight':
        ev.preventDefault();
        onWidthChange?.(
          clampWidth(width + (resolvedSide === 'right' ? -12 : 12)),
        );
        break;
      case 'Home':
        ev.preventDefault();
        onWidthChange?.(clampWidth(preferredWidth));
        break;
      default:
        break;
    }
  }
</script>

{#if open}
  <aside
    class={`tt-vc-host tt-vc-host--${resolvedSide}`}
    style:width={`${width}px`}
    aria-label={hostLabel}
  >
    {#if switcher !== undefined}
      <div class="tt-vc-switcher">{@render switcher()}</div>
    {/if}
    <div class="tt-vc-inner">
      <div class="tt-vc-header">
        <span class="tt-vc-title">{containerTitle}</span>
        {#if headerActions !== undefined}
          <div class="tt-vc-header-actions">
            {@render headerActions()}
          </div>
        {/if}
        <button
          type="button"
          class="tt-vc-btn"
          aria-label={isZh ? '更多视图' : 'More views'}
          title={isZh ? '更多视图' : 'More views'}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          bind:this={moreButtonEl}
          onclick={toggleMoreMenu}
        >
          <span class="tt-vc-btn-icon" aria-hidden="true">
            {@html renderIconSvg('ellipsis', 12)}
          </span>
        </button>
        {#if onClose !== undefined}
          <button
            type="button"
            class="tt-vc-btn"
            aria-label={isZh ? '关闭' : 'Close'}
            title={isZh ? '关闭' : 'Close'}
            onclick={() => onClose?.()}
          >
            <span class="tt-vc-btn-icon" aria-hidden="true">
              {@html renderIconSvg('x', 12)}
            </span>
          </button>
        {/if}
      </div>

      <div class="tt-vc-panes" bind:this={panesEl}>
        {#if views.length > 0 && visibleViewStates.length === 0}
          <div class="tt-vc-empty" role="status">
            <span class="tt-vc-empty-text">
              {isZh ? '所有视图已隐藏' : 'All views hidden'}
            </span>
            <button
              type="button"
              class="tt-vc-restore"
              onclick={restoreContainerViews}
            >
              {isZh ? '恢复视图' : 'Restore'}
            </button>
          </div>
        {/if}
        {#each visibleViewStates as item, index (item.view.id)}
          {#if renderView !== undefined}
            <ViewPane
              view={item.view}
              {locale}
              collapsed={isCollapsed(item.view)}
              {pluginContext}
              actions={item.actions}
              actionContext={item.actionContext}
              flexStyle={paneFlexStyle(item.view)}
              onToggle={(collapsed) => {
                setCollapsedValue(item.view.id, collapsed);
              }}
            >
              {@render renderView(item.view)}
            </ViewPane>
          {:else}
            <ViewPane
              view={item.view}
              {locale}
              collapsed={isCollapsed(item.view)}
              {pluginContext}
              actions={item.actions}
              actionContext={item.actionContext}
              flexStyle={paneFlexStyle(item.view)}
              onToggle={(collapsed) => {
                setCollapsedValue(item.view.id, collapsed);
              }}
            />
          {/if}

          {#if index < visibleViewStates.length - 1 && hasExpandedAtOrAbove(index) && hasExpandedAtOrBelow(index + 1)}
            <div class="tt-vc-row-splitter">
              <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
              <div
                class={`tt-vc-row-splitter-hit${activeSplitterKey === splitterKey(index) ? ' tt-vc-row-splitter-hit--active' : ''}`}
                role="separator"
                aria-orientation="horizontal"
                aria-label={isZh ? '调整视图大小' : 'Resize views'}
                tabindex="0"
                onpointerdown={(ev) => handleRowPointerDown(ev, index)}
                onpointermove={handleRowPointerMove}
                onpointerup={handleRowPointerEnd}
                onpointercancel={handleRowPointerEnd}
                ondblclick={handleRowDoubleClick}
                onkeydown={(ev) => handleRowKeyDown(ev, index)}
              ></div>
            </div>
          {/if}
        {/each}
      </div>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class={`tt-vc-edge-resizer tt-vc-edge-resizer--${resolvedSide}${edgeResizing ? ' tt-vc-edge-resizer--active' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={isZh ? '调整侧栏宽度' : 'Resize sidebar'}
      aria-valuemin={lowerWidth}
      aria-valuemax={upperWidth}
      aria-valuenow={width}
      tabindex="0"
      onpointerdown={handleEdgePointerDown}
      onpointermove={handleEdgePointerMove}
      onpointerup={handleEdgePointerEnd}
      onpointercancel={handleEdgePointerEnd}
      ondblclick={handleEdgeDoubleClick}
      onkeydown={handleEdgeKeyDown}
    ></div>
  </aside>

  <MenuSurface
    open={moreOpen}
    entries={moreEntries}
    anchor={moreAnchor}
    placement="bottom-end"
    {focusStack}
    context={moreMenuContext}
    ignoreElements={[moreButtonEl]}
    ariaLabel={isZh ? '视图' : 'Views'}
    onClose={() => {
      moreOpen = false;
    }}
    onCloseAll={() => {
      moreOpen = false;
    }}
  />
{/if}

<style>
  .tt-vc-host {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    height: 100%;
    min-height: 0;
    padding: 0;
    box-sizing: border-box;
    overflow: visible;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
  }

  .tt-vc-host--left {
    border-right: 1px solid var(--tt-border);
  }

  .tt-vc-host--right {
    border-left: 1px solid var(--tt-border);
  }

  .tt-vc-switcher {
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    height: 22px;
    min-height: 22px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-sunken);
    overflow-x: auto;
    scrollbar-width: none;
  }

  .tt-vc-switcher::-webkit-scrollbar {
    display: none;
  }

  .tt-vc-switcher :global(.tt-wb-secondary-switcher) {
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
  }

  .tt-vc-switcher :global(.tt-wb-sec-switch-btn) {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    height: 100%;
    padding: 0 7px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-right: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 21px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-vc-switcher :global(.tt-wb-sec-switch-btn:hover) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-vc-switcher :global(.tt-wb-sec-switch-btn--active) {
    background: var(--tt-bg);
    color: var(--tt-fg-bright);
  }

  .tt-vc-switcher :global(.tt-wb-sec-switch-btn:focus-visible) {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-vc-inner {
    width: 100%;
    height: 100%;
    min-height: 0;
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
  }

  .tt-vc-header {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 23px;
    min-height: 23px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-chrome, var(--tt-bg-elevated));
    color: var(--tt-fg-muted);
    user-select: none;
  }

  .tt-vc-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    line-height: 16px;
  }

  .tt-vc-header-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
  }

  .tt-vc-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 18px;
    height: 18px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
  }

  .tt-vc-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-vc-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-vc-btn-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
  }

  .tt-vc-btn-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-vc-panes {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .tt-vc-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex: 1 1 auto;
    min-height: 0;
    padding: 12px 8px;
    box-sizing: border-box;
    color: var(--tt-fg-muted);
    font-size: var(--tt-font-size-xs, 11px);
    text-align: center;
  }

  .tt-vc-empty-text {
    line-height: 16px;
  }

  .tt-vc-restore {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    padding: 0 8px;
    margin: 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 18px;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-vc-restore:hover {
    background: var(--tt-bg-hover);
    border-color: var(--tt-border-strong);
    color: var(--tt-fg-bright);
  }

  .tt-vc-restore:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-vc-row-splitter {
    position: relative;
    flex: 0 0 0;
    height: 0;
  }

  .tt-vc-row-splitter-hit {
    position: absolute;
    left: 0;
    right: 0;
    top: -2px;
    height: 5px;
    z-index: 10;
    background: transparent;
    cursor: row-resize;
    touch-action: none;
  }

  .tt-vc-row-splitter-hit:hover,
  .tt-vc-row-splitter-hit--active {
    background: var(--tt-selection-fill);
  }

  .tt-vc-row-splitter-hit:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-vc-edge-resizer {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 5px;
    z-index: 20;
    background: transparent;
    cursor: col-resize;
    touch-action: none;
  }

  .tt-vc-edge-resizer--left {
    right: -2px;
  }

  .tt-vc-edge-resizer--right {
    left: -2px;
  }

  .tt-vc-edge-resizer:hover,
  .tt-vc-edge-resizer--active {
    background: var(--tt-selection-fill);
  }

  .tt-vc-edge-resizer:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }
</style>
