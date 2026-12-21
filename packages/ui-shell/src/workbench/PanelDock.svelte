<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Disposer } from '@typetree/kernel';
  import type {
    ExtensionMenuItemDescriptor,
    ExtensionViewDescriptor,
    PluginContext,
    ViewBadgeState,
  } from '@typetree/plugin-sdk';
  import { resolveLocalizedText } from '@typetree/plugin-sdk';
  import {
    BOTTOM_PANEL_DEFAULT_HEIGHT,
    BOTTOM_PANEL_MIN_HEIGHT,
  } from '../service.js';
  import {
    resolveMenuEntries,
    type MenuRegistry,
    type ResolvedMenuEntry,
    type ResolvedMenuItem,
  } from '../menus/menu-registry.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import { fromSignal } from './signal-bridge.svelte.js';

  interface Props {
    open: boolean;
    height: number;
    maximized?: boolean;
    locale?: string;
    views: readonly ExtensionViewDescriptor[];
    activeViewId: string;
    menuRegistry?: MenuRegistry;
    menuContext?: unknown | (() => unknown);
    pluginContext?: PluginContext;
    minHeight?: number;
    defaultHeight?: number;
    onHeightChange?: (height: number) => void;
    onSelectView?: (viewId: string) => void;
    onToggleMaximize?: () => void;
    onClose?: () => void;
    renderView?: Snippet<[ExtensionViewDescriptor]>;
  }

  let {
    open,
    height,
    maximized,
    locale,
    views,
    activeViewId,
    menuRegistry,
    menuContext,
    pluginContext,
    minHeight,
    defaultHeight,
    onHeightChange,
    onSelectView,
    onToggleMaximize,
    onClose,
    renderView,
  }: Props = $props();

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const resolvedMinHeight = $derived(minHeight ?? BOTTOM_PANEL_MIN_HEIGHT);
  const resolvedDefaultHeight = $derived(
    defaultHeight ?? BOTTOM_PANEL_DEFAULT_HEIGHT,
  );
  const resolvedActiveView = $derived(
    views.find((view) => view.id === activeViewId) ?? views[0] ?? null,
  );

  let visitedMap = $state<Record<string, boolean>>({});
  let dockEl: HTMLElement | undefined = $state();

  interface HeightDrag {
    readonly pointerId: number;
    readonly startY: number;
    readonly startHeight: number;
    readonly parentHeight: number;
  }

  let heightDrag: HeightDrag | null = null;
  let heightResizing = $state(false);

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

  function resolveBaseContext(): unknown {
    if (typeof menuContext === 'function') {
      return (menuContext as () => unknown)();
    }
    return menuContext;
  }

  function mergedContext(
    extra: Record<string, unknown>,
  ): Record<string, unknown> {
    const base = resolveBaseContext();
    const baseObject: Record<string, unknown> =
      typeof base === 'object' && base !== null
        ? { ...(base as Record<string, unknown>) }
        : {};
    return { ...baseObject, ...extra };
  }

  $effect(() => {
    const active = resolvedActiveView;
    if (active === null) return;
    if (visitedMap[active.id] !== true) {
      visitedMap[active.id] = true;
    }
  });

  const activeContext = $derived.by(
    (): Record<string, unknown> | null => {
      const active = resolvedActiveView;
      if (active === null) return null;
      return mergedContext({
        viewId: active.id,
        containerId: active.containerId,
      });
    },
  );

  const activeActionItems = $derived.by(
    (): readonly ResolvedMenuItem[] => {
      const active = resolvedActiveView;
      const registry = menuRegistry;
      if (active === null || registry === undefined) return [];
      const entries: readonly ResolvedMenuEntry[] = resolveMenuEntries(
        readRegistryItems(registry),
        'view/title',
        activeContext ?? undefined,
      );
      return entries.filter(
        (entry): entry is ResolvedMenuItem => entry.kind === 'item',
      );
    },
  );

  function isActiveView(view: ExtensionViewDescriptor): boolean {
    return resolvedActiveView?.id === view.id;
  }

  function shouldRenderView(view: ExtensionViewDescriptor): boolean {
    if (resolvedActiveView?.id === view.id) return true;
    if (view.keepAlive === false) return false;
    return visitedMap[view.id] === true;
  }

  const tabItems = $derived.by(() => {
    void locale;
    return views.map((view) => ({
      view,
      title: resolveLocalizedText(view.title),
      active: isActiveView(view),
      badge: view.badge?.(),
    }));
  });

  function badgeVisible(value: ViewBadgeState | undefined): boolean {
    if (value === undefined) return false;
    if (value.text !== undefined && value.text.length > 0) return true;
    return value.count !== undefined && value.count > 0;
  }

  function badgeLabel(value: ViewBadgeState | undefined): string {
    if (value === undefined) return '';
    if (value.text !== undefined && value.text.length > 0) return value.text;
    if (value.count !== undefined && value.count > 0) return String(value.count);
    return '';
  }

  function badgeToneClass(tone: ViewBadgeState['tone'] | undefined): string {
    switch (tone) {
      case 'accent':
        return ' tt-pane-badge--accent';
      case 'warning':
        return ' tt-pane-badge--warning';
      case 'error':
        return ' tt-pane-badge--error';
      default:
        return '';
    }
  }

  function measureParentHeight(): number {
    const parent = dockEl?.parentElement;
    const measured = parent?.getBoundingClientRect().height ?? 0;
    if (measured > 0) return measured;
    if (typeof window !== 'undefined' && window.innerHeight > 0) {
      return window.innerHeight;
    }
    return 0;
  }

  function maxAllowedHeight(parentHeight: number): number {
    return Math.max(resolvedMinHeight, Math.floor(parentHeight * 0.6));
  }

  function clampHeight(value: number, parentHeight: number): number {
    if (!Number.isFinite(value)) return resolvedMinHeight;
    const upper = maxAllowedHeight(parentHeight);
    return Math.min(upper, Math.max(resolvedMinHeight, Math.round(value)));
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

  function handleHeightPointerDown(ev: PointerEvent): void {
    const el = dockEl;
    const renderedHeight = el?.getBoundingClientRect().height ?? height;
    const parentHeight = measureParentHeight();
    if (maximized === true) {
      onToggleMaximize?.();
    }
    capturePointer(ev);
    ev.preventDefault();
    heightDrag = {
      pointerId: ev.pointerId,
      startY: ev.clientY,
      startHeight: renderedHeight > 0 ? renderedHeight : height,
      parentHeight,
    };
    heightResizing = true;
  }

  function handleHeightPointerMove(ev: PointerEvent): void {
    const drag = heightDrag;
    if (drag === null) return;
    const delta = ev.clientY - drag.startY;
    const nextHeight = drag.startHeight - delta;
    onHeightChange?.(clampHeight(nextHeight, drag.parentHeight));
  }

  function handleHeightPointerEnd(ev: PointerEvent): void {
    if (heightDrag === null) return;
    heightDrag = null;
    heightResizing = false;
    releasePointer(ev);
  }

  function handleHeightDoubleClick(): void {
    if (maximized === true) {
      onToggleMaximize?.();
    }
    onHeightChange?.(
      clampHeight(resolvedDefaultHeight, measureParentHeight()),
    );
  }

  function handleHeightKeyDown(ev: KeyboardEvent): void {
    if (
      maximized === true &&
      (ev.key === 'ArrowUp' || ev.key === 'ArrowDown' || ev.key === 'Home')
    ) {
      onToggleMaximize?.();
    }
    const parentHeight = measureParentHeight();
    switch (ev.key) {
      case 'ArrowUp':
        ev.preventDefault();
        onHeightChange?.(clampHeight(height + 12, parentHeight));
        break;
      case 'ArrowDown':
        ev.preventDefault();
        onHeightChange?.(clampHeight(height - 12, parentHeight));
        break;
      case 'Home':
        ev.preventDefault();
        onHeightChange?.(clampHeight(resolvedDefaultHeight, parentHeight));
        break;
      default:
        break;
    }
  }

  interface MountViewParam {
    readonly view: ExtensionViewDescriptor;
    readonly pluginContext: PluginContext | undefined;
  }

  function mountViewAction(node: HTMLElement, initial: MountViewParam) {
    let dispose: Disposer | null = null;
    let mountedId: string | null = null;

    function cleanup(): void {
      const current = dispose;
      dispose = null;
      mountedId = null;
      current?.();
      node.replaceChildren();
    }

    function mount(
      view: ExtensionViewDescriptor,
      ctx: PluginContext | undefined,
    ): void {
      cleanup();
      mountedId = view.id;
      const result = view.mount(node, ctx);
      if (typeof result === 'function') dispose = result;
    }

    mount(initial.view, initial.pluginContext);

    return {
      update(next: MountViewParam): void {
        if (next.view.id !== mountedId) {
          mount(next.view, next.pluginContext);
        }
      },
      destroy(): void {
        cleanup();
      },
    };
  }
</script>

{#if open && views.length > 0}
  <section
    class="tt-panel-dock"
    aria-label={isZh ? '底部面板' : 'Bottom panel'}
    style={`height: ${maximized === true ? '60%' : `${height}px`}; min-height: ${resolvedMinHeight}px; max-height: 60%;`}
    bind:this={dockEl}
  >
    <div class="tt-pd-inner">
      <div class="tt-pd-tabs-row">
        <div class="tt-pd-tabs" role="tablist" aria-label={isZh ? '底部面板视图' : 'Bottom panel views'}>
          {#each tabItems as item (item.view.id)}
            <button
              type="button"
              role="tab"
              class={`tt-pd-tab${item.active ? ' tt-pd-tab--active' : ''}`}
              aria-selected={item.active}
              title={item.title}
              data-view-id={item.view.id}
              onclick={() => onSelectView?.(item.view.id)}
            >
              {#if item.view.icon !== undefined}
                <span class="tt-pd-tab-icon" aria-hidden="true">
                  {@html renderIconSvg(item.view.icon, 12)}
                </span>
              {/if}
              <span class="tt-pd-tab-title">{item.title}</span>
              {#if badgeVisible(item.badge)}
                <span
                  class={`tt-pane-badge tt-pd-tab-badge${badgeToneClass(item.badge?.tone)}`}
                >
                  {badgeLabel(item.badge)}
                </span>
              {/if}
            </button>
          {/each}
        </div>

        <div class="tt-pd-actions">
          {#each activeActionItems as action (action.id)}
            <button
              type="button"
              class="tt-pd-action"
              aria-label={action.label}
              title={action.label}
              disabled={action.disabled}
              onclick={() => {
                action.run?.(activeContext ?? undefined);
              }}
            >
              <span class="tt-pd-action-icon" aria-hidden="true">
                {@html renderIconSvg(action.icon ?? 'dots', 12)}
              </span>
            </button>
          {/each}
          {#if onToggleMaximize !== undefined}
            <button
              type="button"
              class="tt-pd-action"
              aria-label={maximized === true
                ? isZh
                  ? '还原'
                  : 'Restore'
                : isZh
                  ? '最大化'
                  : 'Maximize'}
              title={maximized === true
                ? isZh
                  ? '还原'
                  : 'Restore'
                : isZh
                  ? '最大化'
                  : 'Maximize'}
              onclick={() => onToggleMaximize?.()}
            >
              <span class="tt-pd-action-icon" aria-hidden="true">
                {@html renderIconSvg(
                  maximized === true ? 'minimize' : 'maximize',
                  12,
                )}
              </span>
            </button>
          {/if}
          {#if onClose !== undefined}
            <button
              type="button"
              class="tt-pd-action"
              aria-label={isZh ? '关闭' : 'Close'}
              title={isZh ? '关闭' : 'Close'}
              onclick={() => onClose?.()}
            >
              <span class="tt-pd-action-icon" aria-hidden="true">
                {@html renderIconSvg('x', 12)}
              </span>
            </button>
          {/if}
        </div>
      </div>

      <div class="tt-pd-body">
        {#each views as view (view.id)}
          {#if shouldRenderView(view)}
            {#if renderView !== undefined}
              <div
                class={`tt-pd-slot tt-scrollbar${isActiveView(view) ? '' : ' tt-pd-slot--hidden'}`}
                data-view-id={view.id}
              >
                {@render renderView(view)}
              </div>
            {:else}
              <!-- svelte-ignore action_deprecated -->
              <div
                class={`tt-pd-slot tt-scrollbar${isActiveView(view) ? '' : ' tt-pd-slot--hidden'}`}
                data-view-id={view.id}
                use:mountViewAction={{ view, pluginContext }}
              ></div>
            {/if}
          {/if}
        {/each}
      </div>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class={`tt-pd-resizer${heightResizing ? ' tt-pd-resizer--active' : ''}`}
      role="separator"
      aria-orientation="horizontal"
      aria-label={isZh ? '调整底部面板高度' : 'Resize bottom panel'}
      aria-valuemin={resolvedMinHeight}
      aria-valuenow={height}
      tabindex="0"
      onpointerdown={handleHeightPointerDown}
      onpointermove={handleHeightPointerMove}
      onpointerup={handleHeightPointerEnd}
      onpointercancel={handleHeightPointerEnd}
      ondblclick={handleHeightDoubleClick}
      onkeydown={handleHeightKeyDown}
    ></div>
  </section>
{/if}

<style>
  .tt-panel-dock {
    position: relative;
    flex: 0 0 auto;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-sunken);
    box-sizing: border-box;
    overflow: visible;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
  }

  .tt-pd-inner {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
  }

  .tt-pd-tabs-row {
    display: flex;
    align-items: stretch;
    flex: 0 0 auto;
    height: calc(var(--tt-row-height, 21px) + 2px);
    min-height: calc(var(--tt-row-height, 21px) + 2px);
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-sunken);
  }

  .tt-pd-tabs {
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-width: 0;
    margin-bottom: -1px;
    height: calc(100% + 1px);
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }

  .tt-pd-tabs::-webkit-scrollbar {
    display: none;
  }

  .tt-pd-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    height: calc(100% - 1px);
    line-height: calc(var(--tt-row-height, 21px) + 1px);
    padding: 0 6px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-pd-tab:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pd-tab:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-pd-tab--active {
    color: var(--tt-fg-bright);
  }

  .tt-pd-tab--active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    background: var(--tt-selection);
    pointer-events: none;
  }

  .tt-pd-tab-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: currentColor;
  }

  .tt-pd-tab-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-pd-tab-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-pd-tab-badge {
    flex: 0 0 auto;
  }

  .tt-pd-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
    padding: 0 2px;
  }

  .tt-pd-action {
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

  .tt-pd-action:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-pd-action:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-pd-action:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-pd-action-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
  }

  .tt-pd-action-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-pd-body {
    flex: 1 1 0;
    min-height: 0;
    position: relative;
    overflow: hidden;
  }

  .tt-pd-slot {
    position: absolute;
    inset: 0;
    overflow: auto;
    box-sizing: border-box;
  }

  .tt-pd-slot--hidden {
    display: none;
  }

  .tt-pd-resizer {
    position: absolute;
    top: -2px;
    left: 0;
    right: 0;
    height: 5px;
    z-index: 20;
    background: transparent;
    cursor: row-resize;
    touch-action: none;
  }

  .tt-pd-resizer:hover,
  .tt-pd-resizer--active {
    background: var(--tt-selection-fill);
  }

  .tt-pd-resizer:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }
</style>
