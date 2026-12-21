<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { ExtensionMenuItemDescriptor } from '@typetree/plugin-sdk';
  import type {
    AnchorRect,
    WorkbenchTabPreset,
    WorkbenchTabView,
  } from '../contracts.js';
  import MenuSurface from '../menus/MenuSurface.svelte';
  import {
    resolveMenuEntries,
    type MenuRegistry,
    type ResolvedMenuEntry,
    type ResolvedMenuItem,
  } from '../menus/menu-registry.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import { fromSignal } from './signal-bridge.svelte.js';

  interface Props {
    tabs: readonly WorkbenchTabView[];
    presets?: readonly WorkbenchTabPreset[];
    locale?: string;
    focusStack?: FocusStack;
    onSelectTab?: (tabId: string) => void;
    onCloseTab?: (tabId: string) => void;
    onNewTab?: () => void;
    onOpenFile?: () => void;
    onSelectPreset?: (presetId: string) => void;
    onClickDirty?: (tabId: string) => void;
    onTabContextMenu?: (tabId: string, ev: MouseEvent) => void;
    onCloseOtherTabs?: (tabId: string) => void;
    onCloseAllTabs?: () => void;
    onDuplicateTab?: (tabId: string) => void;
    onCopyTabPath?: (tabId: string) => void;
    tabContextMenuItems?: readonly ExtensionMenuItemDescriptor[];
    menuRegistry?: MenuRegistry;
    menuContext?: unknown | (() => unknown);
  }

  let {
    tabs,
    presets = [],
    locale,
    focusStack,
    onSelectTab,
    onCloseTab,
    onNewTab,
    onOpenFile,
    onSelectPreset,
    onClickDirty,
    onTabContextMenu,
    onCloseOtherTabs,
    onCloseAllTabs,
    onDuplicateTab,
    onCopyTabPath,
    tabContextMenuItems,
    menuRegistry,
    menuContext,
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
  const openFileLabel = $derived(isZh ? '打开文件' : 'Open file');
  const presetsLabel = $derived(isZh ? '标签页预设' : 'Tab presets');
  const tabsLabel = $derived(isZh ? '打开的标签页' : 'Open tabs');
  const tabMenuLabel = $derived(isZh ? '标签页菜单' : 'Tab menu');
  const hasActiveTab = $derived(tabs.some((tab) => tab.isActive));

  function inferPresetIcon(preset: WorkbenchTabPreset): string {
    const haystack = `${preset.id} ${preset.label} ${preset.detail ?? ''}`.toLowerCase();
    if (haystack.includes('json') || haystack.includes('object')) {
      return 'brackets';
    }
    if (
      haystack.includes('array') ||
      haystack.includes('table') ||
      haystack.includes('csv')
    ) {
      return 'table';
    }
    if (haystack.includes('code')) {
      return 'code';
    }
    return 'file';
  }

  const presetEntries = $derived.by((): readonly ResolvedMenuEntry[] =>
    presets.map((preset, index): ResolvedMenuItem => {
      const detail = preset.detail;
      return {
        kind: 'item',
        id: `tt-tb-preset:${preset.id}`,
        group: '1_presets',
        order: index,
        label: preset.label,
        ...(detail !== undefined && detail.length > 0 ? { detail } : {}),
        icon: preset.icon ?? inferPresetIcon(preset),
        disabled: false,
        danger: false,
        run: () => onSelectPreset?.(preset.id),
      };
    }),
  );

  let stripEl: HTMLDivElement | undefined = $state();
  let presetBtnEl: HTMLButtonElement | undefined = $state();

  let presetsOpen = $state(false);
  let presetAnchor = $state<AnchorRect | null>(null);

  $effect(() => {
    if (presets.length === 0) {
      presetsOpen = false;
    }
  });

  interface TabContextMenuState {
    readonly tab: WorkbenchTabView;
    readonly anchor: AnchorRect;
  }

  let tabMenu = $state<TabContextMenuState | null>(null);

  const registryReaders = new WeakMap<
    MenuRegistry,
    () => readonly ExtensionMenuItemDescriptor[]
  >();

  function readRegistryItems(
    registry: MenuRegistry,
  ): readonly ExtensionMenuItemDescriptor[] {
    let reader = registryReaders.get(registry);
    if (reader === undefined) {
      reader = fromSignal(registry.items);
      registryReaders.set(registry, reader);
    }
    return reader();
  }

  function resolveBaseContext(): unknown {
    if (typeof menuContext === 'function') {
      return (menuContext as () => unknown)();
    }
    return menuContext;
  }

  function buildTabContext(tab: WorkbenchTabView): Record<string, unknown> {
    const base = resolveBaseContext();
    const baseObject: Record<string, unknown> =
      typeof base === 'object' && base !== null
        ? { ...(base as Record<string, unknown>) }
        : {};
    return { ...baseObject, tab, tabId: tab.id };
  }

  const tabMenuContext = $derived.by((): unknown => {
    const current = tabMenu;
    if (current === null) return undefined;
    return buildTabContext(current.tab);
  });

  const tabContextEntries = $derived.by((): readonly ResolvedMenuEntry[] => {
    const current = tabMenu;
    if (current === null) return [];
    const tab = current.tab;
    const ctx = buildTabContext(tab);
    const builtins: ExtensionMenuItemDescriptor[] = [
      {
        id: 'tt-tab-close',
        location: 'tab/context',
        group: '1_close',
        order: 0,
        label: isZh ? '关闭' : 'Close',
        icon: 'x',
        disabled: () => onCloseTab === undefined,
        run: () => {
          onCloseTab?.(tab.id);
        },
      },
      {
        id: 'tt-tab-close-others',
        location: 'tab/context',
        group: '1_close',
        order: 1,
        label: isZh ? '关闭其他' : 'Close Others',
        icon: 'x',
        disabled: () => onCloseOtherTabs === undefined || tabs.length <= 1,
        run: () => {
          onCloseOtherTabs?.(tab.id);
        },
      },
      {
        id: 'tt-tab-close-all',
        location: 'tab/context',
        group: '1_close',
        order: 2,
        label: isZh ? '关闭全部' : 'Close All',
        icon: 'trash',
        disabled: () => onCloseAllTabs === undefined || tabs.length === 0,
        run: () => {
          onCloseAllTabs?.();
        },
      },
    ];
    if (onDuplicateTab !== undefined) {
      builtins.push({
        id: 'tt-tab-duplicate',
        location: 'tab/context',
        group: '2_actions',
        order: 0,
        label: isZh ? '复制标签页' : 'Duplicate',
        icon: 'copy',
        run: () => {
          onDuplicateTab?.(tab.id);
        },
      });
    }
    builtins.push({
      id: 'tt-tab-copy-path',
      location: 'tab/context',
      group: '2_actions',
      order: 1,
      label: isZh ? '复制路径' : 'Copy Path',
      icon: 'clipboard',
      run: () => {
        if (onCopyTabPath !== undefined) {
          onCopyTabPath(tab.id);
        } else {
          void navigator.clipboard?.writeText(tab.title).catch(() => {});
        }
      },
    });
    const extensionDescriptors = tabContextMenuItems ?? [];
    const registryDescriptors =
      menuRegistry !== undefined ? readRegistryItems(menuRegistry) : [];
    return resolveMenuEntries(
      [...builtins, ...extensionDescriptors, ...registryDescriptors],
      'tab/context',
      ctx,
    );
  });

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

  function togglePresets(): void {
    if (presetsOpen) {
      presetsOpen = false;
      return;
    }
    const btn = presetBtnEl;
    if (btn === undefined) return;
    const rect = btn.getBoundingClientRect();
    presetAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    presetsOpen = true;
  }

  function closePresets(): void {
    presetsOpen = false;
  }

  function handleTabContextMenu(
    ev: MouseEvent,
    tab: WorkbenchTabView,
  ): void {
    ev.preventDefault();
    if (onTabContextMenu !== undefined) {
      onTabContextMenu(tab.id, ev);
      return;
    }
    tabMenu = {
      tab,
      anchor: { x: ev.clientX, y: ev.clientY, width: 0, height: 0 },
    };
  }

  function closeTabMenu(): void {
    tabMenu = null;
  }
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
        oncontextmenu={(ev) => handleTabContextMenu(ev, tab)}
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
          {@html renderIconSvg('x', 12)}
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
    {#if onOpenFile !== undefined}
      <button
        type="button"
        class="tt-tb-open"
        aria-label={openFileLabel}
        title={openFileLabel}
        onclick={() => onOpenFile()}
      >
        {@html renderIconSvg('folder-open', 12)}
      </button>
    {/if}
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

  {#if presets.length > 0}
    <MenuSurface
      open={presetsOpen}
      entries={presetEntries}
      anchor={presetAnchor}
      placement="bottom-end"
      {focusStack}
      ignoreElements={[presetBtnEl]}
      ariaLabel={presetsLabel}
      onClose={closePresets}
      onCloseAll={closePresets}
    />
  {/if}

  {#if tabMenu !== null}
    <MenuSurface
      open={true}
      entries={tabContextEntries}
      anchor={tabMenu.anchor}
      placement="point"
      context={tabMenuContext}
      {focusStack}
      ariaLabel={tabMenuLabel}
      onClose={closeTabMenu}
      onCloseAll={closeTabMenu}
    />
  {/if}
</div>

<style>
  .tt-tabbar {
    display: flex;
    align-items: stretch;
    flex: 0 0 auto;
    height: var(--tt-tabbar-h, 25px);
    min-height: var(--tt-tabbar-h, 25px);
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
    margin-bottom: -1px;
    height: calc(100% + 1px);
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
    position: relative;
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    min-width: 88px;
    max-width: 180px;
    height: calc(100% - 1px);
    padding: 0 4px 0 6px;
    gap: 4px;
    box-sizing: border-box;
    border-right: 1px solid var(--tt-border);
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
    box-shadow: none;
  }

  .tt-tb-tab--active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 2px;
    background: var(--tt-selection);
    pointer-events: none;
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
    border-radius: var(--tt-radius, 0px);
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
    width: 14px;
    height: 14px;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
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
    width: 5px;
    height: 5px;
    border-radius: 0px;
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
    border-radius: var(--tt-radius, 0px);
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
    width: 12px;
    height: 12px;
  }

  .tt-tb-actions {
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    box-sizing: border-box;
  }

  .tt-tb-new,
  .tt-tb-open,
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

  .tt-tb-new,
  .tt-tb-open {
    width: 24px;
  }

  .tt-tb-preset-btn {
    width: 18px;
    border-left: 1px solid var(--tt-border);
  }

  .tt-tb-new:hover,
  .tt-tb-open:hover,
  .tt-tb-preset-btn:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-tb-new:focus-visible,
  .tt-tb-open:focus-visible,
  .tt-tb-preset-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-new :global(svg),
  .tt-tb-open :global(svg),
  .tt-tb-preset-btn :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }
</style>
