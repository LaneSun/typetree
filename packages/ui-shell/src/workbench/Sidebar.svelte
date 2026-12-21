<script lang="ts">
  import type { Disposer } from '@typetree/kernel';
  import { resolveLocalizedText } from '@typetree/plugin-sdk';
  import type {
    FileMenuAction,
    SidebarPanel,
    TimelineItemView,
  } from '../contracts.js';
  import {
    SIDEBAR_DEFAULT_WIDTH,
    SIDEBAR_MAX_WIDTH,
    SIDEBAR_MIN_WIDTH,
  } from '../service.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import TimelinePanel from './TimelinePanel.svelte';
  import FileMenuPanel from './FileMenuPanel.svelte';

  interface Props {
    open: boolean;
    width: number;
    locale?: string;
    timeline: readonly TimelineItemView[];
    timelineEmptyText?: string;
    fileActions: readonly FileMenuAction[];
    panels?: readonly SidebarPanel[];
    onWidthChange?: (width: number) => void;
    onJumpHistory?: (rev: number, isRedo: boolean, steps: number) => void;
  }

  let {
    open,
    width,
    locale = 'zh-CN',
    timeline,
    timelineEmptyText,
    fileActions,
    panels = [],
    onWidthChange,
    onJumpHistory,
  }: Props = $props();

  let timelineExpanded = $state(true);
  let fileMenuExpanded = $state(true);
  let collapsedPanels = $state<Record<string, boolean>>({});
  let resizing = $state(false);

  let dragStartX = 0;
  let dragStartWidth = 0;

  const activeCount = $derived(timeline.filter((item) => !item.isRedo).length);
  const isEnglish = $derived(locale.toLowerCase().startsWith('en'));
  const timelineHeading = $derived(isEnglish ? 'Timeline' : '时间轴');
  const fileHeading = $derived(isEnglish ? 'File' : '文件');
  const paneItems = $derived.by(() => {
    void locale;
    return panels.map((panel) => ({
      panel,
      title: resolveLocalizedText(panel.title),
    }));
  });

  function clampWidth(value: number): number {
    return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value));
  }

  function isPanelExpanded(id: string): boolean {
    return collapsedPanels[id] !== true;
  }

  function togglePanel(id: string): void {
    collapsedPanels[id] = isPanelExpanded(id);
  }

  function mountPanel(node: HTMLElement, panel: SidebarPanel) {
    let dispose: Disposer | null = null;

    const cleanup = (): void => {
      const current = dispose;
      dispose = null;
      current?.();
      node.replaceChildren();
    };

    const attach = (currentPanel: SidebarPanel): void => {
      cleanup();
      if (currentPanel.mount === undefined) return;
      const result = currentPanel.mount(node);
      if (typeof result === 'function') dispose = result;
    };

    attach(panel);

    return {
      update(next: SidebarPanel): void {
        attach(next);
      },
      destroy(): void {
        cleanup();
      },
    };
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
    onWidthChange?.(clampWidth(dragStartWidth + delta));
  }

  function handleResizePointerEnd(ev: PointerEvent): void {
    if (!resizing) return;
    resizing = false;
    releasePointer(ev);
  }

  function handleResizeDoubleClick(): void {
    onWidthChange?.(SIDEBAR_DEFAULT_WIDTH);
  }

  function handleResizeKeyDown(ev: KeyboardEvent): void {
    switch (ev.key) {
      case 'ArrowLeft':
        ev.preventDefault();
        onWidthChange?.(clampWidth(width - 12));
        break;
      case 'ArrowRight':
        ev.preventDefault();
        onWidthChange?.(clampWidth(width + 12));
        break;
      case 'Home':
        ev.preventDefault();
        onWidthChange?.(SIDEBAR_DEFAULT_WIDTH);
        break;
      default:
        break;
    }
  }
</script>

{#if open}
  <aside class="tt-sidebar" style:width={`${width}px`} aria-label={isEnglish ? 'Sidebar' : '侧边栏'}>
    <div class="tt-sb-inner tt-scrollbar">
    <section
      class={`tt-sb-section tt-sb-section--timeline${timelineExpanded ? ' tt-sb-section--expanded' : ''}`}
    >
      <button
        type="button"
        class="tt-sb-head"
        aria-expanded={timelineExpanded}
        onclick={() => {
          timelineExpanded = !timelineExpanded;
        }}
      >
        <span class="tt-sb-chev" aria-hidden="true">
          {@html renderIconSvg(timelineExpanded ? 'chevron-down' : 'chevron-right', 12)}
        </span>
        <span class="tt-sb-icon" aria-hidden="true">
          {@html renderIconSvg('history', 12)}
        </span>
        <span class="tt-sb-title">{timelineHeading}</span>
        <span class="tt-sb-badge">{activeCount}/{timeline.length}</span>
      </button>
      {#if timelineExpanded}
        <div class="tt-sb-body tt-sb-timeline-body tt-scrollbar">
          <TimelinePanel
            items={timeline}
            emptyText={timelineEmptyText}
            locale={locale}
            onJump={onJumpHistory}
          />
        </div>
      {/if}
    </section>

    {#each paneItems as item (item.panel.id)}
      <section
        class={`tt-sb-section tt-sb-panel${isPanelExpanded(item.panel.id) ? ' tt-sb-section--expanded' : ''}${item.panel.grow === true && isPanelExpanded(item.panel.id) ? ' tt-sb-panel--grow' : ''}`}
        data-panel-id={item.panel.id}
      >
        <button
          type="button"
          class="tt-sb-head"
          aria-expanded={isPanelExpanded(item.panel.id)}
          onclick={() => togglePanel(item.panel.id)}
        >
          <span class="tt-sb-chev" aria-hidden="true">
            {@html renderIconSvg(isPanelExpanded(item.panel.id) ? 'chevron-down' : 'chevron-right', 12)}
          </span>
          {#if item.panel.icon}
            <span class="tt-sb-icon" aria-hidden="true">
              {@html renderIconSvg(item.panel.icon, 12)}
            </span>
          {/if}
          <span class="tt-sb-title">{item.title}</span>
        </button>
        {#if isPanelExpanded(item.panel.id)}
          <!-- svelte-ignore action_deprecated -->
          <div
            class="tt-sb-body tt-sb-panel-body tt-scrollbar"
            use:mountPanel={item.panel}
          ></div>
        {/if}
      </section>
    {/each}

    <section
      class={`tt-sb-section tt-sb-section--file${fileMenuExpanded ? ' tt-sb-section--expanded' : ''}`}
    >
      <button
        type="button"
        class="tt-sb-head"
        aria-expanded={fileMenuExpanded}
        onclick={() => {
          fileMenuExpanded = !fileMenuExpanded;
        }}
      >
        <span class="tt-sb-chev" aria-hidden="true">
          {@html renderIconSvg(fileMenuExpanded ? 'chevron-down' : 'chevron-right', 12)}
        </span>
        <span class="tt-sb-icon" aria-hidden="true">
          {@html renderIconSvg('menu', 12)}
        </span>
        <span class="tt-sb-title">{fileHeading}</span>
      </button>
      {#if fileMenuExpanded}
        <div class="tt-sb-body tt-sb-file-body tt-scrollbar">
          <FileMenuPanel actions={fileActions} />
        </div>
      {/if}
    </section>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class={`tt-sb-resizer${resizing ? ' tt-sb-resizer--active' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={isEnglish ? 'Resize sidebar' : '调整侧栏宽度'}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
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
  .tt-sidebar {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    overflow: visible;
    background: var(--tt-bg-sunken);
    border-right: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    box-shadow: none;
  }

  .tt-sb-inner {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-width: thin;
  }

  .tt-sb-section {
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    min-height: 0;
    box-sizing: border-box;
  }

  .tt-sb-section:not(:first-child) {
    border-top: 1px solid var(--tt-border);
  }

  .tt-sb-section--timeline.tt-sb-section--expanded,
  .tt-sb-panel--grow {
    flex: 1 1 0;
    min-height: 76px;
  }

  .tt-sb-section--file {
    margin-top: auto;
  }

  .tt-sb-head {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    width: 100%;
    height: 22px;
    min-height: 22px;
    padding: 0 6px 0 8px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-bottom: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    line-height: 22px;
    text-align: left;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-sb-section--expanded > .tt-sb-head {
    border-bottom: 1px solid var(--tt-border);
  }

  .tt-sb-head:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-sb-head:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-sb-chev,
  .tt-sb-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-sb-chev :global(svg),
  .tt-sb-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-sb-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-sb-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 14px;
    margin-left: auto;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    font-weight: 400;
    line-height: 12px;
    letter-spacing: 0;
  }

  .tt-sb-body {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: auto;
    box-sizing: border-box;
  }

  .tt-sb-timeline-body {
    flex: 1 1 auto;
    min-height: 0;
    padding: 2px 0;
  }

  .tt-sb-panel-body {
    flex: 0 0 auto;
    min-height: 24px;
    padding: 2px;
  }

  .tt-sb-panel--grow .tt-sb-panel-body {
    flex: 1 1 auto;
    min-height: 0;
  }

  .tt-sb-file-body {
    flex: 0 0 auto;
    max-height: 180px;
  }

  .tt-sb-resizer {
    position: absolute;
    top: 0;
    right: -2px;
    bottom: 0;
    z-index: 20;
    width: 5px;
    background: transparent;
    cursor: col-resize;
    touch-action: none;
    box-shadow: none;
  }

  .tt-sb-resizer:hover,
  .tt-sb-resizer--active {
    background: var(--tt-selection-fill);
  }

  .tt-sb-resizer:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }
</style>
