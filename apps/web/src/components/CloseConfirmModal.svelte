<script lang="ts">
  import { untrack } from 'svelte';
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import { renderIconSvg } from '@typetree/ui-shell';
  import type { PendingCloseConfirm } from '../json-workbench-state.js';

  interface Props {
    pending: PendingCloseConfirm | null;
    focusStack?: FocusStack;
    locale?: string;
    onSave: () => Promise<void> | void;
    onDiscard: () => void;
    onCancel: () => void;
  }

  let {
    pending,
    focusStack,
    locale,
    onSave,
    onDiscard,
    onCancel,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  let saving = $state(false);

  function handleBackdropClick(event: MouseEvent): void {
    if (saving) return;
    if (event.target === event.currentTarget) onCancel();
  }

  function handleDialogKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' && event.key !== 'Esc') {
      event.stopPropagation();
    }
  }

  async function handleSave(): Promise<void> {
    if (saving) return;
    saving = true;
    try {
      await onSave();
    } catch {
      // Keep the modal open if saving fails.
    } finally {
      saving = false;
    }
  }

  $effect(() => {
    if (pending === null) {
      saving = false;
    }
  });

  $effect(() => {
    if (pending === null) return;
    const stack = focusStack;
    if (stack !== undefined) {
      const dispose = stack.push({
        id: 'web:close-confirm-modal',
        layer: FocusLayer.Modal,
        onKey(ev: FocusKeyEvent): boolean {
          if (ev.key === 'Escape' || ev.key === 'Esc') {
            if (!saving) untrack(() => onCancel());
            return true;
          }
          return false;
        },
        onCancel: () => {
          if (!saving) untrack(() => onCancel());
        },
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
        if (!saving) untrack(() => onCancel());
      }
    };
    window.addEventListener('keydown', handleWindowKey);
    return () => {
      window.removeEventListener('keydown', handleWindowKey);
    };
  });
</script>

{#if pending !== null}
  <div
    class="tt-cc-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class="tt-cc-dialog"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label={isEn ? 'Unsaved Changes' : '未保存的更改'}
      onclick={(event) => event.stopPropagation()}
      onkeydown={handleDialogKeyDown}
    >
      <div class="tt-cc-header">
        <div class="tt-cc-title">
          <span class="tt-cc-title-icon" aria-hidden="true">
            {@html renderIconSvg('alert', 13)}
          </span>
          <span>{isEn ? 'Unsaved Changes' : '未保存的更改'}</span>
        </div>
        <button
          type="button"
          class="tt-cc-close"
          aria-label={isEn ? 'Close' : '关闭'}
          title={isEn ? 'Close' : '关闭'}
          disabled={saving}
          onclick={onCancel}
        >
          {@html renderIconSvg('x', 13)}
        </button>
      </div>

      <div class="tt-cc-body">
        <p class="tt-cc-prompt">
          {isEn
            ? pending.titles.length === 1
              ? 'The following file has unsaved changes. Save before closing?'
              : 'The following files have unsaved changes. Save before closing?'
            : pending.titles.length === 1
              ? '以下文件有未保存的更改，关闭前是否保存？'
              : '以下文件有未保存的更改，关闭前是否保存？'}
        </p>

        {#if pending.titles.length > 0}
          <div class="tt-cc-file-list tt-scrollbar">
            {#each pending.titles as title, index (title + ':' + index)}
              <span class="tt-cc-file-chip" title={title}>{title}</span>
            {/each}
          </div>
        {/if}
      </div>

      <div class="tt-cc-footer">
        <kbd class="tt-cc-kbd">Esc</kbd>
        <div class="tt-cc-actions">
          <button
            type="button"
            class="tt-cc-btn"
            disabled={saving}
            onclick={onCancel}
          >
            {isEn ? 'Cancel' : '取消'}
          </button>
          <button
            type="button"
            class="tt-cc-btn tt-cc-btn--danger"
            disabled={saving}
            onclick={onDiscard}
          >
            {isEn ? 'Discard' : '不保存'}
          </button>
          <button
            type="button"
            class="tt-cc-btn tt-cc-btn--primary"
            disabled={saving}
            onclick={() => void handleSave()}
          >
            {saving ? (isEn ? 'Saving…' : '保存中…') : isEn ? 'Save' : '保存'}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .tt-cc-backdrop {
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

  .tt-cc-dialog {
    display: flex;
    flex-direction: column;
    width: min(400px, calc(100vw - 24px));
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
    box-shadow: none;
  }

  .tt-cc-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    height: 28px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    font-size: 12px;
  }

  .tt-cc-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--tt-fg-bright);
    font-weight: 600;
  }

  .tt-cc-title-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: var(--tt-hue-amber-fg);
  }

  .tt-cc-title-icon :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-cc-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 22px;
    width: 22px;
    height: 22px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-cc-close:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-cc-close:disabled {
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }

  .tt-cc-close:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-cc-close :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
  }

  .tt-cc-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 0;
    padding: 12px 10px;
    box-sizing: border-box;
  }

  .tt-cc-prompt {
    margin: 0;
    color: var(--tt-fg);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-cc-file-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-height: 112px;
    overflow-y: auto;
    overflow-x: hidden;
    box-sizing: border-box;
  }

  .tt-cc-file-chip {
    display: block;
    padding: 2px 6px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-cc-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    height: 34px;
    padding: 0 8px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
  }

  .tt-cc-kbd {
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 1;
    white-space: nowrap;
  }

  .tt-cc-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .tt-cc-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 22px;
    padding: 0 9px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg);
    font-family: inherit;
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    box-shadow: none;
  }

  .tt-cc-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-cc-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-cc-btn--danger {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-cc-btn--danger:hover:not(:disabled) {
    background: var(--tt-hue-red-fill);
    border-color: var(--tt-hue-red-fg);
    color: var(--tt-fg-bright);
  }

  .tt-cc-btn--primary {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-cc-btn--primary:hover:not(:disabled) {
    background: var(--tt-bg-active);
    border-color: var(--tt-selection);
    color: var(--tt-fg-bright);
  }

  .tt-cc-btn:disabled {
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-disabled);
    cursor: not-allowed;
  }
</style>
