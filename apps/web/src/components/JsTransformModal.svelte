<script lang="ts">
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import type { JsTransformDryRunResult } from '@typetree/plugin-json';
  import {
    registerAllElements,
    renderIconSvg,
    type TtCodeEditorElement,
  } from '@typetree/ui-shell';

  if (typeof customElements !== 'undefined') {
    registerAllElements();
  }

  interface Props {
    open: boolean;
    expression: string;
    preview: JsTransformDryRunResult | null;
    focusStack?: FocusStack;
    locale?: string;
    onExpressionChange: (expr: string) => void;
    onApply: (expr: string) => void;
    onClose: () => void;
  }

  let {
    open,
    expression,
    preview,
    focusStack,
    locale,
    onExpressionChange,
    onApply,
    onClose,
  }: Props = $props();

  interface CodeEditorInputDetail {
    readonly value: string;
    readonly error: string | null;
  }

  interface CodeEditorSubmitDetail {
    readonly value: string;
  }

  interface TransformPreset {
    readonly label: string;
    readonly expr: string;
  }

  const PRESETS: readonly TransformPreset[] = [
    {
      label: 'Upper',
      expr: "typeof v === 'string' ? v.toUpperCase() : v",
    },
    {
      label: '×2',
      expr: "typeof v === 'number' ? v * 2 : v",
    },
    {
      label: 'Trim',
      expr: "typeof v === 'string' ? v.trim() : v",
    },
    {
      label: 'Sort Keys',
      expr:
        "v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v",
    },
    {
      label: 'Extract IDs',
      expr:
        "Array.isArray(v) ? v.map((item) => item && typeof item === 'object' && 'id' in item ? item.id : item) : v && typeof v === 'object' && 'id' in v ? v.id : v",
    },
  ];

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  const previewError = $derived.by((): string | null => {
    const result = preview;
    if (result === null || result.ok) return null;
    return (
      result.compileError ??
      result.samples.find((sample) => sample.error !== undefined)?.error ??
      (isEn ? 'Transform evaluation error' : '表达式执行出错')
    );
  });

  const canApply = $derived(
    expression.trim().length > 0 && (preview === null || preview.ok),
  );

  const sampleRows = $derived(preview?.samples.slice(0, 5) ?? []);

  const moreCount = $derived.by((): number => {
    if (preview === null || preview.totalTargets <= preview.samples.length) {
      return 0;
    }
    return preview.totalTargets - preview.samples.length;
  });

  let codeEditorEl = $state<TtCodeEditorElement | undefined>();

  function applyPreset(preset: TransformPreset): void {
    onExpressionChange(preset.expr);
    codeEditorEl?.focus();
  }

  function handleApplyClick(): void {
    if (canApply) onApply(expression);
  }

  function handleBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) onClose();
  }

  function handleModalKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' && event.key !== 'Esc') {
      event.stopPropagation();
    }
  }

  $effect(() => {
    if (!open) return;
    queueMicrotask(() => {
      if (open) codeEditorEl?.focus();
    });
  });

  $effect(() => {
    if (!open) return;
    const stack = focusStack;
    if (stack !== undefined) {
      const dispose = stack.push({
        id: 'web:js-transform-modal',
        layer: FocusLayer.Modal,
        onKey(ev: FocusKeyEvent): boolean {
          if (ev.key === 'Escape' || ev.key === 'Esc') {
            onClose();
            return true;
          }
          if (
            (ev.ctrlKey === true || ev.metaKey === true) &&
            ev.key === 'Enter'
          ) {
            if (canApply) onApply(expression);
            return true;
          }
          return false;
        },
        onCancel: () => onClose(),
      });
      return () => {
        dispose();
      };
    }
    if (typeof window === 'undefined') return;
    const handleWindowKey = (ev: KeyboardEvent): void => {
      if (ev.isComposing) return;
      if (ev.key === 'Escape' || ev.key === 'Esc') {
        ev.preventDefault();
        onClose();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        if (canApply) onApply(expression);
      }
    };
    window.addEventListener('keydown', handleWindowKey);
    return () => {
      window.removeEventListener('keydown', handleWindowKey);
    };
  });

  $effect(() => {
    const editor = codeEditorEl;
    if (editor == null) return;
    if (editor.value !== expression) {
      editor.value = expression;
    }
    editor.error = previewError;
    editor.placeholder = "typeof v === 'string' ? v.toUpperCase() : v";
  });

  $effect(() => {
    const editor = codeEditorEl;
    if (editor == null) return;
    const handleInput = (event: Event): void => {
      const detail = (event as CustomEvent<CodeEditorInputDetail | undefined>)
        .detail;
      const value =
        detail !== undefined && typeof detail.value === 'string'
          ? detail.value
          : editor.value;
      onExpressionChange(value);
    };
    const handleSubmit = (event: Event): void => {
      event.preventDefault();
      const detail = (
        event as CustomEvent<CodeEditorSubmitDetail | undefined>
      ).detail;
      const value =
        detail !== undefined && typeof detail.value === 'string'
          ? detail.value
          : editor.value;
      if (canApply) onApply(value);
    };
    editor.addEventListener('tt-input', handleInput);
    editor.addEventListener('tt-submit', handleSubmit);
    return () => {
      editor.removeEventListener('tt-input', handleInput);
      editor.removeEventListener('tt-submit', handleSubmit);
    };
  });
</script>

{#if open}
  <div
    class="tt-js-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class="tt-js-modal"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'JS Transform' : 'JS 表达式转换'}
      tabindex="-1"
      onclick={(event) => event.stopPropagation()}
      onkeydown={handleModalKeyDown}
    >
      <header class="tt-js-header">
        <span class="tt-js-title-icon" aria-hidden="true">
          {@html renderIconSvg('sparkles', 12)}
        </span>
        <span class="tt-js-title">
          {isEn ? 'JS Transform' : 'JS 表达式转换'}
        </span>
        {#if preview !== null}
          <span class="tt-js-summary-badge">
            {isEn
              ? `${preview.changedCount}/${preview.totalTargets} changed`
              : `${preview.changedCount}/${preview.totalTargets} 已变更`}
          </span>
        {/if}
        <span class="tt-js-spacer"></span>
        <button
          type="button"
          class="tt-js-close"
          aria-label={isEn ? 'Close' : '关闭'}
          onclick={onClose}
        >
          {@html renderIconSvg('x', 12)}
        </button>
      </header>

      <div class="tt-js-body tt-scrollbar">
        <div class="tt-js-param-hint">
          <code>v / value, key, index, path, root</code>
        </div>

        <div class="tt-js-presets">
          {#each PRESETS as preset (preset.label)}
            <button
              type="button"
              class="tt-js-preset"
              title={preset.expr}
              onclick={() => applyPreset(preset)}
            >
              {preset.label}
            </button>
          {/each}
        </div>

        <div class="tt-js-editor-shell">
          <tt-code-editor
            language="js"
            bind:this={codeEditorEl}
            aria-label={isEn ? 'Transform expression' : '转换表达式'}
          ></tt-code-editor>
        </div>

        {#if previewError !== null}
          <div class="tt-js-error" role="alert">
            <span class="tt-js-error-icon" aria-hidden="true">
              {@html renderIconSvg('alert', 11)}
            </span>
            <span class="tt-js-error-text">{previewError}</span>
          </div>
        {/if}

        <section class="tt-js-preview">
          <div class="tt-js-preview-head">
            <span class="tt-js-preview-title">
              {isEn ? 'Dry-Run Preview' : '试运行预览'}
            </span>
            {#if preview !== null}
              <span class="tt-js-preview-meta">
                {preview.changedCount}/{preview.totalTargets}
              </span>
            {/if}
          </div>

          {#if preview === null || preview.samples.length === 0}
            <div class="tt-js-preview-empty">
              {isEn
                ? 'No preview samples to display.'
                : '暂无可显示的预览样本。'}
            </div>
          {:else}
            <div
              class="tt-js-table"
              role="table"
              aria-label={isEn ? 'Transform dry-run preview' : '转换试运行预览'}
            >
              <div class="tt-js-table-row tt-js-table-row--head" role="row">
                <span class="tt-js-table-cell" role="columnheader">
                  {isEn ? 'Path' : '路径'}
                </span>
                <span class="tt-js-table-cell" role="columnheader">
                  {isEn ? 'Before' : '变更前'}
                </span>
                <span class="tt-js-table-cell" role="columnheader">
                  {isEn ? 'After' : '变更后'}
                </span>
              </div>
              {#each sampleRows as sample, index (`${sample.nodeId}:${index}`)}
                <div class="tt-js-table-row" role="row">
                  <span
                    class="tt-js-table-cell tt-js-cell-path"
                    role="cell"
                    title={sample.path}
                  >
                    {sample.path}
                  </span>
                  <span
                    class="tt-js-table-cell tt-js-cell-before"
                    role="cell"
                    title={sample.before}
                  >
                    {sample.before}
                  </span>
                  {#if sample.error !== undefined}
                    <span
                      class="tt-js-table-cell tt-js-cell-error"
                      role="cell"
                      title={sample.error}
                    >
                      ERR: {sample.error}
                    </span>
                  {:else if sample.changed}
                    <span
                      class="tt-js-table-cell tt-js-cell-after-changed"
                      role="cell"
                      title={sample.after}
                    >
                      {sample.after}
                    </span>
                  {:else}
                    <span
                      class="tt-js-table-cell tt-js-cell-after-unchanged"
                      role="cell"
                      title={sample.after}
                    >
                      {sample.after}
                    </span>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}

          {#if moreCount > 0}
            <div class="tt-js-more">
              +{moreCount} {isEn ? 'more' : '更多'}
            </div>
          {/if}
        </section>
      </div>

      <footer class="tt-js-footer">
        <span class="tt-js-footer-hint">Ctrl/⌘ + Enter</span>
        <span class="tt-js-spacer"></span>
        <button type="button" class="tt-js-btn" onclick={onClose}>
          {isEn ? 'Cancel' : '取消'}
        </button>
        <button
          type="button"
          class="tt-js-btn tt-js-btn--primary"
          disabled={!canApply}
          onclick={handleApplyClick}
        >
          {isEn ? 'Apply (Ctrl+Enter)' : '应用 (Ctrl+Enter)'}
        </button>
      </footer>
    </div>
  </div>
{/if}

<style>
  .tt-js-backdrop {
    position: fixed;
    inset: 0;
    z-index: 960;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    box-sizing: border-box;
    background: oklch(0 0 0 / 0.36);
  }

  .tt-js-modal {
    display: flex;
    flex-direction: column;
    width: min(620px, calc(100vw - 24px));
    max-height: 82vh;
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 15px;
    box-shadow: none;
  }

  .tt-js-header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    min-width: 0;
  }

  .tt-js-title-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--tt-hue-purple-fg);
    flex: 0 0 auto;
  }

  .tt-js-title-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-js-title {
    color: var(--tt-fg-bright);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }

  .tt-js-summary-badge {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-cyan-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-cyan-bg);
    color: var(--tt-hue-cyan-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-js-spacer {
    flex: 1 1 auto;
    min-width: 0;
  }

  .tt-js-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-js-close:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-js-close :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-js-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 7px 8px;
    box-sizing: border-box;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
  }

  .tt-js-param-hint {
    display: flex;
    align-items: center;
    min-width: 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-js-param-hint code {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-hue-cyan-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
  }

  .tt-js-presets {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }

  .tt-js-preset {
    display: inline-flex;
    align-items: center;
    height: 18px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-js-preset:hover {
    border-color: var(--tt-border-strong);
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-js-editor-shell {
    min-width: 0;
    min-height: 182px;
  }

  .tt-js-editor-shell tt-code-editor {
    display: block;
    width: 100%;
  }

  .tt-js-error {
    display: flex;
    align-items: flex-start;
    gap: 5px;
    padding: 4px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-red-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    box-shadow: none;
  }

  .tt-js-error-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-hue-red-fg);
    margin-top: 1px;
  }

  .tt-js-error-icon :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-js-error-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .tt-js-preview {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .tt-js-preview-head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .tt-js-preview-title {
    color: var(--tt-fg-muted);
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-js-preview-meta {
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-js-preview-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 36px;
    padding: 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 16px;
    text-align: center;
    box-shadow: none;
  }

  .tt-js-table {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    overflow: hidden;
    box-shadow: none;
  }

  .tt-js-table-row {
    display: grid;
    grid-template-columns:
      minmax(84px, 0.8fr)
      minmax(0, 1.05fr)
      minmax(0, 1.15fr);
    min-width: 0;
  }

  .tt-js-table-row + .tt-js-table-row {
    border-top: 1px solid var(--tt-border);
  }

  .tt-js-table-row--head {
    background: var(--tt-bg);
    color: var(--tt-fg-muted);
    font-weight: 600;
  }

  .tt-js-table-cell {
    min-width: 0;
    padding: 2px 6px;
    box-sizing: border-box;
    border-right: 1px solid var(--tt-border);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 16px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-js-table-cell:last-child {
    border-right: 0;
  }

  .tt-js-cell-path {
    color: var(--tt-hue-cyan-fg);
  }

  .tt-js-cell-before {
    color: var(--tt-fg);
  }

  .tt-js-cell-after-changed {
    color: var(--tt-hue-green-fg);
  }

  .tt-js-cell-after-unchanged {
    color: var(--tt-fg-muted);
  }

  .tt-js-cell-error {
    color: var(--tt-hue-red-fg);
  }

  .tt-js-more {
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    text-align: right;
  }

  .tt-js-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 8px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    box-shadow: none;
  }

  .tt-js-footer-hint {
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-js-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-js-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-js-btn--primary {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-js-btn--primary:hover:not(:disabled) {
    background: var(--tt-bg-active);
  }

  .tt-js-btn:disabled {
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }

  .tt-js-close:focus-visible,
  .tt-js-preset:focus-visible,
  .tt-js-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }
</style>
