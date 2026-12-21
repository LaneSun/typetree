<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { ExtensionMenuItemDescriptor } from '@typetree/plugin-sdk';
  import type { WorkbenchTabView } from '@typetree/ui-shell';
  import {
    MenuSurface,
    buildTabContextMenuEntries,
    fromSignal,
    renderIconSvg,
    resolveMenuEntries,
    type AnchorRect,
    type MenuRegistry,
    type ResolvedMenuEntry,
  } from '@typetree/ui-shell';

  interface Props {
    tabs: readonly WorkbenchTabView[];
    locale?: string;
    menuRegistry?: MenuRegistry;
    menuContext?: unknown | (() => unknown);
    focusStack?: FocusStack;
    onSelectTab: (tabId: string) => void;
    onCloseTab: (tabId: string) => void;
    onNewTab: () => void;
    onCloseOtherTabs?: (tabId: string) => void;
    onCloseAllTabs?: () => void;
    onDuplicateTab?: (tabId: string) => void;
    onCopyTabPath?: (tabId: string) => void;
    onSaveTab?: (tabId: string) => void;
    onCloseTabsToRight?: (tabId: string) => void;
    onCloseSavedTabs?: () => void;
    onRevealInFolder?: (tabId: string) => void;
  }

  let {
    tabs,
    locale,
    menuRegistry,
    menuContext,
    focusStack,
    onSelectTab,
    onCloseTab,
    onNewTab,
    onCloseOtherTabs,
    onCloseAllTabs,
    onDuplicateTab,
    onCopyTabPath,
    onSaveTab,
    onCloseTabsToRight,
    onCloseSavedTabs,
    onRevealInFolder,
  }: Props = $props();

  const isEn = $derived((locale ?? 'zh-CN').toLowerCase().startsWith('en'));

  interface TabContextMenuState {
    readonly tab: WorkbenchTabView;
    readonly anchor: AnchorRect;
  }

  let tabMenu = $state<TabContextMenuState | null>(null);
  let listEl = $state<HTMLDivElement | null>(null);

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
        onCloseTabsToRight,
        onCloseSavedTabs,
        onCloseAllTabs,
        onDuplicateTab,
        onCopyTabPath:
          onCopyTabPath ??
          (() => {
            void navigator.clipboard
              ?.writeText(tab.filePath ?? tab.title)
              .catch(() => {});
          }),
        onRevealInFolder,
      },
      isEn,
    );
    const registryDescriptors =
      menuRegistry !== undefined ? readRegistryItems(menuRegistry) : [];
    return resolveMenuEntries(
      [...builtins, ...registryDescriptors],
      'tab/context',
      ctx,
    );
  });

  function handleRowContextMenu(event: MouseEvent, tab: WorkbenchTabView): void {
    event.preventDefault();
    tabMenu = {
      tab,
      anchor: { x: event.clientX, y: event.clientY, width: 0, height: 0 },
    };
  }

  function closeTabMenu(): void {
    tabMenu = null;
  }

  function focusAdjacentRow(
    currentTarget: EventTarget | null,
    delta: number,
  ): void {
    if (listEl === null) return;
    const rows = Array.from(
      listEl.querySelectorAll<HTMLElement>('.tt-ed-row'),
    );
    const index = rows.findIndex((row) => row === currentTarget);
    const next = index >= 0 ? rows[index + delta] : undefined;
    next?.focus();
  }

  function handleRowKeyDown(event: KeyboardEvent, tabId: string): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusAdjacentRow(
        event.currentTarget,
        event.key === 'ArrowDown' ? 1 : -1,
      );
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelectTab(tabId);
    }
  }
</script>

<div class="tt-ed">
  <div
    class="tt-ed-list tt-scrollbar"
    role="tablist"
    aria-label={isEn ? 'Open editors' : '打开的编辑器'}
    bind:this={listEl}
  >
    {#if tabs.length === 0}
      <div class="tt-ed-empty">
        {isEn ? 'No open editors' : '无打开的编辑器'}
      </div>
    {:else}
      {#each tabs as tab (tab.id)}
        <div
          class={`tt-ed-row${tab.isActive ? ' tt-ed-row--active' : ''}`}
          role="tab"
          tabindex={tab.isActive ? 0 : -1}
          aria-selected={tab.isActive}
          data-tab-id={tab.id}
          onclick={() => onSelectTab(tab.id)}
          onkeydown={(event) => handleRowKeyDown(event, tab.id)}
          onauxclick={(event) => {
            if (event.button === 1) {
              event.preventDefault();
              onCloseTab(tab.id);
            }
          }}
          oncontextmenu={(event) => handleRowContextMenu(event, tab)}
        >
          {#if tab.formatBadge}
            <span class="tt-ed-badge">{tab.formatBadge}</span>
          {/if}
          <span class="tt-ed-title" title={tab.filePath ?? tab.title}
            >{tab.title}</span
          >
          {#if tab.diagnosticCount !== undefined && tab.diagnosticCount > 0}
            <span
              class="tt-ed-diag"
              title={`${tab.diagnosticCount} ${isEn ? 'diagnostics' : '个诊断'}`}
            >{tab.diagnosticCount}</span>
          {/if}
          {#if tab.dirty}
            <span
              class="tt-ed-dirty"
              role="img"
              aria-label={isEn ? 'Unsaved changes' : '未保存的更改'}
              title={isEn ? 'Unsaved changes' : '未保存的更改'}
            >
              <span class="tt-ed-dirty-dot" aria-hidden="true"></span>
            </span>
          {/if}
          <button
            type="button"
            class="tt-ed-close"
            aria-label={isEn ? 'Close tab' : '关闭标签页'}
            title={isEn ? 'Close tab' : '关闭标签页'}
            onclick={(event) => {
              event.stopPropagation();
              onCloseTab(tab.id);
            }}
          >
            {@html renderIconSvg('x', 12)}
          </button>
        </div>
      {/each}
    {/if}
  </div>

  <button type="button" class="tt-ed-new" onclick={onNewTab}>
    {isEn ? '+ New Tab' : '+ 新建标签页'}
  </button>

  {#if tabMenu !== null}
    <MenuSurface
      open={true}
      entries={tabContextEntries}
      anchor={tabMenu.anchor}
      placement="point"
      context={tabMenuContext}
      {focusStack}
      ariaLabel={isEn ? 'Tab menu' : '标签页菜单'}
      onClose={closeTabMenu}
      onCloseAll={closeTabMenu}
    />
  {/if}
</div>

<style>
  .tt-ed {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    overflow: hidden;
    background: var(--tt-bg-panel, var(--tt-bg-sunken));
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, -apple-system, sans-serif);
    font-size: 11px;
    line-height: 16px;
  }

  .tt-ed-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .tt-ed-row {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 21px;
    min-height: 21px;
    padding: 0 4px 0 6px;
    box-sizing: border-box;
    border-left: 2px solid transparent;
    border-bottom: 1px solid var(--tt-border);
    background: transparent;
    color: var(--tt-fg);
    white-space: nowrap;
    cursor: pointer;
    outline: none;
    user-select: none;
  }

  .tt-ed-row:last-child {
    border-bottom: 0;
  }

  .tt-ed-row:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ed-row:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ed-row--active {
    border-left: 2px solid var(--tt-cursor-accent);
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-ed-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    height: 14px;
    padding: 0 3px;
    box-sizing: border-box;
    border: 1px solid var(--tt-border);
    border-radius: 0px;
    background: var(--tt-bg-sunken);
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-ed-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-ed-diag {
    flex: 0 0 auto;
    color: var(--tt-hue-red-fg);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 9px;
    line-height: 12px;
    white-space: nowrap;
  }

  .tt-ed-dirty {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 8px;
    height: 14px;
  }

  .tt-ed-dirty-dot {
    display: block;
    width: 6px;
    height: 6px;
    border-radius: var(--tt-radius-dot, 9999px);
    background: var(--tt-hue-amber-fg);
  }

  .tt-ed-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 16px;
    width: 16px;
    height: 16px;
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    cursor: pointer;
    opacity: 0;
    outline: none;
  }

  .tt-ed-row:hover .tt-ed-close,
  .tt-ed-row:focus-within .tt-ed-close {
    opacity: 1;
  }

  .tt-ed-row--active .tt-ed-close {
    opacity: 0.65;
  }

  .tt-ed-row--active:hover .tt-ed-close,
  .tt-ed-row--active:focus-within .tt-ed-close {
    opacity: 1;
  }

  .tt-ed-close:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-ed-close:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ed-close :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-ed-new {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    width: 100%;
    height: 21px;
    min-height: 21px;
    margin: 0;
    padding: 0 5px;
    box-sizing: border-box;
    border: 0;
    border-top: 1px solid var(--tt-border);
    border-radius: 0px;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: inherit;
    font-size: 11px;
    line-height: 20px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    outline: none;
  }

  .tt-ed-new:hover {
    background: var(--tt-bg-hover);
    color: var(--tt-fg-bright);
  }

  .tt-ed-new:focus-visible {
    outline: 1px solid var(--tt-focus-ring, var(--tt-cursor-accent));
    outline-offset: -1px;
  }

  .tt-ed-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px 8px;
    color: var(--tt-fg-muted);
    font-size: 11px;
    line-height: 16px;
  }
</style>
