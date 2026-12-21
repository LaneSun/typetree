<script lang="ts">
  import type { FileMenuAction } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    actions: readonly FileMenuAction[];
  }

  let { actions }: Props = $props();
</script>

<nav class="tt-file-menu" aria-label="File menu">
  {#each actions as action (action.id)}
    <button
      type="button"
      class="tt-fm-row"
      disabled={action.disabled === true}
      onclick={() => action.onSelect()}
    >
      <span class="tt-fm-icon" aria-hidden="true">
        {@html renderIconSvg(action.icon, 12)}
      </span>
      <span class="tt-fm-label">{action.label}</span>
      {#if action.shortcut}
        <kbd class="tt-fm-kbd">{action.shortcut}</kbd>
      {/if}
    </button>
  {/each}
</nav>

<style>
  .tt-file-menu {
    display: flex;
    flex-direction: column;
    gap: 1px;
    width: 100%;
    padding: 2px;
    box-sizing: border-box;
    background: transparent;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
  }

  .tt-fm-row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: calc(var(--tt-row-height, 21px) + 1px);
    min-height: calc(var(--tt-row-height, 21px) + 1px);
    padding: 0 var(--tt-density-pad-x, 6px);
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size, 12px);
    line-height: calc(var(--tt-row-height, 21px) + 1px);
    text-align: left;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-fm-row:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-fm-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-fm-row:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .tt-fm-row:disabled:hover {
    background: transparent;
    color: var(--tt-fg);
  }

  .tt-fm-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-fm-row:hover .tt-fm-icon {
    color: currentColor;
  }

  .tt-fm-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-fm-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-fm-kbd {
    flex: 0 0 auto;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: calc(var(--tt-row-height, 21px) + 1px);
    text-align: right;
    white-space: nowrap;
  }
</style>
