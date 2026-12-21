<script lang="ts">
  import { renderIconSvg } from '@typetree/ui-shell';
  import type { WorkbenchOutputEntry } from '../json-workbench-state.js';

  interface Props {
    entries: readonly WorkbenchOutputEntry[];
    locale?: string;
    onClear: () => void;
  }

  let { entries, locale, onClear }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let filterMode = $state<'all' | 'issues'>('all');
  let listEl = $state<HTMLDivElement | null>(null);
  let nearBottom = true;

  const filteredEntries = $derived.by((): readonly WorkbenchOutputEntry[] => {
    if (filterMode === 'all') return entries;
    return entries.filter((entry) => entry.level !== 'info');
  });

  const issueCount = $derived(
    entries.filter((entry) => entry.level !== 'info').length,
  );

  function levelLabel(level: WorkbenchOutputEntry['level']): string {
    switch (level) {
      case 'info':
        return 'INFO';
      case 'warn':
        return 'WARN';
      case 'error':
        return 'ERR';
    }
  }

  function handleScroll(): void {
    const el = listEl;
    if (el === null) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottom = distance <= 24;
  }

  $effect(() => {
    const el = listEl;
    const visible = filteredEntries;
    void visible;
    if (el === null) return;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  });
</script>

<div class="tt-output">
  <div class="tt-output-toolbar">
    <div
      class="tt-output-filters"
      role="group"
      aria-label={isEn ? 'Filter output' : '筛选输出'}
    >
      <button
        type="button"
        class={['tt-output-pill', filterMode === 'all' && 'tt-output-pill--active']}
        aria-pressed={filterMode === 'all'}
        onclick={() => {
          filterMode = 'all';
        }}
      >
        {isEn ? 'All' : '全部'} ({entries.length})
      </button>
      <button
        type="button"
        class={['tt-output-pill', filterMode === 'issues' && 'tt-output-pill--active']}
        aria-pressed={filterMode === 'issues'}
        onclick={() => {
          filterMode = 'issues';
        }}
      >
        {isEn ? 'Warn & Err' : '警告与错误'} ({issueCount})
      </button>
    </div>
    <span
      class="tt-output-count"
      title={`${filteredEntries.length} / ${entries.length}`}
    >{filterMode === 'all' ? filteredEntries.length : `${filteredEntries.length}/${entries.length}`}</span>
    <span class="tt-output-spacer"></span>
    <button type="button" class="tt-output-clear" onclick={onClear}>
      <span class="tt-output-clear-icon" aria-hidden="true">
        {@html renderIconSvg('trash', 12)}
      </span>
      <span>{isEn ? 'Clear' : '清空'}</span>
    </button>
  </div>

  <div
    class="tt-output-list tt-scrollbar"
    bind:this={listEl}
    onscroll={handleScroll}
  >
    {#if filteredEntries.length === 0}
      <div class="tt-output-empty">
        {entries.length === 0
          ? isEn
            ? 'No output'
            : '暂无输出'
          : isEn
            ? 'No matching entries'
            : '无匹配日志'}
      </div>
    {:else}
      {#each filteredEntries as entry (entry.id)}
        <div class="tt-output-row" data-level={entry.level}>
          <span class="tt-output-time">{entry.time}</span>
          <span class="tt-output-source">[{entry.source}]</span>
          <span class="tt-output-level" data-level={entry.level}>
            {levelLabel(entry.level)}
          </span>
          <span class="tt-output-msg">{entry.message}</span>
        </div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .tt-output {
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

  .tt-output-toolbar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 3px;
    height: 22px;
    min-height: 22px;
    padding: 0 4px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    overflow: hidden;
    white-space: nowrap;
  }

  .tt-output-filters {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
  }

  .tt-output-pill {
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

  .tt-output-pill:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-output-pill--active,
  .tt-output-pill--active:hover {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-output-pill:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-output-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .tt-output-spacer {
    flex: 1 1 auto;
    min-width: 0;
  }

  .tt-output-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 18px;
    min-height: 18px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-output-clear:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-output-clear:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-output-clear-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: currentColor;
  }

  .tt-output-clear-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-output-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-output-row {
    display: flex;
    align-items: baseline;
    gap: 5px;
    padding: 1px 6px;
    box-sizing: border-box;
    min-width: 0;
    color: var(--tt-fg);
  }

  .tt-output-row:hover {
    background: var(--tt-bg-hover);
  }

  .tt-output-time {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .tt-output-source {
    flex: 0 0 auto;
    max-width: 128px;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--tt-fg-muted);
    white-space: nowrap;
  }

  .tt-output-level {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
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

  .tt-output-level[data-level='info'] {
    border-color: var(--tt-hue-cyan-stroke);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
  }

  .tt-output-level[data-level='warn'] {
    border-color: var(--tt-hue-amber-stroke);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-output-level[data-level='error'] {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-output-msg {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--tt-fg);
    overflow-wrap: break-word;
    word-break: normal;
    white-space: pre-wrap;
  }

  .tt-output-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px 8px;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }
</style>
