<script module lang="ts">
  export interface SettingsModalValues {
    readonly themeMode: 'dark' | 'light' | 'system';
    readonly locale: 'zh-CN' | 'en-US';
    readonly fontSizePx: 11 | 12 | 13 | 14;
    readonly density: 'compact' | 'comfortable';
    readonly defaultIndent: '2' | '4' | 'tab';
    readonly autoSaveEnabled: boolean;
    readonly showTableSummaryRow: boolean;
    readonly showComments: boolean;
    readonly stringWordWrap: boolean;
    readonly bodyMaxWidthPx: number | null;
    readonly maxInlinePreviewRows: number;
  }
</script>

<script lang="ts">
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import { renderIconSvg } from '@typetree/ui-shell';
  import {
    BODY_MAX_WIDTH_MAX,
    BODY_MAX_WIDTH_MIN,
    BODY_MAX_WIDTH_PRESETS,
    clampBodyMaxWidthPx,
  } from '../workspace/settings.js';

  interface Props {
    open: boolean;
    settings: SettingsModalValues;
    focusStack?: FocusStack;
    locale?: string;
    onChange: (next: SettingsModalValues) => void;
    onResetDefaults: () => void;
    onClose: () => void;
  }

  let {
    open,
    settings,
    focusStack,
    locale,
    onChange,
    onResetDefaults,
    onClose,
  }: Props = $props();

  const isEn = $derived(
    (locale ?? settings.locale ?? 'zh-CN').toLowerCase().startsWith('en'),
  );

  const themeModes = ['dark', 'light', 'system'] as const;
  const fontSizes = [11, 12, 13, 14] as const;
  const densities = ['compact', 'comfortable'] as const;
  const indents = ['2', '4', 'tab'] as const;
  const previewRows = [50, 200, 1000] as const;
  let customWidthDraft = $state('');
  $effect(() => {
    customWidthDraft =
      settings.bodyMaxWidthPx === null ? '' : String(settings.bodyMaxWidthPx);
  });

  function patch(partial: Partial<SettingsModalValues>): void {
    onChange({ ...settings, ...partial });
  }

  function commitCustomWidthDraft(): void {
    const trimmed = String(customWidthDraft ?? '').trim();
    if (trimmed === '') {
      patch({ bodyMaxWidthPx: null });
      customWidthDraft = '';
      return;
    }
    const clamped = clampBodyMaxWidthPx(trimmed);
    if (clamped !== null) {
      patch({ bodyMaxWidthPx: clamped });
      customWidthDraft = String(clamped);
      return;
    }
    customWidthDraft =
      settings.bodyMaxWidthPx === null ? '' : String(settings.bodyMaxWidthPx);
  }

  function themeModeLabel(mode: SettingsModalValues['themeMode']): string {
    if (isEn) {
      return mode === 'dark' ? 'Dark' : mode === 'light' ? 'Light' : 'System';
    }
    return mode === 'dark' ? '深色' : mode === 'light' ? '浅色' : '系统';
  }

  function densityLabel(density: SettingsModalValues['density']): string {
    return density === 'compact'
      ? isEn
        ? 'Compact'
        : '紧凑'
      : isEn
        ? 'Comfortable'
        : '舒适';
  }

  function handleBackdropClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) onClose();
  }

  function handleDialogKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== 'Escape' && ev.key !== 'Esc') {
      ev.stopPropagation();
    }
  }

  $effect(() => {
    if (!open) return;
    const stack = focusStack;
    if (stack !== undefined) {
      const dispose = stack.push({
        id: 'web:settings-modal',
        layer: FocusLayer.Modal,
        onKey(ev: FocusKeyEvent): boolean {
          if (ev.key === 'Escape' || ev.key === 'Esc') {
            onClose();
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
      if (ev.key === 'Escape' || ev.key === 'Esc') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleWindowKey);
    return () => {
      window.removeEventListener('keydown', handleWindowKey);
    };
  });
</script>

{#if open}
  <div
    class="tt-settings-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class="tt-settings-dialog"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label={isEn ? 'Preferences' : '偏好设置'}
      onclick={(ev) => ev.stopPropagation()}
      onkeydown={handleDialogKeyDown}
    >
      <div class="tt-settings-header">
        <div class="tt-settings-title">
          <span class="tt-settings-title-icon">
            {@html renderIconSvg('settings', 13)}
          </span>
          <span>{isEn ? 'Preferences' : '偏好设置'}</span>
        </div>
        <button
          type="button"
          class="tt-settings-close"
          aria-label={isEn ? 'Close' : '关闭'}
          onclick={onClose}
        >
          {@html renderIconSvg('x', 14)}
        </button>
      </div>

      <div class="tt-settings-body">
        <section class="tt-settings-section">
          <h3 class="tt-settings-section-title">
            {isEn ? 'Appearance' : '外观'}
          </h3>
          <div class="tt-settings-grid">
            <div class="tt-field">
              <span class="tt-field-label">{isEn ? 'Theme' : '主题'}</span>
              <div class="tt-seg" role="group" aria-label={isEn ? 'Theme' : '主题'}>
                {#each themeModes as mode (mode)}
                  <button
                    type="button"
                    class={['tt-seg-btn', settings.themeMode === mode && 'is-active']}
                    aria-pressed={settings.themeMode === mode}
                    onclick={() => patch({ themeMode: mode })}
                  >
                    {themeModeLabel(mode)}
                  </button>
                {/each}
              </div>
            </div>

            <div class="tt-field">
              <span class="tt-field-label">{isEn ? 'Language' : '语言'}</span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Language' : '语言'}
              >
                <button
                  type="button"
                  class={['tt-seg-btn', settings.locale === 'zh-CN' && 'is-active']}
                  aria-pressed={settings.locale === 'zh-CN'}
                  onclick={() => patch({ locale: 'zh-CN' })}
                >
                  中文
                </button>
                <button
                  type="button"
                  class={['tt-seg-btn', settings.locale === 'en-US' && 'is-active']}
                  aria-pressed={settings.locale === 'en-US'}
                  onclick={() => patch({ locale: 'en-US' })}
                >
                  EN
                </button>
              </div>
            </div>

            <div class="tt-field">
              <span class="tt-field-label">{isEn ? 'Density' : '界面密度'}</span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Density' : '界面密度'}
              >
                {#each densities as density (density)}
                  <button
                    type="button"
                    class={['tt-seg-btn', settings.density === density && 'is-active']}
                    aria-pressed={settings.density === density}
                    onclick={() => patch({ density })}
                  >
                    {densityLabel(density)}
                  </button>
                {/each}
              </div>
            </div>
          </div>
        </section>

        <section class="tt-settings-section">
          <h3 class="tt-settings-section-title">
            {isEn ? 'Editor' : '编辑器'}
          </h3>
          <div class="tt-settings-grid">
            <div class="tt-field">
              <span class="tt-field-label">{isEn ? 'Font Size' : '字号'}</span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Font Size' : '字号'}
              >
                {#each fontSizes as size (size)}
                  <button
                    type="button"
                    class={['tt-seg-btn', 'tt-seg-btn--mono', settings.fontSizePx === size && 'is-active']}
                    aria-pressed={settings.fontSizePx === size}
                    onclick={() => patch({ fontSizePx: size })}
                  >
                    {size}
                  </button>
                {/each}
              </div>
            </div>

            <div class="tt-field">
              <span class="tt-field-label">{isEn ? 'Default Indent' : '默认缩进'}</span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Default Indent' : '默认缩进'}
              >
                {#each indents as indent (indent)}
                  <button
                    type="button"
                    class={['tt-seg-btn', 'tt-seg-btn--mono', settings.defaultIndent === indent && 'is-active']}
                    aria-pressed={settings.defaultIndent === indent}
                    onclick={() => patch({ defaultIndent: indent })}
                  >
                    {indent === 'tab' ? 'Tab' : `${indent}sp`}
                  </button>
                {/each}
              </div>
            </div>

            <div class="tt-field tt-field--wide">
              <div class="tt-field-row">
                <div class="tt-field-text">
                  <span class="tt-field-label">
                    {isEn ? 'String Word Wrap' : '字符串自动换行'}
                  </span>
                  <span class="tt-field-subtitle">
                    {isEn
                      ? 'Wrap long strings to the main body display width (Alt+Z)'
                      : '按主体显示宽幅自动折行长字符串 (Alt+Z)'}
                  </span>
                </div>
                <div
                  class="tt-seg"
                  role="group"
                  aria-label={isEn ? 'String Word Wrap' : '字符串自动换行'}
                  data-tt-setting="stringWordWrap"
                >
                  <button
                    type="button"
                    class={['tt-seg-btn', settings.stringWordWrap && 'is-active']}
                    aria-pressed={settings.stringWordWrap}
                    onclick={() => patch({ stringWordWrap: true })}
                  >
                    {isEn ? 'On' : '开启'}
                  </button>
                  <button
                    type="button"
                    class={['tt-seg-btn', !settings.stringWordWrap && 'is-active']}
                    aria-pressed={!settings.stringWordWrap}
                    onclick={() => patch({ stringWordWrap: false })}
                  >
                    {isEn ? 'Off' : '关闭'}
                  </button>
                </div>
              </div>
            </div>

            <div class="tt-field tt-field--wide">
              <div class="tt-field-text">
                <span class="tt-field-label">
                  {isEn ? 'Body Display Width' : '主体显示宽幅'}
                </span>
                <span class="tt-field-subtitle">
                  {isEn
                    ? 'Follow viewport width or set a fixed max width (320–4000 px)'
                    : '跟随视口宽度或设置固定最大宽幅（320–4000 px）'}
                </span>
              </div>
              <div class="tt-width-controls">
                <div
                  class="tt-seg"
                  role="group"
                  aria-label={isEn ? 'Body Display Width' : '主体显示宽幅'}
                >
                  <button
                    type="button"
                    class={['tt-seg-btn', settings.bodyMaxWidthPx === null && 'is-active']}
                    aria-pressed={settings.bodyMaxWidthPx === null}
                    data-tt-body-width-preset="viewport"
                    onclick={() => patch({ bodyMaxWidthPx: null })}
                  >
                    {isEn ? 'Follow Viewport' : '跟随视口'}
                  </button>
                  {#each BODY_MAX_WIDTH_PRESETS as px (px)}
                    <button
                      type="button"
                      class={['tt-seg-btn', 'tt-seg-btn--mono', settings.bodyMaxWidthPx === px && 'is-active']}
                      aria-pressed={settings.bodyMaxWidthPx === px}
                      data-tt-body-width-preset={String(px)}
                      onclick={() => patch({ bodyMaxWidthPx: px })}
                    >
                      {px}
                    </button>
                  {/each}
                </div>
                <div class="tt-width-input-wrap">
                  <input
                    type="text"
                    inputmode="numeric"
                    class="tt-width-input"
                    placeholder={isEn ? 'Auto' : '自动'}
                    aria-label={isEn
                      ? `Custom body display width in pixels (${BODY_MAX_WIDTH_MIN}–${BODY_MAX_WIDTH_MAX})`
                      : `自定义主体显示宽幅（像素，${BODY_MAX_WIDTH_MIN}–${BODY_MAX_WIDTH_MAX}）`}
                    data-tt-body-width-input
                    bind:value={customWidthDraft}
                    onchange={commitCustomWidthDraft}
                    onblur={commitCustomWidthDraft}
                    onkeydown={(ev) => {
                      if (ev.key === 'Enter') {
                        ev.preventDefault();
                        commitCustomWidthDraft();
                      }
                    }}
                  />
                  <span class="tt-width-unit">px</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="tt-settings-section">
          <h3 class="tt-settings-section-title">
            {isEn ? 'Table' : '表格'}
          </h3>
          <div class="tt-settings-grid">
            <div class="tt-field">
              <span class="tt-field-label">{isEn ? 'Preview Rows' : '表格预览行数'}</span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Preview Rows' : '表格预览行数'}
              >
                {#each previewRows as rows (rows)}
                  <button
                    type="button"
                    class={['tt-seg-btn', 'tt-seg-btn--mono', settings.maxInlinePreviewRows === rows && 'is-active']}
                    aria-pressed={settings.maxInlinePreviewRows === rows}
                    onclick={() => patch({ maxInlinePreviewRows: rows })}
                  >
                    {rows}
                  </button>
                {/each}
              </div>
            </div>

            <div class="tt-field">
              <span class="tt-field-label">
                {isEn ? 'Table Summary Row Σ' : '表格汇总行 Σ'}
              </span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Table Summary Row Σ' : '表格汇总行 Σ'}
              >
                <button
                  type="button"
                  class={['tt-seg-btn', settings.showTableSummaryRow && 'is-active']}
                  aria-pressed={settings.showTableSummaryRow}
                  onclick={() => patch({ showTableSummaryRow: true })}
                >
                  {isEn ? 'On' : '开启'}
                </button>
                <button
                  type="button"
                  class={['tt-seg-btn', !settings.showTableSummaryRow && 'is-active']}
                  aria-pressed={!settings.showTableSummaryRow}
                  onclick={() => patch({ showTableSummaryRow: false })}
                >
                  {isEn ? 'Off' : '关闭'}
                </button>
              </div>
            </div>

            <div class="tt-field">
              <span class="tt-field-label">
                {isEn ? 'Show Comments' : '显示注释'}
              </span>
              <div
                class="tt-seg"
                role="group"
                aria-label={isEn ? 'Show Comments' : '显示注释'}
              >
                <button
                  type="button"
                  class={['tt-seg-btn', settings.showComments && 'is-active']}
                  aria-pressed={settings.showComments}
                  onclick={() => patch({ showComments: true })}
                >
                  {isEn ? 'Show' : '显示'}
                </button>
                <button
                  type="button"
                  class={['tt-seg-btn', !settings.showComments && 'is-active']}
                  aria-pressed={!settings.showComments}
                  onclick={() => patch({ showComments: false })}
                >
                  {isEn ? 'Hide' : '隐藏'}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section class="tt-settings-section">
          <h3 class="tt-settings-section-title">
            {isEn ? 'Session' : '会话'}
          </h3>
          <div class="tt-settings-grid">
            <div class="tt-field tt-field--wide">
              <div class="tt-field-row">
                <div class="tt-field-text">
                  <span class="tt-field-label">
                    {isEn ? 'Session Auto-Restore' : '自动保存工作区会话'}
                  </span>
                  <span class="tt-field-subtitle">
                    {isEn
                      ? 'Restore open tabs locally across reloads'
                      : '在本地自动保留已打开标签页以便下次恢复'}
                  </span>
                </div>
                <button
                  type="button"
                  class="tt-switch"
                  role="switch"
                  aria-checked={settings.autoSaveEnabled}
                  onclick={() => patch({ autoSaveEnabled: !settings.autoSaveEnabled })}
                >
                  <span
                    class={['tt-switch-indicator', settings.autoSaveEnabled && 'is-on']}
                  ></span>
                  <span class="tt-switch-text">
                    {settings.autoSaveEnabled
                      ? isEn
                        ? 'On'
                        : '开启'
                      : isEn
                        ? 'Off'
                        : '关闭'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div class="tt-settings-footer">
        <button
          type="button"
          class="tt-btn"
          onclick={onResetDefaults}
        >
          {isEn ? 'Reset Defaults' : '恢复默认'}
        </button>
        <div class="tt-settings-footer-right">
          <kbd class="tt-kbd-hint">Esc</kbd>
          <button type="button" class="tt-btn tt-btn--primary" onclick={onClose}>
            {isEn ? 'Done' : '完成'}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .tt-settings-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--tt-z-modal, 960);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    box-sizing: border-box;
    background: var(--tt-backdrop-dim);
  }

  .tt-settings-dialog {
    display: flex;
    flex-direction: column;
    width: min(520px, calc(100vw - 24px));
    max-height: min(86vh, 600px);
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
  }

  .tt-settings-header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 28px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    font-size: 12px;
  }

  .tt-settings-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    color: var(--tt-fg-bright);
  }

  .tt-settings-title-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--tt-fg-muted);
  }

  .tt-settings-title-icon :global(svg),
  .tt-settings-close :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-settings-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
  }

  .tt-settings-close:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-settings-close :global(svg) {
    width: 14px;
    height: 14px;
  }

  .tt-settings-close:focus-visible,
  .tt-seg-btn:focus-visible,
  .tt-switch:focus-visible,
  .tt-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-settings-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px;
    box-sizing: border-box;
  }

  .tt-settings-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .tt-settings-section-title {
    margin: 0;
    padding-bottom: 3px;
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: 10px;
    font-weight: 600;
    line-height: 14px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-settings-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 12px;
    min-width: 0;
  }

  @media (max-width: 540px) {
    .tt-settings-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .tt-field {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    min-width: 0;
  }

  .tt-field--wide {
    grid-column: 1 / -1;
  }

  .tt-field-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    min-width: 0;
  }

  .tt-field-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .tt-field-label {
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  .tt-field-subtitle {
    color: var(--tt-fg-muted);
    opacity: 0.78;
    font-size: 10px;
    line-height: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  .tt-seg {
    display: inline-flex;
    align-items: stretch;
    max-width: 100%;
    height: 20px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    overflow: hidden;
  }

  .tt-seg-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    min-width: 0;
    padding: 0 7px;
    border: 0;
    border-right: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-seg-btn:last-child {
    border-right: 0;
  }

  .tt-seg-btn--mono {
    font-family: var(--tt-font-mono);
    font-size: 10px;
  }

  .tt-seg-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-seg-btn.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-width-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    max-width: 100%;
  }

  .tt-width-input-wrap {
    display: inline-flex;
    align-items: center;
    height: 20px;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    box-shadow: none;
    box-sizing: border-box;
    overflow: hidden;
  }

  .tt-width-input-wrap:focus-within {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-width-input {
    width: 58px;
    height: 100%;
    padding: 0 4px;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 1;
    box-shadow: none;
    box-sizing: border-box;
    outline: none;
  }

  .tt-width-input::placeholder {
    color: var(--tt-fg-muted);
    opacity: 0.7;
  }

  .tt-width-unit {
    padding: 0 5px 0 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 1;
  }

  .tt-switch {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
    height: 20px;
    padding: 0 8px 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 1;
    cursor: pointer;
  }

  .tt-switch:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-switch-indicator {
    display: block;
    width: 10px;
    height: 10px;
    flex: 0 0 auto;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
  }

  .tt-switch-indicator.is-on {
    border-color: var(--tt-hue-green-stroke);
    background: var(--tt-hue-green-fg);
  }

  .tt-switch-text {
    color: var(--tt-fg-muted);
    white-space: nowrap;
  }

  .tt-switch[aria-checked="true"] .tt-switch-text {
    color: var(--tt-fg-bright);
  }

  .tt-settings-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 30px;
    padding: 0 8px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
  }

  .tt-settings-footer-right {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .tt-kbd-hint {
    border: 0;
    background: transparent;
    padding: 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 1;
  }

  .tt-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
  }

  .tt-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-btn--primary {
    border-color: var(--tt-hue-blue-stroke);
    background: var(--tt-hue-blue-fill);
    color: var(--tt-fg-bright);
  }

  .tt-btn--primary:hover {
    background: var(--tt-selection-fill);
    border-color: var(--tt-selection);
    color: var(--tt-fg-bright);
  }
</style>
