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
  import type { CommanderItem, ModalRequest } from '../contracts.js';
  import { TtCodeEditorElement } from '../elements/tt-code-editor.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import DiffModal from './DiffModal.svelte';
  import {
    filterCommanderItems,
    fuzzyScore,
    splitHighlightSegments,
  } from './fuzzy.js';

  interface Props {
    request: ModalRequest | null;
    focusStack: FocusStack;
    shortcuts?: readonly ShortcutEntry[];
    locale?: string;
    onClose?: () => void;
  }

  let { request, focusStack, shortcuts, locale, onClose }: Props = $props();

  const isZh = $derived(locale !== undefined && locale.toLowerCase().startsWith('zh'));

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

  const DEFAULT_SHORTCUTS_ZH: readonly ShortcutEntry[] = [
    { keys: '↑ / ↓', description: '在兄弟节点间移动选择', group: '导航' },
    { keys: '← / →', description: '折叠、展开或移动到父节点', group: '导航' },
    { keys: 'Ctrl/⌘ K', description: '打开命令面板', group: '导航' },
    { keys: 'Ctrl/⌘ F', description: '搜索键和值', group: '导航' },
    { keys: 'Enter', description: '编辑选中的值', group: '编辑' },
    { keys: 'Tab / Shift+Tab', description: '提交并移到下一个值', group: '编辑' },
    { keys: 'Ctrl/⌘ Z', description: '撤销', group: '编辑' },
    { keys: 'Ctrl/⌘ Shift+Z', description: '重做', group: '编辑' },
    { keys: 'Ctrl/⌘ B', description: '切换侧边栏', group: '布局' },
    { keys: 'Ctrl/⌘ J', description: '切换底部时间线', group: '布局' },
    { keys: 'Ctrl/⌘ \\', description: '切换分屏视图', group: '布局' },
    { keys: 'Shift+F10', description: '为选中项打开上下文菜单', group: '浮层' },
    { keys: '?', description: '显示键盘快捷键', group: '浮层' },
    { keys: 'Escape', description: '关闭活动浮层或菜单', group: '浮层' },
  ];

  type ShortcutRow =
    | { readonly kind: 'group'; readonly label: string }
    | {
        readonly kind: 'entry';
        readonly entry: ShortcutEntry;
        readonly ranges: readonly [number, number][];
        readonly keyRanges: readonly [number, number][];
      };

  let pasteText = $state(untrack(() => request?.initialText ?? ''));
  let codeText = $state(
    untrack(() =>
      request?.kind === 'code' ? (request.initialText ?? '') : '',
    ),
  );
  let inputText = $state(
    untrack(() =>
      request?.kind === 'input' ? (request.initialText ?? '') : '',
    ),
  );
  let shortcutQuery = $state('');
  let customHostEl: HTMLDivElement | undefined = $state();
  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let codeHostEl: HTMLDivElement | undefined = $state();
  let codeEditorEl = $state<TtCodeEditorElement | undefined>();
  let inputEl: HTMLInputElement | undefined = $state();
  let shortcutInputEl: HTMLInputElement | undefined = $state();

  let settled = false;

  const effectiveShortcuts = $derived(
    shortcuts ?? (isZh ? DEFAULT_SHORTCUTS_ZH : DEFAULT_SHORTCUTS),
  );

  const shortcutCommanderItems = $derived.by((): readonly CommanderItem[] =>
    effectiveShortcuts.map((entry, index) => ({
      id: `shortcut:${index}`,
      label: entry.description,
      category: entry.group,
      keywords: [entry.keys],
    })),
  );

  const shortcutEntriesById = $derived.by((): ReadonlyMap<string, ShortcutEntry> => {
    const map = new Map<string, ShortcutEntry>();
    for (let index = 0; index < effectiveShortcuts.length; index++) {
      const entry = effectiveShortcuts[index];
      if (entry !== undefined) {
        map.set(`shortcut:${index}`, entry);
      }
    }
    return map;
  });

  const shortcutRows = $derived.by((): ShortcutRow[] => {
    const matches = filterCommanderItems(shortcutCommanderItems, shortcutQuery);
    const rows: ShortcutRow[] = [];
    let lastGroup: string | undefined;
    const trimmedQuery = shortcutQuery.trim();
    for (const match of matches) {
      const entry = shortcutEntriesById.get(match.item.id);
      if (entry === undefined) continue;
      if (entry.group !== undefined && entry.group !== lastGroup) {
        rows.push({ kind: 'group', label: entry.group });
        lastGroup = entry.group;
      } else if (entry.group === undefined) {
        lastGroup = undefined;
      }
      const keyRanges: readonly [number, number][] =
        trimmedQuery.length > 0
          ? fuzzyScore(trimmedQuery, entry.keys).ranges
          : [];
      rows.push({
        kind: 'entry',
        entry,
        ranges: match.ranges,
        keyRanges,
      });
    }
    return rows;
  });

  const codeError = $derived.by((): string | null => {
    const req = request;
    if (req === null || req.kind !== 'code' || req.validate === undefined) {
      return null;
    }
    return req.validate(codeText);
  });

  const inputError = $derived.by((): string | null => {
    const req = request;
    if (req === null || req.kind !== 'input' || req.validate === undefined) {
      return null;
    }
    return req.validate(inputText);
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

  function defaultModalWidth(kind: ModalRequest['kind']): number {
    switch (kind) {
      case 'diff':
        return 760;
      case 'code':
        return 620;
      case 'shortcuts':
        return 520;
      default:
        return 480;
    }
  }

  const dialogStyle = $derived.by(() => {
    const req = request;
    if (req === null) return '';
    const raw = req.width;
    const width =
      raw !== undefined && Number.isFinite(raw) && raw > 0
        ? raw
        : defaultModalWidth(req.kind);
    return `width: min(${width}px, calc(100vw - 24px))`;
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
    if (req.kind === 'code') {
      if ((ev.ctrlKey === true || ev.metaKey === true) && ev.key === 'Enter') {
        if (codeError === null) handleConfirm(codeText);
        return true;
      }
      return false;
    }
    if (req.kind === 'input') {
      if (ev.key === 'Enter') {
        if (inputError === null) handleConfirm(inputText);
        return true;
      }
      return false;
    }
    if (req.kind === 'shortcuts') {
      return false;
    }
    if (req.kind === 'confirm') {
      if (ev.key === 'Enter') {
        handleConfirm();
      }
      return true;
    }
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
    } else if (req.kind === 'code') {
      codeText = req.initialText ?? '';
    } else if (req.kind === 'input') {
      inputText = req.initialText ?? '';
    } else if (req.kind === 'shortcuts') {
      shortcutQuery = '';
    }
    const dispose = focusStack.push({
      id: `ui-shell:modal:${req.id}`,
      layer: FocusLayer.Modal ?? FocusLayer.Overlay,
      onKey: handleKey,
      onCancel: handleCancel,
    });
    return () => {
      dispose();
    };
  });

  // Auto-focus paste, input, and shortcut filter fields.
  $effect(() => {
    const req = request;
    if (req === null) return;
    if (req.kind === 'paste') {
      queueMicrotask(() => {
        textareaEl?.focus();
        textareaEl?.select();
      });
    } else if (req.kind === 'input') {
      queueMicrotask(() => {
        inputEl?.focus();
      });
    } else if (req.kind === 'shortcuts') {
      const schedule =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame
          : (cb: () => void) => setTimeout(cb, 0);
      schedule(() => {
        if (request !== req) return;
        shortcutQuery = '';
        if (shortcutInputEl != null) {
          shortcutInputEl.value = '';
          shortcutInputEl.focus();
        }
      });
    }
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

  function ensureCodeEditorRegistered(): boolean {
    if (typeof customElements === 'undefined') return false;
    if (customElements.get('tt-code-editor') !== undefined) return true;
    try {
      customElements.define('tt-code-editor', TtCodeEditorElement);
    } catch {
      // Another registration may have won the race.
    }
    return customElements.get('tt-code-editor') !== undefined;
  }

  // Mount the code editor element into its host container.
  $effect(() => {
    const req = request;
    const host = codeHostEl;
    if (req === null || req.kind !== 'code' || host === undefined) return;
    if (typeof document === 'undefined') return;
    if (!ensureCodeEditorRegistered()) return;

    const editor = document.createElement('tt-code-editor') as TtCodeEditorElement;
    editor.setAttribute('aria-label', req.title);
    editor.value = untrack(() => codeText);
    editor.language = req.language ?? 'plain';
    editor.placeholder = req.placeholder ?? '';
    editor.validate = req.validate ?? null;
    editor.readOnly = false;

    const onInput = (): void => {
      codeText = editor.value;
    };
    const onSubmit = (event: Event): void => {
      const detail = (event as CustomEvent<{ readonly value?: string }>).detail;
      const value =
        detail !== undefined && typeof detail.value === 'string'
          ? detail.value
          : editor.value;
      if (codeText !== value) {
        codeText = value;
      }
      const validation = req.validate ? req.validate(value) : null;
      if (validation === null) {
        handleConfirm(value);
      }
    };

    editor.addEventListener('input', onInput);
    editor.addEventListener('tt-submit', onSubmit);
    host.replaceChildren(editor);
    codeEditorEl = editor;
    queueMicrotask(() => {
      if (editor.isConnected) editor.focus();
    });

    return () => {
      editor.removeEventListener('input', onInput);
      editor.removeEventListener('tt-submit', onSubmit);
      if (codeEditorEl === editor) {
        codeEditorEl = undefined;
      }
      if (editor.parentElement === host) {
        host.replaceChildren();
      }
    };
  });

  // Keep the mounted code editor properties in sync with modal state.
  $effect(() => {
    const req = request;
    const editor = codeEditorEl;
    if (req === null || req.kind !== 'code' || editor === undefined) return;
    const value = codeText;
    if (editor.value !== value) {
      editor.value = value;
    }
    editor.language = req.language ?? 'plain';
    editor.placeholder = req.placeholder ?? '';
    editor.error = codeError;
    editor.validate = req.validate ?? null;
    editor.setAttribute('aria-label', req.title);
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
      class="tt-modal-dialog"
      style={dialogStyle}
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
          aria-label={isZh ? '关闭' : 'Close'}
          title={isZh ? '关闭' : 'Close'}
          onclick={handleCancel}
        >
          {@html renderIconSvg('x', 12)}
        </button>
      </div>

      <div class={`tt-modal-body tt-scrollbar${request.kind === 'diff' ? ' tt-modal-body--flush' : ''}`}>
        {#if request.kind === 'paste'}
          {#if request.message}
            <div class="tt-modal-message tt-modal-message--hint">
              {request.message}
            </div>
          {/if}
          <textarea
            class="tt-modal-textarea"
            data-tt-text-input="true"
            bind:this={textareaEl}
            bind:value={pasteText}
            spellcheck="false"
            aria-label={request.title}
          ></textarea>
        {:else if request.kind === 'shortcuts'}
          <div class="tt-shortcut-search">
            <span class="tt-shortcut-search-icon" aria-hidden="true">
              {@html renderIconSvg('search', 12)}
            </span>
            <input
              class="tt-shortcut-search-input"
              type="text"
              data-tt-text-input="true"
              bind:this={shortcutInputEl}
              bind:value={shortcutQuery}
              spellcheck="false"
              autocomplete="off"
              placeholder={isZh ? '筛选快捷键…' : 'Filter shortcuts…'}
              aria-label={isZh ? '筛选快捷键' : 'Filter shortcuts'}
            />
          </div>
          {#if shortcutRows.length === 0}
            <div class="tt-shortcut-empty">{isZh ? '没有匹配的快捷键' : 'No matching shortcuts'}</div>
          {:else}
            <div class="tt-shortcut-grid" role="list">
              {#each shortcutRows as row}
                {#if row.kind === 'group'}
                  <div class="tt-shortcut-group" role="presentation">{row.label}</div>
                {:else}
                  <div class="tt-shortcut-row" role="listitem">
                    <span class="tt-shortcut-desc">
                      <span class="tt-shortcut-desc-label">
                        {#each splitHighlightSegments(row.entry.description, row.ranges) as segment}
                          {#if segment.matched}
                            <mark class="tt-shortcut-hl">{segment.text}</mark>
                          {:else}
                            {segment.text}
                          {/if}
                        {/each}
                      </span>
                    </span>
                    <kbd class="tt-shortcut-keys">
                      <span class="tt-shortcut-keys-label">
                        {#each splitHighlightSegments(row.entry.keys, row.keyRanges) as segment}
                          {#if segment.matched}
                            <mark class="tt-shortcut-hl">{segment.text}</mark>
                          {:else}
                            {segment.text}
                          {/if}
                        {/each}
                      </span>
                    </kbd>
                  </div>
                {/if}
              {/each}
            </div>
          {/if}
        {:else if request.kind === 'confirm'}
          <div class="tt-modal-message">{request.message ?? ''}</div>
        {:else if request.kind === 'code'}
          {#if request.message}
            <div class="tt-modal-message tt-modal-message--hint">
              {request.message}
            </div>
          {/if}
          <div class="tt-modal-code-host" bind:this={codeHostEl}></div>
        {:else if request.kind === 'input'}
          {#if request.message}
            <div class="tt-modal-message tt-modal-message--hint">
              {request.message}
            </div>
          {/if}
          <input
            class={`tt-modal-input${inputError !== null ? ' tt-modal-input--invalid' : ''}`}
            type="text"
            data-tt-text-input="true"
            bind:this={inputEl}
            bind:value={inputText}
            spellcheck="false"
            autocomplete="off"
            placeholder={request.placeholder ?? ''}
            aria-label={request.title}
            aria-invalid={inputError !== null ? 'true' : undefined}
            onkeydown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                ev.stopPropagation();
                if (inputError === null) handleConfirm(inputText);
              }
            }}
          />
          {#if inputError !== null}
            <div class="tt-modal-error" role="alert">{inputError}</div>
          {/if}
        {:else if request.kind === 'diff'}
          <DiffModal
            before={request.diffBefore ?? ''}
            after={request.diffAfter ?? ''}
            fileName={request.diffFileName}
            summaryTags={request.diffSummaryTags}
            confirmLabel={request.confirmLabel}
            revertLabel={request.extraLabel}
            cancelLabel={request.cancelLabel}
            embedded={true}
            {locale}
            onSave={() => handleConfirm(request.diffAfter)}
            onRevert={request.onExtra ? handleExtra : undefined}
            onCancel={handleCancel}
          />
        {:else}
          <div class="tt-modal-custom-host" bind:this={customHostEl}></div>
        {/if}
      </div>

      {#if request.kind === 'paste'}
        <div class="tt-modal-footer">
          <kbd class="tt-modal-hint">Ctrl/⌘ + Enter</kbd>
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? (isZh ? '取消' : 'Cancel')}
          </button>
          <button
            type="button"
            class="tt-modal-btn tt-modal-btn--primary"
            onclick={() => handleConfirm(pasteText)}
          >
            {request.confirmLabel ?? (isZh ? '确认' : 'Confirm')}
          </button>
        </div>
      {:else if request.kind === 'shortcuts'}
        <div class="tt-modal-footer">
          <kbd class="tt-modal-hint">Escape</kbd>
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? request.confirmLabel ?? (isZh ? '关闭' : 'Close')}
          </button>
        </div>
      {:else if request.kind === 'confirm'}
        <div class="tt-modal-footer">
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? (isZh ? '取消' : 'Cancel')}
          </button>
          {#if request.extraLabel || request.onExtra}
            <button
              type="button"
              class="tt-modal-btn"
              onclick={handleExtra}
            >
              {request.extraLabel ?? (isZh ? '更多' : 'More')}
            </button>
          {/if}
          <button
            type="button"
            class="tt-modal-btn tt-modal-btn--primary"
            onclick={() => handleConfirm()}
          >
            {request.confirmLabel ?? (isZh ? '确认' : 'Confirm')}
          </button>
        </div>
      {:else if request.kind === 'code'}
        <div class="tt-modal-footer">
          <kbd class="tt-modal-hint">Ctrl/⌘ + Enter</kbd>
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? (isZh ? '取消' : 'Cancel')}
          </button>
          <button
            type="button"
            class="tt-modal-btn tt-modal-btn--primary"
            disabled={codeError !== null}
            onclick={() => handleConfirm(codeText)}
          >
            {request.confirmLabel ?? (isZh ? '确认' : 'Confirm')}
          </button>
        </div>
      {:else if request.kind === 'input'}
        <div class="tt-modal-footer">
          <kbd class="tt-modal-hint">Enter</kbd>
          <button
            type="button"
            class="tt-modal-btn"
            onclick={handleCancel}
          >
            {request.cancelLabel ?? (isZh ? '取消' : 'Cancel')}
          </button>
          <button
            type="button"
            class="tt-modal-btn tt-modal-btn--primary"
            disabled={inputError !== null}
            onclick={() => handleConfirm(inputText)}
          >
            {request.confirmLabel ?? (isZh ? '确认' : 'Confirm')}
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
              {request.cancelLabel ?? (isZh ? '取消' : 'Cancel')}
            </button>
          {/if}
          {#if request.extraLabel || request.onExtra}
            <button
              type="button"
              class="tt-modal-btn"
              onclick={handleExtra}
            >
              {request.extraLabel ?? (isZh ? '更多' : 'More')}
            </button>
          {/if}
          {#if request.confirmLabel || request.onConfirm}
            <button
              type="button"
              class="tt-modal-btn tt-modal-btn--primary"
              onclick={() => handleConfirm()}
            >
              {request.confirmLabel ?? (isZh ? '确认' : 'Confirm')}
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
    z-index: var(--tt-z-modal, 960);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    box-sizing: border-box;
    background: var(--tt-backdrop-dim, oklch(0 0 0 / 0.35));
  }

  .tt-modal-dialog {
    display: flex;
    flex-direction: column;
    width: min(480px, calc(100vw - 24px));
    max-height: min(78vh, 560px);
    overflow: hidden;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    box-shadow: none;
    font-family: var(--tt-font-sans);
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
    border-bottom: 1px solid var(--tt-border);
    font-size: 12px;
  }

  .tt-modal-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    color: var(--tt-fg-bright);
  }

  .tt-modal-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-modal-close:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-modal-close :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-modal-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 8px;
    box-sizing: border-box;
  }

  .tt-modal-body--flush {
    padding: 0;
  }

  .tt-modal-textarea {
    display: block;
    width: 100%;
    min-height: 132px;
    max-height: 42vh;
    padding: 6px 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 12px;
    line-height: 18px;
    resize: vertical;
    outline: none;
    box-shadow: none;
  }

  .tt-modal-textarea:focus {
    border-color: var(--tt-selection);
  }

  .tt-modal-input {
    display: block;
    width: 100%;
    height: 24px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono);
    font-size: 12px;
    line-height: 22px;
    outline: none;
    box-shadow: none;
  }

  .tt-modal-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-modal-input:focus {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-modal-input--invalid,
  .tt-modal-input--invalid:focus {
    border-color: var(--tt-hue-red-fg);
  }

  .tt-modal-error {
    margin-top: 4px;
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 14px;
    box-shadow: none;
  }

  .tt-modal-code-host {
    min-height: 160px;
  }

  .tt-modal-message {
    padding: 2px 0;
    white-space: pre-wrap;
    font-size: 12px;
    line-height: 18px;
    color: var(--tt-fg);
  }

  .tt-modal-message--hint {
    padding: 0 0 6px;
    font-size: 11px;
    line-height: 16px;
    color: var(--tt-fg-muted);
  }

  .tt-modal-custom-host {
    min-height: 24px;
  }

  .tt-shortcut-search {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    margin-bottom: 6px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-sunken);
    box-shadow: none;
  }

  .tt-shortcut-search:focus-within {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .tt-shortcut-search-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    flex: 0 0 12px;
    color: var(--tt-fg-muted);
  }

  .tt-shortcut-search-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-shortcut-search-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 24px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    line-height: 24px;
    outline: none;
    box-shadow: none;
  }

  .tt-shortcut-search-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .tt-shortcut-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 30px;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    line-height: 18px;
    box-shadow: none;
  }

  .tt-shortcut-grid {
    display: flex;
    flex-direction: column;
    gap: 1px;
    background: var(--tt-border);
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 0px);
    overflow: hidden;
    box-shadow: none;
  }

  .tt-shortcut-group {
    display: flex;
    align-items: center;
    height: 20px;
    padding: 0 8px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .tt-shortcut-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 124px;
    gap: 1px;
    background: var(--tt-border);
  }

  .tt-shortcut-desc {
    display: flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    box-sizing: border-box;
    overflow: hidden;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-size: 12px;
    line-height: 22px;
  }

  .tt-shortcut-desc-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
    background: var(--tt-bg-elevated);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 11px;
    line-height: 22px;
    white-space: nowrap;
  }

  .tt-shortcut-keys-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-shortcut-hl {
    margin: 0;
    padding: 0;
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-search-highlight);
    color: var(--tt-fg-bright);
    font-weight: 600;
    box-shadow: none;
  }

  .tt-modal-footer {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    padding: 5px 8px;
    box-sizing: border-box;
    border-top: 1px solid var(--tt-border);
  }

  .tt-modal-hint {
    display: inline-flex;
    align-items: center;
    height: 18px;
    margin-right: auto;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono);
    font-size: 10px;
    line-height: 16px;
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
    cursor: default;
  }

  .tt-modal-btn {
    height: 22px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    line-height: 20px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-modal-btn:hover:not(:disabled) {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-modal-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .tt-modal-btn--primary {
    border-color: var(--tt-selection);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }
</style>
