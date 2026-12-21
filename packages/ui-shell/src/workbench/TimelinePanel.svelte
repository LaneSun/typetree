<script lang="ts">
  import type { TimelineItemView } from '../contracts.js';

  interface Props {
    items: readonly TimelineItemView[];
    emptyText?: string;
    locale?: string;
    baselineLabel?: string;
    onJumpBaseline?: () => void;
    onDiffEntry?: (rev: number) => void;
    onJump?: (rev: number, isRedo: boolean, steps: number) => void;
  }

  let {
    items,
    emptyText = '暂无历史记录',
    locale,
    baselineLabel,
    onJumpBaseline,
    onDiffEntry,
    onJump,
  }: Props = $props();

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const diffLabel = $derived(isZh ? '差异' : 'Diff');

  const currentIndex = $derived.by(() => {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item !== undefined && !item.isRedo) return index;
    }
    return -1;
  });

  function handleJump(index: number, item: TimelineItemView): void {
    const current = currentIndex;
    if (index === current) return;
    if (item.isCurrent === true) return;
    if (item.isRedo) {
      const steps = Math.max(1, index - current);
      onJump?.(item.rev, true, steps);
      return;
    }
    const steps = current - index;
    onJump?.(item.rev, false, steps);
  }

  function rowTitle(item: TimelineItemView): string {
    return `${item.label}${item.detail ? ` — ${item.detail}` : ''} (#${item.rev})`;
  }

  function diffTitle(item: TimelineItemView): string {
    return isZh
      ? `与基线对比 (#${item.rev})`
      : `Compare with baseline (#${item.rev})`;
  }
</script>

<div class="tt-timeline" role="group" aria-label="Timeline">
  {#if baselineLabel !== undefined && baselineLabel !== ''}
    <button
      type="button"
      class="tt-tl-row tt-tl-row--baseline"
      title={baselineLabel}
      onclick={() => onJumpBaseline?.()}
    >
      <span class="tt-tl-gutter" aria-hidden="true">
        <span class="tt-tl-past">0</span>
      </span>
      <span class="tt-tl-label">{baselineLabel}</span>
      <span class="tt-tl-baseline-rev">rev 0</span>
    </button>
  {/if}
  {#if items.length === 0}
    <div class="tt-tl-empty">{emptyText}</div>
  {:else}
    {#each items as item, index (`${item.rev}:${index}`)}
      <div
        class={`tt-tl-entry${item.isCurrent === true ? ' tt-tl-entry--current' : ''}${item.isRedo ? ' tt-tl-entry--redo' : ''}`}
      >
        <button
          type="button"
          class={`tt-tl-row${item.isCurrent === true ? ' tt-tl-row--current' : ''}${item.isRedo ? ' tt-tl-row--redo' : ''}`}
          title={rowTitle(item)}
          aria-current={item.isCurrent === true ? 'true' : undefined}
          onclick={() => handleJump(index, item)}
        >
          <span class="tt-tl-gutter" aria-hidden="true">
            {#if item.isCurrent === true}
              <span class="tt-tl-dot">●</span>
            {:else if item.isRedo}
              <span class="tt-tl-past">↷</span>
            {:else}
              <span class="tt-tl-past">↶</span>
            {/if}
          </span>
          <span class="tt-tl-label">{item.label}</span>
          {#if item.detail}
            <span class="tt-tl-detail" title={item.detail}>{item.detail}</span>
          {/if}
          {#if item.shortcutHint}
            <span class="tt-tl-hint">{item.shortcutHint}</span>
          {:else}
            <span class="tt-tl-hover" aria-hidden="true">
              {item.isRedo ? '↷' : '↶'}
            </span>
          {/if}
        </button>
        {#if onDiffEntry !== undefined}
          <button
            type="button"
            class="tt-tl-diff"
            title={diffTitle(item)}
            aria-label={diffTitle(item)}
            onclick={(ev) => {
              ev.stopPropagation();
              onDiffEntry(item.rev);
            }}
          >{diffLabel}</button>
        {/if}
      </div>
    {/each}
  {/if}
</div>

<style>
  .tt-timeline {
    display: flex;
    flex-direction: column;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
  }

  .tt-tl-empty {
    padding: 8px 6px;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 16px;
    text-align: center;
  }

  .tt-tl-entry {
    display: flex;
    align-items: stretch;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
  }

  .tt-tl-row {
    display: flex;
    align-items: center;
    gap: 5px;
    width: 100%;
    height: var(--tt-row-height, var(--tt-item-h, 21px));
    min-height: var(--tt-row-height, var(--tt-item-h, 21px));
    padding: 0 6px 0 4px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-left: 2px solid transparent;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: var(--tt-row-height, var(--tt-item-h, 21px));
    text-align: left;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tl-entry .tt-tl-row {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
  }

  .tt-tl-row--baseline {
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg-muted);
  }

  .tt-tl-row--baseline:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-tl-baseline-rev {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-tl-entry--redo .tt-tl-diff {
    opacity: 0.52;
  }

  .tt-tl-diff {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: var(--tt-row-height, var(--tt-item-h, 21px));
    padding: 0 5px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-left: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: var(--tt-row-height, var(--tt-item-h, 21px));
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tl-diff:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-tl-diff:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tl-entry--current .tt-tl-diff {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-tl-row:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-tl-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tl-row--current,
  .tt-tl-row--current:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
    border-left: 2px solid var(--tt-cursor-accent);
  }

  .tt-tl-row--redo {
    opacity: 0.52;
  }

  .tt-tl-row--redo:hover {
    opacity: 0.88;
  }

  .tt-tl-gutter {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-tl-row--current .tt-tl-gutter {
    color: var(--tt-cursor-accent);
  }

  .tt-tl-dot {
    font-size: 9px;
    line-height: 14px;
  }

  .tt-tl-past {
    opacity: 0.68;
  }

  .tt-tl-row--redo .tt-tl-past {
    opacity: 0.5;
  }

  .tt-tl-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-tl-detail {
    flex: 0 0 auto;
    max-width: 78px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .tt-tl-hint {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-tl-hover {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    opacity: 0;
    transition: opacity 80ms ease;
  }

  .tt-tl-row:hover .tt-tl-hover,
  .tt-tl-row:focus-visible .tt-tl-hover {
    opacity: 0.75;
  }
</style>
