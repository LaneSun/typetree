<script module lang="ts">
  interface ActiveMenuEntry {
    readonly el: HTMLElement;
    readonly parentId: string | null;
  }

  const activeMenus = new Map<string, ActiveMenuEntry>();
  let nextMenuSeq = 0;

  function isNodeWithin(target: EventTarget | null, container: HTMLElement): boolean {
    let node: unknown = target;
    const visited = new Set<unknown>();
    while (
      node !== null &&
      node !== undefined &&
      (typeof node === 'object' || typeof node === 'function')
    ) {
      if (visited.has(node)) return false;
      visited.add(node);
      if (node === container) return true;
      const record = node as Record<string, unknown>;
      const parentNode = record.parentNode;
      if (parentNode !== null && parentNode !== undefined) {
        node = parentNode;
        continue;
      }
      const host = record.host;
      if (host !== null && host !== undefined) {
        node = host;
        continue;
      }
      return false;
    }
    return false;
  }

  export function ensurePortalRoot(doc: Document): HTMLElement | null {
    const existing = doc.querySelector<HTMLElement>(
      '[data-tt-portal-root="true"]',
    );
    if (existing !== null) return existing;
    const body = doc.body;
    if (body === null) return null;
    const el = doc.createElement('div');
    el.className = 'tt-portal-root';
    el.setAttribute('data-tt-portal-root', 'true');
    el.style.cssText =
      'position: fixed; inset: 0; pointer-events: none; z-index: var(--tt-z-portal-root, 900); contain: none; transform: none;';
    body.appendChild(el);
    return el;
  }

  export function isNodeInMenuSubtree(
    target: EventTarget | null,
    rootMenuId: string,
  ): boolean {
    if (target === null || target === undefined) return false;
    const ids = new Set<string>();
    ids.add(rootMenuId);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, entry] of activeMenus) {
        if (ids.has(id)) continue;
        if (entry.parentId !== null && ids.has(entry.parentId)) {
          ids.add(id);
          changed = true;
        }
      }
    }
    for (const id of ids) {
      const entry = activeMenus.get(id);
      if (entry !== undefined && isNodeWithin(target, entry.el)) {
        return true;
      }
    }
    return false;
  }

  function isNodeInDescendantMenu(
    target: EventTarget | null,
    parentMenuId: string,
  ): boolean {
    if (target === null || target === undefined) return false;
    const ids = new Set<string>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, entry] of activeMenus) {
        if (ids.has(id)) continue;
        if (
          entry.parentId !== null &&
          (entry.parentId === parentMenuId || ids.has(entry.parentId))
        ) {
          ids.add(id);
          changed = true;
        }
      }
    }
    for (const id of ids) {
      const entry = activeMenus.get(id);
      if (entry !== undefined && isNodeWithin(target, entry.el)) {
        return true;
      }
    }
    return false;
  }

  export function nextMenuPortalId(): string {
    nextMenuSeq += 1;
    return `tt-menu-${nextMenuSeq}`;
  }
</script>

<script lang="ts">
  import { FocusLayer } from '@typetree/core';
  import type { FocusKeyEvent, FocusStack } from '@typetree/core';
  import type { AnchorRect } from '../contracts.js';
  import { renderIconSvg } from '../tokens/icons.js';
  import type {
    ResolvedMenuEntry,
    ResolvedMenuItem,
  } from './menu-registry.js';
  import Self from './MenuSurface.svelte';

  interface Props {
    open: boolean;
    entries: readonly ResolvedMenuEntry[];
    anchor: AnchorRect | null;
    placement?: 'point' | 'bottom-start' | 'bottom-end' | 'right-start' | 'left-start';
    offset?: number;
    minWidth?: number;
    maxWidth?: number;
    ariaLabel?: string;
    context?: unknown;
    focusStack?: FocusStack;
    depth?: number;
    parentPortalId?: string;
    portalId?: string;
    ignoreElements?: readonly (HTMLElement | null | undefined)[];
    initialFocusFirst?: boolean;
    onSelect?: (item: ResolvedMenuItem) => void;
    onClose?: () => void;
    onCloseAll?: () => void;
    onNavigateHorizontal?: (delta: -1 | 1) => void;
  }

  let {
    open,
    entries,
    anchor,
    placement = 'point',
    offset = 2,
    minWidth,
    maxWidth,
    ariaLabel = 'Menu',
    context,
    focusStack,
    depth = 0,
    parentPortalId,
    portalId,
    ignoreElements,
    initialFocusFirst = false,
    onSelect,
    onClose,
    onCloseAll,
    onNavigateHorizontal,
  }: Props = $props();

  let menuEl: HTMLDivElement | undefined = $state();
  let positioned = $state(false);
  let pos = $state<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  let activeIndex = $state(-1);
  let openSubmenuIndex = $state<number | null>(null);
  let submenuAnchor = $state<AnchorRect | null>(null);
  let submenuFocusFirst = $state(false);
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackId: string | null = null;

  const menuId = $derived.by((): string => {
    if (portalId !== undefined) return portalId;
    if (fallbackId === null) fallbackId = nextMenuPortalId();
    return fallbackId;
  });

  const hasLeading = $derived(
    entries.some(
      (entry) =>
        entry.kind === 'item' &&
        (entry.checked !== undefined || Boolean(entry.icon)),
    ),
  );
  const hasMeta = $derived(
    entries.some(
      (entry) =>
        entry.kind === 'item' &&
        (Boolean(entry.shortcut) || Boolean(entry.detail)),
    ),
  );
  const hasSubmenu = $derived(
    entries.some(
      (entry) =>
        entry.kind === 'item' &&
        entry.submenu !== undefined &&
        entry.submenu.length > 0,
    ),
  );
  const gridColumns = $derived.by((): string => {
    const columns: string[] = [];
    if (hasLeading) columns.push('14px');
    columns.push('minmax(96px, 1fr)');
    if (hasMeta) columns.push('auto');
    if (hasSubmenu) columns.push('12px');
    return columns.join(' ');
  });

  const zIndex = $derived(
    depth === 0
      ? 'var(--tt-z-menu, 940)'
      : `calc(var(--tt-z-submenu, 945) + ${depth - 1})`,
  );

  const menuStyle = $derived.by((): string => {
    const parts: string[] = [
      `left: ${pos.x}px`,
      `top: ${pos.y}px`,
      `z-index: ${zIndex}`,
      `--tt-menu-cols: ${gridColumns}`,
    ];
    if (minWidth !== undefined) parts.push(`min-width: ${minWidth}px`);
    if (maxWidth !== undefined) parts.push(`max-width: ${maxWidth}px`);
    if (!positioned) parts.push('visibility: hidden', 'pointer-events: none');
    return parts.join('; ') + ';';
  });

  const activeSubmenuEntries = $derived.by(
    (): readonly ResolvedMenuEntry[] => {
      const index = openSubmenuIndex;
      if (index === null) return [];
      const entry = entries[index];
      if (entry === undefined || entry.kind !== 'item') return [];
      return entry.submenu ?? [];
    },
  );

  const submenuOpen = $derived(
    openSubmenuIndex !== null &&
      submenuAnchor !== null &&
      activeSubmenuEntries.length > 0,
  );

  function portalTarget(node: HTMLElement): () => void {
    const root = ensurePortalRoot(node.ownerDocument ?? document);
    if (root !== null && node.parentNode !== root) {
      root.appendChild(node);
    }
    return () => {
      if (node.parentNode !== null) {
        node.parentNode.removeChild(node);
      }
    };
  }

  function isSelectable(entry: ResolvedMenuEntry | undefined): entry is ResolvedMenuItem {
    return entry !== undefined && entry.kind === 'item' && !entry.disabled;
  }

  function selectableIndices(list: readonly ResolvedMenuEntry[]): number[] {
    const result: number[] = [];
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (isSelectable(entry)) result.push(i);
    }
    return result;
  }

  function firstSelectableIndex(list: readonly ResolvedMenuEntry[] = entries): number {
    for (let i = 0; i < list.length; i++) {
      if (isSelectable(list[i])) return i;
    }
    return -1;
  }

  function lastSelectableIndex(list: readonly ResolvedMenuEntry[] = entries): number {
    for (let i = list.length - 1; i >= 0; i--) {
      if (isSelectable(list[i])) return i;
    }
    return -1;
  }

  function scrollRowIntoView(index: number): void {
    const el = menuEl?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }

  function setActive(index: number, scroll = false): void {
    const entry = entries[index];
    if (!isSelectable(entry)) return;
    if (activeIndex !== index) activeIndex = index;
    if (scroll) scrollRowIntoView(index);
  }

  function moveActive(delta: 1 | -1): void {
    const selectable = selectableIndices(entries);
    if (selectable.length === 0) return;
    const currentPos = selectable.indexOf(activeIndex);
    let nextPos: number;
    if (currentPos < 0) {
      nextPos = delta > 0 ? 0 : selectable.length - 1;
    } else {
      nextPos = (currentPos + delta + selectable.length) % selectable.length;
    }
    const nextIndex = selectable[nextPos];
    if (nextIndex !== undefined) setActive(nextIndex, true);
  }

  function jumpToEdge(first: boolean): void {
    const index = first ? firstSelectableIndex() : lastSelectableIndex();
    if (index >= 0) setActive(index, true);
  }

  function typeahead(key: string): void {
    const needle = key.toLowerCase();
    const count = entries.length;
    if (count === 0) return;
    const start = activeIndex + 1;
    for (let step = 0; step < count; step++) {
      const index = (start + step) % count;
      const entry = entries[index];
      if (isSelectable(entry) && entry.label.toLowerCase().startsWith(needle)) {
        setActive(index, true);
        return;
      }
    }
  }

  function clearCloseTimer(): void {
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function closeSubmenu(): void {
    openSubmenuIndex = null;
    submenuAnchor = null;
    submenuFocusFirst = false;
  }

  function scheduleSubmenuClose(): void {
    if (openSubmenuIndex === null) return;
    clearCloseTimer();
    const pendingIndex = openSubmenuIndex;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (openSubmenuIndex === pendingIndex) {
        closeSubmenu();
      }
    }, 140);
  }

  function openSubmenuForIndex(
    index: number,
    focusFirst: boolean,
    sourceEl?: HTMLElement | null,
  ): void {
    const entry = entries[index];
    if (
      entry === undefined ||
      entry.kind !== 'item' ||
      entry.disabled ||
      entry.submenu === undefined ||
      entry.submenu.length === 0
    ) {
      return;
    }
    const rowEl =
      sourceEl ??
      menuEl?.querySelector<HTMLElement>(`[data-index="${index}"]`) ??
      null;
    if (rowEl === null) return;
    const rect = rowEl.getBoundingClientRect();
    clearCloseTimer();
    openSubmenuIndex = index;
    submenuAnchor = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    };
    submenuFocusFirst = focusFirst;
  }

  function handleRowPointerEnter(
    index: number,
    entry: ResolvedMenuItem,
    el: HTMLElement | null,
  ): void {
    if (entry.disabled) return;
    activeIndex = index;
    clearCloseTimer();
    if (entry.submenu !== undefined && entry.submenu.length > 0) {
      openSubmenuForIndex(index, false, el);
    } else if (openSubmenuIndex !== null) {
      scheduleSubmenuClose();
    }
  }

  function notifyMenuClosed(): void {
    if (depth > 0) {
      if (onClose !== undefined) onClose();
      else onCloseAll?.();
      return;
    }
    if (onCloseAll !== undefined) onCloseAll();
    if (onClose !== undefined) onClose();
  }

  function closeSelf(): void {
    clearCloseTimer();
    closeSubmenu();
    notifyMenuClosed();
  }

  function closeAll(): void {
    clearCloseTimer();
    closeSubmenu();
    if (depth > 0) {
      if (onCloseAll !== undefined) onCloseAll();
      else onClose?.();
      return;
    }
    if (onCloseAll !== undefined) onCloseAll();
    if (onClose !== undefined) onClose();
  }

  function handleCloseAll(): void {
    closeAll();
  }

  function activateIndex(index: number): void {
    const entry = entries[index];
    if (!isSelectable(entry)) return;
    const hasChildSubmenu =
      entry.submenu !== undefined && entry.submenu.length > 0;
    if (hasChildSubmenu && entry.run === undefined) {
      openSubmenuForIndex(index, true);
      return;
    }
    const currentContext = context;
    const selectHandler = onSelect;
    closeAll();
    entry.run?.(currentContext);
    selectHandler?.(entry);
  }

  function handleKey(ev: FocusKeyEvent): boolean {
    switch (ev.key) {
      case 'ArrowDown':
        moveActive(1);
        return true;
      case 'ArrowUp':
        moveActive(-1);
        return true;
      case 'Home':
        jumpToEdge(true);
        return true;
      case 'End':
        jumpToEdge(false);
        return true;
      case 'ArrowRight': {
        const entry = entries[activeIndex];
        if (
          isSelectable(entry) &&
          entry.submenu !== undefined &&
          entry.submenu.length > 0
        ) {
          openSubmenuForIndex(activeIndex, true);
        } else if (depth === 0) {
          onNavigateHorizontal?.(1);
        }
        return true;
      }
      case 'ArrowLeft':
        if (depth > 0) {
          closeSelf();
        } else {
          onNavigateHorizontal?.(-1);
        }
        return true;
      case 'Enter':
      case ' ':
        activateIndex(activeIndex);
        return true;
      case 'Escape':
        closeSelf();
        return true;
      default: {
        const key = ev.key;
        if (
          key.length === 1 &&
          !ev.ctrlKey &&
          !ev.metaKey &&
          !ev.altKey
        ) {
          typeahead(key);
        }
        return true;
      }
    }
  }

  function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
  }

  $effect(() => {
    if (!open) return;
    const el = menuEl;
    if (el === undefined) return;
    const id = menuId;
    activeMenus.set(id, { el, parentId: parentPortalId ?? null });
    return () => {
      const existing = activeMenus.get(id);
      if (existing !== undefined && existing.el === el) {
        activeMenus.delete(id);
      }
    };
  });

  $effect(() => {
    if (!open) {
      clearCloseTimer();
      closeSubmenu();
      activeIndex = -1;
      positioned = false;
      return;
    }
    return () => {
      clearCloseTimer();
    };
  });

  $effect(() => {
    if (!open) return;
    const currentEntries = entries;
    const focusFirst = initialFocusFirst === true;
    void currentEntries;
    activeIndex = focusFirst ? firstSelectableIndex(currentEntries) : -1;
  });

  $effect(() => {
    const isOpen = open;
    const currentAnchor = anchor;
    const currentEntries = entries;
    const currentPlacement = placement;
    const currentOffset = offset;
    void minWidth;
    void maxWidth;
    if (!isOpen) {
      positioned = false;
      return;
    }
    const el = menuEl;
    if (el === undefined) return;
    void currentEntries;
    const rect = el.getBoundingClientRect();
    const win =
      el.ownerDocument?.defaultView ??
      (globalThis as { window?: Window }).window;
    if (win === undefined || win === null) return;
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const w = rect.width;
    const h = rect.height;
    const margin = 8;
    const gap = currentOffset;
    if (currentAnchor === null) {
      pos = { x: margin, y: margin };
      positioned = true;
      return;
    }
    const ax = currentAnchor.x;
    const ay = currentAnchor.y;
    const aw = currentAnchor.width ?? 0;
    const ah = currentAnchor.height ?? 0;
    let x = ax;
    let y = ay;

    if (currentPlacement === 'point') {
      if (x + w > vw - margin) x = ax - w;
      if (y + h > vh - margin) y = ay - h;
    } else if (
      currentPlacement === 'bottom-start' ||
      currentPlacement === 'bottom-end'
    ) {
      x = currentPlacement === 'bottom-end' ? ax + aw - w : ax;
      y = ay + ah + gap;
      if (currentPlacement === 'bottom-start') {
        if (x + w > vw - margin) x = ax + aw - w;
      } else if (x < margin) {
        x = ax;
      }
      if (y + h > vh - margin) {
        const spaceAbove = ay - gap;
        const spaceBelow = vh - (ay + ah + gap);
        if (spaceAbove > spaceBelow) {
          y = ay - h - gap;
        }
      }
    } else if (
      currentPlacement === 'right-start' ||
      currentPlacement === 'left-start'
    ) {
      if (currentPlacement === 'right-start') {
        x = ax + aw - 1;
        y = ay - 3;
        if (x + w > vw - margin) {
          const leftX = ax - w + 1;
          const spaceLeft = ax;
          const spaceRight = vw - (ax + aw);
          if (spaceLeft > spaceRight) x = leftX;
        }
      } else {
        x = ax - w + 1;
        y = ay - 3;
        if (x < margin) {
          const rightX = ax + aw - 1;
          const spaceLeft = ax;
          const spaceRight = vw - (ax + aw);
          if (spaceRight > spaceLeft) x = rightX;
        }
      }
    }

    const maxX = Math.max(margin, vw - w - margin);
    const maxY = Math.max(margin, vh - h - margin);
    x = clamp(x, margin, maxX);
    y = clamp(y, margin, maxY);
    pos = { x: Math.round(x), y: Math.round(y) };
    positioned = true;
  });

  $effect(() => {
    if (!open) return;
    if (focusStack === undefined) return;
    const dispose = focusStack.push({
      id: `ui-shell:menu:${menuId}`,
      layer: FocusLayer.Popover,
      onKey: handleKey,
      onCancel: closeSelf,
    });
    return () => {
      dispose();
    };
  });

  $effect(() => {
    if (!open || focusStack !== undefined) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (submenuOpen) return;
      const keyEvent: FocusKeyEvent = {
        key: typeof ev.key === 'string' ? ev.key : '',
        code: typeof ev.code === 'string' ? ev.code : undefined,
        ctrlKey: Boolean(ev.ctrlKey),
        metaKey: Boolean(ev.metaKey),
        shiftKey: Boolean(ev.shiftKey),
        altKey: Boolean(ev.altKey),
      };
      if (handleKey(keyEvent)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    document.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      document.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  });

  $effect(() => {
    if (!open) return;
    if (openSubmenuIndex === null) return;
    const onPointerMove = (ev: PointerEvent): void => {
      if (isNodeInDescendantMenu(ev.target, menuId)) {
        clearCloseTimer();
      }
    };
    document.addEventListener('pointermove', onPointerMove, { capture: true });
    return () => {
      document.removeEventListener('pointermove', onPointerMove, {
        capture: true,
      });
    };
  });

  $effect(() => {
    if (!open || depth !== 0) return;
    const doc = document;
    const win = doc.defaultView ?? window;
    const ignored = ignoreElements ?? [];
    const onPointerDown = (ev: Event): void => {
      const path =
        typeof ev.composedPath === 'function'
          ? ev.composedPath()
          : [ev.target];
      for (const node of path) {
        if (isNodeInMenuSubtree(node as EventTarget, menuId)) return;
        for (const ignore of ignored) {
          if (ignore === null || ignore === undefined) continue;
          if (
            node === ignore ||
            isNodeWithin(node as EventTarget, ignore)
          ) {
            return;
          }
        }
      }
      const target = ev.target;
      for (const ignore of ignored) {
        if (ignore === null || ignore === undefined) continue;
        if (isNodeWithin(target, ignore)) return;
      }
      closeAll();
    };
    const onResize = (): void => closeAll();
    const onBlur = (): void => closeAll();
    const onScroll = (ev: Event): void => {
      if (isNodeInMenuSubtree(ev.target, menuId)) return;
      closeAll();
    };
    doc.addEventListener('pointerdown', onPointerDown, { capture: true });
    doc.addEventListener('scroll', onScroll, { capture: true });
    win.addEventListener('resize', onResize);
    win.addEventListener('blur', onBlur);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, { capture: true });
      doc.removeEventListener('scroll', onScroll, { capture: true });
      win.removeEventListener('resize', onResize);
      win.removeEventListener('blur', onBlur);
    };
  });
</script>

{#if open}
  <div
    {@attach portalTarget}
    bind:this={menuEl}
    class="tt-menu tt-scrollbar"
    role="menu"
    tabindex="-1"
    aria-label={ariaLabel}
    style={menuStyle}
    oncontextmenu={(ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    }}
  >
    {#each entries as entry, index (entry.id + ':' + index)}
      {#if entry.kind === 'separator'}
        <div role="separator" class="tt-menu-sep"></div>
      {:else}
        <button
          type="button"
          tabindex="-1"
          role="menuitem"
          aria-disabled={entry.disabled ? 'true' : undefined}
          aria-haspopup={entry.submenu !== undefined && entry.submenu.length > 0 ? 'menu' : undefined}
          class={`tt-menu-item${index === activeIndex ? ' tt-menu-item--active' : ''}${entry.danger ? ' tt-menu-item--danger' : ''}${entry.disabled ? ' tt-menu-item--disabled' : ''}`}
          data-index={index}
          disabled={entry.disabled}
          onpointerdown={(ev) => ev.preventDefault()}
          onpointerenter={(ev) =>
            handleRowPointerEnter(
              index,
              entry,
              ev.currentTarget as HTMLElement | null,
            )}
          onpointermove={() => {
            if (!entry.disabled) setActive(index, false);
          }}
          onclick={() => activateIndex(index)}
        >
          {#if hasLeading}
            <span class="tt-menu-lead" aria-hidden="true">
              {#if entry.checked === true}
                {@html renderIconSvg('check', 12)}
              {:else if entry.icon}
                {@html renderIconSvg(entry.icon, 12)}
              {/if}
            </span>
          {/if}
          <span class="tt-menu-label">{entry.label}</span>
          {#if hasMeta}
            <span class="tt-menu-meta">{entry.shortcut ?? entry.detail ?? ''}</span>
          {/if}
          {#if hasSubmenu}
            <span class="tt-menu-arrow" aria-hidden="true">
              {#if entry.submenu !== undefined && entry.submenu.length > 0}
                {@html renderIconSvg('chevron-right', 12)}
              {/if}
            </span>
          {/if}
        </button>
      {/if}
    {/each}
  </div>

  {#if submenuOpen && submenuAnchor !== null}
    <Self
      open={true}
      entries={activeSubmenuEntries}
      anchor={submenuAnchor}
      placement="right-start"
      context={context}
      focusStack={focusStack}
      depth={depth + 1}
      parentPortalId={menuId}
      portalId={`${menuId}-sub-${openSubmenuIndex ?? 0}`}
      ignoreElements={ignoreElements}
      initialFocusFirst={submenuFocusFirst}
      onSelect={onSelect}
      onNavigateHorizontal={onNavigateHorizontal}
      onClose={() => {
        openSubmenuIndex = null;
        submenuAnchor = null;
        submenuFocusFirst = false;
      }}
      onCloseAll={handleCloseAll}
    />
  {/if}
{/if}

<style>
  .tt-menu {
    position: fixed;
    box-sizing: border-box;
    min-width: 168px;
    max-width: min(420px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    overflow-y: auto;
    padding: 3px;
    border: 1px solid var(--tt-border-strong);
    border-radius: var(--tt-radius, 0px);
    background: var(--tt-bg-elevated);
    color: var(--tt-fg);
    box-shadow: none;
    font-family: var(--tt-font-sans);
    font-size: 12px;
    pointer-events: auto;
    outline: none;
    user-select: none;
  }

  .tt-menu-item {
    display: grid;
    grid-template-columns: var(--tt-menu-cols, minmax(0, 1fr));
    column-gap: 6px;
    align-items: center;
    width: 100%;
    height: 22px;
    line-height: 22px;
    padding: 0 6px;
    margin: 0;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--tt-radius, 0px);
    background: transparent;
    color: var(--tt-fg);
    font-family: var(--tt-font-sans);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    box-shadow: none;
  }

  .tt-menu-item:hover {
    background: var(--tt-selection-fill);
  }

  .tt-menu-item--active {
    background: var(--tt-selection-fill);
    color: var(--tt-fg-bright);
  }

  .tt-menu-item--danger {
    color: var(--tt-hue-red-fg);
  }

  .tt-menu-item--danger.tt-menu-item--active,
  .tt-menu-item--danger:hover {
    background: var(--tt-hue-red-bg);
    color: var(--tt-hue-red-fg);
  }

  .tt-menu-item--disabled {
    opacity: 0.45;
    cursor: default;
  }

  .tt-menu-item--disabled:hover {
    background: transparent;
  }

  .tt-menu-item--disabled.tt-menu-item--danger {
    color: var(--tt-hue-red-fg);
  }

  .tt-menu-lead {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    color: var(--tt-fg-muted);
  }

  .tt-menu-lead :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-menu-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tt-menu-meta {
    padding-left: 16px;
    min-width: 24px;
    max-width: 185px;
    text-align: right;
    font-family: var(--tt-font-mono);
    font-size: 11px;
    color: var(--tt-fg-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tt-menu-arrow {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    color: var(--tt-fg-muted);
  }

  .tt-menu-arrow :global(svg) {
    display: block;
    width: 12px;
    height: 12px;
  }

  .tt-menu-sep {
    height: 1px;
    margin: 3px 0;
    padding: 0;
    border: 0;
    background: var(--tt-border);
  }
</style>
