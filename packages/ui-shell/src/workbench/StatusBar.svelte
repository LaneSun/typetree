<script lang="ts">
  import type { StatusBarItem } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    formatLabel?: string;
    selectedPath?: string;
    selectionSummary?: string;
    diagnosticCount?: number;
    frameMs?: number;
    slowPlugin?: { readonly id: string; readonly ms: number } | null;
    resolvedTheme?: 'dark' | 'light';
    locale?: string;
    items?: readonly StatusBarItem[];
    onDiagnosticClick?: () => void;
    onToggleTheme?: () => void;
    onToggleLocale?: () => void;
  }

  let {
    formatLabel = 'JSON',
    selectedPath,
    selectionSummary,
    diagnosticCount = 0,
    frameMs = 0,
    slowPlugin = null,
    resolvedTheme = 'dark',
    locale,
    items = [],
    onDiagnosticClick,
    onToggleTheme,
    onToggleLocale,
  }: Props = $props();

  const leftItems = $derived(items.filter((item) => item.align === 'left'));
  const rightItems = $derived(items.filter((item) => item.align === 'right'));
  const isDark = $derived(resolvedTheme === 'dark');
  const localeLabel = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh') ? 'ZH' : 'EN',
  );
  const frameSlow = $derived(frameMs > 16.6);
  const hasDiagnostics = $derived(diagnosticCount > 0);

  function hueStyle(hue: StatusBarItem['hue']): string | undefined {
    if (hue === undefined) return undefined;
    return `color: var(--tt-hue-${hue}-fg);`;
  }
</script>

{#snippet statusEntry(item: StatusBarItem)}
  {#if item.onClick}
    <button
      type="button"
      class="tt-status-item tt-status-item--button"
      title={item.title}
      style={hueStyle(item.hue)}
      onclick={() => item.onClick?.()}
    >
      {#if item.icon}
        <span class="tt-status-icon" aria-hidden="true">
          {@html renderIconSvg(item.icon, 12)}
        </span>
      {/if}
      <span class="tt-status-text">{item.text}</span>
    </button>
  {:else}
    <span
      class="tt-status-item"
      title={item.title}
      style={hueStyle(item.hue)}
    >
      {#if item.icon}
        <span class="tt-status-icon" aria-hidden="true">
          {@html renderIconSvg(item.icon, 12)}
        </span>
      {/if}
      <span class="tt-status-text">{item.text}</span>
    </span>
  {/if}
{/snippet}

<footer class="tt-statusbar" aria-label="Status bar">
  <div class="tt-status-left">
    <span class="tt-status-format">{formatLabel}</span>
    {#if selectedPath}
      <span class="tt-status-path" title={selectedPath}>{selectedPath}</span>
    {/if}
    {#if selectionSummary}
      <span class="tt-status-summary" title={selectionSummary}>{selectionSummary}</span>
    {/if}
    {#each leftItems as item (item.id)}
      {@render statusEntry(item)}
    {/each}
  </div>

  <div class="tt-status-right">
    {#each rightItems as item (item.id)}
      {@render statusEntry(item)}
    {/each}

    <button
      type="button"
      class={`tt-status-item tt-status-item--button tt-status-diag${hasDiagnostics ? ' tt-status-diag--error' : ' tt-status-diag--ok'}`}
      aria-label="Diagnostics"
      title={hasDiagnostics ? `${diagnosticCount} diagnostics` : 'No diagnostics'}
      onclick={() => onDiagnosticClick?.()}
    >
      <span class="tt-status-icon" aria-hidden="true">
        {@html renderIconSvg(hasDiagnostics ? 'alert' : 'check', 12)}
      </span>
      {#if hasDiagnostics}
        <span class="tt-status-count">{diagnosticCount}</span>
      {/if}
    </button>

    <span
      class={`tt-status-frame${frameSlow ? ' tt-status-frame--slow' : ''}`}
      title="Frame budget"
    >{frameMs.toFixed(1)}ms</span>

    {#if slowPlugin !== null}
      <span
        class="tt-status-slow"
        role="status"
        title={`Slow plugin: ${slowPlugin.id}`}
      >
        <span class="tt-status-icon" aria-hidden="true">
          {@html renderIconSvg('alert', 11)}
        </span>
        <span>{slowPlugin.id} {slowPlugin.ms.toFixed(1)}ms</span>
      </span>
    {/if}

    <button
      type="button"
      class="tt-status-item tt-status-item--button tt-status-locale"
      aria-label="Toggle locale"
      title="Toggle locale"
      onclick={() => onToggleLocale?.()}
    >
      {localeLabel}
    </button>

    <button
      type="button"
      class="tt-status-item tt-status-item--button tt-status-theme"
      aria-label="Toggle theme"
      title="Toggle theme"
      onclick={() => onToggleTheme?.()}
    >
      <span class="tt-status-icon" aria-hidden="true">
        {@html renderIconSvg(isDark ? 'sun' : 'moon', 12)}
      </span>
      <span class="tt-status-text">{isDark ? 'Dark' : 'Light'}</span>
    </button>
  </div>
</footer>

<style>
  .tt-statusbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    height: var(--tt-status-h, 22px);
    min-height: var(--tt-status-h, 22px);
    padding: 0 6px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: var(--tt-status-h, 22px);
    box-shadow: none;
  }

  .tt-status-left,
  .tt-status-right {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    height: 100%;
  }

  .tt-status-left {
    flex: 1 1 auto;
  }

  .tt-status-right {
    flex: 0 0 auto;
  }

  .tt-status-format {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-status-path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: var(--tt-font-size-xs, 11px);
  }

  .tt-status-summary {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-muted);
    font-size: var(--tt-font-size-xs, 11px);
  }

  .tt-status-item {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 18px;
    padding: 0 4px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 18px;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-status-item--button {
    cursor: pointer;
  }

  .tt-status-item--button:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-status-item--button:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-status-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 12px;
    height: 12px;
  }

  .tt-status-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-status-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-status-diag--error {
    color: var(--tt-hue-red-fg);
  }

  .tt-status-diag--ok {
    color: var(--tt-fg-muted);
  }

  .tt-status-count {
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
  }

  .tt-status-frame {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: var(--tt-status-h, 22px);
    white-space: nowrap;
  }

  .tt-status-frame--slow {
    color: var(--tt-hue-amber-fg);
  }

  .tt-status-slow {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: 0 0 auto;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-status-slow .tt-status-icon {
    width: 11px;
    height: 11px;
  }

  .tt-status-slow .tt-status-icon :global(svg) {
    width: 11px;
    height: 11px;
  }

  .tt-status-locale {
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .tt-status-theme {
    color: var(--tt-fg-muted);
  }
</style>
