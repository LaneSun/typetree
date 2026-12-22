<script module lang="ts">
  export type FindReplaceMode = 'text' | 'regex' | 'jsonpath';
  export type FindReplaceScope = 'all' | 'keys' | 'values';
</script>

<script lang="ts">
  import { FocusLayer, type FocusStack } from '@typetree/core';
  import { renderIconSvg } from '@typetree/ui-shell';

  interface Props {
    open: boolean;
    replaceOpen: boolean;
    query: string;
    replacement: string;
    mode: 'text' | 'regex' | 'jsonpath';
    scope: 'all' | 'keys' | 'values';
    caseSensitive: boolean;
    preserveType: boolean;
    matchCount: number;
    activeIndex: number;
    error: string | null;
    truncated?: boolean;
    isRawMode?: boolean;
    focusStack?: FocusStack;
    locale?: string;
    onQueryChange: (q: string) => void;
    onReplacementChange: (r: string) => void;
    onModeChange: (m: 'text' | 'regex' | 'jsonpath') => void;
    onScopeChange: (s: 'all' | 'keys' | 'values') => void;
    onCaseSensitiveChange: (v: boolean) => void;
    onPreserveTypeChange: (v: boolean) => void;
    onToggleReplace: () => void;
    onStep: (delta: 1 | -1) => void;
    onReplaceOne: () => void;
    onReplaceAll: () => void;
    onClose: () => void;
  }

  let {
    open,
    replaceOpen,
    query,
    replacement,
    mode,
    scope,
    caseSensitive,
    preserveType,
    matchCount,
    activeIndex,
    error,
    truncated = false,
    isRawMode = false,
    focusStack,
    locale,
    onQueryChange,
    onReplacementChange,
    onModeChange,
    onScopeChange,
    onCaseSensitiveChange,
    onPreserveTypeChange,
    onToggleReplace,
    onStep,
    onReplaceOne,
    onReplaceAll,
    onClose,
  }: Props = $props();

  const MODE_OPTIONS: readonly {
    readonly value: FindReplaceMode;
    readonly labelEn: string;
    readonly labelZh: string;
    readonly titleEn: string;
    readonly titleZh: string;
  }[] = [
    { value: 'text', labelEn: 'Text', labelZh: '文本', titleEn: 'Text search', titleZh: '文本搜索' },
    { value: 'regex', labelEn: '.*', labelZh: '.*', titleEn: 'Regular expression', titleZh: '正则表达式' },
    {
      value: 'jsonpath',
      labelEn: '$.',
      labelZh: '$.',
      titleEn: 'JSONPath query',
      titleZh: 'JSONPath 查询',
    },
  ];

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));
  const hasError = $derived(error !== null && error.length > 0);
  const canReplace = $derived(matchCount > 0 && !hasError);
  const scopeLabel = $derived(
    scope === 'all'
      ? isEn
        ? 'All'
        : '全部'
      : scope === 'keys'
        ? isEn
          ? 'Keys'
          : '键'
        : isEn
          ? 'Values'
          : '值',
  );
  const scopeTitle = $derived(
    scope === 'all'
      ? isEn
        ? 'All fields'
        : '全部字段'
      : scope === 'keys'
        ? isEn
          ? 'Keys only'
          : '仅键'
        : isEn
          ? 'Values only'
          : '仅值',
  );

  let barEl = $state<HTMLDivElement | null>(null);
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let replaceInputEl = $state<HTMLInputElement | null>(null);
  let barFocused = $state(false);

  function focusAndSelectSearch(): void {
    const el = searchInputEl;
    if (el === null) return;
    el.focus();
    el.select();
  }

  function focusAndSelectReplace(): void {
    const el = replaceInputEl;
    if (el === null) return;
    el.focus();
    el.select();
  }

  function handleFindShortcut(): void {
    queueMicrotask(() => {
      focusAndSelectSearch();
    });
  }

  function handleReplaceShortcut(): void {
    if (!replaceOpen) {
      onToggleReplace();
    }
    queueMicrotask(() => {
      focusAndSelectReplace();
    });
  }

  function handleFocusIn(): void {
    barFocused = true;
  }

  function handleFocusOut(ev: FocusEvent): void {
    const next = ev.relatedTarget;
    const stillInside =
      typeof Node !== 'undefined' &&
      next instanceof Node &&
      barEl !== null &&
      barEl.contains(next);
    if (!stillInside) {
      barFocused = false;
    }
  }

  function handleBarKeyDown(ev: KeyboardEvent): void {
    if (ev.defaultPrevented) return;
    const mod = ev.ctrlKey || ev.metaKey;
    const lowerKey = ev.key.toLowerCase();
    if (mod && !ev.shiftKey && !ev.altKey && lowerKey === 'h') {
      ev.preventDefault();
      ev.stopPropagation();
      handleReplaceShortcut();
      return;
    }
    if (mod && !ev.shiftKey && !ev.altKey && lowerKey === 'f') {
      ev.preventDefault();
      ev.stopPropagation();
      handleFindShortcut();
      return;
    }
    if (ev.key === 'F3' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      ev.stopPropagation();
      if (matchCount > 0) {
        onStep(ev.shiftKey ? -1 : 1);
      }
      return;
    }
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      if (focusStack === undefined) {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
      return;
    }
    ev.stopPropagation();
  }

  function cycleScope(): void {
    const next: FindReplaceScope =
      scope === 'all' ? 'keys' : scope === 'keys' ? 'values' : 'all';
    onScopeChange(next);
  }

  function handleSearchInput(ev: Event): void {
    const target = ev.currentTarget as HTMLInputElement;
    onQueryChange(target.value);
  }

  function handleReplacementInput(ev: Event): void {
    const target = ev.currentTarget as HTMLInputElement;
    onReplacementChange(target.value);
  }

  function handleSearchKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      if (matchCount > 0) {
        onStep(ev.shiftKey ? -1 : 1);
      }
    }
  }

  function handleReplacementKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      if (!canReplace) return;
      if (ev.ctrlKey || ev.metaKey) {
        onReplaceAll();
      } else {
        onReplaceOne();
      }
    }
  }

  // Auto-focus and select the search input whenever the bar opens.
  $effect(() => {
    if (!open) return;
    queueMicrotask(() => {
      if (!open) return;
      const el = searchInputEl;
      if (el !== null) {
        el.focus();
        el.select();
      }
    });
  });

  // FocusStack isolation: push a frame while open, focused, and stack provided.
  $effect(() => {
    if (!open) {
      barFocused = false;
      return;
    }
    if (!barFocused || focusStack === undefined) return;
    const dispose = focusStack.push({
      id: 'web:find-replace-bar',
      layer: FocusLayer.InlineEdit,
      onKey(ev) {
        const mod = ev.ctrlKey || ev.metaKey;
        const lowerKey = ev.key.toLowerCase();
        if (mod && !ev.shiftKey && !ev.altKey && lowerKey === 'h') {
          handleReplaceShortcut();
          return true;
        }
        if (mod && !ev.shiftKey && !ev.altKey && lowerKey === 'f') {
          handleFindShortcut();
          return true;
        }
        if (ev.key === 'F3' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          if (matchCount > 0) {
            onStep(ev.shiftKey ? -1 : 1);
          }
          return true;
        }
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
  });
</script>

{#if open}
  <div
    class="fr-bar"
    role="dialog"
    tabindex="-1"
    aria-label={isEn ? 'Find and replace' : '查找替换'}
    bind:this={barEl}
    onfocusin={handleFocusIn}
    onfocusout={handleFocusOut}
    onkeydown={handleBarKeyDown}
  >
    <div class="fr-row">
      <button
        type="button"
        class="fr-btn fr-btn--chevron"
        aria-expanded={replaceOpen}
        aria-label={isEn ? 'Toggle replace' : '切换替换'}
        title={isEn ? 'Toggle replace' : '切换替换'}
        onclick={onToggleReplace}
      >
        <span class="fr-icon" aria-hidden="true">
          {@html renderIconSvg(replaceOpen ? 'chevron-down' : 'chevron-right', 11)}
        </span>
      </button>

      <input
        type="text"
        class="fr-input fr-input--search"
        data-tt-text-input="true"
        bind:this={searchInputEl}
        value={query}
        placeholder={isEn ? 'Find...' : '查找...'}
        aria-label={isEn ? 'Find' : '查找'}
        spellcheck="false"
        autocomplete="off"
        oninput={handleSearchInput}
        onkeydown={handleSearchKeyDown}
      />

      {#each MODE_OPTIONS as option (option.value)}
        <button
          type="button"
          class={['fr-btn', 'fr-btn--mode', mode === option.value && 'fr-btn--active']}
          aria-pressed={mode === option.value}
          disabled={isRawMode && option.value === 'jsonpath'}
          title={isRawMode && option.value === 'jsonpath'
            ? isEn
              ? 'JSONPath is unavailable in Raw mode'
              : '源码模式下不可用 JSONPath'
            : isEn
              ? option.titleEn
              : option.titleZh}
          onclick={() => onModeChange(option.value)}
        >{isEn ? option.labelEn : option.labelZh}</button>
      {/each}

      <button
        type="button"
        class={['fr-btn', 'fr-btn--scope', scope !== 'all' && 'fr-btn--active']}
        disabled={isRawMode}
        title={isRawMode
          ? isEn
            ? 'Field scope is unavailable in Raw mode'
            : '源码模式下不支持键值范围筛选'
          : scopeTitle}
        aria-label={`${isEn ? 'Scope' : '范围'}: ${isRawMode
          ? isEn
            ? 'Field scope is unavailable in Raw mode'
            : '源码模式下不支持键值范围筛选'
          : scopeTitle}`}
        onclick={cycleScope}
      >{scopeLabel}</button>

      <button
        type="button"
        class={['fr-btn', 'fr-btn--case', caseSensitive && 'fr-btn--active']}
        aria-pressed={caseSensitive}
        aria-label={isEn ? 'Case sensitive' : '区分大小写'}
        title={isEn ? 'Match case (Case-Sensitive)' : '区分大小写'}
        onclick={() => onCaseSensitiveChange(!caseSensitive)}
      >Aa</button>

      {#if hasError}
        <span
          class="fr-counter fr-counter--error"
          title={error ?? ''}
          aria-label={error ?? ''}
        >ERR</span>
      {:else if truncated && matchCount > 0}
        <span
          class="fr-counter"
          title={isEn
            ? `${activeIndex + 1} / ${matchCount}+ (more matches exist; Replace All applies to all)`
            : `${activeIndex + 1} / ${matchCount}+（存在更多匹配，全部替换将覆盖全部）`}
        >{matchCount > 0 ? activeIndex + 1 : 0}/{matchCount}+</span>
      {:else}
        <span
          class="fr-counter"
          title={`${matchCount > 0 ? activeIndex + 1 : 0} / ${matchCount}`}
        >{matchCount > 0 ? activeIndex + 1 : 0}/{matchCount}</span>
      {/if}

      <button
        type="button"
        class="fr-btn fr-btn--nav"
        aria-label={isEn ? 'Previous match' : '上一个匹配'}
        title={isEn ? 'Previous match' : '上一个匹配'}
        disabled={matchCount === 0}
        onclick={() => onStep(-1)}
      >
        <span class="fr-icon" aria-hidden="true">
          {@html renderIconSvg('chevron-up', 11)}
        </span>
      </button>

      <button
        type="button"
        class="fr-btn fr-btn--nav"
        aria-label={isEn ? 'Next match' : '下一个匹配'}
        title={isEn ? 'Next match' : '下一个匹配'}
        disabled={matchCount === 0}
        onclick={() => onStep(1)}
      >
        <span class="fr-icon" aria-hidden="true">
          {@html renderIconSvg('chevron-down', 11)}
        </span>
      </button>

      <button
        type="button"
        class="fr-btn fr-btn--close"
        aria-label={isEn ? 'Close' : '关闭'}
        title={isEn ? 'Close' : '关闭'}
        onclick={onClose}
      >
        <span class="fr-icon" aria-hidden="true">
          {@html renderIconSvg('x', 11)}
        </span>
      </button>
    </div>

    {#if replaceOpen}
      <div class="fr-row fr-row--replace">
        <span class="fr-replace-indicator" aria-hidden="true">
          {@html renderIconSvg('replace', 11)}
        </span>

        <input
          type="text"
          class="fr-input fr-input--replace"
          data-tt-text-input="true"
          bind:this={replaceInputEl}
          value={replacement}
          placeholder={isEn ? 'Replace with...' : '替换为...'}
          aria-label={isEn ? 'Replacement' : '替换内容'}
          spellcheck="false"
          autocomplete="off"
          oninput={handleReplacementInput}
          onkeydown={handleReplacementKeyDown}
        />

        <button
          type="button"
          class={['fr-btn', 'fr-btn--pill', preserveType && 'fr-btn--active']}
          aria-pressed={preserveType}
          disabled={isRawMode}
          aria-label={isEn ? 'Preserve Type' : '保留类型'}
          title={isRawMode
            ? isEn
              ? 'Preserve Type is unavailable in Raw mode'
              : '源码模式下不支持保持类型'
            : isEn
              ? 'Preserve Type'
              : '保留类型'}
          onclick={() => onPreserveTypeChange(!preserveType)}
        >{isEn ? 'Keep Type' : '保持类型'}</button>

        <button
          type="button"
          class="fr-btn fr-btn--action"
          disabled={!canReplace}
          onclick={onReplaceOne}
        >{isEn ? 'Replace' : '替换'}</button>

        <button
          type="button"
          class="fr-btn fr-btn--action"
          disabled={!canReplace}
          onclick={onReplaceAll}
        >{isEn ? 'Replace All' : '全部替换'}</button>
      </div>
    {/if}

    {#if hasError}
      <div class="fr-error" role="alert" title={error ?? ''}>{error ?? ''}</div>
    {/if}
  </div>
{/if}

<style>
  .fr-bar {
    flex: 0 0 auto;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 3px 6px;
    box-sizing: border-box;
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    border: 0;
    border-bottom: 1px solid var(--tt-border-strong);
    border-radius: 0px;
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .fr-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 3px;
    height: auto;
    min-height: 20px;
    min-width: 0;
  }

  .fr-row--replace {
    min-width: 0;
  }

  .fr-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 20px;
    min-width: 20px;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 18px;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    user-select: none;
  }

  .fr-btn:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .fr-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .fr-btn:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .fr-btn--active,
  .fr-btn[aria-pressed='true'] {
    border-color: var(--tt-border-strong);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .fr-btn--chevron {
    width: 20px;
    padding: 0;
  }

  .fr-btn--mode {
    min-width: 22px;
    padding: 0 3px;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .fr-btn--scope,
  .fr-btn--case {
    min-width: 22px;
    padding: 0 3px;
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .fr-btn--scope {
    min-width: 28px;
  }

  .fr-btn--nav {
    width: 20px;
    padding: 0;
  }

  .fr-btn--close {
    width: 20px;
    padding: 0;
  }

  .fr-btn--pill {
    min-width: 22px;
    padding: 0 4px;
    border-color: var(--tt-border);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .fr-btn--action {
    padding: 0 6px;
    border-color: var(--tt-border);
    background: var(--tt-bg-sunken);
    color: var(--tt-fg);
    font-size: 10px;
  }

  .fr-btn--action:hover:not(:disabled) {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .fr-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 11px;
    height: 11px;
    flex: 0 0 11px;
  }

  .fr-icon :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .fr-replace-indicator {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 20px;
    width: 20px;
    height: 20px;
    color: var(--tt-fg-muted);
  }

  .fr-replace-indicator :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .fr-input {
    flex: 0 1 200px;
    width: 200px;
    min-width: 80px;
    height: 20px;
    min-height: 20px;
    margin: 0;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-bright);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 11px;
    line-height: 18px;
    outline: none;
  }

  .fr-input:focus {
    border-color: var(--tt-focus-ring, var(--tt-cursor-accent));
  }

  .fr-input::placeholder {
    color: var(--tt-fg-muted);
  }

  .fr-input--replace {
    flex: 1 1 180px;
    width: auto;
  }

  .fr-counter {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    min-width: 38px;
    height: 16px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .fr-counter--error {
    border-color: var(--tt-hue-red-stroke);
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .fr-error {
    height: 16px;
    min-height: 16px;
    margin-top: 1px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--tt-hue-red-stroke);
    border-radius: 0px;
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
