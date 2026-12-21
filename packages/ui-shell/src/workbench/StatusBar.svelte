<script lang="ts">
  import type { StatusBarItem } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    formatLabel?: string;
    selectedPath?: string;
    selectionSummary?: string;
    diagnosticCount?: number;
    errorCount?: number;
    warningCount?: number;
    frameMs?: number;
    slowPlugin?: { readonly id: string; readonly ms: number } | null;
    resolvedTheme?: 'dark' | 'light';
    locale?: string;
    items?: readonly StatusBarItem[];
    onDiagnosticClick?: () => void;
    onToggleTheme?: () => void;
    onToggleLocale?: () => void;
    zoomPercent?: number;
    onZoomIn?: () => void;
    onZoomOut?: () => void;
    onZoomReset?: () => void;
    onZoomFit?: () => void;
    inspectorOpen?: boolean;
    onToggleInspector?: () => void;
    bottomPanelOpen?: boolean;
    onToggleBottomPanel?: () => void;
    hideZoom?: boolean;
    showFrameBudget?: boolean;
    showSelectedPath?: boolean;
    showLayoutToggles?: boolean;
  }

  let {
    formatLabel = 'JSON',
    selectedPath,
    selectionSummary,
    diagnosticCount = 0,
    errorCount,
    warningCount,
    frameMs = 0,
    slowPlugin = null,
    resolvedTheme = 'dark',
    locale,
    items = [],
    onDiagnosticClick,
    onToggleTheme,
    onToggleLocale,
    zoomPercent = 100,
    onZoomIn,
    onZoomOut,
    onZoomReset,
    onZoomFit,
    inspectorOpen,
    onToggleInspector,
    bottomPanelOpen,
    onToggleBottomPanel,
    hideZoom = false,
    showFrameBudget = false,
    showSelectedPath = false,
    showLayoutToggles = false,
  }: Props = $props();

  const leftItems = $derived(items.filter((item) => item.align === 'left'));
  const rightItems = $derived(items.filter((item) => item.align === 'right'));
  const isDark = $derived(resolvedTheme === 'dark');
  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const localeLabel = $derived(isZh ? 'ZH' : 'EN');
  const frameSlow = $derived(frameMs > 16.6);
  const resolvedErrorCount = $derived(
    Math.max(0, errorCount ?? diagnosticCount),
  );
  const resolvedWarningCount = $derived(Math.max(0, warningCount ?? 0));
  const hasErrors = $derived(resolvedErrorCount > 0);
  const hasWarnings = $derived(resolvedWarningCount > 0);
  const hasDiagnostics = $derived(hasErrors || hasWarnings);
  const errorText = $derived(
    isZh
      ? `${resolvedErrorCount} 个错误`
      : resolvedErrorCount === 1
        ? '1 error'
        : `${resolvedErrorCount} errors`,
  );
  const warningText = $derived(
    isZh
      ? `${resolvedWarningCount} 个警告`
      : resolvedWarningCount === 1
        ? '1 warning'
        : `${resolvedWarningCount} warnings`,
  );
  const diagText = $derived.by(() => {
    if (hasErrors && hasWarnings) return `${errorText} · ${warningText}`;
    if (hasWarnings) return warningText;
    return errorText;
  });
  const diagToneClass = $derived(
    hasErrors
      ? ' tt-status-diag--error'
      : hasWarnings
        ? ' tt-status-diag--warning'
        : ' tt-status-diag--ok',
  );
  const diagIcon = $derived(
    hasErrors ? 'alert' : hasWarnings ? 'alert-triangle' : 'check',
  );
  const showZoomPill = $derived(
    !hideZoom &&
      (onZoomIn !== undefined ||
        onZoomOut !== undefined ||
        onZoomReset !== undefined ||
        onZoomFit !== undefined),
  );
  const displayZoom = $derived(
    Math.round(Number.isFinite(zoomPercent) ? zoomPercent : 100),
  );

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

<footer class="tt-statusbar" aria-label={isZh ? '状态栏' : 'Status bar'}>
  <div class="tt-status-left">
    {#if formatLabel}
      <span class="tt-status-format">{formatLabel}</span>
    {/if}
    {#if showSelectedPath && selectedPath}
      <span class="tt-status-path" title={selectedPath}>{selectedPath}</span>
    {/if}
    {#if selectionSummary}
      <span class="tt-status-summary" title={selectionSummary}>{selectionSummary}</span>
    {/if}
    {#each leftItems as item (item.id)}
      {#if item.text.length > 0 || item.icon}
        {@render statusEntry(item)}
      {/if}
    {/each}
  </div>

  <div class="tt-status-right">
    {#each rightItems as item (item.id)}
      {#if item.text.length > 0 || item.icon}
        {@render statusEntry(item)}
      {/if}
    {/each}

    {#if showZoomPill}
      <div
        class="tt-zoom-pill"
        role="group"
        aria-label={isZh ? '缩放控制' : 'Zoom controls'}
      >
        <button
          type="button"
          class="tt-zoom-seg"
          aria-label={isZh ? '缩小' : 'Zoom out'}
          title={isZh ? '缩小' : 'Zoom out'}
          disabled={!onZoomOut}
          onclick={() => onZoomOut?.()}
        >−</button>
        <button
          type="button"
          class="tt-zoom-seg tt-zoom-seg--value"
          aria-label={isZh ? '重置缩放' : 'Reset zoom'}
          title={isZh ? '重置缩放' : 'Reset zoom'}
          disabled={!onZoomReset}
          onclick={() => onZoomReset?.()}
        >{displayZoom}%</button>
        <button
          type="button"
          class="tt-zoom-seg"
          aria-label={isZh ? '放大' : 'Zoom in'}
          title={isZh ? '放大' : 'Zoom in'}
          disabled={!onZoomIn}
          onclick={() => onZoomIn?.()}
        >+</button>
        <button
          type="button"
          class="tt-zoom-seg tt-zoom-seg--fit"
          aria-label={isZh ? '适配视图' : 'Fit to view'}
          title={isZh ? '适配视图' : 'Fit to view'}
          disabled={!onZoomFit}
          onclick={() => onZoomFit?.()}
        >{isZh ? '适配' : 'Fit'}</button>
      </div>
    {/if}

    <button
      type="button"
      class={`tt-status-item tt-status-item--button tt-status-diag${diagToneClass}`}
      aria-label={isZh ? '诊断问题' : 'Diagnostics'}
      title={diagText}
      onclick={() => onDiagnosticClick?.()}
    >
      <span class="tt-status-icon" aria-hidden="true">
        {@html renderIconSvg(diagIcon, 12)}
      </span>
      {#if hasErrors || !hasWarnings}
        <span class="tt-status-count tt-status-diag-label tt-status-diag-error">{errorText}</span>
      {/if}
      {#if hasWarnings}
        <span class="tt-status-count tt-status-diag-label tt-status-diag-warning">{warningText}</span>
      {/if}
    </button>

    {#if showFrameBudget}
      <span
        class={`tt-status-frame${frameSlow ? ' tt-status-frame--slow' : ''}`}
        title={isZh ? '帧耗时' : 'Frame budget'}
      >{frameMs.toFixed(1)}ms</span>

      {#if slowPlugin !== null}
        <span
          class="tt-status-slow"
          role="status"
          title={isZh
            ? `慢插件：${slowPlugin.id}`
            : `Slow plugin: ${slowPlugin.id}`}
        >
          <span class="tt-status-icon" aria-hidden="true">
            {@html renderIconSvg('alert', 12)}
          </span>
          <span>{slowPlugin.id} {slowPlugin.ms.toFixed(1)}ms</span>
        </span>
      {/if}
    {/if}

    <button
      type="button"
      class="tt-status-item tt-status-item--button tt-status-locale"
      aria-label={isZh ? '切换语言' : 'Toggle locale'}
      title={isZh ? '切换语言 (中/英)' : 'Switch language (EN/ZH)'}
      onclick={() => onToggleLocale?.()}
    >
      {localeLabel}
    </button>

    <button
      type="button"
      class="tt-status-item tt-status-item--button tt-status-theme"
      aria-label={isZh ? '切换主题' : 'Toggle theme'}
      title={isZh ? '切换浅色/深色主题' : 'Toggle light/dark theme'}
      onclick={() => onToggleTheme?.()}
    >
      <span class="tt-status-icon" aria-hidden="true">
        {@html renderIconSvg(isDark ? 'sun' : 'moon', 12)}
      </span>
      <span class="tt-status-text tt-status-theme-label">{isDark ? (isZh ? '深色' : 'Dark') : (isZh ? '浅色' : 'Light')}</span>
    </button>

    {#if showLayoutToggles === true && onToggleBottomPanel !== undefined}
      <button
        type="button"
        class={'tt-status-item tt-status-item--button tt-status-panel' +
          (bottomPanelOpen === true ? ' tt-status-panel--active' : '')}
        aria-label={isZh ? '切换底部面板 (Ctrl+J)' : 'Toggle panel (Ctrl+J)'}
        aria-pressed={bottomPanelOpen === true}
        title={isZh ? '切换底部面板 (Ctrl+J)' : 'Toggle panel (Ctrl+J)'}
        onclick={() => onToggleBottomPanel?.()}
      >
        <span class="tt-status-icon" aria-hidden="true">
          {@html renderIconSvg('panel-bottom', 12)}
        </span>
      </button>
    {/if}

    {#if showLayoutToggles === true && onToggleInspector !== undefined}
      <button
        type="button"
        class={`tt-status-item tt-status-item--button tt-status-inspector${inspectorOpen === true ? ' tt-status-inspector--active' : ''}`}
        aria-label={isZh ? '切换检查器 (Ctrl+I)' : 'Toggle inspector (Ctrl+I)'}
        aria-pressed={inspectorOpen === true}
        title={isZh ? '切换检查器 (Ctrl+I)' : 'Toggle inspector (Ctrl+I)'}
        onclick={() => onToggleInspector?.()}
      >
        <span class="tt-status-icon" aria-hidden="true">
          {@html renderIconSvg('panel-right', 12)}
        </span>
      </button>
    {/if}
  </div>
</footer>

<style>
  .tt-statusbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    height: var(--tt-status-h, 23px);
    min-height: var(--tt-status-h, 23px);
    padding: 0 6px;
    box-sizing: border-box;
    container-type: inline-size;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-chrome, var(--tt-bg-elevated));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 22px;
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
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
  }

  .tt-status-right {
    flex: 0 0 auto;
  }

  .tt-status-format {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 18px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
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
    border-radius: var(--tt-radius, 0px);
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

  .tt-status-diag--warning {
    color: var(--tt-hue-amber-fg);
  }

  .tt-status-diag--ok {
    color: var(--tt-fg-muted);
  }

  .tt-status-diag-error {
    color: var(--tt-hue-red-fg);
  }

  .tt-status-diag-warning {
    color: var(--tt-hue-amber-fg);
  }

  .tt-status-diag--ok .tt-status-diag-error {
    color: inherit;
  }

  .tt-status-count {
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
  }

  .tt-status-frame {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    height: 18px;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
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
    height: 18px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-hue-amber-bg);
    color: var(--tt-hue-amber-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
  }

  .tt-status-locale {
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .tt-status-theme {
    color: var(--tt-fg-muted);
  }

  .tt-zoom-pill {
    display: inline-flex;
    align-items: stretch;
    flex: 0 0 auto;
    height: 18px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-sunken);
    overflow: hidden;
    box-shadow: none;
  }

  .tt-zoom-seg {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    min-width: 16px;
    height: 100%;
    padding: 0 4px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-right: 1px solid var(--tt-border);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-zoom-seg:last-child {
    border-right: 0;
  }

  .tt-zoom-seg--value {
    min-width: 34px;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-variant-numeric: tabular-nums;
    color: var(--tt-fg);
  }

  .tt-zoom-seg:hover:not(:disabled) {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-zoom-seg:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-zoom-seg:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-status-panel {
    color: var(--tt-fg-muted);
  }

  .tt-status-panel--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-status-inspector {
    color: var(--tt-fg-muted);
  }

  .tt-status-inspector--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  @container (max-width: 640px) {
    .tt-status-left,
    .tt-status-right {
      gap: 3px;
    }

    .tt-status-theme-label,
    .tt-status-summary {
      display: none;
    }
  }

  @container (max-width: 480px) {
    .tt-status-left,
    .tt-status-right {
      gap: 2px;
    }

    .tt-zoom-seg--fit {
      padding: 0 2px;
      font-size: 9px;
    }

    .tt-status-diag-label {
      display: none;
    }
  }
</style>
