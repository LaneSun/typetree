<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { Snippet } from 'svelte';
  import type { AnchorRect } from '../contracts.js';
  import type {
    ResolvedMenuEntry,
    ResolvedMenuItem,
  } from '../menus/menu-registry.js';
  import { renderIconSvg } from '../tokens/icons.js';

  interface Props {
    fileName?: string;
    dirty?: boolean;
    sidebarOpen?: boolean;
    resolvedTheme?: 'dark' | 'light';
    onToggleSidebar?: () => void;
    onToggleTheme?: () => void;
    onOpenCommander?: (anchor?: AnchorRect | null) => void;
    menubar?: Snippet;
    leftActions?: Snippet;
    centerExtra?: Snippet;
    rightActions?: Snippet;
    editorTitleActions?: readonly ResolvedMenuEntry[];
    overflowActions?: readonly ResolvedMenuEntry[];
    actionContext?: unknown;
    focusStack?: FocusStack;
    locale?: string;
    bottomPanelOpen?: boolean;
    inspectorOpen?: boolean;
    showPanelToggles?: boolean;
    onToggleBottomPanel?: () => void;
    onToggleInspector?: () => void;
    framelessWindow?: boolean;
    windowMaximized?: boolean;
    windowFocused?: boolean;
    onMinimizeWindow?: () => void;
    onToggleMaximizeWindow?: () => void;
    onCloseWindow?: () => void;
  }

  let {
    sidebarOpen = false,
    onToggleSidebar,
    onOpenCommander,
    menubar,
    leftActions,
    centerExtra,
    rightActions,
    editorTitleActions,
    actionContext,
    locale,
    bottomPanelOpen = false,
    inspectorOpen = false,
    showPanelToggles = false,
    onToggleBottomPanel,
    onToggleInspector,
    framelessWindow = false,
    windowMaximized = false,
    windowFocused = true,
    onMinimizeWindow,
    onToggleMaximizeWindow,
    onCloseWindow,
  }: Props = $props();

  function detectMacPlatform(): boolean {
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as Navigator & {
      readonly userAgentData?: { readonly platform?: string };
    };
    const platform =
      nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? '';
    return /mac|iphone|ipad|ipod/i.test(platform);
  }

  function formatShortcutHint(shortcut: string | undefined): string {
    if (shortcut === undefined || shortcut.length === 0) return '';
    const isMac = detectMacPlatform();
    const parts = shortcut
      .split('+')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const mapped = parts.map((part) => {
      const lower = part.toLowerCase();
      if (
        lower === 'mod' ||
        lower === 'ctrl' ||
        lower === 'control' ||
        lower === 'cmd' ||
        lower === 'command' ||
        lower === 'meta' ||
        part === '⌘'
      ) {
        return isMac ? '⌘' : 'Ctrl';
      }
      if (lower === 'shift' || part === '⇧') {
        return isMac ? '⇧' : 'Shift';
      }
      if (lower === 'alt' || lower === 'option' || part === '⌥') {
        return isMac ? '⌥' : 'Alt';
      }
      return part;
    });
    return isMac ? mapped.join('') : mapped.join('+');
  }

  const isZh = $derived(
    locale !== undefined && locale.toLowerCase().startsWith('zh'),
  );
  const commanderShortcut = formatShortcutHint('Ctrl+K');
  const sidebarShortcut = formatShortcutHint('Ctrl+B');
  const bottomPanelShortcut = formatShortcutHint('Ctrl+J');
  const inspectorShortcut = formatShortcutHint('Ctrl+I');

  const editorTitleItems = $derived.by((): readonly ResolvedMenuItem[] => {
    const entries = editorTitleActions ?? [];
    const items: ResolvedMenuItem[] = [];
    for (const entry of entries) {
      if (entry.kind === 'item') items.push(entry);
    }
    return items;
  });

  const hasLeadingRight = $derived(
    rightActions !== undefined || editorTitleItems.length > 0,
  );
  const showLayoutGroup = $derived(
    showPanelToggles === true &&
      (onToggleSidebar !== undefined ||
        onToggleBottomPanel !== undefined ||
        onToggleInspector !== undefined),
  );
</script>

<header
  class={`tt-header${framelessWindow ? ' tt-header--frameless' : ''}${framelessWindow && windowMaximized ? ' tt-header--maximized' : ''}${framelessWindow && !windowFocused ? ' tt-header--unfocused' : ''}`}
>
  <div class="tt-hdr-left">
    {#if menubar}
      {@render menubar()}
    {/if}
    {#if leftActions}
      {@render leftActions()}
    {/if}
  </div>

  <div class="tt-hdr-center">
    <button
      type="button"
      class="tt-hdr-btn tt-hdr-cmd"
      aria-label={isZh
        ? `打开命令面板 (${commanderShortcut})`
        : `Open command palette (${commanderShortcut})`}
      title={isZh
        ? `打开命令面板 (${commanderShortcut})`
        : `Open command palette (${commanderShortcut})`}
      onclick={() => onOpenCommander?.(null)}
    >
      {@html renderIconSvg('command', 12)}
      <span class="tt-hdr-cmd-text">{isZh ? '搜索命令…' : 'Search commands…'}</span>
      <kbd class="tt-hdr-kbd">{commanderShortcut}</kbd>
    </button>
    {#if centerExtra}
      {@render centerExtra()}
    {/if}
  </div>

  <div class="tt-hdr-right">
    {#if rightActions}
      {@render rightActions()}
    {/if}
    {#each editorTitleItems as item (item.id)}
      <button
        type="button"
        class="tt-hdr-btn tt-hdr-action"
        aria-label={item.label}
        title={item.shortcut !== undefined
          ? `${item.label} (${formatShortcutHint(item.shortcut)})`
          : item.label}
        disabled={item.disabled}
        onclick={() => item.run?.(actionContext)}
      >
        {@html renderIconSvg(item.icon ?? 'dots', 12)}
        <span class="tt-hdr-action-label">{item.label}</span>
      </button>
    {/each}
    {#if showLayoutGroup}
      {#if hasLeadingRight}
        <span class="tt-hdr-sep" aria-hidden="true"></span>
      {/if}
      <div
        class="tt-hdr-layout-group"
        role="group"
        aria-label={isZh ? '面板布局' : 'Panel layout'}
      >
        {#if onToggleSidebar !== undefined}
          <button
            type="button"
            class={`tt-hdr-btn${sidebarOpen ? ' tt-hdr-btn--active' : ''}`}
            aria-label={isZh
              ? `切换侧边栏 (${sidebarShortcut})`
              : `Toggle sidebar (${sidebarShortcut})`}
            aria-pressed={sidebarOpen}
            title={isZh
              ? `切换侧边栏 (${sidebarShortcut})`
              : `Toggle sidebar (${sidebarShortcut})`}
            onclick={() => onToggleSidebar?.()}
          >
            {@html renderIconSvg('panel-left', 12)}
          </button>
        {/if}
        {#if onToggleBottomPanel !== undefined}
          <button
            type="button"
            class={`tt-hdr-btn${bottomPanelOpen ? ' tt-hdr-btn--active' : ''}`}
            aria-label={isZh
              ? `切换底部面板 (${bottomPanelShortcut})`
              : `Toggle bottom panel (${bottomPanelShortcut})`}
            aria-pressed={bottomPanelOpen}
            title={isZh
              ? `切换底部面板 (${bottomPanelShortcut})`
              : `Toggle bottom panel (${bottomPanelShortcut})`}
            onclick={() => onToggleBottomPanel?.()}
          >
            {@html renderIconSvg('panel-bottom', 12)}
          </button>
        {/if}
        {#if onToggleInspector !== undefined}
          <button
            type="button"
            class={`tt-hdr-btn${inspectorOpen ? ' tt-hdr-btn--active' : ''}`}
            aria-label={isZh
              ? `切换检查器 (${inspectorShortcut})`
              : `Toggle inspector (${inspectorShortcut})`}
            aria-pressed={inspectorOpen}
            title={isZh
              ? `切换检查器 (${inspectorShortcut})`
              : `Toggle inspector (${inspectorShortcut})`}
            onclick={() => onToggleInspector?.()}
          >
            {@html renderIconSvg('panel-right', 12)}
          </button>
        {/if}
      </div>
    {/if}
  </div>

  {#if framelessWindow}
    <div
      class="tt-win-controls"
      role="group"
      aria-label={isZh ? '窗口控制' : 'Window controls'}
    >
      <button
        type="button"
        class="tt-win-btn"
        data-window-control="minimize"
        aria-label={isZh ? '最小化窗口' : 'Minimize window'}
        title={isZh ? '最小化' : 'Minimize'}
        onclick={() => onMinimizeWindow?.()}
      >
        {@html renderIconSvg('window-minimize', 13)}
      </button>
      <button
        type="button"
        class="tt-win-btn"
        data-window-control="maximize"
        aria-label={windowMaximized
          ? isZh
            ? '还原窗口'
            : 'Restore window'
          : isZh
            ? '最大化窗口'
            : 'Maximize window'}
        title={windowMaximized
          ? isZh
            ? '还原'
            : 'Restore'
          : isZh
            ? '最大化'
            : 'Maximize'}
        onclick={() => onToggleMaximizeWindow?.()}
      >
        {@html renderIconSvg(
          windowMaximized ? 'window-restore' : 'window-maximize',
          13,
        )}
      </button>
      <button
        type="button"
        class="tt-win-btn tt-win-btn--close"
        data-window-control="close"
        aria-label={isZh ? '关闭窗口' : 'Close window'}
        title={isZh ? '关闭' : 'Close'}
        onclick={() => onCloseWindow?.()}
      >
        {@html renderIconSvg('x', 13)}
      </button>
    </div>
  {/if}
</header>

<style>
  .tt-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex: 0 0 auto;
    height: var(--tt-header-h, 27px);
    min-height: var(--tt-header-h, 27px);
    padding: 0 4px;
    box-sizing: border-box;
    background: var(--tt-bg-chrome, var(--tt-bg-elevated));
    border-bottom: 1px solid var(--tt-border);
    color: var(--tt-fg);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    box-shadow: none;
  }

  .tt-hdr-left {
    flex: 0 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 2px;
    height: 100%;
  }

  .tt-hdr-center {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 100%;
    overflow: hidden;
  }

  .tt-hdr-right {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 3px;
    height: 100%;
  }

  .tt-hdr-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 20px;
    min-width: 20px;
    padding: 0 4px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-sans, system-ui, sans-serif);
    font-size: var(--tt-font-size-xs, 11px);
    line-height: 20px;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-hdr-btn:hover {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-hdr-btn--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-hdr-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-hdr-btn:disabled {
    color: var(--tt-fg-disabled);
    cursor: default;
  }

  .tt-hdr-btn :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
    flex: 0 0 auto;
  }

  .tt-hdr-action-label {
    min-width: 0;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-hdr-cmd {
    flex: 0 1 320px;
    min-width: 120px;
    height: 20px;
    line-height: 18px;
    padding: 0 6px;
    justify-content: flex-start;
    border: 1px solid var(--tt-border);
    background: var(--tt-bg-sunken);
  }

  .tt-hdr-cmd:hover {
    border-color: var(--tt-border-strong);
  }

  .tt-hdr-cmd-text {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
  }

  .tt-hdr-kbd {
    flex: 0 0 auto;
    margin: 0 0 0 auto;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--tt-fg-muted);
    font-family: var(--tt-font-mono, ui-monospace, monospace);
    font-size: 10px;
    line-height: 18px;
    white-space: nowrap;
  }

  .tt-hdr-sep {
    flex: 0 0 auto;
    width: 1px;
    height: 14px;
    margin: 0 2px;
    background: var(--tt-border);
  }

  .tt-hdr-layout-group {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex: 0 0 auto;
  }

  .tt-header--frameless {
    --tt-win-bleed: var(--tt-window-border-size, 3px);
    padding: 0 0 0 4px;
    overflow: visible;
    user-select: none;
    -webkit-app-region: drag;
  }

  .tt-header--frameless.tt-header--maximized {
    --tt-win-bleed: 0px;
  }

  .tt-header--frameless :global(button),
  .tt-header--frameless :global(a),
  .tt-header--frameless :global(input),
  .tt-header--frameless :global([role='button']),
  .tt-header--frameless :global([role='menuitem']),
  .tt-header--frameless :global(.tt-menubar),
  .tt-header--frameless :global(.tt-wb-seg),
  .tt-header--frameless .tt-hdr-layout-group,
  .tt-header--frameless .tt-win-controls {
    -webkit-app-region: no-drag;
  }

  .tt-win-controls {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: stretch;
    align-self: flex-start;
    flex: 0 0 auto;
    margin-top: calc(0px - var(--tt-win-bleed, 3px));
    margin-right: calc(0px - var(--tt-win-bleed, 3px));
    margin-bottom: -1px;
    height: calc(100% + var(--tt-win-bleed, 3px) + 1px);
    padding: 0;
    background: var(--tt-window-border);
    border-radius: var(--tt-radius, 0px);
    box-shadow: none;
  }

  .tt-header--unfocused .tt-win-controls {
    background: var(--tt-window-border-inactive, var(--tt-window-border));
  }

  .tt-win-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 36px;
    width: 36px;
    height: 100%;
    padding: 0;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-window-ctrl-fg, var(--tt-fg));
    cursor: pointer;
    box-shadow: none;
  }

  .tt-header--unfocused .tt-win-btn {
    color: var(--tt-fg-muted);
  }

  .tt-win-btn:hover {
    background: var(--tt-window-ctrl-hover-bg);
    color: var(--tt-fg-bright);
  }

  .tt-win-btn:active {
    background: var(--tt-window-ctrl-active-bg);
    color: var(--tt-fg-bright);
  }

  .tt-win-btn--close:hover {
    background: var(--tt-window-close-hover-bg);
    color: var(--tt-window-close-hover-fg);
  }

  .tt-win-btn--close:active {
    background: var(--tt-window-close-active-bg);
    color: var(--tt-window-close-hover-fg);
  }

  .tt-win-btn:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-win-btn :global(svg) {
    display: block;
    width: 13px;
    height: 13px;
    flex: 0 0 auto;
  }
</style>
