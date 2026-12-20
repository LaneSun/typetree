<script module lang="ts">
  export interface ShortcutEntry {
    readonly keys: string;
    readonly description: string;
    readonly group?: string;
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import type { ModalRequest } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    request: ModalRequest | null;
    focusStack: FocusStack;
    shortcuts?: readonly ShortcutEntry[];
    onClose?: () => void;
  }

  let { request, focusStack, shortcuts, onClose }: Props = $props();

  const DEFAULT_SHORTCUTS: readonly ShortcutEntry[] = [
    { keys: '↑ / ↓', description: 'Move selection between siblings', group: 'Navigation' },
    { keys: '← / →', description: 'Collapse, expand or move to parent', group: 'Navigation' },
    { keys: 'Ctrl/⌘ K', description: 'Open command palette', group: 'Navigation' },
    { keys: 'Ctrl/⌘ F', description: 'Search keys and values', group: 'Navigation' },
    { keys: 'Enter', description: 'Edit selected value', group: 'Editing' },
    { keys: 'Tab / Shift+Tab', description: 'Commit and move to next value', group: 'Editing' },
    { keys: 'Ctrl/⌘ Z', description: 'Undo', group: 'Editing' },
    { keys: 'Ctrl/⌘ Shift+Z', description: 'Redo', group: 'Editing' },
    { keys: 'Ctrl/⌘ B', description: 'Toggle sidebar', group: 'Layout' },
    { keys: 'Ctrl/⌘ J', description: 'Toggle bottom timeline', group: 'Layout' },
    { keys: 'Ctrl/⌘ \\', description: 'Toggle split view', group: 'Layout' },
    { keys: 'Shift+F10', description: 'Open context menu for selection', group: 'Overlays' },
    { keys: '?', description: 'Show keyboard shortcuts', group: 'Overlays' },
    { keys: 'Escape', description: 'Close active overlay or menu', group: 'Overlays' },
  ];

  type ShortcutRow =
    | { readonly kind: 'group'; readonly label: string }
    | { readonly kind: 'entry'; readonly entry: ShortcutEntry };

  let pasteText = $state(untrack(() => request?.initialText ?? ''));
  let customHostEl: HTMLDivElement | undefined = $state();
  let textareaEl: HTMLTextAreaElement | undefined = $state();

  let settled = false;

  const effectiveShortcuts = $derived(shortcuts ?? DEFAULT_SHORTCUTS);

  const shortcutRows = $derived.by((): ShortcutRow[] => {
    const rows: ShortcutRow[] = [];
    let lastGroup: string | undefined;
    for (const entry of effectiveShortcuts) {
      if (entry.group !== undefined && entry.group !== lastGroup) {
        rows.push({ kind: 'group', label: entry.group });
        lastGroup = entry.group;
      } else if (entry.group === undefined) {
        lastGroup = undefined;
      }
      rows.push({ kind: 'entry', entry });
    }
    return rows;
  });

  const showCustomFooter = $derived.by(() => {
    const req = request;
    if (req === null) return false;
    return Boolean(
      req.confirmLabel ||
        req.cancelLabel ||
        req.extraLabel ||
        req.onConfirm ||
        req.onExtra,
    );
  });

  function settle(action: 'confirm' | 'extra' | 'cancel', payload?: string): void {
    if (settled) return;
    settled = true;
    const req = request;
    if (req === null) return;
    // Always notify the host before invoking request-level callbacks.
    onClose?.();
    if (action === 'confirm') {
      req.onConfirm?.(payload);
    } else if (action === 'extra') {
      req.onExtra?.();
    } else {
      req.onCancel?.();
    }
  }

  function handleConfirm(payload?: string): void {
    settle('confirm', payload);
  }

  function handleExtra(): void {
    settle('extra');
  }

  function handleCancel(): void {
    settle('cancel');
  }

  function handleKey(ev: FocusKeyEvent): boolean {
    const req = request;
    if (req === null) return true;
    if (ev.key === 'Escape') {
      handleCancel();
      return true;
    }
    if (req.kind === 'paste') {
      if ((ev.ctrlKey === true || ev.metaKey === true) && ev.key === 'Enter') {
        handleConfirm(pasteText);
        return true;
      }
      return false;
    }
    if (req.kind === 'shortcuts') {
      if (ev.key === 'Enter') {
        handleCancel();
      }
      return true;
    }
    if (req.kind === 'confirm') {
      if (ev.key === 'Enter') {
        handleConfirm();
      }
      return true;
    }
    // custom: let plugin inputs receive their keys normally
    return false;
  }

  // Per-request lifecycle: reset state and register focus frame.
  $effect(() => {
    const req = request;
    if (req === null) {
      settled = true;
      return;
    }
    settled = false;
    if (req.kind === 'paste') {
      pasteText = req.initialText ?? '';
    }
    const dispose = focusStack.push({
      id: `ui-shell:modal:${req.id}`,
      layer: FocusLayer.Overlay,
      onKey: handleKey,
      onCancel: handleCancel,
    });
    return () => {
      dispose();
    };
  });

  // Auto-focus paste textarea.
  $effect(() => {
    const req = request;
    if (req === null || req.kind !== 'paste') return;
    queueMicrotask(() => {
      textareaEl?.focus();
      textareaEl?.select();
    });
  });

  // Mount plugin content for custom modals and clean it up on teardown.
  $effect(() => {
    const req = request;
    if (req === null || req.kind !== 'custom') return;
    const host = customHostEl;
    if (host === undefined) return;
    const disposer = req.mountContent?.(host);
    return () => {
      if (typeof disposer === 'function') disposer();
      host.replaceChildren();
    };
  });

  function handleBackdropClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) handleCancel();
  }
</script>

{#if request !== null}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="tt-modal-backdrop"
    role="presentation"
    onclick={handleBackdropClick}
  >
    <div
      class={`tt-modal-dialog${request.kind === 'shortcuts' ? ' tt-modal-dialog--shortcuts' : ''}`}
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label={request.title}
      onclick={(ev) => ev.stopPropagation()}
    >
      <div class="tt-modal-header">
        <span class="tt-modal-title">{request.title}</span>
        <button
          type="button"
          class="tt-modal-close"
          aria-label="Close"
          onclick={handleCancel}
        >
          {@html renderIconSvg('x', 14)}
        </button>
      </div>

      <div class="tt-modal-body tt-scrollbar">
        {#if request.kind === 'paste'}
          {#if request.message}
            <div class="tt-modal-message tt-modal-message--hint">
              {request.message}
            </div>
          {/if}
          <textarea
            class="tt-modal-textarea"
            bind:this={textareaEl}
            bind:value={pasteText}
            spellcheck="false"
            aria-label={request.title}
          ></textarea>
        {:else if request.kind === 'shortcuts'}
          <div class="tt-shortcut-grid" role="list">
            {#each shortcutRows as row}
              {#if row.kind === 'group'}
                <div class="tt-shortcut-group" role="presentation">{row.label}</div>
              {:else}
                <div class="tt-shortcut-row" role="listitem">
                  <span class="tt-shortcut-desc">{row.entry.description}</span>
                  <kbd class="tt-shortcut-keys">{row.entry.keys}</kbd>
                </div>
              {/if}
            {/each}
          </div>
        {:else if request.kind === 'confirm'}
          <div class="tt-modal-message">{request.message ?? ''}</div>
        {:else}
          <div class="tt-modal-custom-host" bind:this={customHostEl}></div>
        {/if}
      </div>

      {#if request.kind === 'paste'}
        <div class="tt-modal-footer">
          <span class="tt-modal-hint">Ctrl/⌘ + Enter</span>
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? 'Cancel'}
          </button>
          <button
            type="button"
            class="tt-modal-btn tt-modal-btn--primary"
            onclick={() => handleConfirm(pasteText)}
          >
            {request.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      {:else if request.kind === 'shortcuts'}
        <div class="tt-modal-footer">
          <span class="tt-modal-hint">Escape</span>
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? request.confirmLabel ?? 'Close'}
          </button>
        </div>
      {:else if request.kind === 'confirm'}
        <div class="tt-modal-footer">
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? 'Cancel'}
          </button>
          {#if request.extraLabel || request.onExtra}
            <button
              type="button"
              class="tt-modal-btn"
              onclick={handleExtra}
            >
              {request.extraLabel ?? 'More'}
            </button>
          {/if}
          <button
            type="button"
            class="tt-modal-btn tt-modal-btn--primary"
            onclick={() => handleConfirm()}
          >
            {request.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      {:else if request.kind === 'custom' && showCustomFooter}
        <div class="tt-modal-footer">
          {#if request.cancelLabel || request.onConfirm}
            <button
              type="button"
              class="tt-modal-btn"
              onclick={handleCancel}
            >
              {request.cancelLabel ?? 'Cancel'}
            </button>
          {/if}
          {#if request.extraLabel || request.onExtra}
            <button
              type="button"
              class="tt-modal-btn"
              onclick={handleExtra}
            >
              {request.extraLabel ?? 'More'}
            </button>
          {/if}
          {#if request.confirmLabel || request.onConfirm}
            <button
              type="button"
              class="tt-modal-btn tt-modal-btn--primary"
              onclick={() => handleConfirm()}
            >
              {request.confirmLabel ?? 'Confirm'}
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .tt-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 960;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    box-sizing: border-box;
    background: oklch(0 0 0 / 0.32);
  }

  .tt-modal-dialog {
    display: flex;
    flex-direction: column;
    width: min(480px, calc(100vw - 24px));
    max-height: min(78vh, 560px);
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg, oklch(0.82 0.008 250));
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
  }

  .tt-modal-dialog--shortcuts {
    width: min(520px, calc(100vw - 24px));
  }

  .tt-modal-header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 28px;
    padding: 0 4px 0 8px;
    box-sizing: border-box;
    border-bottom: 1px solid var(--tt-border, oklch(0.30 0.01 250));
    font-size: 12px;
  }

  .tt-modal-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
  }

  .tt-modal-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    cursor: pointer;
    box-shadow: none;
  }

  .tt-modal-close:hover {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
  }

  .tt-modal-close :global(svg) {
    display: block;
    width: 14px;
    height: 14px;
  }

  .tt-modal-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 8px;
    box-sizing: border-box;
  }

  .tt-modal-textarea {
    display: block;
    width: 100%;
    min-height: 132px;
    max-height: 42vh;
    padding: 6px 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-sunken, oklch(0.19 0.008 250));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
    font-family: var(--tt-font-mono, monospace);
    font-size: 12px;
    line-height: 18px;
    resize: vertical;
    outline: none;
    box-shadow: none;
  }

  .tt-modal-textarea:focus {
    border-color: var(--tt-selection, oklch(0.68 0.16 240));
  }

  .tt-modal-message {
    padding: 2px 0;
    white-space: pre-wrap;
    font-size: 12px;
    line-height: 18px;
    color: var(--tt-fg, oklch(0.82 0.008 250));
  }

  .tt-modal-message--hint {
    padding: 0 0 6px;
    font-size: 11px;
    line-height: 16px;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
  }

  .tt-modal-custom-host {
    min-height: 24px;
  }

  .tt-shortcut-grid {
    display: flex;
    flex-direction: column;
    gap: 1px;
    background: var(--tt-border, oklch(0.30 0.01 250));
    border: 1px solid var(--tt-border, oklch(0.30 0.01 250));
    border-radius: var(--tt-radius, 2px);
    overflow: hidden;
    box-shadow: none;
  }

  .tt-shortcut-group {
    display: flex;
    align-items: center;
    height: 20px;
    padding: 0 8px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken, oklch(0.19 0.008 250));
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-shortcut-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 124px;
    gap: 1px;
    background: var(--tt-border, oklch(0.30 0.01 250));
  }

  .tt-shortcut-desc {
    display: flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    box-sizing: border-box;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg, oklch(0.82 0.008 250));
    font-size: 12px;
    line-height: 22px;
  }

  .tt-shortcut-keys {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    height: 22px;
    margin: 0;
    padding: 0 8px;
    box-sizing: border-box;
    border: 0;
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    font-family: var(--tt-font-mono, monospace);
    font-size: 11px;
    line-height: 22px;
    white-space: nowrap;
  }

  .tt-modal-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    padding: 5px 8px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border, oklch(0.30 0.01 250));
  }

  .tt-modal-hint {
    margin-right: auto;
    color: var(--tt-fg-muted, oklch(0.65 0.006 250));
    font-family: var(--tt-font-mono, monospace);
    font-size: 11px;
    white-space: nowrap;
  }

  .tt-modal-btn {
    height: 22px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong, oklch(0.36 0.01 250));
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated, oklch(0.22 0.008 250));
    color: var(--tt-fg, oklch(0.82 0.008 250));
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: 12px;
    line-height: 20px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-modal-btn:hover {
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
  }

  .tt-modal-btn--primary {
    border-color: var(--tt-selection, oklch(0.68 0.16 240));
    background: var(--tt-selection-fill, oklch(0.62 0.16 240 / 0.22));
    color: var(--tt-fg-bright, oklch(0.94 0.006 250));
  }
</style>
