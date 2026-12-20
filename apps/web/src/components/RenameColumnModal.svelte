<script module lang="ts">
  export type ColumnRenameConflictStrategy = 'skip' | 'overwrite' | 'keep-both';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import { renderIconSvg } from '@typetree/ui-shell';

  interface Props {
    open: boolean;
    oldKey: string;
    conflictCount: number;
    focusStack?: FocusStack;
    locale?: string;
    onKeyPreview?: (candidateKey: string) => void;
    onApply: (newKey: string, strategy: ColumnRenameConflictStrategy) => void;
    onClose: () => void;
  }

  let {
    open,
    oldKey,
    conflictCount,
    focusStack,
    locale,
    onKeyPreview,
    onApply,
    onClose,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let candidateKey = $state('');
  let strategy = $state<ColumnRenameConflictStrategy>('skip');
  let inputEl = $state<HTMLInputElement | null>(null);

  const trimmedKey = $derived(candidateKey.trim());
  const isEmpty = $derived(trimmedKey.length === 0);
  const isUnchanged = $derived(candidateKey === oldKey);
  const canCommit = $derived(!isEmpty && !isUnchanged);

  function handleCommit(): void {
    if (!canCommit) return;
    onApply(trimmedKey, strategy);
  }

  function handleBackdropClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) onClose();
  }

  function handleInput(ev: Event): void {
    const target = ev.currentTarget;
    if (!(target instanceof HTMLInputElement)) return;
    const nextValue = target.value;
    candidateKey = nextValue;
    onKeyPreview?.(nextValue);
  }

  function handleInputKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      if (focusStack === undefined) {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
      return;
    }
    ev.stopPropagation();
    if (
      ev.key === 'Enter' &&
      !ev.isComposing &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey
    ) {
      ev.preventDefault();
      if (canCommit) handleCommit();
    }
  }

  function handleDialogKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== 'Escape' && ev.key !== 'Esc') {
      ev.stopPropagation();
    }
  }

  const strategyDescription = $derived(
    strategy === 'skip'
      ? isEn
        ? 'Keep existing rows unchanged and skip the affected cells.'
        : '保留已有行，跳过受影响的单元格。'
      : strategy === 'overwrite'
        ? isEn
          ? 'Replace existing values under this key with the renamed column.'
          : '用重命名后的列覆盖同名键下的已有值。'
        : isEn
          ? 'Keep both columns and add a numeric suffix to the new key.'
          : '保留两列，并为新键追加数字后缀。',
  );

  $effect(() => {
    if (!open) return;
    const key = oldKey;
    candidateKey = key;
    strategy = 'skip';
    const preview = untrack(() => onKeyPreview);
    preview?.(key);
    queueMicrotask(() => {
      inputEl?.focus();
      inputEl?.select();
    });
  });

  $effect(() => {
    if (!open) return;
    const stack = focusStack;
    if (stack !== undefined) {
      const dispose = stack.push({
        id: 'web:rename-column-modal',
        layer: FocusLayer.Modal,
        onKey(ev: FocusKeyEvent): boolean {
          if (ev.key === 'Escape' || ev.key === 'Esc') {
            onClose();
            return true;
          }
          if (
            ev.key === 'Enter' &&
            !ev.ctrlKey &&
            !ev.metaKey &&
            !ev.altKey
          ) {
            const active =
              typeof document !== 'undefined' ? document.activeElement : null;
            const onInputOrRoot =
              active === inputEl ||
              active === null ||
              (typeof document !== 'undefined' && active === document.body);
            if (onInputOrRoot) {
              if (canCommit) handleCommit();
              return true;
            }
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
    class="tt-rename-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class="tt-rename-dialog"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label={isEn ? 'Rename Column' : '重命名列'}
      onclick={(ev) => ev.stopPropagation()}
      onkeydown={handleDialogKeyDown}
    >
      <div class="tt-rename-header">
        <div class="tt-rename-title">
          <span class="tt-rename-title-icon">
            {@html renderIconSvg('table', 13)}
          </span>
          <span>{isEn ? 'Rename Column' : '重命名列'}</span>
        </div>
        <button
          type="button"
          class="tt-rename-close"
          aria-label={isEn ? 'Close' : '关闭'}
          onclick={onClose}
        >
          {@html renderIconSvg('x', 14)}
        </button>
      </div>

      <div class="tt-rename-body">
        <div class="tt-rename-source">
          <span class="tt-rename-label">{isEn ? 'Source column' : '源列'}</span>
          <span class="tt-rename-badge">{oldKey}</span>
        </div>

        <input
          bind:this={inputEl}
          class={['tt-rename-input', isEmpty && 'is-invalid']}
          type="text"
          data-tt-text-input="true"
          spellcheck="false"
          autocomplete="off"
          value={candidateKey}
          placeholder={isEn ? 'New column key' : '新的列键名'}
          aria-label={isEn ? 'New column key' : '新的列键名'}
          aria-invalid={isEmpty}
          oninput={handleInput}
          onkeydown={handleInputKeydown}
        />

        {#if isEmpty}
          <p class="tt-rename-error" role="alert">
            {isEn ? 'Column name cannot be empty' : '列名不能为空'}
          </p>
        {/if}

        {#if conflictCount > 0}
          <div class="tt-conflict">
            <div class="tt-conflict-warning" role="alert">
              <span class="tt-conflict-warning-icon">
                {@html renderIconSvg('alert', 11)}
              </span>
              <span>
                {isEn
                  ? `${conflictCount} row(s) already contain this key`
                  : `${conflictCount} 行已存在同名键`}
              </span>
            </div>

            <div
              class="tt-strategy-seg"
              role="radiogroup"
              aria-label={isEn ? 'Conflict strategy' : '冲突处理方式'}
            >
              <button
                type="button"
                class={['tt-strategy-btn', strategy === 'skip' && 'is-active']}
                role="radio"
                aria-checked={strategy === 'skip'}
                onclick={() => (strategy = 'skip')}
              >
                {isEn ? 'Skip' : '跳过'}
              </button>
              <button
                type="button"
                class={['tt-strategy-btn', strategy === 'overwrite' && 'is-active']}
                role="radio"
                aria-checked={strategy === 'overwrite'}
                onclick={() => (strategy = 'overwrite')}
              >
                {isEn ? 'Overwrite' : '覆盖'}
              </button>
              <button
                type="button"
                class={['tt-strategy-btn', strategy === 'keep-both' && 'is-active']}
                role="radio"
                aria-checked={strategy === 'keep-both'}
                onclick={() => (strategy = 'keep-both')}
              >
                {isEn ? 'Suffix' : '追加后缀'}
              </button>
            </div>

            <p class="tt-strategy-desc">{strategyDescription}</p>
          </div>
        {/if}
      </div>

      <div class="tt-rename-footer">
        <span class="tt-kbd-hint">Enter / Esc</span>
        <div class="tt-rename-footer-right">
          <button type="button" class="tt-btn" onclick={onClose}>
            {isEn ? 'Cancel' : '取消'}
          </button>
          <button
            type="button"
            class="tt-btn tt-btn--primary"
            disabled={!canCommit}
            onclick={handleCommit}
          >
            {isEn ? 'Rename' : '重命名'}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .tt-rename-backdrop {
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

  .tt-rename-dialog {
    display: flex;
    flex-direction: column;
    width: min(380px, calc(100vw - 24px));
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    box-shadow: none;
    font-family: var(--tt-font-sans);
    font-size: 11px;
  }

  .tt-rename-header {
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

  .tt-rename-title {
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

  .tt-rename-title-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--tt-fg-muted);
  }

  .tt-rename-title-icon :global(svg),
  .tt-rename-close :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-rename-close {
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

  .tt-rename-close:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-rename-close :global(svg) {
    width: 14px;
    height: 14px;
  }

  .tt-rename-close:focus-visible,
  .tt-strategy-btn:focus-visible,
  .tt-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-rename-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px;
    box-sizing: border-box;
  }

  .tt-rename-source {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .tt-rename-label {
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 14px;
    white-space: nowrap;
  }

  .tt-rename-badge {
    display: inline-block;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 1px 5px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
  }

  .tt-rename-input {
    display: block;
    width: 100%;
    height: 24px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 12px;
    line-height: 22px;
    outline: none;
    box-shadow: none;
  }

  .tt-rename-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-rename-input:focus {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-rename-input.is-invalid,
  .tt-rename-input.is-invalid:focus {
    border-color: var(--tt-hue-red-fg);
  }

  .tt-rename-error {
    margin: 0;
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    box-shadow: none;
  }

  .tt-conflict {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-amber-stroke);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-amber-bg);
  }

  .tt-conflict-warning {
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--tt-hue-amber-fg);
    font-size: 11px;
    line-height: 14px;
  }

  .tt-conflict-warning-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-hue-amber-fg);
  }

  .tt-conflict-warning-icon :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-strategy-seg {
    display: inline-flex;
    align-self: flex-start;
    align-items: stretch;
    height: 20px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
    overflow: hidden;
  }

  .tt-strategy-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 0 8px;
    border: 0;
    border-right: 1px solid var(--tt-border);
    border-radius: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-strategy-btn:last-child {
    border-right: 0;
  }

  .tt-strategy-btn:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-strategy-btn.is-active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-strategy-desc {
    margin: 0;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tt-rename-footer {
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

  .tt-rename-footer-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .tt-kbd-hint {
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 1;
    padding: 2px 4px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken);
  }

  .tt-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    padding: 0 9px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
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

  .tt-btn:disabled {
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }
</style>
