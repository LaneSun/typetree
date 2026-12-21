<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import type { Disposer } from '@typetree/kernel';
  import type {
    ExtensionViewDescriptor,
    PluginContext,
    ViewBadgeState,
  } from '@typetree/plugin-sdk';
  import { resolveLocalizedText } from '@typetree/plugin-sdk';
  import type {
    ResolvedMenuEntry,
    ResolvedMenuItem,
  } from '../menus/menu-registry.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    view?: ExtensionViewDescriptor;
    id?: string;
    title?: string | (() => string);
    locale?: string;
    icon?: string;
    badge?: ViewBadgeState | (() => ViewBadgeState | undefined);
    collapsed?: boolean;
    collapsible?: boolean;
    keepAlive?: boolean;
    actions?: readonly ResolvedMenuEntry[];
    actionContext?: unknown;
    pluginContext?: PluginContext;
    flexStyle?: string;
    onToggle?: (collapsed: boolean) => void;
    children?: Snippet;
  }

  let {
    view,
    id,
    title,
    locale,
    icon,
    badge,
    collapsed,
    collapsible,
    keepAlive,
    actions,
    actionContext,
    pluginContext,
    flexStyle,
    onToggle,
    children,
  }: Props = $props();

  const effectiveId = $derived(view?.id ?? id ?? '');
  const effectiveTitle = $derived.by(() => {
    void locale;
    const raw = view?.title ?? title;
    return raw !== undefined ? resolveLocalizedText(raw) : '';
  });
  const effectiveIcon = $derived(view?.icon ?? icon);
  const effectiveCollapsible = $derived(
    collapsible ?? view?.collapsible ?? true,
  );
  const effectiveKeepAlive = $derived(keepAlive ?? view?.keepAlive ?? true);
  const resolvedBadge = $derived.by<ViewBadgeState | undefined>(() => {
    if (typeof badge === 'function') return badge();
    if (badge !== undefined) return badge;
    return view?.badge?.();
  });
  const actionItems = $derived(
    (actions ?? []).filter(
      (entry): entry is ResolvedMenuItem => entry.kind === 'item',
    ),
  );

  const viewId = $derived(view?.id);
  const viewMount = $derived(view?.mount);

  // svelte-ignore state_referenced_locally
  let hasExpanded = $state(!collapsed);
  let hostEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    if (!collapsed) hasExpanded = true;
  });

  // keepAlive (default): mount once when the pane has ever expanded. Never
  // depend on `collapsed` here so collapsing hides rather than destroys DOM.
  $effect(() => {
    if (!effectiveKeepAlive) return;
    const idValue = viewId;
    const mountFn = viewMount;
    const host = hostEl;
    const ctx = pluginContext;
    const expanded = hasExpanded;
    const hasChildren = children !== undefined;
    if (
      idValue === undefined ||
      mountFn === undefined ||
      hasChildren ||
      host === undefined ||
      !expanded
    ) {
      return;
    }
    void idValue;
    void mountFn;
    let dispose: Disposer | null = null;
    const targetView = untrack(() => view);
    if (targetView === undefined) return;
    const result = targetView.mount(host, ctx);
    if (typeof result === 'function') dispose = result;
    return () => {
      const current = dispose;
      dispose = null;
      current?.();
      host.replaceChildren();
    };
  });

  // Non-keepAlive: mount only while expanded, dispose immediately on collapse.
  $effect(() => {
    if (effectiveKeepAlive) return;
    const idValue = viewId;
    const mountFn = viewMount;
    const host = hostEl;
    const ctx = pluginContext;
    const collapsedNow = collapsed === true;
    const hasChildren = children !== undefined;
    if (
      idValue === undefined ||
      mountFn === undefined ||
      hasChildren ||
      host === undefined ||
      collapsedNow
    ) {
      return;
    }
    void idValue;
    void mountFn;
    let dispose: Disposer | null = null;
    const targetView = untrack(() => view);
    if (targetView === undefined) return;
    const result = targetView.mount(host, ctx);
    if (typeof result === 'function') dispose = result;
    return () => {
      const current = dispose;
      dispose = null;
      current?.();
      host.replaceChildren();
    };
  });

  function badgeVisible(value: ViewBadgeState | undefined): boolean {
    if (value === undefined) return false;
    if (value.text !== undefined && value.text.length > 0) return true;
    return value.count !== undefined && value.count > 0;
  }

  function badgeLabel(value: ViewBadgeState | undefined): string {
    if (value === undefined) return '';
    if (value.text !== undefined && value.text.length > 0) return value.text;
    if (value.count !== undefined && value.count > 0) return String(value.count);
    return '';
  }

  function badgeToneClass(tone: ViewBadgeState['tone'] | undefined): string {
    switch (tone) {
      case 'accent':
        return ' tt-pane-badge--accent';
      case 'warning':
        return ' tt-pane-badge--warning';
      case 'error':
        return ' tt-pane-badge--error';
      default:
        return '';
    }
  }

  function handleToggle(ev: MouseEvent): void {
    ev.stopPropagation();
    if (!effectiveCollapsible) return;
    onToggle?.(!collapsed);
  }
</script>

<section
  class={`tt-view-pane${collapsed ? ' tt-view-pane--collapsed' : ''}`}
  style={collapsed ? undefined : flexStyle}
  data-view-id={effectiveId}
  aria-label={effectiveTitle}
>
  <div class="tt-vp-header">
    <button
      type="button"
      class="tt-vp-toggle"
      aria-expanded={effectiveCollapsible ? !collapsed : undefined}
      onclick={handleToggle}
    >
      {#if effectiveCollapsible}
        <span class="tt-vp-chev" aria-hidden="true">
          {@html renderIconSvg(
            collapsed ? 'chevron-right' : 'chevron-down',
            12,
          )}
        </span>
      {/if}
      {#if effectiveIcon !== undefined}
        <span class="tt-vp-icon" aria-hidden="true">
          {@html renderIconSvg(effectiveIcon, 12)}
        </span>
      {/if}
      <span class="tt-vp-title">{effectiveTitle}</span>
      {#if badgeVisible(resolvedBadge)}
        <span
          class={`tt-pane-badge tt-vp-badge${badgeToneClass(resolvedBadge?.tone)}`}
        >
          {badgeLabel(resolvedBadge)}
        </span>
      {/if}
    </button>

    {#if actionItems.length > 0}
      <div class="tt-vp-actions">
        {#each actionItems as action (action.id)}
          <button
            type="button"
            class="tt-vp-action"
            aria-label={action.label}
            title={action.label}
            disabled={action.disabled}
            onclick={(ev) => {
              ev.stopPropagation();
              action.run?.(actionContext);
            }}
          >
            <span class="tt-vp-action-icon" aria-hidden="true">
              {@html renderIconSvg(action.icon ?? 'dots', 12)}
            </span>
          </button>
        {/each}
      </div>
    {/if}
  </div>

  {#if children !== undefined}
    {#if effectiveKeepAlive}
      {#if hasExpanded}
        <div
          class={`tt-vp-body tt-scrollbar${collapsed ? ' tt-vp-body--hidden' : ''}`}
        >
          {@render children()}
        </div>
      {/if}
    {:else if !collapsed}
      <div class="tt-vp-body tt-scrollbar">
        {@render children()}
      </div>
    {/if}
  {:else if view !== undefined}
    {#if effectiveKeepAlive}
      {#if hasExpanded}
        <div
          class={`tt-vp-body tt-scrollbar${collapsed ? ' tt-vp-body--hidden' : ''}`}
          bind:this={hostEl}
        ></div>
      {/if}
    {:else if !collapsed}
      <div class="tt-vp-body tt-scrollbar" bind:this={hostEl}></div>
    {/if}
  {/if}
</section>

<style>
  .tt-view-pane {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 60px;
    min-width: 0;
    overflow: hidden;
    box-sizing: border-box;
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
  }

  .tt-view-pane:not(:first-child) {
    border-top: 1px solid var(--tt-border);
  }

  .tt-view-pane--collapsed {
    flex: 0 0 auto;
    min-height: 22px;
    overflow: hidden;
  }

  .tt-vp-header {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: var(--tt-pane-header-h, 22px);
    min-height: 22px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: transparent;
    color: var(--tt-fg-muted);
    user-select: none;
  }

  .tt-view-pane--collapsed > .tt-vp-header {
    border-bottom: 0;
  }

  .tt-view-pane--collapsed:last-child > .tt-vp-header {
    border-bottom: 1px solid var(--tt-border);
  }

  .tt-vp-toggle {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: inherit;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: inherit;
    text-align: left;
    cursor: pointer;
  }

  .tt-vp-toggle:hover {
    color: var(--tt-fg-bright);
  }

  .tt-vp-toggle:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-vp-chev,
  .tt-vp-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: currentColor;
  }

  .tt-vp-chev :global(svg),
  .tt-vp-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-vp-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    line-height: 16px;
  }

  .tt-vp-badge {
    flex: 0 0 auto;
  }

  .tt-vp-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
  }

  .tt-vp-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 18px;
    height: 18px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
  }

  .tt-vp-action:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-vp-action:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-vp-action:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-vp-action-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
  }

  .tt-vp-action-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-vp-body {
    flex: 1 1 0;
    min-height: 0;
    overflow: auto;
    box-sizing: border-box;
  }

  .tt-vp-body--hidden {
    display: none;
  }
</style>
