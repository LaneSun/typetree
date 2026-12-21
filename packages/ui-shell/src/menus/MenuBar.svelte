<script module lang="ts">
  import type { MenuLocation } from '@typetree/plugin-sdk';

  export interface MenuBarEntry {
    readonly id: string;
    readonly label: string;
    readonly location: MenuLocation;
    readonly mnemonic?: string;
  }

  export const DEFAULT_MENUBAR_ENTRIES: readonly MenuBarEntry[] = [
    { id: 'file', label: 'File', location: 'menubar/file', mnemonic: 'f' },
    { id: 'edit', label: 'Edit', location: 'menubar/edit', mnemonic: 'e' },
    { id: 'view', label: 'View', location: 'menubar/view', mnemonic: 'v' },
    {
      id: 'transform',
      label: 'Transform',
      location: 'menubar/transform',
      mnemonic: 't',
    },
    { id: 'help', label: 'Help', location: 'menubar/help', mnemonic: 'h' },
  ];
</script>

<script lang="ts">
  import type { FocusStack } from '@typetree/core';
  import type { ExtensionMenuItemDescriptor } from '@typetree/plugin-sdk';
  import type { AnchorRect } from '../contracts.js';
  import { isEditableEventTarget } from '../overlays/focus-bridge.js';
  import { fromSignal } from '../workbench/signal-bridge.svelte.js';
  import MenuSurface from './MenuSurface.svelte';
  import {
    resolveMenuEntries,
    type MenuRegistry,
    type ResolvedMenuEntry,
  } from './menu-registry.js';

  interface Props {
    menus?: readonly MenuBarEntry[];
    registry?: MenuRegistry;
    items?: readonly ExtensionMenuItemDescriptor[];
    context?: unknown | (() => unknown);
    focusStack?: FocusStack;
    ariaLabel?: string;
    locale?: string;
  }

  let {
    menus = DEFAULT_MENUBAR_ENTRIES,
    registry,
    items,
    context,
    focusStack,
    ariaLabel,
    locale,
  }: Props = $props();

  const isZh = $derived(locale !== undefined && locale.toLowerCase().startsWith('zh'));

  let barEl: HTMLDivElement | undefined = $state();
  let openIndex = $state<number | null>(null);
  let menuAnchor = $state<AnchorRect | null>(null);

  const menuEntries = $derived(menus);
  const registryReaders = new WeakMap<
    MenuRegistry,
    () => readonly ExtensionMenuItemDescriptor[]
  >();

  function readRegistryItems(
    activeRegistry: MenuRegistry,
  ): readonly ExtensionMenuItemDescriptor[] {
    let reader = registryReaders.get(activeRegistry);
    if (reader === undefined) {
      reader = fromSignal(activeRegistry.items);
      registryReaders.set(activeRegistry, reader);
    }
    return reader();
  }

  function resolveContext(): unknown {
    if (typeof context === 'function') {
      return (context as () => unknown)();
    }
    return context;
  }

  const activeMenu = $derived.by((): MenuBarEntry | null => {
    const index = openIndex;
    if (index === null) return null;
    return menuEntries[index] ?? null;
  });

  const activeContext = $derived.by((): unknown => {
    if (activeMenu === null) return undefined;
    return resolveContext();
  });

  const activeEntries = $derived.by((): readonly ResolvedMenuEntry[] => {
    const active = activeMenu;
    if (active === null) return [];
    const registryItems =
      registry !== undefined ? readRegistryItems(registry) : [];
    const propItems = items ?? [];
    const descriptors =
      registryItems.length > 0 && propItems.length > 0
        ? [...propItems, ...registryItems]
        : registryItems.length > 0
          ? registryItems
          : propItems;
    return resolveMenuEntries(descriptors, active.location, activeContext);
  });

  const ignoreList = $derived<readonly (HTMLElement | null | undefined)[]>([
    barEl,
  ]);

  function rectForIndex(index: number): AnchorRect | null {
    const el = barEl?.querySelector<HTMLButtonElement>(
      `[data-menu-index="${index}"]`,
    );
    if (el === null || el === undefined) return null;
    const rect = el.getBoundingClientRect();
    return {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }

  function closeMenu(): void {
    openIndex = null;
    menuAnchor = null;
  }

  function openMenu(index: number): void {
    if (menuEntries[index] === undefined) return;
    const anchor = rectForIndex(index);
    if (anchor === null) {
      closeMenu();
      return;
    }
    openIndex = index;
    menuAnchor = anchor;
  }

  function toggleMenu(index: number): void {
    if (openIndex === index) {
      closeMenu();
      return;
    }
    openMenu(index);
  }

  function navigateHorizontal(delta: -1 | 1): void {
    const current = openIndex;
    const count = menuEntries.length;
    if (current === null || count === 0) return;
    const next = (current + delta + count) % count;
    openMenu(next);
  }

  function mnemonicIndex(label: string, mnemonic: string): number {
    if (mnemonic.length === 0) return -1;
    return label.toLowerCase().indexOf(mnemonic.toLowerCase());
  }

  $effect(() => {
    if (typeof window === 'undefined') return;
    const entries = menuEntries;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      if (ev.isComposing || ev.defaultPrevented) return;
      if (isEditableEventTarget(ev)) return;
      if (entries.length === 0) return;
      const candidates: string[] = [];
      if (typeof ev.key === 'string' && ev.key.length === 1) {
        candidates.push(ev.key.toLowerCase());
      }
      if (typeof ev.code === 'string' && ev.code.startsWith('Key')) {
        candidates.push(ev.code.slice(3).toLowerCase());
      }
      if (candidates.length === 0) return;
      let index = -1;
      for (const candidate of candidates) {
        index = entries.findIndex(
          (menu) => (menu.mnemonic ?? '').toLowerCase() === candidate,
        );
        if (index >= 0) break;
      }
      if (index < 0) return;
      ev.preventDefault();
      if (openIndex === index) closeMenu();
      else openMenu(index);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  });
  function handleTriggerKeyDown(ev: KeyboardEvent, index: number): void {
    const count = menuEntries.length;
    if (count === 0) return;
    if (ev.key === 'ArrowDown' || ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      openMenu(index);
      return;
    }
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      const delta = ev.key === 'ArrowRight' ? 1 : -1;
      const next = (index + delta + count) % count;
      const nextBtn = barEl?.querySelector<HTMLButtonElement>(
        `[data-menu-index="${next}"]`,
      );
      nextBtn?.focus();
      if (openIndex !== null) openMenu(next);
    }
  }
</script>

<div
  class="tt-menubar"
  role="menubar"
  aria-label={ariaLabel ?? (isZh ? '菜单栏' : 'Menu bar')}
  bind:this={barEl}
>
  {#each menuEntries as menu, index (menu.id)}
    <button
      type="button"
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={openIndex === index ? 'true' : 'false'}
      aria-keyshortcuts={menu.mnemonic !== undefined
        ? `Alt+${menu.mnemonic.toUpperCase()}`
        : undefined}
      class={`tt-menubar-trigger${openIndex === index ? ' tt-menubar-trigger--open' : ''}`}
      data-menu-index={index}
      onclick={() => toggleMenu(index)}
      onkeydown={(ev) => handleTriggerKeyDown(ev, index)}
      onpointerenter={() => {
        if (openIndex !== null && openIndex !== index) {
          openMenu(index);
        }
      }}
    >
      {#if menu.mnemonic !== undefined && menu.mnemonic.length > 0}
        {#if mnemonicIndex(menu.label, menu.mnemonic) >= 0}
          {menu.label.slice(0, mnemonicIndex(menu.label, menu.mnemonic))}<span class="tt-menubar-mnemonic">{menu.label.slice(mnemonicIndex(menu.label, menu.mnemonic), mnemonicIndex(menu.label, menu.mnemonic) + menu.mnemonic.length)}</span>{menu.label.slice(mnemonicIndex(menu.label, menu.mnemonic) + menu.mnemonic.length)}
        {:else}
          {menu.label} (<span class="tt-menubar-mnemonic">{menu.mnemonic}</span>)
        {/if}
      {:else}
        {menu.label}
      {/if}
    </button>
  {/each}
</div>

{#if openIndex !== null && menuAnchor !== null && activeMenu !== null}
  <MenuSurface
    open={true}
    entries={activeEntries}
    anchor={menuAnchor}
    placement="bottom-start"
    ariaLabel={activeMenu.label}
    context={activeContext}
    {focusStack}
    depth={0}
    ignoreElements={ignoreList}
    onClose={closeMenu}
    onNavigateHorizontal={navigateHorizontal}
  />
{/if}

<style>
  .tt-menubar {
    display: flex;
    align-items: center;
    gap: 1px;
    height: 100%;
    padding: 0 4px;
    box-sizing: border-box;
  }

  .tt-menubar-trigger {
    height: 20px;
    padding: 0 6px;
    margin: 0;
    box-sizing: border-box;
    font-size: 11px;
    line-height: 20px;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
  }

  .tt-menubar-trigger:hover,
  .tt-menubar-trigger--open {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-menubar-trigger:focus-visible {
    outline: 1px solid var(--tt-focus-ring);
    outline-offset: -1px;
  }

  .tt-menubar-mnemonic {
    text-decoration: underline;
    text-underline-offset: 1px;
  }
</style>
