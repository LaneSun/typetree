<script lang="ts">
  import type { Snippet } from 'svelte';
  import type {
    BreadcrumbSegmentView,
    BreadcrumbSiblingView,
    OverlayPortalManager,
    PortalHandle,
  } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    segments: readonly BreadcrumbSegmentView[];
    drillLabel?: string | null;
    locale?: string;
    portal?: OverlayPortalManager;
    onSelectSegment?: (id: string) => void;
    onGetSiblings?: (segmentId: string) => readonly BreadcrumbSiblingView[];
    onSelectSibling?: (segmentId: string, siblingId: string) => void;
    onExitDrill?: () => void;
    onCopyPath?: () => void;
    rightActions?: Snippet;
    hideTreeControls?: boolean;
  }

  let {
    segments,
    drillLabel,
    locale,
    portal,
    onSelectSegment,
    onGetSiblings,
    onSelectSibling,
    onExitDrill,
    onCopyPath,
    rightActions,
    hideTreeControls = false,
  }: Props = $props();

  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let trailEl: HTMLDivElement | undefined = $state();
  let pickerHandle: PortalHandle | null = null;
  let pickerSeq = 0;

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const navLabel = $derived(isZh ? '路径' : 'Breadcrumb');
  const drillTitle = $derived(isZh ? '退出聚焦视图' : 'Exit focus view');
  const siblingLabel = $derived(
    isZh ? '选择同级节点' : 'Select sibling',
  );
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
    void drillLabel;
    const el = trailEl;
    if (el === undefined) return;
    const scrollToEnd = (): void => {
      el.scrollLeft = el.scrollWidth;
    };
    scrollToEnd();
    const view =
      el.ownerDocument?.defaultView ??
      (typeof window !== 'undefined' ? window : null);
    view?.addEventListener('resize', scrollToEnd);
    return () => {
      view?.removeEventListener('resize', scrollToEnd);
    };
  });

  function openSiblingPicker(
    ev: MouseEvent,
    segment: BreadcrumbSegmentView,
  ): void {
    ev.stopPropagation();
    const siblings = onGetSiblings?.(segment.id) ?? [];
    if (siblings.length === 0 || portal === undefined) {
      onSelectSegment?.(segment.id);
      return;
    }
    const anchorEl = ev.currentTarget;
    if (!(anchorEl instanceof HTMLElement)) return;
    pickerHandle?.close('programmatic');
    pickerHandle = null;
    const pickerId = `tt-bc-siblings:${segment.id}:${++pickerSeq}`;
    let handle: PortalHandle | null = null;
    handle = portal.open({
      id: pickerId,
      anchor: { kind: 'dom', el: anchorEl },
      layer: 'popover',
      preferredPlacement: 'bottom-start',
      offset: 2,
      minWidth: 120,
      maxWidth: 320,
      maxHeight: 280,
      scrollBehavior: 'dismiss',
      outsideClick: 'passthrough',
      restoreFocusEl: anchorEl,
      onClose: () => {
        if (pickerHandle === handle) pickerHandle = null;
      },
      render: (panelEl, close) => {
        panelEl.classList.add('tt-bc-siblings-popover');
        const doc = panelEl.ownerDocument;
        const list = doc.createElement('div');
        list.className = 'tt-bc-siblings-list';
        list.setAttribute('role', 'menu');
        list.setAttribute(
          'aria-label',
          isZh ? '同级节点' : 'Siblings',
        );
        for (const sibling of siblings) {
          const option = doc.createElement('button');
          option.type = 'button';
          option.className = `tt-bc-sibling-option${sibling.active === true ? ' tt-bc-sibling-option--active' : ''}`;
          option.textContent = sibling.label;
          option.title = sibling.label;
          option.setAttribute('role', 'menuitemradio');
          option.setAttribute(
            'aria-checked',
            sibling.active === true ? 'true' : 'false',
          );
          option.addEventListener('click', () => {
            onSelectSibling?.(segment.id, sibling.id);
            close('commit');
          });
          list.appendChild(option);
        }
        list.addEventListener('keydown', (keyEv) => {
          const items = Array.from(
            list.querySelectorAll<HTMLButtonElement>('.tt-bc-sibling-option'),
          );
          if (items.length === 0) return;
          const currentIdx = items.indexOf(
            doc.activeElement as HTMLButtonElement,
          );
          if (keyEv.key === 'ArrowDown') {
            keyEv.preventDefault();
            items[(currentIdx + 1 + items.length) % items.length]?.focus();
          } else if (keyEv.key === 'ArrowUp') {
            keyEv.preventDefault();
            items[(currentIdx - 1 + items.length) % items.length]?.focus();
          } else if (keyEv.key === 'Home') {
            keyEv.preventDefault();
            items[0]?.focus();
          } else if (keyEv.key === 'End') {
            keyEv.preventDefault();
            items[items.length - 1]?.focus();
          }
        });
        panelEl.appendChild(list);
        queueMicrotask(() => {
          const active =
            panelEl.querySelector<HTMLElement>(
              '.tt-bc-sibling-option--active',
            ) ??
            panelEl.querySelector<HTMLElement>('.tt-bc-sibling-option');
          active?.focus?.();
        });
        return () => {
          panelEl.replaceChildren();
        };
      },
    });
    pickerHandle = handle;
  }

  $effect(() => {
    void segments;
    pickerHandle?.close('programmatic');
  });

  $effect(() => {
    return () => {
      pickerHandle?.close('unmount');
      pickerHandle = null;
    };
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
        <span class="tt-bc-seg-group">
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
          {#if onGetSiblings !== undefined}
            <button
              type="button"
              class="tt-bc-seg-chev"
              aria-label={siblingLabel}
              aria-haspopup="menu"
              title={siblingLabel}
              onclick={(ev) => openSiblingPicker(ev, segment)}
            >
              {@html renderIconSvg('chevron-down', 10)}
            </button>
          {/if}
        </span>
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

  .tt-bc-seg-group {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    gap: 0;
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

  .tt-bc-seg-chev {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 14px;
    height: 18px;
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

  .tt-bc-seg-chev:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-bc-seg-chev:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-bc-seg-chev :global(svg) {
    display: block;
    width: 10px;
    height: 10px;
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

  :global(.tt-bc-siblings-popover) {
    display: flex;
    flex-direction: column;
    padding: 2px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
  }

  :global(.tt-bc-siblings-list) {
    display: flex;
    flex-direction: column;
    min-height: 0;
    max-height: 276px;
    overflow-y: auto;
    box-sizing: border-box;
  }

  :global(.tt-bc-sibling-option) {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    width: 100%;
    height: var(--tt-row-height, 21px);
    min-height: var(--tt-row-height, 21px);
    padding: 0 8px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: var(--tt-row-height, 21px);
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    box-shadow: none;
  }

  :global(.tt-bc-sibling-option:hover) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  :global(.tt-bc-sibling-option:focus-visible) {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  :global(.tt-bc-sibling-option--active) {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }
</style>
