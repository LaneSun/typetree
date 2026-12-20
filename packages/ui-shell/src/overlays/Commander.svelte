<script lang="ts">
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import type { AnchorRect, CommanderItem, CommanderOptions } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import { filterCommanderItems, splitHighlightSegments, type FuzzyMatchResult } from './fuzzy.js';

  interface Props {
    open: boolean;
    items: readonly CommanderItem[];
    options?: CommanderOptions;
    focusStack: FocusStack;
    onResolve?: (item: CommanderItem | null) => void;
    onSelect?: (item: CommanderItem) => void;
    onCancel?: () => void;
  }

  let { open, items, options, focusStack, onResolve, onSelect, onCancel }: Props =
    $props();

  let query = $state('');
  let activeIndex = $state(-1);
  let anchoredLeft = $state<number | null>(null);
  let anchoredTop = $state<number | null>(null);

  let inputEl: HTMLInputElement | undefined = $state();
  let panelEl: HTMLDivElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();

  let hasResolved = false;

  const results: FuzzyMatchResult[] = $derived(filterCommanderItems(items, query));
  const anchored = $derived(options?.anchor != null);

  const panelStyle = $derived.by(() => {
    if (!anchored) return undefined;
    const anchor = options?.anchor;
    const left = anchoredLeft ?? anchor?.x ?? 0;
    const top =
      anchoredTop ??
      (anchor != null ? anchor.y + (anchor.height ?? 0) + 4 : 0);
    return `left: ${left}px; top: ${top}px;`;
  });

  function firstEnabledIndex(): number {
    for (let i = 0; i < results.length; i++) {
      const entry = results[i];
      if (entry !== undefined && entry.item.disabled !== true) return i;
    }
    return -1;
  }

  function lastEnabledIndex(): number {
    for (let i = results.length - 1; i >= 0; i--) {
      const entry = results[i];
      if (entry !== undefined && entry.item.disabled !== true) return i;
    }
    return -1;
  }

  function enabledIndices(): number[] {
    const indices: number[] = [];
    for (let i = 0; i < results.length; i++) {
      const entry = results[i];
      if (entry !== undefined && entry.item.disabled !== true) indices.push(i);
    }
    return indices;
  }

  function scrollRowIntoView(index: number): void {
    const el = listEl?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }

  function setActive(index: number, scroll = false): void {
    if (index < 0 || index >= results.length) return;
    const entry = results[index];
    if (entry === undefined || entry.item.disabled === true) return;
    if (activeIndex !== index) {
      activeIndex = index;
    }
    if (scroll) {
      scrollRowIntoView(index);
    }
  }

  function moveActive(delta: 1 | -1): void {
    const enabled = enabledIndices();
    if (enabled.length === 0) return;
    const currentPos = enabled.indexOf(activeIndex);
    let nextPos: number;
    if (currentPos < 0) {
      nextPos = delta > 0 ? 0 : enabled.length - 1;
    } else {
      nextPos = (currentPos + delta + enabled.length) % enabled.length;
    }
    const nextIndex = enabled[nextPos];
    if (nextIndex !== undefined) setActive(nextIndex, true);
  }

  function finish(item: CommanderItem | null): void {
    if (hasResolved) return;
    hasResolved = true;
    if (item !== null) {
      onSelect?.(item);
    } else {
      onCancel?.();
    }
    onResolve?.(item);
  }

  function cancel(): void {
    finish(null);
  }

  function selectIndex(index: number): void {
    const entry = results[index];
    if (entry === undefined || entry.item.disabled === true) return;
    finish(entry.item);
  }

  function selectActive(): void {
    const entry = results[activeIndex];
    if (entry === undefined || entry.item.disabled === true) return;
    finish(entry.item);
  }

  function jumpToEdge(first: boolean): void {
    const index = first ? firstEnabledIndex() : lastEnabledIndex();
    if (index >= 0) setActive(index, true);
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
      case 'Tab':
        selectActive();
        return true;
      case 'Escape':
        cancel();
        return true;
      default:
        return false;
    }
  }

  // Reset per-open session state (including back-to-back sessions).
  $effect(() => {
    if (!open) return;
    const initialQuery = options?.initialQuery ?? '';
    void items;
    query = initialQuery;
    activeIndex = -1;
    hasResolved = false;
    anchoredLeft = null;
    anchoredTop = null;
  });

  // Keep active row valid and on a selectable entry whenever results change.
  $effect(() => {
    const currentResults = results;
    if (!open) return;
    activeIndex = firstEnabledIndex();
    void currentResults;
  });

  // Push the overlay frame onto the shared focus stack.
  $effect(() => {
    if (!open) return;
    const dispose = focusStack.push({
      id: 'ui-shell:commander',
      layer: FocusLayer.Overlay,
      onKey: handleKey,
      onCancel: cancel,
    });
    return () => {
      dispose();
    };
  });

  // Focus the query input when opened.
  $effect(() => {
    if (!open) return;
    queueMicrotask(() => {
      inputEl?.focus();
    });
  });

  // Measure and position the anchored popup with viewport flip + clamp.
  $effect(() => {
    if (!open) return;
    const anchor: AnchorRect | null | undefined = options?.anchor;
    if (anchor == null) return;
    // Re-measure whenever results change the panel height.
    void results;
    const el = panelEl;
    if (el === undefined) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = rect.width;
    const h = rect.height;
    const gap = 4;
    const margin = 6;

    const anchorHeight = anchor.height ?? 0;
    const anchorWidth = anchor.width ?? 0;

    let top = anchor.y + anchorHeight + gap;
    if (top + h > vh - margin) {
      const above = anchor.y - h - gap;
      top = above >= margin ? above : top;
    }
    const maxTop = Math.max(margin, vh - h - margin);
    top = Math.min(Math.max(top, margin), maxTop);

    let left = anchor.x;
    if (left + w > vw - margin) {
      left = anchor.x + anchorWidth - w;
    }
    const maxLeft = Math.max(margin, vw - w - margin);
    left = Math.min(Math.max(left, margin), maxLeft);

    anchoredLeft = left;
    anchoredTop = top;
  });

  function handleBackdropClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) cancel();
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class={`tt-commander-backdrop${anchored ? ' tt-commander-backdrop--anchored' : ''}`}
    role="presentation"
    onclick={handleBackdropClick}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class={`tt-commander-panel${anchored ? ' tt-commander-panel--anchored' : ''}`}
      bind:this={panelEl}
      style={panelStyle}
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label="Command palette"
      onclick={(ev) => ev.stopPropagation()}
    >
      <div class="tt-commander-input-wrap">
        <span class="tt-commander-search-icon" aria-hidden="true">
          {@html renderIconSvg('search', 14)}
        </span>
        <input
          class="tt-commander-input"
          bind:this={inputEl}
          bind:value={query}
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder={options?.placeholder ?? 'Type a command…'}
          aria-label={options?.placeholder ?? 'Command palette'}
        />
      </div>

      <div
        class="tt-commander-list tt-scrollbar"
        bind:this={listEl}
        role="listbox"
        aria-label="Commands"
      >
        {#if results.length === 0}
          <div class="tt-commander-empty">
            {options?.emptyText ?? 'No matching commands'}
          </div>
        {:else}
          {#each results as result, index (result.item.id)}
            <button
              type="button"
              tabindex="-1"
              role="option"
              aria-selected={index === activeIndex ? 'true' : 'false'}
              aria-disabled={result.item.disabled === true ? 'true' : undefined}
              class={`tt-commander-row${index === activeIndex ? ' tt-commander-row--active' : ''}${result.item.disabled === true ? ' tt-commander-row--disabled' : ''}`}
              data-index={index}
              onpointerdown={(ev) => ev.preventDefault()}
              onpointermove={() => {
                if (result.item.disabled !== true) setActive(index, false);
              }}
              onclick={() => selectIndex(index)}
            >
              <span class="tt-commander-main">
                <span class="tt-commander-icon" aria-hidden="true">
                  {@html renderIconSvg(result.item.icon ?? 'terminal', 14)}
                </span>
                <span class="tt-commander-label">
                  {#each splitHighlightSegments(result.item.label, result.ranges) as segment}
                    {#if segment.matched}
                      <mark class="tt-commander-hl">{segment.text}</mark>
                    {:else}
                      <span>{segment.text}</span>
                    {/if}
                  {/each}
                </span>
                {#if result.item.category}
                  <span class="tt-commander-cat">{result.item.category}</span>
                {/if}
              </span>
              {#if result.item.shortcut}
                <kbd class="tt-commander-kbd">{result.item.shortcut}</kbd>
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .tt-commander-backdrop {
    position: fixed;
    inset: 0;
    z-index: 970;
    background: oklch(0 0 0 / 0.24);
  }

  .tt-commander-backdrop--anchored {
    background: transparent;
  }

  .tt-commander-panel {
    position: fixed;
    top: min(14vh, 88px);
    left: 50%;
    transform: translateX(-50%);
    width: min(520px, calc(100vw - 24px));
    max-height: min(62vh, 360px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg, oklch(0.82 0.008 250));
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
  }

  .tt-commander-panel--anchored {
    top: 0;
    left: 0;
    transform: none;
    width: 280px;
    max-width: calc(100vw - 12px);
    max-height: 260px;
    z-index: 971;
  }

  .tt-commander-input-wrap {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    background: var(--tt-bg-sunken, oklch(0.19 0.008 250));
    border-bottom: 1px solid var(--tt-border, oklch(0.30 0.01 250));
  }

  .tt-commander-search-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
  }

  .tt-commander-search-icon :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
  }

  .tt-commander-input {
    display: block;
    flex: 1 1 auto;
    min-width: 0;
    width: 100%;
    height: 28px;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 12px;
    outline: none;
    box-shadow: none;
  }

  .tt-commander-input::placeholder {
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
  }

  .tt-commander-input:focus {
    outline: none;
  }

  .tt-commander-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 3px 0;
    box-sizing: border-box;
  }

  .tt-commander-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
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

  .tt-commander-row:hover {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
  }

  .tt-commander-row--active {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
  }

  .tt-commander-row--disabled {
    opacity: 0.45;
    cursor: default;
  }

  .tt-commander-row--disabled:hover {
    background: transparent;
  }

  .tt-commander-main {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1 1 auto;
  }

  .tt-commander-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
  }

  .tt-commander-icon :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
  }

  .tt-commander-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 0 1 auto;
  }

  .tt-commander-hl {
    margin: 0;
    padding: 0;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-search-highlight, oklch(0.78 0.15 85 / 0.28));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
    font-weight: 600;
  }

  .tt-commander-cat {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    font-size: 11px;
    flex: 0 1 auto;
  }

  .tt-commander-kbd {
    flex: 0 0 auto;
    margin-left: auto;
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

  .tt-commander-empty {
    height: 22px;
    padding: 0 8px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 12px;
    line-height: 22px;
  }
</style>
