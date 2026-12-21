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
  import { buildTabContextMenuEntries } from './tab-context-menu.js';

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
    onSaveTab?: (tabId: string) => void;
    onCloseOtherTabs?: (tabId: string) => void;
    onCloseAllTabs?: () => void;
    onCloseTabsToRight?: (tabId: string) => void;
    onCloseSavedTabs?: () => void;
    onDuplicateTab?: (tabId: string) => void;
    onCopyTabPath?: (tabId: string) => void;
    onRevealInFolder?: (tabId: string) => void;
    onReorderTab?: (
      fromTabId: string,
      toTabId: string,
      position?: 'before' | 'after',
    ) => void;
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
    onSaveTab,
    onCloseOtherTabs,
    onCloseAllTabs,
    onCloseTabsToRight,
    onCloseSavedTabs,
    onDuplicateTab,
    onCopyTabPath,
    onRevealInFolder,
    onReorderTab,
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
  const allTabsLabel = $derived(isZh ? '所有打开的标签页' : 'All Open Tabs');
  const scrollLeftLabel = $derived(isZh ? '向左滚动标签页' : 'Scroll tabs left');
  const scrollRightLabel = $derived(isZh ? '向右滚动标签页' : 'Scroll tabs right');
  const hasActiveTab = $derived(tabs.some((tab) => tab.isActive));
  const activeTabId = $derived(
    tabs.find((tab) => tab.isActive)?.id ?? null,
  );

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
  let allTabsBtnEl: HTMLButtonElement | undefined = $state();

  let presetsOpen = $state(false);
  let presetAnchor = $state<AnchorRect | null>(null);
  let allTabsOpen = $state(false);
  let allTabsAnchor = $state<AnchorRect | null>(null);
  let overflowing = $state(false);
  let canScrollLeft = $state(false);
  let canScrollRight = $state(false);

  let dragTabId = $state<string | null>(null);
  let dropTarget = $state<{
    readonly tabId: string;
    readonly side: 'before' | 'after';
  } | null>(null);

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
    const builtins = buildTabContextMenuEntries(
      tab,
      tabs,
      {
        onSaveTab,
        onCloseTab,
        onCloseOtherTabs,
        onCloseAllTabs,
        onCloseTabsToRight,
        onCloseSavedTabs,
        onDuplicateTab,
        onCopyTabPath,
        onRevealInFolder,
      },
      !isZh,
    );
    const extensionDescriptors = tabContextMenuItems ?? [];
    const registryDescriptors =
      menuRegistry !== undefined ? readRegistryItems(menuRegistry) : [];
    return resolveMenuEntries(
      [...builtins, ...extensionDescriptors, ...registryDescriptors],
      'tab/context',
      ctx,
    );
  });

  const allTabsEntries = $derived.by((): readonly ResolvedMenuEntry[] =>
    tabs.map((tab, index): ResolvedMenuItem => {
      const detail = tab.filePath;
      return {
        kind: 'item',
        id: `tt-tb-all-tab:${tab.id}`,
        group: '1_tabs',
        order: index,
        label: tab.title,
        ...(detail !== undefined && detail.length > 0 ? { detail } : {}),
        icon: 'file',
        checked: tab.isActive,
        disabled: false,
        danger: false,
        run: () => onSelectTab?.(tab.id),
      };
    }),
  );

  function updateOverflow(): void {
    const el = stripEl;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const isOverflowing = maxScroll > 1;
    overflowing = isOverflowing;
    canScrollLeft = isOverflowing && el.scrollLeft > 0;
    canScrollRight = isOverflowing && el.scrollLeft < maxScroll - 1;
    if (!isOverflowing && allTabsOpen) {
      allTabsOpen = false;
    }
  }

  function handleStripScroll(): void {
    updateOverflow();
  }

  $effect(() => {
    const el = stripEl;
    if (!el) return;
    void tabs;
    void presets;
    updateOverflow();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        updateOverflow();
      });
      observer.observe(el);
    }
    el.addEventListener('scroll', handleStripScroll, { passive: true });
    const view =
      el.ownerDocument?.defaultView ??
      (typeof window !== 'undefined' ? window : null);
    view?.addEventListener('resize', handleStripScroll);
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', handleStripScroll);
      view?.removeEventListener('resize', handleStripScroll);
    };
  });

  $effect(() => {
    const targetId = activeTabId;
    if (targetId === null) return;
    const el = stripEl;
    if (!el) return;
    const tabEls = Array.from(
      el.querySelectorAll<HTMLElement>('.tt-tb-tab'),
    );
    const target = tabEls.find((node) => node.dataset['tabId'] === targetId);
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    queueMicrotask(updateOverflow);
  });

  function scrollTabs(direction: -1 | 1): void {
    const el = stripEl;
    if (!el) return;
    const delta = Math.max(120, Math.floor(el.clientWidth * 0.75));
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    el.scrollLeft = Math.min(
      maxScroll,
      Math.max(0, el.scrollLeft + direction * delta),
    );
    updateOverflow();
  }

  function toggleAllTabsMenu(): void {
    if (allTabsOpen) {
      allTabsOpen = false;
      return;
    }
    const btn = allTabsBtnEl;
    if (btn === undefined) return;
    const rect = btn.getBoundingClientRect();
    allTabsAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    allTabsOpen = true;
  }

  function closeAllTabsMenu(): void {
    allTabsOpen = false;
  }

  function tabDropClass(tabId: string): string {
    const target = dropTarget;
    if (target === null || target.tabId !== tabId) return '';
    return target.side === 'before'
      ? ' tt-tb-tab--drop-before'
      : ' tt-tb-tab--drop-after';
  }

  function handleTabDragStart(ev: DragEvent, tabId: string): void {
    if (onReorderTab === undefined) {
      ev.preventDefault();
      return;
    }
    dragTabId = tabId;
    dropTarget = null;
    if (ev.dataTransfer !== null && ev.dataTransfer !== undefined) {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', tabId);
    }
  }

  function handleTabDragOver(ev: DragEvent, tabId: string): void {
    if (onReorderTab === undefined) return;
    if (dragTabId === null || dragTabId === tabId) return;
    ev.preventDefault();
    if (ev.dataTransfer !== null && ev.dataTransfer !== undefined) {
      ev.dataTransfer.dropEffect = 'move';
    }
    const target = ev.currentTarget;
    if (target instanceof HTMLElement) {
      const rect = target.getBoundingClientRect();
      const side: 'before' | 'after' =
        ev.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      if (dropTarget?.tabId !== tabId || dropTarget.side !== side) {
        dropTarget = { tabId, side };
      }
    } else {
      dropTarget = { tabId, side: 'before' };
    }
  }

  function handleTabDrop(ev: DragEvent, tabId: string): void {
    if (onReorderTab === undefined) return;
    ev.preventDefault();
    const from = dragTabId;
    const side = dropTarget?.tabId === tabId ? dropTarget.side : 'before';
    dragTabId = null;
    dropTarget = null;
    if (from !== null && from !== tabId) {
      onReorderTab(from, tabId, side);
    }
  }

  function handleTabDragEnd(): void {
    dragTabId = null;
    dropTarget = null;
  }

  function handleWheel(ev: WheelEvent): void {
    const el = stripEl;
    if (!el) return;
    if (el.scrollWidth <= el.clientWidth) return;
    if (ev.deltaY === 0) return;
    ev.preventDefault();
    el.scrollLeft += ev.deltaY;
    updateOverflow();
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
        class={`tt-tb-tab${tab.isActive ? ' tt-tb-tab--active' : ''}${tabDropClass(tab.id)}`}
        role="tab"
        tabindex={tab.isActive || (!hasActiveTab && index === 0) ? 0 : -1}
        aria-selected={tab.isActive}
        aria-posinset={index + 1}
        aria-setsize={tabs.length}
        data-tab-id={tab.id}
        draggable={onReorderTab !== undefined ? 'true' : undefined}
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
        ondragstart={(ev) => handleTabDragStart(ev, tab.id)}
        ondragover={(ev) => handleTabDragOver(ev, tab.id)}
        ondragleave={() => {
          if (dropTarget?.tabId === tab.id) dropTarget = null;
        }}
        ondrop={(ev) => handleTabDrop(ev, tab.id)}
        ondragend={handleTabDragEnd}
      >
        {#if tab.formatBadge}
          <span class="tt-tb-badge">{tab.formatBadge}</span>
        {/if}
        <span class="tt-tb-title" title={tab.filePath ?? tab.title}>{tab.title}</span>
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

  {#if overflowing}
    <div class="tt-tb-overflow">
      <button
        type="button"
        class="tt-tb-arrow tt-tb-arrow--left"
        aria-label={scrollLeftLabel}
        title={scrollLeftLabel}
        disabled={!canScrollLeft}
        onclick={() => scrollTabs(-1)}
      >
        {@html renderIconSvg('chevron-left', 12)}
      </button>
      <button
        type="button"
        class="tt-tb-arrow tt-tb-arrow--right"
        aria-label={scrollRightLabel}
        title={scrollRightLabel}
        disabled={!canScrollRight}
        onclick={() => scrollTabs(1)}
      >
        {@html renderIconSvg('chevron-right', 12)}
      </button>
      <button
        type="button"
        class="tt-tb-all-tabs"
        aria-label={allTabsLabel}
        aria-haspopup="menu"
        aria-expanded={allTabsOpen}
        title={allTabsLabel}
        bind:this={allTabsBtnEl}
        onclick={toggleAllTabsMenu}
      >
        {@html renderIconSvg('chevron-down', 12)}
      </button>
    </div>
  {/if}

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

  {#if overflowing}
    <MenuSurface
      open={allTabsOpen}
      entries={allTabsEntries}
      anchor={allTabsAnchor}
      placement="bottom-end"
      {focusStack}
      ignoreElements={[allTabsBtnEl]}
      ariaLabel={allTabsLabel}
      onClose={closeAllTabsMenu}
      onCloseAll={closeAllTabsMenu}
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
    height: calc(var(--tt-row-height, 21px) + 4px);
    min-height: calc(var(--tt-row-height, 21px) + 4px);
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
    line-height: calc(var(--tt-row-height, 21px) + 1px);
    white-space: nowrap;
    user-select: none;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tb-tab--drop-before {
    border-left: 2px solid var(--tt-cursor-accent);
  }

  .tt-tb-tab--drop-after {
    border-right: 2px solid var(--tt-cursor-accent);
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
    width: 6px;
    height: 6px;
    border-radius: var(--tt-radius-dot, 9999px);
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

  .tt-tb-overflow {
    flex: 0 0 auto;
    display: flex;
    align-items: stretch;
    box-sizing: border-box;
    border-left: 1px solid var(--tt-border);
  }

  .tt-tb-arrow,
  .tt-tb-all-tabs {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 100%;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    box-shadow: none;
  }

  .tt-tb-all-tabs {
    border-left: 1px solid var(--tt-border);
  }

  .tt-tb-arrow:hover:not(:disabled),
  .tt-tb-all-tabs:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-tb-arrow:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-tb-arrow:focus-visible,
  .tt-tb-all-tabs:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-tb-arrow :global(svg),
  .tt-tb-all-tabs :global(svg) {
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
