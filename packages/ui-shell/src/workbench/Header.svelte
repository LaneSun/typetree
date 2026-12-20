<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { AnchorRect } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    fileName?: string;
    dirty?: boolean;
    sidebarOpen?: boolean;
    resolvedTheme?: 'dark' | 'light';
    onToggleSidebar?: () => void;
    onToggleTheme?: () => void;
    onOpenCommander?: (anchor?: AnchorRect | null) => void;
    leftActions?: Snippet;
    centerExtra?: Snippet;
    rightActions?: Snippet;
  }

  let {
    fileName,
    dirty = false,
    sidebarOpen = false,
    resolvedTheme = 'dark',
    onToggleSidebar,
    onToggleTheme,
    onOpenCommander,
    leftActions,
    centerExtra,
    rightActions,
  }: Props = $props();

  const isDark = $derived(resolvedTheme === 'dark');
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
      {@html renderIconSvg('sidebar', 14)}
    </button>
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
    <button
      type="button"
      class="tt-hdr-btn tt-hdr-cmd"
      aria-label="Open command palette"
      title="Open command palette (Ctrl+K)"
      onclick={() => onOpenCommander?.(null)}
    >
      {@html renderIconSvg('search', 13)}
      <kbd class="tt-hdr-kbd">Ctrl+K</kbd>
    </button>
    <button
      type="button"
      class="tt-hdr-btn"
      aria-label="Toggle theme"
      title="Toggle theme"
      onclick={() => onToggleTheme?.()}
    >
      {@html renderIconSvg(isDark ? 'sun' : 'moon', 14)}
    </button>
  </div>
</header>

<style>
  .tt-header {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 4px;
    flex: 0 0 auto;
    height: var(--tt-header-h, 26px);
    min-height: var(--tt-header-h, 26px);
    padding: 0 4px;
    box-sizing: border-box;
    background: var(--tt-bg-elevated);
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    box-shadow: none;
  }

  .tt-hdr-left,
  .tt-hdr-right {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    height: 100%;
  }

  .tt-hdr-right {
    justify-content: flex-end;
  }

  .tt-hdr-center {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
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
    line-height: var(--tt-header-h, 26px);
  }

  .tt-hdr-dirty {
    display: inline-block;
    flex: 0 0 5px;
    width: 5px;
    height: 5px;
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

  .tt-hdr-btn :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
    flex: 0 0 auto;
  }

  .tt-hdr-cmd {
    padding: 0 5px;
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
