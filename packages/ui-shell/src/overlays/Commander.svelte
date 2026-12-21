<script module lang="ts">
  import type { CommanderItem as CommanderItemContract } from '../contracts.js';

  export function resolveItemIcon(item: CommanderItemContract): string {
    if (item.icon !== undefined && item.icon.length > 0) return item.icon;
    const category = (item.categoryKey ?? item.category ?? '')
      .trim()
      .toLowerCase();
    switch (category) {
      case 'file':
      case '文件':
        return 'file';
      case 'edit':
      case '编辑':
        return 'edit';
      case 'view':
      case '视图':
        return 'eye';
      case 'layout':
        return 'panel-left';
      case 'navigation':
      case 'nav':
      case '导航':
        return 'search';
      case 'search':
      case '搜索':
        return 'search';
      case 'transform':
      case '转换':
        return 'sparkles';
      case 'table':
      case 'matrix':
      case '表格':
        return 'table';
      case 'plugin':
      case 'plugins':
      case 'extension':
      case 'extensions':
      case '扩展':
        return 'extensions';
      case 'schema':
        return 'brackets';
      case 'settings':
      case 'preferences':
      case 'workspace':
      case '设置':
        return 'settings';
      case 'help':
      case '帮助':
        return 'help';
      case 'history':
      case 'timeline':
      case '历史':
        return 'history';
      case 'node':
      case 'data':
      case '节点':
      case '数据':
        return 'blocks';
      case 'diff':
      case '差异':
        return 'diff';
      case 'panel':
      case '面板':
        return 'panel-bottom';
      case 'tools':
      case '工具':
        return 'sliders';
      default:
        return 'terminal';
    }
  }

  export function formatCategory(category: string): string {
    const parts = category.split(/[-_\s]+/).filter((part) => part.length > 0);
    return parts
      .map(
        (part) =>
          part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
      )
      .join(' ');
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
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
    locale?: string;
    onResolve?: (item: CommanderItem | null) => void;
    onSelect?: (item: CommanderItem) => void;
    onCancel?: () => void;
  }

  let { open, items, options, focusStack, locale, onResolve, onSelect, onCancel }: Props =
    $props();

  const isZh = $derived(locale !== undefined && locale.toLowerCase().startsWith('zh'));

  let query = $state('');
  let activeIndex = $state(-1);
  let positioned = $state(false);
  let panelLeft = $state(0);
  let panelTop = $state(0);
  let listMaxHeight = $state(
    untrack(() => (options?.anchor != null ? 216 : 288)),
  );

  let inputEl: HTMLInputElement | undefined = $state();
  let panelEl: HTMLDivElement | undefined = $state();
  let listEl: HTMLDivElement | undefined = $state();

  let hasResolved = false;

  const results: FuzzyMatchResult[] = $derived(filterCommanderItems(items, query));
  const anchored = $derived(options?.anchor != null);

  const panelStyle = $derived.by(() => {
    const parts: string[] = [`left: ${panelLeft}px`];
    if (anchored) parts.push(`top: ${panelTop}px`);
    if (!positioned) parts.push('visibility: hidden');
    return parts.join('; ') + ';';
  });

  const listStyle = $derived(`max-height: ${listMaxHeight}px;`);

  function ensurePortalRoot(doc: Document): HTMLElement | null {
    const existing = doc.querySelector<HTMLElement>(
      '[data-tt-portal-root="true"]',
    );
    if (existing !== null) return existing;
    const body = doc.body;
    if (body === null) return null;
    const el = doc.createElement('div');
    el.className = 'tt-portal-root';
    el.setAttribute('data-tt-portal-root', 'true');
    el.style.cssText =
      'position: fixed; inset: 0; pointer-events: none; z-index: var(--tt-z-portal-root, 900); contain: none; transform: none;';
    body.appendChild(el);
    return el;
  }

  function portalTarget(node: HTMLElement): () => void {
    const root = ensurePortalRoot(node.ownerDocument ?? document);
    if (root !== null && node.parentNode !== root) {
      root.appendChild(node);
    }
    return () => {
      if (node.parentNode !== null) {
        node.parentNode.removeChild(node);
      }
    };
  }

  function computeListMaxHeight(isAnchored: boolean, viewportHeight: number): number {
    if (isAnchored) {
      return (
        Math.min(
          9,
          Math.max(3, Math.floor((viewportHeight * 0.5 - 32) / 24)),
        ) * 24
      );
    }
    return (
      Math.min(
        12,
        Math.max(3, Math.floor((viewportHeight * 0.6 - 32) / 24)),
      ) * 24
    );
  }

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
        selectActive();
        return true;
      case 'Tab':
        moveActive(ev.shiftKey === true ? -1 : 1);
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
    if (!open) {
      positioned = false;
      return;
    }
    const initialQuery = options?.initialQuery ?? '';
    void items;
    query = initialQuery;
    activeIndex = -1;
    hasResolved = false;
    positioned = false;
    panelLeft = 0;
    panelTop = 0;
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

  // Compute an exact-row-multiple max-height for the result list.
  $effect(() => {
    if (!open) return;
    const isAnchored = anchored;
    const updateHeight = (): void => {
      listMaxHeight = computeListMaxHeight(isAnchored, window.innerHeight);
    };
    updateHeight();
    window.addEventListener('resize', updateHeight);
    return () => window.removeEventListener('resize', updateHeight);
  });

  // Position the panel with integer coordinates, clamped inside the viewport.
  $effect(() => {
    if (!open) {
      positioned = false;
      return;
    }
    const el = panelEl;
    if (el === undefined) return;
    const isAnchored = anchored;
    const anchor: AnchorRect | null = options?.anchor ?? null;
    const currentResults = results;
    const maxHeightValue = listMaxHeight;
    void currentResults;
    void maxHeightValue;
    const win =
      el.ownerDocument?.defaultView ??
      (globalThis as { window?: Window }).window;
    if (win === undefined || win === null) return;

    const update = (): void => {
      const rect = el.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      const vw = win.innerWidth;
      const vh = win.innerHeight;
      if (isAnchored && anchor !== null) {
        const margin = 8;
        const gap = 4;
        const ax = anchor.x;
        const ay = anchor.y;
        const aw = anchor.width ?? 0;
        const ah = anchor.height ?? 0;
        let left = ax;
        let top = ay + ah + gap;
        if (left + w > vw - margin) {
          const flipped = ax + aw - w;
          if (flipped >= margin || flipped > left) left = flipped;
        }
        if (top + h > vh - margin) {
          const above = ay - h - gap;
          const spaceAbove = ay - gap;
          const spaceBelow = vh - (ay + ah + gap);
          if (spaceAbove > spaceBelow) top = above;
        }
        const maxLeft = Math.max(margin, vw - w - margin);
        const maxTop = Math.max(margin, vh - h - margin);
        left = Math.min(Math.max(left, margin), maxLeft);
        top = Math.min(Math.max(top, margin), maxTop);
        panelLeft = Math.round(left);
        panelTop = Math.round(top);
      } else {
        const panelWidth = w;
        panelLeft = Math.max(12, Math.floor((vw - panelWidth) / 2));
      }
      positioned = true;
    };

    update();
    win.addEventListener('resize', update);
    return () => win.removeEventListener('resize', update);
  });

  function handleBackdropClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) cancel();
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    {@attach portalTarget}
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
      aria-modal={anchored ? undefined : 'true'}
      aria-label={isZh ? '命令面板' : 'Command palette'}
      onclick={(ev) => ev.stopPropagation()}
    >
      <div class="tt-commander-input-wrap">
        <span class="tt-commander-search-icon" aria-hidden="true">
          {@html renderIconSvg('search', 12)}
        </span>
        <input
          class="tt-commander-input"
          bind:this={inputEl}
          bind:value={query}
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder={options?.placeholder ?? (isZh ? '输入命令…' : 'Type a command…')}
          aria-label={options?.placeholder ?? (isZh ? '命令面板' : 'Command palette')}
        />
      </div>

      <div
        class="tt-commander-list tt-scrollbar"
        style={listStyle}
        bind:this={listEl}
        role="listbox"
        aria-label={isZh ? '命令列表' : 'Commands'}
      >
        {#if results.length === 0}
          <div class="tt-commander-empty">
            {options?.emptyText ?? (isZh ? '没有匹配的命令' : 'No matching commands')}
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
              <span class="tt-commander-icon" aria-hidden="true">
                {@html renderIconSvg(resolveItemIcon(result.item), 12)}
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
              {#if result.item.category ?? result.item.categoryKey}
                <span class="tt-commander-cat">{formatCategory(result.item.category ?? result.item.categoryKey ?? '')}</span>
              {/if}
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
    z-index: var(--tt-z-commander, 970);
    background: var(--tt-backdrop-dim, oklch(0 0 0 / 0.35));
    pointer-events: auto;
  }

  .tt-commander-backdrop--anchored {
    background: transparent;
  }

  .tt-commander-panel {
    position: fixed;
    top: min(14vh, 88px);
    left: 0;
    width: min(520px, calc(100vw - 24px));
    max-height: calc(100vh - 24px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    box-shadow: none;
    font-family: var(--tt-font-sans);
  }

  .tt-commander-panel--anchored {
    top: 0;
    left: 0;
    width: 280px;
    max-width: calc(100vw - 12px);
    max-height: calc(100vh - 16px);
    z-index: 971;
  }

  .tt-commander-panel--anchored .tt-commander-row {
    grid-template-columns: 14px minmax(0, 1fr) auto auto;
  }

  .tt-commander-input-wrap {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    background: var(--tt-bg-sunken);
    border-bottom: 1px solid var(--tt-border);
  }

  .tt-commander-search-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex: 0 0 12px;
    color: var(--tt-fg-muted);
  }

  .tt-commander-search-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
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
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    outline: none;
    box-shadow: none;
  }

  .tt-commander-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-commander-input:focus {
    outline: none;
  }

  .tt-commander-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 0;
    box-sizing: border-box;
  }

  .tt-commander-row {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr) auto 92px;
    column-gap: 8px;
    align-items: center;
    width: 100%;
    height: 24px;
    line-height: 24px;
    padding: 0 8px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-commander-row:hover {
    background: var(--tt-selection-fill);
  }

  .tt-commander-row--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-commander-row--disabled {
    opacity: 0.45;
    cursor: default;
  }

  .tt-commander-row--disabled:hover {
    background: transparent;
  }

  .tt-commander-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    color: var(--tt-fg-muted);
  }

  .tt-commander-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-commander-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-commander-hl {
    margin: 0;
    padding: 0;
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-search-highlight);
    color: var(--tt-fg-bright);
    font-weight: 600;
  }

  .tt-commander-cat {
    height: 16px;
    line-height: 14px;
    padding: 0 4px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    font-size: 10px;
    color: var(--tt-fg-muted);
    box-sizing: border-box;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    grid-column: 3;
    justify-self: end;
  }

  .tt-commander-kbd {
    grid-column: 4;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 24px;
    text-align: right;
    white-space: nowrap;
  }

  .tt-commander-empty {
    height: 24px;
    padding: 0 8px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    line-height: 24px;
  }
</style>
