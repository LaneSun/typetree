<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { Snippet } from 'svelte';
  import type { AnchorRect } from '../contracts.js';
  import MenuSurface from '../menus/MenuSurface.svelte';
  import type {
    ResolvedMenuEntry,
    ResolvedMenuItem,
  } from '../menus/menu-registry.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    fileName?: string;
    dirty?: boolean;
    sidebarOpen?: boolean;
    resolvedTheme?: 'dark' | 'light';
    onToggleSidebar?: () => void;
    onToggleTheme?: () => void;
    onOpenCommander?: (anchor?: AnchorRect | null) => void;
    menubar?: Snippet;
    leftActions?: Snippet;
    centerExtra?: Snippet;
    rightActions?: Snippet;
    editorTitleActions?: readonly ResolvedMenuEntry[];
    overflowActions?: readonly ResolvedMenuEntry[];
    actionContext?: unknown;
    focusStack?: FocusStack;
  }

  let {
    fileName,
    dirty = false,
    sidebarOpen = false,
    resolvedTheme = 'dark',
    onToggleSidebar,
    onToggleTheme,
    onOpenCommander,
    menubar,
    leftActions,
    centerExtra,
    rightActions,
    editorTitleActions,
    overflowActions,
    actionContext,
    focusStack,
  }: Props = $props();

  const isDark = $derived(resolvedTheme === 'dark');

  const editorTitleItems = $derived.by((): readonly ResolvedMenuItem[] => {
    const entries = editorTitleActions ?? [];
    const items: ResolvedMenuItem[] = [];
    for (const entry of entries) {
      if (entry.kind === 'item') items.push(entry);
    }
    return items;
  });

  const hasOverflow = $derived(
    overflowActions !== undefined && overflowActions.length > 0,
  );
  const overflowEntries = $derived.by(
    (): readonly ResolvedMenuEntry[] => overflowActions ?? [],
  );

  let overflowOpen = $state(false);
  let overflowAnchor = $state<AnchorRect | null>(null);
  let overflowBtnEl: HTMLButtonElement | undefined = $state();

  function toggleOverflow(): void {
    if (overflowOpen) {
      overflowOpen = false;
      return;
    }
    const btn = overflowBtnEl;
    if (btn === undefined) return;
    const rect = btn.getBoundingClientRect();
    overflowAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    overflowOpen = true;
  }

  function closeOverflow(): void {
    overflowOpen = false;
  }
</script>

<header class="tt-header">
  <div class="tt-hdr-left">
    <button
      type="button"
      class="tt-hdr-btn"
      aria-label="Toggle sidebar"
      aria-pressed={sidebarOpen}
      title="Toggle sidebar (Ctrl+B)"
      onclick={() => onToggleSidebar?.()}
    >
      {@html renderIconSvg('panel-left', 12)}
    </button>
    {#if menubar}
      {@render menubar()}
    {/if}
    {#if leftActions}
      {@render leftActions()}
    {/if}
  </div>

  <div class="tt-hdr-center">
    {#if fileName !== undefined && fileName !== ''}
      <span class="tt-hdr-file" title={fileName}>{fileName}</span>
    {/if}
    {#if dirty}
      <span
        class="tt-hdr-dirty"
        role="img"
        aria-label="Unsaved changes"
        title="Unsaved changes"
      ></span>
    {/if}
    {#if centerExtra}
      {@render centerExtra()}
    {/if}
  </div>

  <div class="tt-hdr-right">
    {#if rightActions}
      {@render rightActions()}
    {/if}
    {#each editorTitleItems as item (item.id)}
      <button
        type="button"
        class="tt-hdr-btn tt-hdr-action"
        aria-label={item.label}
        title={item.shortcut !== undefined
          ? `${item.label} (${item.shortcut})`
          : item.label}
        disabled={item.disabled}
        onclick={() => item.run?.(actionContext)}
      >
        {@html renderIconSvg(item.icon ?? 'dots', 12)}
        <span class="tt-hdr-action-label">{item.label}</span>
      </button>
    {/each}
    {#if hasOverflow}
      <button
        type="button"
        class="tt-hdr-btn"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={overflowOpen}
        title="More actions"
        bind:this={overflowBtnEl}
        onclick={toggleOverflow}
      >
        {@html renderIconSvg('ellipsis', 12)}
      </button>
    {/if}
    <button
      type="button"
      class="tt-hdr-btn tt-hdr-cmd"
      aria-label="Open command palette"
      title="Open command palette (Ctrl+K)"
      onclick={() => onOpenCommander?.(null)}
    >
      {@html renderIconSvg('search', 12)}
      <kbd class="tt-hdr-kbd">Ctrl+K</kbd>
    </button>
    <button
      type="button"
      class="tt-hdr-btn tt-hdr-theme"
      aria-label="Toggle theme"
      title="Toggle theme"
      onclick={() => onToggleTheme?.()}
    >
      {@html renderIconSvg(isDark ? 'sun' : 'moon', 12)}
    </button>
  </div>
</header>

{#if hasOverflow}
  <MenuSurface
    open={overflowOpen}
    entries={overflowEntries}
    anchor={overflowAnchor}
    placement="bottom-end"
    context={actionContext}
    {focusStack}
    ignoreElements={[overflowBtnEl]}
    ariaLabel="More actions"
    onClose={closeOverflow}
    onCloseAll={closeOverflow}
  />
{/if}

<style>
  .tt-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex: 0 0 auto;
    height: var(--tt-header-h, 27px);
    min-height: var(--tt-header-h, 27px);
    padding: 0 4px;
    box-sizing: border-box;
    background: var(--tt-bg-elevated);
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    box-shadow: none;
  }

  .tt-hdr-left {
    flex: 0 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    height: 100%;
  }

  .tt-hdr-center {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 100%;
    overflow: hidden;
  }

  .tt-hdr-right {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 3px;
    height: 100%;
  }

  .tt-hdr-file {
    min-width: 0;
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 20px;
  }

  .tt-hdr-dirty {
    display: inline-block;
    flex: 0 0 6px;
    width: 6px;
    height: 6px;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-amber-fg);
    box-shadow: none;
  }

  .tt-hdr-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 20px;
    min-width: 20px;
    padding: 0 4px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 20px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-hdr-btn:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-hdr-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-hdr-btn:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-hdr-btn :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
    flex: 0 0 auto;
  }

  .tt-hdr-action-label {
    min-width: 0;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-hdr-cmd {
    height: 20px;
    line-height: 18px;
    padding: 0 6px;
    border: 1px solid var(--tt-border);
  }

  .tt-hdr-cmd:hover {
    border-color: var(--tt-border-strong);
  }

  .tt-hdr-kbd {
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
    white-space: nowrap;
  }
</style>
