<script lang="ts">
  import { FocusLayer, type FocusKeyEvent, type FocusStack } from '@typetree/core';
  import type { WorkbenchTabPreset, WorkbenchTabView } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    tabs: readonly WorkbenchTabView[];
    presets?: readonly WorkbenchTabPreset[];
    locale?: string;
    focusStack?: FocusStack;
    onSelectTab?: (tabId: string) => void;
    onCloseTab?: (tabId: string) => void;
    onNewTab?: () => void;
    onSelectPreset?: (presetId: string) => void;
    onClickDirty?: (tabId: string) => void;
  }

  let {
    tabs,
    presets = [],
    locale,
    focusStack,
    onSelectTab,
    onCloseTab,
    onNewTab,
    onSelectPreset,
    onClickDirty,
  }: Props = $props();

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const closeLabel = $derived(isZh ? '关闭标签页' : 'Close tab');
  const dirtyLabel = $derived(
    onClickDirty !== undefined
      ? isZh
        ? '未保存的更改（点击查看差异）'
        : 'Unsaved changes (click to view diff)'
      : isZh
        ? '未保存的更改'
        : 'Unsaved changes',
  );
  const newTabLabel = $derived(isZh ? '新建标签页' : 'New tab');
  const presetsLabel = $derived(isZh ? '标签页预设' : 'Tab presets');
  const tabsLabel = $derived(isZh ? '打开的标签页' : 'Open tabs');
  const hasActiveTab = $derived(tabs.some((tab) => tab.isActive));

  let stripEl: HTMLDivElement | undefined = $state();
  let presetBtnEl: HTMLButtonElement | undefined = $state();
  let menuEl: HTMLDivElement | undefined = $state();

  let presetsOpen = $state(false);
  let activePresetIndex = $state(0);
  let dropdownPos = $state({ top: 0, left: 0 });

  function handleWheel(ev: WheelEvent): void {
    const el = stripEl;
    if (!el) return;
    if (el.scrollWidth <= el.clientWidth) return;
    if (ev.deltaY === 0) return;
    ev.preventDefault();
    el.scrollLeft += ev.deltaY;
  }

  function handleTabKeydown(ev: KeyboardEvent, tabId: string): void {
    if (ev.target !== ev.currentTarget) return;
    const key = ev.key;
    if (key === 'Enter' || key === ' ') {
      ev.preventDefault();
      onSelectTab?.(tabId);
      return;
    }
    if (
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    const strip = stripEl;
    if (!strip) return;
    const tabEls = Array.from(
      strip.querySelectorAll<HTMLElement>('.tt-tb-tab'),
    );
    if (tabEls.length === 0) return;
    const currentIndex = tabEls.findIndex(
      (el) => el.dataset['tabId'] === tabId,
    );
    let nextIndex = currentIndex;
    if (key === 'Home') {
      nextIndex = 0;
    } else if (key === 'End') {
      nextIndex = tabEls.length - 1;
    } else if (key === 'ArrowLeft') {
      nextIndex = currentIndex <= 0 ? tabEls.length - 1 : currentIndex - 1;
    } else {
      nextIndex =
        currentIndex < 0 || currentIndex >= tabEls.length - 1
          ? 0
          : currentIndex + 1;
    }
    const nextEl = tabEls[nextIndex];
    if (!nextEl) return;
    ev.preventDefault();
    nextEl.focus();
  }

  function updateDropdownPosition(): void {
    const btn = presetBtnEl;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const margin = 4;
    const width = menuEl?.offsetWidth ?? 220;
    const height =
      menuEl?.offsetHeight ?? Math.min(260, presets.length * 22 + 6);
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const left = Math.max(margin, Math.min(rect.right - width, maxLeft));
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    const top = Math.max(margin, Math.min(rect.bottom + 1, maxTop));
    dropdownPos = { top, left };
  }

  function togglePresets(): void {
    if (presetsOpen) {
      presetsOpen = false;
      return;
    }
    activePresetIndex = 0;
    updateDropdownPosition();
    presetsOpen = true;
  }

  function selectPreset(presetId: string, restoreFocus = false): void {
    presetsOpen = false;
    onSelectPreset?.(presetId);
    if (restoreFocus) {
      presetBtnEl?.focus();
    }
  }

  function closePresets(restoreFocus = false): void {
    presetsOpen = false;
    if (restoreFocus) {
      presetBtnEl?.focus();
    }
  }

  function handlePresetKey(key: string): boolean {
    const count = presets.length;
    if (key === 'Escape' || key === 'Esc') {
      closePresets(true);
      return true;
    }
    if (count === 0) return true;
    const clamped = Math.min(Math.max(0, activePresetIndex), count - 1);
    if (key === 'ArrowDown') {
      activePresetIndex = (clamped + 1) % count;
      return true;
    }
    if (key === 'ArrowUp') {
      activePresetIndex = (clamped - 1 + count) % count;
      return true;
    }
    if (key === 'Home') {
      activePresetIndex = 0;
      return true;
    }
    if (key === 'End') {
      activePresetIndex = count - 1;
      return true;
    }
    if (key === 'Enter' || key === ' ') {
      const preset = presets[clamped];
      if (preset) {
        selectPreset(preset.id, true);
      }
      return true;
    }
    return false;
  }

  $effect(() => {
    if (!presetsOpen) return;
    const menu = menuEl;
    const btn = presetBtnEl;
    if (!menu || !btn) return;

    updateDropdownPosition();

    const onPointerDown = (ev: PointerEvent): void => {
      const target = ev.target;
      if (!(target instanceof Node)) return;
      if (menu.contains(target) || btn.contains(target)) return;
      presetsOpen = false;
    };

    const onResize = (): void => {
      presetsOpen = false;
    };

    const onBlur = (): void => {
      presetsOpen = false;
    };

    let disposeFocus: (() => void) | null = null;
    let onDomKeyDown: ((ev: KeyboardEvent) => void) | null = null;

    if (focusStack !== undefined) {
      disposeFocus = focusStack.push({
        id: 'ui-shell:tabbar-presets',
        layer: FocusLayer.Popover,
        onKey: (ev: FocusKeyEvent) => {
          handlePresetKey(ev.key);
          // Keyboard exclusivity while preset dropdown is open.
          return true;
        },
        onCancel: () => closePresets(true),
      });
    } else {
      onDomKeyDown = (ev: KeyboardEvent): void => {
        if (handlePresetKey(ev.key)) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      };
      document.addEventListener('keydown', onDomKeyDown, true);
    }

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', onBlur);

    return () => {
      disposeFocus?.();
      if (onDomKeyDown !== null) {
        document.removeEventListener('keydown', onDomKeyDown, true);
      }
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onBlur);
    };
  });
</script>

<div class="tt-tabbar">
  <div
    class="tt-tb-strip"
    role="tablist"
    aria-label={tabsLabel}
    bind:this={stripEl}
    onwheel={handleWheel}
  >
    {#each tabs as tab, index (tab.id)}
      <div
        class={`tt-tb-tab${tab.isActive ? ' tt-tb-tab--active' : ''}`}
        role="tab"
        tabindex={tab.isActive || (!hasActiveTab && index === 0) ? 0 : -1}
        aria-selected={tab.isActive}
        aria-posinset={index + 1}
        aria-setsize={tabs.length}
        data-tab-id={tab.id}
        onclick={() => onSelectTab?.(tab.id)}
        onmousedown={(ev) => {
          if (ev.button === 1) ev.preventDefault();
        }}
        onauxclick={(ev) => {
          if (ev.button === 1) {
            ev.preventDefault();
            onCloseTab?.(tab.id);
          }
        }}
        onkeydown={(ev) => handleTabKeydown(ev, tab.id)}
      >
        {#if tab.formatBadge}
          <span class="tt-tb-badge">{tab.formatBadge}</span>
        {/if}
        <span class="tt-tb-title" title={tab.title}>{tab.title}</span>
        {#if tab.diagnosticCount !== undefined && tab.diagnosticCount > 0}
          <span
            class="tt-tb-diag"
            title={`${tab.diagnosticCount} ${isZh ? '个诊断' : 'diagnostics'}`}
          >{tab.diagnosticCount}</span>
        {/if}
        {#if tab.dirty}
          <button
            type="button"
            class="tt-tb-dirty"
            aria-label={dirtyLabel}
            title={dirtyLabel}
            onclick={(ev) => {
              ev.stopPropagation();
              onClickDirty?.(tab.id);
            }}
          >
            <span class="tt-tb-dirty-dot" aria-hidden="true"></span>
          </button>
        {/if}
        <button
          type="button"
          class="tt-tb-close"
          aria-label={closeLabel}
          title={closeLabel}
          onclick={(ev) => {
            ev.stopPropagation();
            onCloseTab?.(tab.id);
          }}
        >
          {@html renderIconSvg('x', 11)}
        </button>
      </div>
    {/each}
  </div>

  <div class="tt-tb-actions">
    <button
      type="button"
      class="tt-tb-new"
      aria-label={newTabLabel}
      title={newTabLabel}
      onclick={() => onNewTab?.()}
    >
      {@html renderIconSvg('plus', 12)}
    </button>
    {#if presets.length > 0}
      <button
        type="button"
        class="tt-tb-preset-btn"
        aria-label={presetsLabel}
        aria-haspopup="menu"
        aria-expanded={presetsOpen}
        title={presetsLabel}
        bind:this={presetBtnEl}
        onclick={togglePresets}
      >
        {@html renderIconSvg('chevron-down', 12)}
      </button>
    {/if}
  </div>

  {#if presetsOpen && presets.length > 0}
    <div
      class="tt-tb-dropdown"
      role="menu"
      aria-label={presetsLabel}
      style={`top: ${dropdownPos.top}px; left: ${dropdownPos.left}px;`}
      bind:this={menuEl}
    >
      {#each presets as preset, index (preset.id)}
        <button
          type="button"
          role="menuitem"
          class={`tt-tb-dropdown-item${index === activePresetIndex ? ' tt-tb-dropdown-item--active' : ''}`}
          onclick={() => selectPreset(preset.id)}
          onmouseenter={() => {
            activePresetIndex = index;
          }}
          onfocus={() => {
            activePresetIndex = index;
          }}
        >
          {#if preset.icon}
            <span class="tt-tb-dropdown-icon" aria-hidden="true">
              {@html renderIconSvg(preset.icon, 12)}
            </span>
          {/if}
          <span class="tt-tb-dropdown-label">{preset.label}</span>
          {#if preset.detail}
            <span class="tt-tb-dropdown-detail">{preset.detail}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .tt-tabbar {
    display: flex;
    align-items: stretch;
    flex: 0 0 auto;
    height: 24px;
    min-height: 24px;
    box-sizing: border-box;
    background: var(--tt-bg-sunken);
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    box-shadow: none;
  }

  .tt-tb-strip {
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    box-sizing: border-box;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    box-shadow: none;
  }

  .tt-tb-strip::-webkit-scrollbar {
    display: none;
  }

  .tt-tb-tab {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    min-width: 88px;
    max-width: 180px;
    height: 100%;
    padding: 0 4px 0 6px;
    gap: 4px;
    box-sizing: border-box;
    border-right: 1px solid var(--tt-border);
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 22px;
    white-space: nowrap;
    user-select: none;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tb-tab:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-tb-tab:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-tab--active {
    background: var(--tt-bg);
    color: var(--tt-fg-bright);
    border-bottom: 2px solid var(--tt-selection);
    box-shadow: none;
  }

  .tt-tb-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: var(--tt-radius, 2px);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-tb-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-tb-diag {
    flex: 0 0 auto;
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-tb-dirty {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 12px;
    height: 12px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    cursor: pointer;
    opacity: 1;
    box-shadow: none;
  }

  .tt-tb-dirty:hover {
    background: var(--tt-selection-fill);
  }

  .tt-tb-dirty:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-dirty-dot {
    display: block;
    width: 6px;
    height: 6px;
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-hue-amber-fg);
    box-shadow: none;
  }

  .tt-tb-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 14px;
    height: 14px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    opacity: 0;
    box-shadow: none;
  }

  .tt-tb-tab:hover .tt-tb-close,
  .tt-tb-tab:focus-within .tt-tb-close {
    opacity: 1;
  }

  .tt-tb-tab--active .tt-tb-close {
    opacity: 0.65;
  }

  .tt-tb-tab--active:hover .tt-tb-close,
  .tt-tb-tab--active:focus-within .tt-tb-close {
    opacity: 1;
  }

  .tt-tb-close:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-tb-close:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-close :global(svg) {
    display: block;
    width: 11px;
    height: 11px;
  }

  .tt-tb-actions {
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    box-sizing: border-box;
    border-left: 1px solid var(--tt-border);
  }

  .tt-tb-new,
  .tt-tb-preset-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tb-new {
    width: 24px;
  }

  .tt-tb-preset-btn {
    width: 18px;
    border-left: 1px solid var(--tt-border);
  }

  .tt-tb-new:hover,
  .tt-tb-preset-btn:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-tb-new:focus-visible,
  .tt-tb-preset-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-new :global(svg),
  .tt-tb-preset-btn :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-tb-dropdown {
    position: fixed;
    z-index: 960;
    box-sizing: border-box;
    min-width: 184px;
    max-width: 280px;
    max-height: 260px;
    padding: 2px;
    overflow-y: auto;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 2px);
    background: var(--tt-bg-elevated);
    box-shadow: none;
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
  }

  .tt-tb-dropdown-item {
    display: flex;
    align-items: center;
    gap: 5px;
    width: 100%;
    height: 22px;
    padding: 0 5px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 2px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 22px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tb-dropdown-item:hover,
  .tt-tb-dropdown-item--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-tb-dropdown-item:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-dropdown-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 12px;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-tb-dropdown-icon :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-tb-dropdown-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-tb-dropdown-detail {
    flex: 0 0 auto;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    white-space: nowrap;
  }
</style>
