<script lang="ts">
  import type { IconName } from '@typetree/ui-shell';
  import { renderIconSvg } from '@typetree/ui-shell';
  import type { DocumentOutlineItem } from '../json-workbench-state.js';

  interface Props {
    items: readonly DocumentOutlineItem[];
    hasOpenDocument: boolean;
    selectedNodeId?: number | null;
    locale?: string;
    onRevealNode: (nodeId: number) => void;
    onDrillInto: (nodeId: number, label: string) => void;
  }

  let {
    items,
    hasOpenDocument,
    selectedNodeId = null,
    locale,
    onRevealNode,
    onDrillInto,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let query = $state('');
  let filterInputEl = $state<HTMLInputElement | null>(null);

  const filteredItems = $derived.by((): readonly DocumentOutlineItem[] => {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(needle) ||
        item.path.toLowerCase().includes(needle),
    );
  });

  function iconForKind(kind: DocumentOutlineItem['kind']): IconName {
    if (kind === 'object') return 'brackets';
    if (kind === 'array') return 'list';
    if (kind === 'error') return 'alert';
    return 'code';
  }

  function iconClassForKind(kind: DocumentOutlineItem['kind']): string {
    if (kind === 'object') return 'tt-ov-icon--cyan';
    if (kind === 'array') return 'tt-ov-icon--amber';
    if (kind === 'error') return 'tt-ov-icon--red';
    return 'tt-ov-icon--scalar';
  }

  function isContainer(item: DocumentOutlineItem): boolean {
    return item.kind === 'object' || item.kind === 'array';
  }

  function handleFilterKeyDown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      query = '';
      filterInputEl?.focus();
    }
  }

  function clearFilter(): void {
    query = '';
    filterInputEl?.focus();
  }

  function handleRowClick(item: DocumentOutlineItem): void {
    onRevealNode(item.nodeId);
  }

  function handleRowDoubleClick(item: DocumentOutlineItem): void {
    if (isContainer(item)) {
      onDrillInto(item.nodeId, item.label);
      return;
    }
    onRevealNode(item.nodeId);
  }

  function handleRowKeyDown(
    event: KeyboardEvent,
    item: DocumentOutlineItem,
  ): void {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (event.shiftKey && isContainer(item)) {
      onDrillInto(item.nodeId, item.label);
      return;
    }
    onRevealNode(item.nodeId);
  }
</script>

<div class="tt-ov-root">
  <div class="tt-ov-filter-bar">
    <div class="tt-ov-search">
      <span class="tt-ov-search-icon" aria-hidden="true">
        {@html renderIconSvg('search', 12)}
      </span>
      <input
        bind:this={filterInputEl}
        class="tt-ov-input"
        type="text"
        data-tt-text-input="true"
        spellcheck="false"
        autocomplete="off"
        value={query}
        placeholder={isEn ? 'Filter outline…' : '筛选大纲…'}
        aria-label={isEn ? 'Filter outline' : '筛选大纲'}
        oninput={(event) => {
          query = event.currentTarget.value;
        }}
        onkeydown={handleFilterKeyDown}
      />
      {#if query.length > 0}
        <button
          type="button"
          class="tt-ov-clear"
          aria-label={isEn ? 'Clear filter' : '清除筛选'}
          title={isEn ? 'Clear filter' : '清除筛选'}
          onclick={clearFilter}
        >
          {@html renderIconSvg('x', 11)}
        </button>
      {/if}
    </div>
  </div>

  <div class="tt-ov-list tt-scrollbar">
    {#if !hasOpenDocument}
      <div class="tt-ov-empty">
        {isEn ? 'No open document' : '未打开文档'}
      </div>
    {:else if items.length === 0}
      <div class="tt-ov-empty">
        {isEn ? 'No outline items' : '暂无大纲条目'}
      </div>
    {:else if filteredItems.length === 0}
      <div class="tt-ov-empty">
        {isEn ? 'No matching outline items' : '无匹配的大纲项'}
      </div>
    {:else}
      {#each filteredItems as item (item.nodeId)}
        <div
          class={`tt-ov-row${selectedNodeId === item.nodeId ? ' tt-ov-row--active' : ''}`}
          role="button"
          tabindex="0"
          style={`padding-left: calc(6px + ${Math.max(0, item.depth - 1) * 12}px);`}
          title={item.path}
          onclick={() => handleRowClick(item)}
          ondblclick={() => handleRowDoubleClick(item)}
          onkeydown={(event) => handleRowKeyDown(event, item)}
        >
          <span
            class={`tt-ov-icon ${iconClassForKind(item.kind)}`}
            aria-hidden="true"
          >
            {@html renderIconSvg(iconForKind(item.kind), 12)}
          </span>
          <span class="tt-ov-label" title={item.path}>{item.label}</span>
          {#if item.childCount !== undefined}
            <span class="tt-ov-count">{item.childCount}</span>
          {/if}
        </div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .tt-ov-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-ov-filter-bar {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    padding: 4px 5px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
  }

  .tt-ov-search {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1 1 auto;
    min-width: 0;
    height: 20px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    box-shadow: none;
  }

  .tt-ov-search:focus-within {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-ov-search-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
  }

  .tt-ov-search-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ov-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
    outline: none;
    box-shadow: none;
  }

  .tt-ov-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-ov-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-ov-clear:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ov-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ov-clear :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-ov-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .tt-ov-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px 8px;
    color: var(--tt-fg-muted);
    font-size: 10px;
    line-height: 16px;
    text-align: center;
  }

  .tt-ov-row {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 21px;
    min-height: 21px;
    padding-right: 5px;
    box-sizing: border-box;
    border-left: 2px solid transparent;
    background: transparent;
    color: var(--tt-fg);
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    user-select: none;
  }

  .tt-ov-row:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ov-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ov-row--active {
    border-left-color: var(--tt-cursor-accent);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-ov-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 12px;
    height: 12px;
  }

  .tt-ov-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ov-icon--cyan {
    color: var(--tt-hue-cyan-fg);
  }

  .tt-ov-icon--amber {
    color: var(--tt-hue-amber-fg);
  }

  .tt-ov-icon--red {
    color: var(--tt-hue-red-fg);
  }

  .tt-ov-icon--scalar {
    color: var(--tt-fg-muted);
  }

  .tt-ov-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-ov-count {
    flex: 0 0 auto;
    margin-left: auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
</style>
