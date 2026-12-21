<script module lang="ts">
  import type { ViewBadgeState } from '@typetree/plugin-sdk';

  export interface ActivityBarUtilityAction {
    readonly id: string;
    readonly title: string | (() => string);
    readonly icon: string;
    readonly active?: boolean;
    readonly badge?: ViewBadgeState;
    readonly onClick: () => void;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ViewContainerDescriptor } from '@typetree/plugin-sdk';
  import { resolveLocalizedText } from '@typetree/plugin-sdk';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    containers: readonly ViewContainerDescriptor[];
    activeId: string | null;
    sidebarOpen: boolean;
    locale?: string;
    onSelect?: (containerId: string) => void;
    onToggleSidebar?: () => void;
    bottomActions?: readonly ActivityBarUtilityAction[];
    bottomSlot?: Snippet;
    ariaLabel?: string;
  }

  let {
    containers,
    activeId,
    sidebarOpen,
    locale,
    onSelect,
    onToggleSidebar,
    bottomActions,
    bottomSlot,
    ariaLabel,
  }: Props = $props();

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const resolvedAriaLabel = $derived(
    ariaLabel ?? (isZh ? '活动栏' : 'Activity bar'),
  );

  const sidebarContainers = $derived(
    [...containers]
      .filter((container) => container.location === 'sidebar')
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
  );

  const containerItems = $derived.by(() => {
    void locale;
    return sidebarContainers.map((container) => ({
      container,
      title: resolveLocalizedText(container.title),
      active: sidebarOpen && activeId === container.id,
      badge: container.badge?.(),
    }));
  });

  const utilityItems = $derived.by(() => {
    void locale;
    return (bottomActions ?? []).map((action) => ({
      action,
      title: resolveLocalizedText(action.title),
    }));
  });

  let stackEl: HTMLDivElement | undefined = $state();

  function badgeVisible(badge: ViewBadgeState | undefined): boolean {
    if (badge === undefined) return false;
    if (badge.text !== undefined && badge.text.length > 0) return true;
    return badge.count !== undefined && badge.count > 0;
  }

  function badgeLabel(badge: ViewBadgeState | undefined): string {
    if (badge === undefined) return '';
    if (badge.text !== undefined && badge.text.length > 0) return badge.text;
    if (badge.count !== undefined && badge.count > 0) return String(badge.count);
    return '';
  }

  function badgeToneClass(tone: ViewBadgeState['tone'] | undefined): string {
    switch (tone) {
      case 'accent':
        return ' tt-ab-badge--accent';
      case 'warning':
        return ' tt-ab-badge--warning';
      case 'error':
        return ' tt-ab-badge--error';
      default:
        return '';
    }
  }

  function handleContainerClick(container: ViewContainerDescriptor): void {
    const isActive = sidebarOpen && activeId === container.id;
    if (isActive) {
      if (onToggleSidebar !== undefined) {
        onToggleSidebar();
      } else {
        onSelect?.(container.id);
      }
      return;
    }
    onSelect?.(container.id);
  }

  function handleContainerKeyDown(
    ev: KeyboardEvent,
    containerId: string,
  ): void {
    const key = ev.key;
    if (
      key !== 'ArrowUp' &&
      key !== 'ArrowDown' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    const stack = stackEl;
    if (stack === undefined) return;
    const buttons = Array.from(
      stack.querySelectorAll<HTMLButtonElement>('.tt-ab-item'),
    );
    if (buttons.length === 0) return;
    const currentIndex = buttons.findIndex(
      (button) => button.dataset['containerId'] === containerId,
    );
    let nextIndex: number;
    if (key === 'Home') {
      nextIndex = 0;
    } else if (key === 'End') {
      nextIndex = buttons.length - 1;
    } else if (key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1;
    } else {
      nextIndex =
        currentIndex < 0 || currentIndex >= buttons.length - 1
          ? 0
          : currentIndex + 1;
    }
    const nextButton = buttons[nextIndex];
    if (nextButton === undefined) return;
    ev.preventDefault();
    nextButton.focus();
  }
</script>

<aside class="tt-activity-bar" aria-label={resolvedAriaLabel}>
  <div
    class="tt-ab-top"
    role="tablist"
    aria-orientation="vertical"
    aria-label={resolvedAriaLabel}
    bind:this={stackEl}
  >
    {#each containerItems as item (item.container.id)}
      <button
        type="button"
        class={`tt-ab-item${item.active ? ' tt-ab-item--active' : ''}`}
        role="tab"
        aria-selected={item.active}
        aria-label={item.title}
        title={item.title}
        data-container-id={item.container.id}
        onclick={() => handleContainerClick(item.container)}
        onkeydown={(ev) => handleContainerKeyDown(ev, item.container.id)}
      >
        <span class="tt-ab-icon" aria-hidden="true">
          {@html renderIconSvg(item.container.icon, 16, 1.5)}
        </span>
        {#if badgeVisible(item.badge)}
          <span class={`tt-ab-badge${badgeToneClass(item.badge?.tone)}`}>
            {badgeLabel(item.badge)}
          </span>
        {/if}
      </button>
    {/each}
  </div>

  {#if (bottomActions !== undefined && bottomActions.length > 0) || bottomSlot !== undefined}
    <div class="tt-ab-bottom">
      {#each utilityItems as item (item.action.id)}
        <button
          type="button"
          class={`tt-ab-item tt-ab-utility${item.action.active === true ? ' tt-ab-item--active' : ''}`}
          aria-label={item.title}
          title={item.title}
          onclick={() => item.action.onClick()}
        >
          <span class="tt-ab-icon" aria-hidden="true">
            {@html renderIconSvg(item.action.icon, 16, 1.5)}
          </span>
          {#if badgeVisible(item.action.badge)}
            <span class={`tt-ab-badge${badgeToneClass(item.action.badge?.tone)}`}>
              {badgeLabel(item.action.badge)}
            </span>
          {/if}
        </button>
      {/each}
      {#if bottomSlot !== undefined}
        {@render bottomSlot()}
      {/if}
    </div>
  {/if}
</aside>

<style>
  .tt-activity-bar {
    width: var(--tt-activity-w, 32px);
    flex: 0 0 auto;
    height: 100%;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    border-right: 1px solid var(--tt-border);
    background: var(--tt-bg-chrome, var(--tt-bg-elevated));
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    user-select: none;
  }

  .tt-ab-top {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }

  .tt-ab-bottom {
    margin-top: auto;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    border-top: 1px solid var(--tt-border);
  }

  .tt-ab-item {
    position: relative;
    width: 100%;
    height: 30px;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    cursor: pointer;
  }

  .tt-ab-item:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ab-item:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-ab-item--active {
    color: var(--tt-fg-bright);
  }

  .tt-ab-item--active::before {
    content: '';
    position: absolute;
    left: 0;
    top: 4px;
    bottom: 4px;
    width: 2px;
    background: var(--tt-cursor-accent);
    border-radius: 0px;
  }

  .tt-ab-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    flex: 0 0 16px;
    color: currentColor;
  }

  .tt-ab-icon :global(svg) {
    display: block;
    width: 16px;
    height: 16px;
  }

  .tt-ab-badge {
    position: absolute;
    right: 2px;
    bottom: 2px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 12px;
    height: 12px;
    padding: 0 2px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 10px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    pointer-events: none;
  }

  .tt-ab-badge--accent {
    background: var(--tt-hue-blue-bg);
    color: var(--tt-hue-blue-fg);
    border-color: var(--tt-hue-blue-stroke);
  }

  .tt-ab-badge--warning {
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    border-color: var(--tt-hue-amber-stroke);
  }

  .tt-ab-badge--error {
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
    border-color: var(--tt-hue-red-stroke);
  }
</style>
