<script module lang="ts">
  export interface ProblemItemView {
    readonly nodeId: number;
    readonly severity: 'error' | 'warning' | 'hint';
    readonly source: 'syntax' | 'duplicate' | 'schema';
    readonly message: string;
    readonly path: string;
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
    onJump: (nodeId: number) => void;
    onQuickFix?: (item: ProblemItemView) => void;
  }

  let {
    problems,
    locale,
    onJump,
    onQuickFix,
  }: Props = $props();

  const isEn = $derived(
    (locale ?? 'zh-CN').toLowerCase().startsWith('en'),
  );

  let filterMode = $state<'all' | 'error' | 'warning'>('all');
  let query = $state('');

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

  const filteredProblems = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    const result: ProblemItemView[] = [];
    for (const item of problems) {
      if (filterMode === 'error' && item.severity !== 'error') continue;
      if (filterMode === 'warning' && item.severity !== 'warning') continue;
      if (needle.length > 0) {
        const haystack =
          `${item.message}\n${item.path}\n${item.code ?? ''}\n${item.source}`.toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      result.push(item);
    }
    return result;
  });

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

  function hasQuickFix(item: ProblemItemView): boolean {
    return (
      (item.missingKey !== undefined && item.missingKey.length > 0) ||
      (item.additionalKey !== undefined && item.additionalKey.length > 0) ||
      (item.allowedValues !== undefined && item.allowedValues.length > 0) ||
      (item.expectedType !== undefined && item.expectedType.length > 0)
    );
  }

  function quickFixLabel(item: ProblemItemView): string {
    if (item.missingKey) return `+ ${item.missingKey}`;
    if (item.additionalKey) return isEn ? 'Remove' : '移除';
    return isEn ? 'Fix' : '修复';
  }

  function quickFixTitle(item: ProblemItemView): string {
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
    event.stopPropagation();
    if ((event.key === 'Escape' || event.key === 'Esc') && query.length > 0) {
      event.preventDefault();
      query = '';
    }
  }

  function clearQuery(): void {
    query = '';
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
    </div>

    <div class="tt-prob-search">
      <span class="tt-prob-search-icon" aria-hidden="true">
        {@html renderIconSvg('search', 11)}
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

  <div class="tt-prob-list tt-scrollbar">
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
        <div class="tt-prob-row">
          <button
            type="button"
            class="tt-prob-main"
            title={`${item.path} — ${item.message}`}
            onclick={() => onJump(item.nodeId)}
          >
            <span class="tt-prob-badge" data-sev={item.severity}>
              {sourceTag(item.source)}
            </span>
            <span class="tt-prob-text">
              <span class="tt-prob-path" title={item.path}>{item.path}</span>
              <span class="tt-prob-msg">{item.message}</span>
              {#if item.code !== undefined && item.code.length > 0}
                <span class="tt-prob-code">{item.code}</span>
              {/if}
            </span>
          </button>
          {#if onQuickFix !== undefined && hasQuickFix(item)}
            <button
              type="button"
              class="tt-prob-fix"
              title={quickFixTitle(item)}
              onclick={() => onQuickFix?.(item)}
            >
              {quickFixLabel(item)}
            </button>
          {/if}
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
    flex-wrap: wrap;
    gap: 4px;
    padding: 4px 6px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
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
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: var(--tt-radius, 2px);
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
    flex: 1 1 90px;
    min-width: 70px;
    height: 20px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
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
    width: 11px;
    height: 11px;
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
    height: 18px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: inherit;
    font-size: 11px;
    line-height: 18px;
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
    border-radius: var(--tt-radius, 2px);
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

  .tt-prob-row {
    display: flex;
    align-items: stretch;
    min-height: 20px;
    border-bottom: 1px solid var(--tt-border);
    box-sizing: border-box;
  }

  .tt-prob-row:hover {
    background: var(--tt-bg-hover);
  }

  .tt-prob-main {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 20px;
    margin: 0;
    padding: 2px 6px;
    box-sizing: border-box;
    border: 0;
    background: transparent;
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 11px;
    line-height: 15px;
    text-align: left;
    cursor: pointer;
    outline: none;
  }

  .tt-prob-main:hover {
    color: var(--tt-fg-bright);
  }

  .tt-prob-main:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-prob-badge {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 12px;
    font-weight: 600;
    letter-spacing: 0.03em;
    white-space: nowrap;
  }

  .tt-prob-badge[data-sev='error'] {
    color: var(--tt-hue-red-fg);
    background: var(--tt-hue-red-bg);
    border-color: var(--tt-hue-red-stroke);
  }

  .tt-prob-badge[data-sev='warning'] {
    color: var(--tt-hue-amber-fg);
    background: var(--tt-hue-amber-bg);
    border-color: var(--tt-hue-amber-stroke);
  }

  .tt-prob-badge[data-sev='hint'] {
    color: var(--tt-hue-cyan-fg);
    background: var(--tt-hue-cyan-bg);
    border-color: var(--tt-hue-cyan-stroke);
  }

  .tt-prob-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px;
  }

  .tt-prob-path {
    flex: 0 1 auto;
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 15px;
  }

  .tt-prob-msg {
    flex: 1 1 auto;
    min-width: 0;
    color: inherit;
    overflow-wrap: anywhere;
  }

  .tt-prob-code {
    flex: 0 0 auto;
    color: var(--tt-fg-disabled);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 15px;
    white-space: nowrap;
  }

  .tt-prob-fix {
    flex: 0 0 auto;
    align-self: center;
    height: 16px;
    margin: 0 4px 0 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-amber-stroke);
    border-radius: var(--tt-radius, 2px);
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
