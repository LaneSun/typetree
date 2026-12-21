<script lang="ts">
  import type { Disposer } from '@typetree/kernel';
  import { resolveLocalizedText } from '@typetree/plugin-sdk';
  import type { InspectorTabDescriptor } from '../contracts.js';
  import {
    INSPECTOR_DEFAULT_WIDTH,
    INSPECTOR_MAX_WIDTH,
    INSPECTOR_MIN_WIDTH,
  } from '../service.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    open: boolean;
    width: number;
    tabs: readonly InspectorTabDescriptor[];
    activeTabId: string;
    locale?: string;
    onWidthChange?: (width: number) => void;
    onSelectTab?: (tabId: string) => void;
    onClose?: () => void;
  }

  let {
    open,
    width,
    tabs,
    activeTabId,
    locale = 'zh-CN',
    onWidthChange,
    onSelectTab,
    onClose,
  }: Props = $props();

  let resizing = $state(false);
  let bodyEl: HTMLElement | undefined = $state();

  let dragStartX = 0;
  let dragStartWidth = 0;

  const isEnglish = $derived(locale.toLowerCase().startsWith('en'));
  const dockLabel = $derived(isEnglish ? 'Inspector' : '检查器');
  const resizeLabel = $derived(isEnglish ? 'Resize inspector' : '调整检查器宽度');
  const closeLabel = $derived(isEnglish ? 'Close inspector' : '关闭检查器');

  const tabItems = $derived.by(() => {
    void locale;
    return tabs.map((tab) => ({
      tab,
      title: resolveLocalizedText(tab.title),
    }));
  });

  const resolvedTab = $derived.by(() =>
    tabs.length === 0
      ? null
      : (tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null),
  );
  const activeTabKey = $derived(resolvedTab?.id ?? null);
  const activeMount = $derived(resolvedTab?.mount ?? null);

  function clampWidth(value: number): number {
    return Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, Math.round(value)));
  }

  function badgeStyle(tab: InspectorTabDescriptor): string | undefined {
    if (tab.badgeHue === undefined) return undefined;
    return `color: var(--tt-hue-${tab.badgeHue}-fg); background: var(--tt-hue-${tab.badgeHue}-bg); border-color: var(--tt-hue-${tab.badgeHue}-stroke);`;
  }

  function capturePointer(ev: PointerEvent): void {
    const target = ev.currentTarget;
    if (target instanceof HTMLElement && typeof target.setPointerCapture === 'function') {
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

  function handleResizePointerDown(ev: PointerEvent): void {
    capturePointer(ev);
    dragStartX = ev.clientX;
    dragStartWidth = width;
    resizing = true;
  }

  function handleResizePointerMove(ev: PointerEvent): void {
    if (!resizing) return;
    const delta = ev.clientX - dragStartX;
    onWidthChange?.(clampWidth(dragStartWidth - delta));
  }

  function handleResizePointerEnd(ev: PointerEvent): void {
    if (!resizing) return;
    resizing = false;
    releasePointer(ev);
  }

  function handleResizeDoubleClick(): void {
    onWidthChange?.(INSPECTOR_DEFAULT_WIDTH);
  }

  function handleResizeKeyDown(ev: KeyboardEvent): void {
    switch (ev.key) {
      case 'ArrowLeft':
        ev.preventDefault();
        onWidthChange?.(clampWidth(width + 12));
        break;
      case 'ArrowRight':
        ev.preventDefault();
        onWidthChange?.(clampWidth(width - 12));
        break;
      case 'Home':
        ev.preventDefault();
        onWidthChange?.(INSPECTOR_DEFAULT_WIDTH);
        break;
      default:
        break;
    }
  }

  $effect(() => {
    const host = bodyEl;
    const key = activeTabKey;
    const mount = activeMount;
    const isOpen = open;
    let dispose: Disposer | null = null;

    if (host !== undefined && isOpen && key !== null && mount !== null) {
      host.replaceChildren();
      const result = mount(host);
      if (typeof result === 'function') dispose = result;
    }

    return () => {
      const current = dispose;
      dispose = null;
      current?.();
      host?.replaceChildren();
    };
  });
</script>

{#if open}
  <aside class="tt-inspector-dock" style:width={`${width}px`} aria-label={dockLabel}>
    <div class="tt-id-inner">
    <div class="tt-id-header">
      <div class="tt-id-tabs" role="tablist" aria-label={dockLabel}>
        {#each tabItems as item (item.tab.id)}
          <button
            type="button"
            class={`tt-id-tab${resolvedTab?.id === item.tab.id ? ' tt-id-tab--active' : ''}`}
            role="tab"
            aria-selected={resolvedTab?.id === item.tab.id}
            data-tab-id={item.tab.id}
            onclick={() => onSelectTab?.(item.tab.id)}
          >
            {#if item.tab.icon}
              <span class="tt-id-tab-icon" aria-hidden="true">
                {@html renderIconSvg(item.tab.icon, 12)}
              </span>
            {/if}
            <span class="tt-id-tab-title">{item.title}</span>
            {#if item.tab.badge !== undefined && item.tab.badge !== ''}
              <span
                class={`tt-id-tab-badge${item.tab.badgeHue === undefined ? ' tt-id-tab-badge--neutral' : ''}`}
                style={badgeStyle(item.tab)}
              >{item.tab.badge}</span>
            {/if}
          </button>
        {/each}
      </div>
      {#if onClose !== undefined}
        <button
          type="button"
          class="tt-id-close"
          aria-label={closeLabel}
          title={closeLabel}
          onclick={() => onClose?.()}
        >
          <span class="tt-id-close-icon" aria-hidden="true">
            {@html renderIconSvg('x', 12)}
          </span>
        </button>
      {/if}
    </div>

    <div
      class="tt-id-body tt-scrollbar"
      data-inspector-tab={activeTabKey ?? ''}
      bind:this={bodyEl}
    ></div>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class={`tt-id-resizer${resizing ? ' tt-id-resizer--active' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={resizeLabel}
      aria-valuemin={INSPECTOR_MIN_WIDTH}
      aria-valuemax={INSPECTOR_MAX_WIDTH}
      aria-valuenow={width}
      tabindex="0"
      onpointerdown={handleResizePointerDown}
      onpointermove={handleResizePointerMove}
      onpointerup={handleResizePointerEnd}
      onpointercancel={handleResizePointerEnd}
      ondblclick={handleResizeDoubleClick}
      onkeydown={handleResizeKeyDown}
    ></div>
  </aside>
{/if}

<style>
  .tt-inspector-dock {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    overflow: visible;
    background: var(--tt-bg-sunken);
    border-left: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    box-shadow: none;
  }

  .tt-id-inner {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .tt-id-header {
    display: flex;
    align-items: stretch;
    flex: 0 0 auto;
    height: 23px;
    min-height: 23px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-chrome, var(--tt-bg-elevated));
    box-shadow: none;
  }

  .tt-id-tabs {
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

  .tt-id-tabs::-webkit-scrollbar {
    display: none;
  }

  .tt-id-tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: 0 1 auto;
    min-width: 0;
    height: calc(100% - 1px);
    padding: 0 7px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    line-height: 22px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-id-tab:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-id-tab:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-id-tab--active {
    background: var(--tt-bg);
    color: var(--tt-fg-bright);
  }

  .tt-id-tab--active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    background: var(--tt-selection);
    pointer-events: none;
  }

  .tt-id-tab-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: currentColor;
  }

  .tt-id-tab-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-id-tab-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-id-tab-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-neutral-stroke);
    border-radius: var(--tt-radius, 0px);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    font-weight: 400;
    line-height: 12px;
    letter-spacing: 0;
  }

  .tt-id-tab-badge--neutral {
    border-color: var(--tt-border);
    color: var(--tt-fg-muted);
  }

  .tt-id-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 22px;
    height: 100%;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-left: 1px solid var(--tt-border);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-id-close:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-id-close:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-id-close-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
  }

  .tt-id-close-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-id-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    box-shadow: none;
  }

  .tt-id-resizer {
    position: absolute;
    left: -2px;
    top: 0;
    bottom: 0;
    z-index: 20;
    width: 5px;
    background: transparent;
    cursor: col-resize;
    touch-action: none;
    box-shadow: none;
  }

  .tt-id-resizer:hover,
  .tt-id-resizer--active {
    background: var(--tt-selection-fill);
  }

  .tt-id-resizer:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }
</style>
