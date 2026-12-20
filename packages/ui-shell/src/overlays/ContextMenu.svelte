<script lang="ts">
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import type { ContextMenuItem, ContextMenuRequest } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    request: ContextMenuRequest | null;
    focusStack: FocusStack;
    onClose?: () => void;
  }

  let { request, focusStack, onClose }: Props = $props();

  let menuEl: HTMLDivElement | undefined = $state();
  let measuredPos = $state<{ readonly x: number; readonly y: number } | null>(null);
  let activeIndex = $state(-1);

  let closed = false;

  function isSelectable(item: ContextMenuItem): boolean {
    return item.separator !== true && item.disabled !== true;
  }

  function selectableIndices(items: readonly ContextMenuItem[]): number[] {
    const indices: number[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item !== undefined && isSelectable(item)) indices.push(i);
    }
    return indices;
  }

  function firstSelectableIndex(items: readonly ContextMenuItem[]): number {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item !== undefined && isSelectable(item)) return i;
    }
    return -1;
  }

  function lastSelectableIndex(items: readonly ContextMenuItem[]): number {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item !== undefined && isSelectable(item)) return i;
    }
    return -1;
  }

  function setActive(index: number, scroll = false): void {
    const req = request;
    if (req === null) return;
    const item = req.items[index];
    if (item === undefined || !isSelectable(item)) return;
    if (activeIndex !== index) {
      activeIndex = index;
    }
    if (scroll) {
      const el = menuEl?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      el?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  function moveActive(delta: 1 | -1): void {
    const req = request;
    if (req === null) return;
    const selectable = selectableIndices(req.items);
    if (selectable.length === 0) return;
    const currentPos = selectable.indexOf(activeIndex);
    let nextPos: number;
    if (currentPos < 0) {
      nextPos = delta > 0 ? 0 : selectable.length - 1;
    } else {
      nextPos = (currentPos + delta + selectable.length) % selectable.length;
    }
    const nextIndex = selectable[nextPos];
    if (nextIndex !== undefined) setActive(nextIndex, true);
  }

  function jumpToEdge(first: boolean): void {
    const req = request;
    if (req === null) return;
    const index = first ? firstSelectableIndex(req.items) : lastSelectableIndex(req.items);
    if (index >= 0) setActive(index, true);
  }

  function closeMenu(): void {
    if (closed) return;
    closed = true;
    const req = request;
    req?.onClose?.();
    onClose?.();
  }

  function activateIndex(index: number): void {
    if (closed) return;
    const req = request;
    if (req === null) return;
    const item = req.items[index];
    if (item === undefined || item.separator === true || item.disabled === true) return;
    const cb = item.onSelect;
    closeMenu();
    cb?.();
  }

  function handleKey(ev: FocusKeyEvent): boolean {
    switch (ev.key) {
      case 'ArrowDown':
        moveActive(1);
        return true;
      case 'ArrowUp':
        moveActive(-1);
        return true;
      case 'Home':
        jumpToEdge(true);
        return true;
      case 'End':
        jumpToEdge(false);
        return true;
      case 'Enter':
      case ' ':
        activateIndex(activeIndex);
        return true;
      case 'Escape':
        closeMenu();
        return true;
      default:
        // 100% keyboard exclusivity: never leak keys to the canvas.
        return true;
    }
  }

  // Per-request lifecycle: reset, register focus frame, dispose on cleanup.
  $effect(() => {
    const req = request;
    if (req === null) {
      closed = true;
      measuredPos = null;
      return;
    }
    closed = false;
    activeIndex = -1;
    measuredPos = null;
    const dispose = focusStack.push({
      id: 'ui-shell:context-menu',
      layer: FocusLayer.Overlay,
      onKey: handleKey,
      onCancel: closeMenu,
    });
    return () => {
      dispose();
    };
  });

  // Measure and position the menu with viewport flip + 4px clamp.
  $effect(() => {
    const req = request;
    if (req === null) return;
    // Re-measure if the item list changes.
    void req.items;
    const el = menuEl;
    if (el === undefined) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = rect.width;
    const h = rect.height;
    const margin = 4;

    let x = req.x;
    let y = req.y;
    if (x + w > vw - margin) x = x - w;
    if (y + h > vh - margin) y = y - h;
    const maxX = Math.max(margin, vw - w - margin);
    const maxY = Math.max(margin, vh - h - margin);
    x = Math.min(Math.max(x, margin), maxX);
    y = Math.min(Math.max(y, margin), maxY);
    measuredPos = { x, y };
  });

  function handleBackdropPointerDown(ev: PointerEvent): void {
    if (ev.target === ev.currentTarget) {
      ev.preventDefault();
      closeMenu();
    }
  }

  function handleBackdropContextMenu(ev: MouseEvent): void {
    ev.preventDefault();
    closeMenu();
  }
</script>

{#if request !== null}
  <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
  <div
    class="tt-ctx-backdrop"
    role="presentation"
    onpointerdown={handleBackdropPointerDown}
    oncontextmenu={handleBackdropContextMenu}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
    <div
      class="tt-ctx-menu tt-scrollbar"
      bind:this={menuEl}
      role="menu"
      tabindex="-1"
      aria-label="Context menu"
      style={`left: ${measuredPos?.x ?? request.x}px; top: ${measuredPos?.y ?? request.y}px;`}
      onpointerdown={(ev) => ev.stopPropagation()}
      oncontextmenu={(ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      }}
    >
      {#each request.items as item, index (`${item.id}:${index}`)}
        {#if item.separator === true}
          <div role="separator" class="tt-ctx-sep"></div>
        {:else}
          <button
            type="button"
            tabindex="-1"
            role="menuitem"
            aria-disabled={item.disabled === true ? 'true' : undefined}
            class={`tt-ctx-item${item.danger === true ? ' tt-ctx-item--danger' : ''}${index === activeIndex ? ' tt-ctx-item--active' : ''}${item.disabled === true ? ' tt-ctx-item--disabled' : ''}`}
            data-index={index}
            onpointerdown={(ev) => ev.preventDefault()}
            onpointermove={() => {
              if (item.disabled !== true) setActive(index, false);
            }}
            onclick={() => activateIndex(index)}
          >
            <span class="tt-ctx-icon" aria-hidden="true">
              {#if item.icon}
                {@html renderIconSvg(item.icon, 14)}
              {/if}
            </span>
            <span class="tt-ctx-label">{item.label}</span>
            {#if item.shortcut}
              <kbd class="tt-ctx-kbd">{item.shortcut}</kbd>
            {:else}
              <span class="tt-ctx-kbd" aria-hidden="true"></span>
            {/if}
          </button>
        {/if}
      {/each}
    </div>
  </div>
{/if}

<style>
  .tt-ctx-backdrop {
    position: fixed;
    inset: 0;
    z-index: 975;
    background: transparent;
  }

  .tt-ctx-menu {
    position: fixed;
    min-width: 168px;
    max-width: min(320px, calc(100vw - 8px));
    max-height: calc(100vh - 8px);
    overflow-y: auto;
    padding: 3px 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg, oklch(0.82 0.008 250));
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
  }

  .tt-ctx-item {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr) auto;
    column-gap: 7px;
    align-items: center;
    width: 100%;
    height: 22px;
    padding: 0 8px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg, oklch(0.82 0.008 250));
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 12px;
    line-height: 22px;
    text-align: left;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-ctx-item:hover {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
  }

  .tt-ctx-item--active {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
  }

  .tt-ctx-item--danger {
    color: var(--tt-hue-red-fg, oklch(0.70 0.17 24));
  }

  .tt-ctx-item--danger .tt-ctx-icon {
    color: currentColor;
  }

  .tt-ctx-item--danger.tt-ctx-item--active,
  .tt-ctx-item--danger:hover {
    background: var(--tt-hue-red-bg, oklch(0.70 0.17 24 / 0.14));
    color: var(--tt-hue-red-fg, oklch(0.70 0.17 24));
  }

  .tt-ctx-item--disabled {
    opacity: 0.45;
    cursor: default;
  }

  .tt-ctx-item--disabled:hover {
    background: transparent;
  }

  .tt-ctx-item--disabled.tt-ctx-item--danger {
    color: var(--tt-hue-red-fg, oklch(0.70 0.17 24));
  }

  .tt-ctx-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
  }

  .tt-ctx-icon :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
  }

  .tt-ctx-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-ctx-kbd {
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    font-family: var(--tt-font-mono, monospace);
    font-size: 11px;
    line-height: 22px;
    text-align: right;
    white-space: nowrap;
  }

  .tt-ctx-sep {
    height: 1px;
    margin: 3px 0;
    padding: 0;
    border: 0;
    background: var(--tt-border, oklch(0.30 0.01 250));
  }
</style>
