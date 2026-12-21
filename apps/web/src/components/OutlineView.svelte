<script lang="ts">
  import { untrack } from 'svelte';
  import type { IconName } from '@typetree/ui-shell';
  import { renderIconSvg } from '@typetree/ui-shell';
  import type { DocumentOutlineItem } from '../json-workbench-state.js';

  interface Props {
    items: readonly DocumentOutlineItem[];
    hasOpenDocument: boolean;
    selectedNodeId?: number | null;
    selectedPath?: string | null;
    locale?: string;
    onRevealNode: (nodeId: number) => void;
    onDrillInto: (nodeId: number, label: string) => void;
  }

  let {
    items,
    hasOpenDocument,
    selectedNodeId = null,
    selectedPath = null,
    locale,
    onRevealNode,
    onDrillInto,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let query = $state('');
  let filterInputEl = $state<HTMLInputElement | null>(null);
  let listEl = $state<HTMLDivElement | null>(null);
  let expandedOverrides = $state<Record<number, boolean>>({});

  const byId = $derived.by(() => {
    const map = new Map<number, DocumentOutlineItem>();
    for (const item of items) {
      map.set(item.nodeId, item);
    }
    return map;
  });

  function ancestorsOf(nodeId: number): number[] {
    const result: number[] = [];
    const seen = new Set<number>();
    let current = byId.get(nodeId)?.parentId ?? null;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      result.push(current);
      current = byId.get(current)?.parentId ?? null;
    }
    return result;
  }

  const selectedAncestorSet = $derived.by(
    () =>
      new Set<number>(
        selectedNodeId !== null && byId.has(selectedNodeId)
          ? ancestorsOf(selectedNodeId)
          : [],
      ),
  );

  function isExpanded(item: DocumentOutlineItem): boolean {
    if (query.trim().length > 0) return true;
    const override = expandedOverrides[item.nodeId];
    if (override !== undefined) return override;
    if (selectedAncestorSet.has(item.nodeId)) return true;
    return item.depth < 2;
  }

  function setExpanded(nodeId: number, expanded: boolean): void {
    expandedOverrides = { ...expandedOverrides, [nodeId]: expanded };
  }

  function toggleExpand(nodeId: number): void {
    const item = byId.get(nodeId);
    if (item === undefined) return;
    setExpanded(nodeId, !isExpanded(item));
  }

  // Revealing a deep selected node clears explicit collapse on its ancestors.
  $effect(() => {
    const selected = selectedNodeId;
    if (selected === null) return;
    const ancestors = ancestorsOf(selected);
    if (ancestors.length === 0) return;
    untrack(() => {
      let changed = false;
      const next = { ...expandedOverrides };
      for (const id of ancestors) {
        if (next[id] === false) {
          delete next[id];
          changed = true;
        }
      }
      if (changed) expandedOverrides = next;
    });
  });

  const visibleItems = $derived.by((): readonly DocumentOutlineItem[] => {
    const needle = query.trim().toLowerCase();
    if (needle.length > 0) {
      const visibleIds = new Set<number>();
      for (const item of items) {
        if (
          item.label.toLowerCase().includes(needle) ||
          item.path.toLowerCase().includes(needle)
        ) {
          visibleIds.add(item.nodeId);
          let current = item.parentId;
          const seen = new Set<number>();
          while (current !== null && !seen.has(current)) {
            seen.add(current);
            visibleIds.add(current);
            current = byId.get(current)?.parentId ?? null;
          }
        }
      }
      return items.filter((item) => visibleIds.has(item.nodeId));
    }
    return items.filter((item) => {
      let current = item.parentId;
      const seen = new Set<number>();
      while (current !== null) {
        if (seen.has(current)) break;
        seen.add(current);
        const parent = byId.get(current);
        if (parent === undefined) return false;
        if (!isExpanded(parent)) return false;
        current = parent.parentId;
      }
      return true;
    });
  });

  const visibleIdSet = $derived(
    new Set<number>(visibleItems.map((item) => item.nodeId)),
  );

  const highlightedNodeId = $derived.by((): number | null => {
    if (selectedNodeId === null) return null;
    if (visibleIdSet.has(selectedNodeId)) return selectedNodeId;
    if (!byId.has(selectedNodeId)) {
      if (selectedPath === null || selectedPath.length === 0) return null;
      let best: DocumentOutlineItem | null = null;
      for (const item of visibleItems) {
        const matches =
          item.path === selectedPath ||
          selectedPath.startsWith(`${item.path}.`) ||
          selectedPath.startsWith(`${item.path}[`) ||
          (item.path === '$' && selectedPath.startsWith('$'));
        if (matches && (best === null || item.path.length > best.path.length)) {
          best = item;
        }
      }
      return best?.nodeId ?? null;
    }
    let current = byId.get(selectedNodeId)?.parentId ?? null;
    const seen = new Set<number>();
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      if (visibleIdSet.has(current)) return current;
      current = byId.get(current)?.parentId ?? null;
    }
    return null;
  });

  $effect(() => {
    const id = highlightedNodeId;
    if (id === null || listEl === null) return;
    const el = listEl.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (el !== null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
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
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      /^F\d+$/.test(event.key)
    ) {
      return;
    }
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

  function focusRow(nodeId: number): void {
    if (listEl === null) return;
    const el = listEl.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`);
    el?.focus();
  }

  function focusAdjacentRow(
    currentTarget: EventTarget | null,
    delta: number,
  ): void {
    if (listEl === null) return;
    const rows = Array.from(
      listEl.querySelectorAll<HTMLElement>('.tt-ov-row'),
    );
    const index = rows.findIndex((row) => row === currentTarget);
    const next = index >= 0 ? rows[index + delta] : undefined;
    next?.focus();
  }

  function handleRowKeyDown(
    event: KeyboardEvent,
    item: DocumentOutlineItem,
  ): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusAdjacentRow(event.currentTarget, 1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusAdjacentRow(event.currentTarget, -1);
      return;
    }
    if (event.key === 'ArrowRight') {
      if (!item.hasChildren) return;
      event.preventDefault();
      if (!isExpanded(item)) {
        setExpanded(item.nodeId, true);
        return;
      }
      const index = visibleItems.findIndex(
        (candidate) => candidate.nodeId === item.nodeId,
      );
      const next = index >= 0 ? visibleItems[index + 1] : undefined;
      if (next !== undefined && next.parentId === item.nodeId) {
        focusRow(next.nodeId);
      }
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (item.hasChildren && isExpanded(item)) {
        setExpanded(item.nodeId, false);
        return;
      }
      if (item.parentId !== null) {
        focusRow(item.parentId);
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (event.key === 'Enter' && event.shiftKey && isContainer(item)) {
        onDrillInto(item.nodeId, item.label);
        return;
      }
      onRevealNode(item.nodeId);
    }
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

  <div class="tt-ov-list tt-scrollbar" bind:this={listEl}>
    {#if !hasOpenDocument}
      <div class="tt-ov-empty">
        {isEn ? 'No open document' : '未打开文档'}
      </div>
    {:else if items.length === 0}
      <div class="tt-ov-empty">
        {isEn ? 'No outline items' : '暂无大纲条目'}
      </div>
    {:else if visibleItems.length === 0}
      <div class="tt-ov-empty">
        {isEn ? 'No matching outline items' : '无匹配的大纲项'}
      </div>
    {:else}
      {#each visibleItems as item (item.nodeId)}
        <div
          class={`tt-ov-row${highlightedNodeId === item.nodeId ? ' tt-ov-row--active' : ''}`}
          role="button"
          tabindex="0"
          data-node-id={item.nodeId}
          style={`padding-left: calc(6px + ${Math.max(0, item.depth - 1) * 12}px);`}
          title={item.path}
          onclick={() => handleRowClick(item)}
          ondblclick={() => handleRowDoubleClick(item)}
          onkeydown={(event) => handleRowKeyDown(event, item)}
        >
          {#if item.hasChildren}
            <button
              type="button"
              class="tt-ov-twist"
              aria-label={isExpanded(item)
                ? isEn
                  ? 'Collapse'
                  : '折叠'
                : isEn
                  ? 'Expand'
                  : '展开'}
              aria-expanded={isExpanded(item)}
              onclick={(event) => {
                event.stopPropagation();
                toggleExpand(item.nodeId);
              }}
            >
              {@html renderIconSvg(
                isExpanded(item) ? 'chevron-down' : 'chevron-right',
                10,
              )}
            </button>
          {:else}
            <span class="tt-ov-twist-spacer" aria-hidden="true"></span>
          {/if}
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

  .tt-ov-twist,
  .tt-ov-twist-spacer {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    box-sizing: border-box;
  }

  .tt-ov-twist {
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    box-shadow: none;
    cursor: pointer;
    outline: none;
  }

  .tt-ov-twist:hover {
    color: var(--tt-fg-bright);
    background: var(--tt-bg-hover);
  }

  .tt-ov-twist:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ov-twist :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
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
