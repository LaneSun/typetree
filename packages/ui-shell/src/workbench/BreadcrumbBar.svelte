<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { BreadcrumbSegmentView } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    segments: readonly BreadcrumbSegmentView[];
    drillLabel?: string | null;
    locale?: string;
    onSelectSegment?: (id: string) => void;
    onExitDrill?: () => void;
    onCopyPath?: () => void;
    rightActions?: Snippet;
    hideTreeControls?: boolean;
  }

  let {
    segments,
    drillLabel,
    locale,
    onSelectSegment,
    onExitDrill,
    onCopyPath,
    rightActions,
    hideTreeControls = false,
  }: Props = $props();

  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let trailEl: HTMLDivElement | undefined = $state();

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const navLabel = $derived(isZh ? '路径' : 'Breadcrumb');
  const drillTitle = $derived(isZh ? '退出聚焦视图' : 'Exit focus view');
  const copyLabel = $derived(
    copied ? (isZh ? '已复制路径' : 'Path copied') : isZh ? '复制路径' : 'Copy path',
  );

  function formatFallbackPath(items: readonly BreadcrumbSegmentView[]): string {
    let acc = '';
    for (let index = 0; index < items.length; index++) {
      const label = items[index]?.label ?? '';
      if (index === 0) {
        acc = label;
      } else if (label.startsWith('[')) {
        acc += label;
      } else {
        acc += `.${label}`;
      }
    }
    return acc;
  }

  function handleTrailWheel(ev: WheelEvent): void {
    const el = trailEl;
    if (!el) return;
    if (el.scrollWidth <= el.clientWidth) return;
    if (ev.deltaY === 0) return;
    ev.preventDefault();
    el.scrollLeft += ev.deltaY;
  }

  $effect(() => {
    void segments;
    const el = trailEl;
    if (el !== undefined) {
      el.scrollLeft = el.scrollWidth;
    }
  });

  function segmentClass(
    segment: BreadcrumbSegmentView,
    isLast: boolean,
  ): string {
    const classes = ['tt-bc-seg'];
    if (segment.kind !== undefined) {
      classes.push(`tt-bc-seg--${segment.kind}`);
    }
    if (segment.isDrillRoot === true) {
      classes.push('tt-bc-seg--drill-root');
    }
    if (isLast) {
      classes.push('tt-bc-seg--current');
    }
    return classes.join(' ');
  }

  function handleCopy(): void {
    if (onCopyPath) {
      onCopyPath();
    } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
      const path = formatFallbackPath(segments);
      void navigator.clipboard.writeText(path).catch(() => {});
    }
    copied = true;
    if (copyTimer !== undefined) {
      clearTimeout(copyTimer);
    }
    copyTimer = setTimeout(() => {
      copied = false;
      copyTimer = undefined;
    }, 900);
  }

  $effect(() => {
    return () => {
      if (copyTimer !== undefined) {
        clearTimeout(copyTimer);
        copyTimer = undefined;
      }
    };
  });
</script>

<nav class="tt-breadcrumb-bar" aria-label={navLabel}>
  <div class="tt-bc-left">
    {#if drillLabel !== undefined && drillLabel !== null && drillLabel !== ''}
      <button
        type="button"
        class="tt-bc-drill"
        title={`${drillTitle}: ${drillLabel}`}
        onclick={() => onExitDrill?.()}
      >
        <span class="tt-bc-drill-text">{isZh ? '← 返回：' + drillLabel : '← Focus: ' + drillLabel}</span>
      </button>
    {/if}

    <div class="tt-bc-trail" bind:this={trailEl} onwheel={handleTrailWheel}>
      {#each segments as segment, index (segment.id)}
        {#if index > 0}
          <span class="tt-bc-sep" aria-hidden="true">›</span>
        {/if}
        <button
          type="button"
          class={segmentClass(segment, index === segments.length - 1)}
          aria-current={index === segments.length - 1 ? 'location' : undefined}
          title={segment.label}
          onclick={() => onSelectSegment?.(segment.id)}
        >
          <span class="tt-bc-seg-label">{segment.label}</span>
          {#if segment.childCount !== undefined}
            <span class="tt-bc-seg-count">({segment.childCount})</span>
          {/if}
        </button>
      {/each}
    </div>

    {#if segments.length > 0}
      <button
        type="button"
        class="tt-bc-copy"
        aria-label={copyLabel}
        title={copyLabel}
        onclick={handleCopy}
      >
        {@html renderIconSvg(copied ? 'check' : 'copy', 12)}
      </button>
    {/if}
  </div>

  {#if rightActions && !hideTreeControls}
    <div class="tt-bc-right">
      {@render rightActions()}
    </div>
  {/if}
</nav>

<style>
  .tt-breadcrumb-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex: 0 0 auto;
    height: var(--tt-breadcrumb-h, 23px);
    min-height: var(--tt-breadcrumb-h, 23px);
    padding: 0 6px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 22px;
    box-shadow: none;
  }

  .tt-bc-left {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    overflow: hidden;
    box-sizing: border-box;
  }

  .tt-bc-drill {
    display: inline-flex;
    align-items: center;
    flex: 0 1 auto;
    max-width: 220px;
    min-width: 0;
    height: 18px;
    padding: 0 5px;
    margin: 0;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-amber-stroke);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-bc-drill-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-bc-drill:hover {
    background: var(--tt-hue-amber-fill);
  }

  .tt-bc-drill:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-bc-trail {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: 0 1 auto;
    min-width: 0;
    height: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    box-sizing: border-box;
  }

  .tt-bc-trail::-webkit-scrollbar {
    display: none;
  }

  .tt-bc-sep {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 18px;
    user-select: none;
  }

  .tt-bc-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
    height: 18px;
    padding: 0 4px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-bc-seg:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-bc-seg:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-bc-seg--drill-root {
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
  }

  .tt-bc-seg--current {
    color: var(--tt-fg-bright);
  }

  .tt-bc-seg--error {
    color: var(--tt-hue-red-fg);
  }

  .tt-bc-seg-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-bc-seg-count {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    white-space: nowrap;
  }

  .tt-bc-copy {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 18px;
    width: 18px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-bc-copy:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-bc-copy:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-bc-copy :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-bc-right {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 100%;
  }

  .tt-bc-right :global(button) {
    height: 18px;
    box-sizing: border-box;
  }

  .tt-bc-right :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }
</style>
