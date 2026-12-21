<script module lang="ts">
  export interface ProblemItemView {
    readonly nodeId: number;
    readonly severity: 'error' | 'warning' | 'hint';
    readonly source: 'syntax' | 'duplicate' | 'schema';
    readonly message: string;
    readonly path: string;
    readonly line?: number;
    readonly column?: number;
    readonly code?: string;
    readonly missingKey?: string;
    readonly additionalKey?: string;
    readonly allowedValues?: readonly unknown[];
    readonly expectedType?: string;
  }
</script>

<script lang="ts">
  import { renderIconSvg } from '@typetree/ui-shell';

  interface Props {
    problems: readonly ProblemItemView[];
    locale?: string;
    selectedNodeId?: number | null;
    onJump: (nodeId: number) => void;
    onQuickFix?: (item: ProblemItemView) => void;
  }

  let {
    problems,
    locale,
    selectedNodeId = null,
    onJump,
    onQuickFix,
  }: Props = $props();

  const isEn = $derived(
    (locale ?? 'zh-CN').toLowerCase().startsWith('en'),
  );

  let filterMode = $state<'all' | 'error' | 'warning' | 'hint'>('all');
  let query = $state('');
  let listEl = $state<HTMLDivElement | null>(null);

  const errorCount = $derived.by(() => {
    let count = 0;
    for (const item of problems) {
      if (item.severity === 'error') count += 1;
    }
    return count;
  });

  const warningCount = $derived.by(() => {
    let count = 0;
    for (const item of problems) {
      if (item.severity === 'warning') count += 1;
    }
    return count;
  });

  const hintCount = $derived.by(() => {
    let count = 0;
    for (const item of problems) {
      if (item.severity === 'hint') count += 1;
    }
    return count;
  });

  $effect(() => {
    if (selectedNodeId === null || listEl === null) return;
    const el = listEl.querySelector<HTMLElement>(
      `[data-node-id="${selectedNodeId}"]`,
    );
    if (el !== null && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  });

  const filteredProblems = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    const result: ProblemItemView[] = [];
    for (const item of problems) {
      if (filterMode === 'error' && item.severity !== 'error') continue;
      if (filterMode === 'warning' && item.severity !== 'warning') continue;
      if (filterMode === 'hint' && item.severity !== 'hint') continue;
      if (needle.length > 0) {
        const haystack =
          `${item.message}\n${item.path}\n${item.code ?? ''}\n${item.source}`.toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      result.push(item);
    }
    return result;
  });

  function severityLabel(severity: ProblemItemView['severity']): string {
    switch (severity) {
      case 'error':
        return isEn ? 'Error' : '错误';
      case 'warning':
        return isEn ? 'Warning' : '警告';
      case 'hint':
        return isEn ? 'Hint' : '提示';
    }
  }

  function sourceTag(source: ProblemItemView['source']): string {
    switch (source) {
      case 'syntax':
        return 'SYN';
      case 'duplicate':
        return 'DUP';
      case 'schema':
        return 'SCH';
    }
  }

  function formatLocation(item: ProblemItemView): string {
    if (item.line === undefined) return '—';
    if (item.column === undefined) return String(item.line);
    return `${item.line}:${item.column}`;
  }

  function hasQuickFix(item: ProblemItemView): boolean {
    return (
      item.source === 'syntax' ||
      item.source === 'duplicate' ||
      (item.missingKey !== undefined && item.missingKey.length > 0) ||
      (item.additionalKey !== undefined && item.additionalKey.length > 0) ||
      (item.allowedValues !== undefined && item.allowedValues.length > 0) ||
      (item.expectedType !== undefined && item.expectedType.length > 0)
    );
  }

  function quickFixLabel(item: ProblemItemView): string {
    if (item.source === 'syntax') return isEn ? 'Repair' : '修复';
    if (item.source === 'duplicate') return isEn ? 'Remove dup' : '移除重复';
    if (item.missingKey) return `+ ${item.missingKey}`;
    if (item.additionalKey) return isEn ? 'Remove' : '移除';
    return isEn ? 'Fix' : '修复';
  }

  function quickFixTitle(item: ProblemItemView): string {
    if (item.source === 'syntax') {
      return isEn ? 'Repair syntax error node' : '修复语法错误节点';
    }
    if (item.source === 'duplicate') {
      return isEn ? 'Remove duplicate key entry' : '移除重复键条目';
    }
    if (item.missingKey) {
      return isEn
        ? `Insert missing key "${item.missingKey}"`
        : `插入缺失字段 "${item.missingKey}"`;
    }
    if (item.additionalKey) {
      return isEn
        ? `Remove unexpected key "${item.additionalKey}"`
        : `移除多余字段 "${item.additionalKey}"`;
    }
    if (item.allowedValues !== undefined && item.allowedValues.length > 0) {
      const first = JSON.stringify(item.allowedValues[0]);
      return isEn ? `Set to ${first}` : `设为 ${first}`;
    }
    if (item.expectedType) {
      return isEn
        ? `Convert to ${item.expectedType}`
        : `转换为 ${item.expectedType}`;
    }
    return isEn ? 'Apply quick fix' : '应用快速修复';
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
    if ((event.key === 'Escape' || event.key === 'Esc') && query.length > 0) {
      event.preventDefault();
      query = '';
    }
  }

  function clearQuery(): void {
    query = '';
  }

  function handleRowKeyDown(event: KeyboardEvent, item: ProblemItemView): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (listEl === null) return;
      const rows = Array.from(
        listEl.querySelectorAll<HTMLElement>('.tt-prob-row'),
      );
      const index = rows.findIndex((row) => row === event.currentTarget);
      if (index < 0) return;
      const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
      next?.focus();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onJump(item.nodeId);
    }
  }
</script>

<div class="tt-problems">
  <div class="tt-prob-toolbar">
    <div class="tt-prob-filters" role="group" aria-label={isEn ? 'Filter problems' : '筛选问题'}>
      <button
        type="button"
        class={['tt-prob-pill', filterMode === 'all' && 'tt-prob-pill-active']}
        aria-pressed={filterMode === 'all'}
        onclick={() => {
          filterMode = 'all';
        }}
      >
        {isEn ? 'All' : '全部'} ({problems.length})
      </button>
      <button
        type="button"
        class={['tt-prob-pill', filterMode === 'error' && 'tt-prob-pill-active']}
        aria-pressed={filterMode === 'error'}
        onclick={() => {
          filterMode = 'error';
        }}
      >
        {isEn ? 'Errors' : '错误'} ({errorCount})
      </button>
      <button
        type="button"
        class={['tt-prob-pill', filterMode === 'warning' && 'tt-prob-pill-active']}
        aria-pressed={filterMode === 'warning'}
        onclick={() => {
          filterMode = 'warning';
        }}
      >
        {isEn ? 'Warnings' : '警告'} ({warningCount})
      </button>
      <button
        type="button"
        class={['tt-prob-pill', filterMode === 'hint' && 'tt-prob-pill-active']}
        aria-pressed={filterMode === 'hint'}
        onclick={() => {
          filterMode = 'hint';
        }}
      >
        {isEn ? 'Hints' : '提示'} ({hintCount})
      </button>
    </div>

    <div class="tt-prob-search">
      <span class="tt-prob-search-icon" aria-hidden="true">
        {@html renderIconSvg('search', 12)}
      </span>
      <input
        type="text"
        class="tt-prob-input"
        data-tt-text-input="true"
        spellcheck="false"
        autocomplete="off"
        placeholder={isEn ? 'Filter problems…' : '筛选问题…'}
        aria-label={isEn ? 'Filter problems' : '筛选问题'}
        bind:value={query}
        onkeydown={handleFilterKeyDown}
      />
      {#if query.length > 0}
        <button
          type="button"
          class="tt-prob-clear"
          title={isEn ? 'Clear filter' : '清除筛选'}
          aria-label={isEn ? 'Clear filter' : '清除筛选'}
          onclick={clearQuery}
        >
          {@html renderIconSvg('x', 10)}
        </button>
      {/if}
    </div>
  </div>

  <div
    class="tt-prob-list tt-scrollbar"
    role="table"
    aria-label={isEn ? 'Problems' : '问题'}
    bind:this={listEl}
  >
    <div class="tt-prob-head" role="row">
      <span class="tt-prob-head-cell tt-prob-head-sev" role="columnheader" aria-label={isEn ? 'Severity' : '级别'}></span>
      <span class="tt-prob-head-cell" role="columnheader">{isEn ? 'Message' : '信息'}</span>
      <span class="tt-prob-head-cell" role="columnheader">{isEn ? 'Path' : '路径'}</span>
      <span class="tt-prob-head-cell tt-prob-head-loc" role="columnheader">{isEn ? 'Ln:Col' : '行:列'}</span>
      <span class="tt-prob-head-cell tt-prob-head-act" role="columnheader">{isEn ? 'Action' : '操作'}</span>
    </div>

    {#if problems.length === 0}
      <div class="tt-prob-empty tt-prob-empty-ok">
        <span class="tt-prob-empty-icon" aria-hidden="true">
          {@html renderIconSvg('check', 12)}
        </span>
        <span>{isEn ? 'No problems' : '无问题'}</span>
      </div>
    {:else if filteredProblems.length === 0}
      <div class="tt-prob-empty">
        <span>{isEn ? 'No matching problems' : '无匹配问题'}</span>
      </div>
    {:else}
      {#each filteredProblems as item, index (`${item.nodeId}:${item.source}:${index}`)}
        <div
          class={`tt-prob-row${selectedNodeId !== null && item.nodeId === selectedNodeId ? ' tt-prob-row--active' : ''}`}
          role="row"
          tabindex="0"
          data-node-id={item.nodeId}
          title={`${item.path} — ${item.message}`}
          onclick={() => onJump(item.nodeId)}
          onkeydown={(event) => handleRowKeyDown(event, item)}
        >
          <span class="tt-prob-sev" role="cell" data-sev={item.severity} aria-label={severityLabel(item.severity)}>
            {@html renderIconSvg(item.severity === 'hint' ? 'info' : 'alert', 12)}
          </span>
          <span class="tt-prob-msg-cell" role="cell">
            <span class="tt-prob-source tt-prob-badge" data-source={item.source}>
              {sourceTag(item.source)}
            </span>
            <span class="tt-prob-msg" title={item.message}>{item.message}</span>
          </span>
          <span class="tt-prob-path" role="cell" title={item.path}>{item.path}</span>
          <span class="tt-prob-loc" role="cell">{formatLocation(item)}</span>
          <span class="tt-prob-action" role="cell">
            {#if onQuickFix !== undefined && hasQuickFix(item)}
              <button
                type="button"
                class="tt-prob-fix"
                title={quickFixTitle(item)}
                onclick={(event) => {
                  event.stopPropagation();
                  onQuickFix?.(item);
                }}
              >
                {quickFixLabel(item)}
              </button>
            {/if}
          </span>
        </div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .tt-problems {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-prob-toolbar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    min-height: 24px;
    padding: 0 4px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    overflow: hidden;
    white-space: nowrap;
  }

  .tt-prob-filters {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }

  .tt-prob-pill {
    display: inline-flex;
    align-items: center;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 16px;
    cursor: pointer;
    outline: none;
    white-space: nowrap;
  }

  .tt-prob-pill:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-prob-pill-active,
  .tt-prob-pill-active:hover {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-prob-pill:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-prob-search {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 1 1 80px;
    min-width: 60px;
    height: 18px;
    min-height: 18px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
  }

  .tt-prob-search:focus-within {
    border-color: var(--tt-border-strong);
  }

  .tt-prob-search-icon,
  .tt-prob-clear,
  .tt-prob-empty-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
  }

  .tt-prob-search-icon {
    width: 12px;
    height: 12px;
    pointer-events: none;
  }

  .tt-prob-search-icon :global(svg),
  .tt-prob-clear :global(svg),
  .tt-prob-empty-icon :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .tt-prob-input {
    flex: 1 1 auto;
    min-width: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: inherit;
    font-size: 11px;
    line-height: 16px;
    outline: none;
  }

  .tt-prob-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-prob-clear {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    cursor: pointer;
    outline: none;
  }

  .tt-prob-clear:hover {
    color: var(--tt-fg-bright);
  }

  .tt-prob-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-prob-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .tt-prob-head,
  .tt-prob-row {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) minmax(80px, 28%) 52px 64px;
    align-items: center;
    column-gap: 4px;
    min-width: 0;
    box-sizing: border-box;
  }

  .tt-prob-head {
    position: sticky;
    top: 0;
    z-index: 2;
    height: 19px;
    min-height: 19px;
    padding: 0 4px;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg-muted);
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.04em;
    line-height: 14px;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .tt-prob-head-cell {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-prob-head-loc,
  .tt-prob-head-act {
    text-align: right;
  }

  .tt-prob-row {
    height: 21px;
    min-height: 21px;
    padding: 0 4px;
    border-bottom: 1px solid var(--tt-border);
    border-left: 2px solid transparent;
    color: var(--tt-fg);
    cursor: pointer;
    outline: none;
    overflow: hidden;
  }

  .tt-prob-row:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-prob-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-prob-row--active {
    border-left: 2px solid var(--tt-cursor-accent);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-prob-sev {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    justify-self: center;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-prob-sev :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-prob-sev[data-sev='error'] {
    color: var(--tt-hue-red-fg);
  }

  .tt-prob-sev[data-sev='warning'] {
    color: var(--tt-hue-amber-fg);
  }

  .tt-prob-sev[data-sev='hint'] {
    color: var(--tt-hue-cyan-fg);
  }

  .tt-prob-msg-cell {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    overflow: hidden;
  }

  .tt-prob-source {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.03em;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-prob-msg {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: inherit;
  }

  .tt-prob-path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 15px;
  }

  .tt-prob-loc {
    text-align: right;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 15px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .tt-prob-action {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 0;
  }

  .tt-prob-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 12px 8px;
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-prob-empty-ok {
    color: var(--tt-hue-green-fg);
  }

  .tt-prob-empty-icon {
    width: 12px;
    height: 12px;
    color: inherit;
  }

  .tt-prob-fix {
    flex: 0 0 auto;
    max-width: 64px;
    overflow: hidden;
    text-overflow: ellipsis;
    height: 16px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-amber-stroke);
    border-radius: 0px;
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    cursor: pointer;
    outline: none;
    white-space: nowrap;
  }

  .tt-prob-fix:hover {
    background: var(--tt-hue-amber-fill);
  }

  .tt-prob-fix:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }
</style>
