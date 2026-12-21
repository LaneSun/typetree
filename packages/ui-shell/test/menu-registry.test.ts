import { describe, expect, it, vi } from 'vitest';
import { FacetRegistry, effect, signal } from '@typetree/core';
import { Context } from '@typetree/kernel';
import {
  FacetRegistryKey,
  MenuFacet,
  createWorkbenchExtensionHost,
  type ExtensionMenuItemDescriptor,
  type MenuLocation,
  type WorkbenchExtensionHost,
} from '@typetree/plugin-sdk';
import type { ContextMenuItem } from '../src/contracts.js';
import {
  MAX_SUBMENU_DEPTH,
  contextMenuItemsToResolvedEntries,
  createMenuRegistry,
  resolveMenuEntries,
  type ResolvedMenuEntry,
  type ResolvedMenuItem,
  type ResolvedMenuSeparator,
} from '../src/menus/menu-registry.js';

function menuItem(
  id: string,
  group: string,
  overrides: Partial<ExtensionMenuItemDescriptor> = {},
  location: MenuLocation = 'menubar/file',
): ExtensionMenuItemDescriptor {
  return {
    id,
    location,
    group,
    label: id,
    ...overrides,
  };
}

function itemEntries(
  entries: readonly ResolvedMenuEntry[],
): readonly ResolvedMenuItem[] {
  return entries.filter(
    (entry): entry is ResolvedMenuItem => entry.kind === 'item',
  );
}

function separatorEntries(
  entries: readonly ResolvedMenuEntry[],
): readonly ResolvedMenuSeparator[] {
  return entries.filter(
    (entry): entry is ResolvedMenuSeparator => entry.kind === 'separator',
  );
}

function itemById(
  entries: readonly ResolvedMenuEntry[],
  id: string,
): ResolvedMenuItem {
  const found = entries.find(
    (entry): entry is ResolvedMenuItem =>
      entry.kind === 'item' && entry.id === id,
  );
  if (found === undefined) {
    throw new Error(`Resolved item not found: ${id}`);
  }
  return found;
}

function createHostFixture(): {
  readonly ctx: Context;
  readonly facets: FacetRegistry;
  readonly host: WorkbenchExtensionHost;
} {
  const ctx = new Context('menu-registry-host');
  const facets = new FacetRegistry(ctx);
  ctx.provideService(FacetRegistryKey, facets);
  const host = createWorkbenchExtensionHost(ctx);
  return { ctx, facets, host };
}

// ---------------------------------------------------------------------------
// 1. resolveMenuEntries
// ---------------------------------------------------------------------------

describe('resolveMenuEntries location and predicate filtering', () => {
  it('filters by exact MenuLocation and ignores items from other locations', () => {
    const fileItems = [
      menuItem('file-one', '1_file', { order: 1 }, 'menubar/file'),
      menuItem('file-two', '2_edit', { order: 2 }, 'menubar/file'),
    ];
    const otherLocation = menuItem(
      'edit-one',
      '1_file',
      { order: 0, when: () => true },
      'menubar/edit',
    );
    const contextLocation = menuItem(
      'context-one',
      '1_file',
      {},
      'editor/context',
    );

    const resolved = resolveMenuEntries(
      [...fileItems, otherLocation, contextLocation],
      'menubar/file',
    );
    expect(itemEntries(resolved).map((entry) => entry.id)).toEqual([
      'file-one',
      'file-two',
    ]);
    expect(resolved.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);

    const editResolved = resolveMenuEntries(
      [...fileItems, otherLocation, contextLocation],
      'menubar/edit',
    );
    expect(itemEntries(editResolved).map((entry) => entry.id)).toEqual([
      'edit-one',
    ]);
    expect(resolveMenuEntries(fileItems, 'editor/context')).toEqual([]);
  });

  it('evaluates when(ctx) predicates per item and hides falsy results', () => {
    const whenSpy = vi.fn((ctx?: unknown) => {
      const state = ctx as { readonly allow?: boolean } | undefined;
      return state?.allow === true;
    });
    const items = [
      menuItem('always', '1_file', { order: 1 }),
      menuItem('conditional', '1_file', { order: 2, when: whenSpy }),
    ];

    const hidden = resolveMenuEntries(items, 'menubar/file', { allow: false });
    expect(itemEntries(hidden).map((entry) => entry.id)).toEqual(['always']);
    expect(whenSpy).toHaveBeenCalledTimes(1);
    expect(whenSpy).toHaveBeenLastCalledWith({ allow: false });

    const shown = resolveMenuEntries(items, 'menubar/file', { allow: true });
    expect(itemEntries(shown).map((entry) => entry.id)).toEqual([
      'always',
      'conditional',
    ]);
    expect(whenSpy).toHaveBeenCalledTimes(2);
  });

  it('evaluates dynamic label, detail, checked, disabled and preserves defaults', () => {
    const dynamicContext = {
      name: 'Save Copy',
      detail: '',
      checked: true,
      disabled: true,
    };

    const resolved = resolveMenuEntries(
      [
        menuItem('dynamic', '1_file', {
          order: 2,
          label: (ctx) => {
            const state = ctx as { readonly name?: string } | undefined;
            return state?.name ?? 'Fallback';
          },
          detail: (ctx) => {
            const state = ctx as { readonly detail?: string } | undefined;
            return state?.detail;
          },
          checked: (ctx) => {
            const state = ctx as { readonly checked?: boolean } | undefined;
            return state?.checked === true;
          },
          disabled: (ctx) => {
            const state = ctx as { readonly disabled?: boolean } | undefined;
            return state?.disabled === true;
          },
          danger: true,
          shortcut: 'Mod+Shift+S',
          icon: 'save',
        }),
        menuItem('static-detail', '1_file', {
          order: 1,
          label: 'Static',
          detail: 'Static detail',
          checked: (() => false) as (ctx?: unknown) => boolean,
          disabled: () => false,
          danger: false,
        }),
        menuItem('empty-detail', '1_file', {
          order: 3,
          label: 'No detail',
          detail: '',
        }),
        menuItem('omitted', '1_file', {
          order: 4,
          label: 'Omitted optionals',
        }),
      ],
      'menubar/file',
      dynamicContext,
    );

    const dynamic = itemById(resolved, 'dynamic');
    expect(dynamic).toMatchObject({
      kind: 'item',
      id: 'dynamic',
      group: '1_file',
      order: 2,
      label: 'Save Copy',
      checked: true,
      disabled: true,
      danger: true,
      shortcut: 'Mod+Shift+S',
      icon: 'save',
    });
    // Empty dynamic detail is omitted entirely rather than stored as ''.
    expect('detail' in dynamic).toBe(false);
    expect(dynamic.detail).toBeUndefined();

    const dynamicNoCtx = resolveMenuEntries(
      [
        menuItem('dynamic', '1_file', {
          label: (ctx) =>
            (ctx as { readonly name?: string } | undefined)?.name ?? 'Fallback',
          detail: (ctx) =>
            (ctx as { readonly detail?: string } | undefined)?.detail,
          checked: (ctx) =>
            (ctx as { readonly checked?: boolean } | undefined)?.checked ===
            true,
          disabled: (ctx) =>
            (ctx as { readonly disabled?: boolean } | undefined)?.disabled ===
            true,
        }),
      ],
      'menubar/file',
      undefined,
    );
    const fallback = itemById(dynamicNoCtx, 'dynamic');
    expect(fallback.label).toBe('Fallback');
    expect('detail' in fallback).toBe(false);
    expect(fallback.checked).toBe(false);
    expect(fallback.disabled).toBe(false);
    expect(fallback.danger).toBe(false);

    const staticDetail = itemById(resolved, 'static-detail');
    expect(staticDetail.detail).toBe('Static detail');
    expect(staticDetail.checked).toBe(false);
    expect(staticDetail.disabled).toBe(false);
    expect(staticDetail.danger).toBe(false);

    const emptyDetail = itemById(resolved, 'empty-detail');
    expect('detail' in emptyDetail).toBe(false);

    // `checked` must stay undefined when the descriptor omits it, while
    // optional shortcut/icon/run fields are also omitted cleanly.
    const omitted = itemById(resolved, 'omitted');
    expect('checked' in omitted).toBe(false);
    expect(omitted.checked).toBeUndefined();
    expect('detail' in omitted).toBe(false);
    expect('shortcut' in omitted).toBe(false);
    expect('icon' in omitted).toBe(false);
    expect('run' in omitted).toBe(false);
    expect('submenu' in omitted).toBe(false);
    expect(omitted.disabled).toBe(false);
    expect(omitted.danger).toBe(false);
    expect(omitted.order).toBe(4);
    expect(omitted.group).toBe('1_file');
    expect(omitted.descriptor?.id).toBe('omitted');
  });
});

describe('resolveMenuEntries sorting and automatic separators', () => {
  it('sorts lexicographically by group, then order ?? 0, then stable registration order', () => {
    const items = [
      menuItem('danger', '9_danger', { order: 5 }),
      menuItem('view-b', '3_view', { order: 10 }),
      menuItem('file-default', '1_file'),
      menuItem('edit-a', '2_edit', { order: 2 }),
      menuItem('edit-b', '2_edit', { order: 2 }),
      menuItem('edit-first', '2_edit', { order: 1 }),
      menuItem('view-a', '3_view', { order: 10 }),
      menuItem('file-first', '1_file', { order: -1 }),
    ];

    const resolved = resolveMenuEntries(items, 'menubar/file');
    expect(itemEntries(resolved).map((entry) => entry.id)).toEqual([
      'file-first',
      'file-default',
      'edit-first',
      'edit-a',
      'edit-b',
      'view-b',
      'view-a',
      'danger',
    ]);
    expect(separatorEntries(resolved).map((entry) => entry.id)).toEqual([
      'sep:1_file->2_edit',
      'sep:2_edit->3_view',
      'sep:3_view->9_danger',
    ]);
    expect(resolved.map((entry) => entry.kind)).toEqual([
      'item',
      'item',
      'separator',
      'item',
      'item',
      'item',
      'separator',
      'item',
      'item',
      'separator',
      'item',
    ]);
  });

  it('never emits leading, trailing, or consecutive separators even when middle groups are filtered out', () => {
    const singleGroup = resolveMenuEntries(
      [
        menuItem('b', '1_file', { order: 2 }),
        menuItem('a', '1_file', { order: 1 }),
      ],
      'menubar/file',
    );
    expect(singleGroup.map((entry) => entry.kind)).toEqual(['item', 'item']);
    expect(separatorEntries(singleGroup)).toEqual([]);

    const withFilteredMiddle = resolveMenuEntries(
      [
        menuItem('file', '1_file', { order: 1 }),
        menuItem('edit', '2_edit', { order: 1, when: () => false }),
        menuItem('view', '3_view', { order: 1 }),
        menuItem('help', '9_danger', { order: 1, when: () => false }),
      ],
      'menubar/file',
    );
    expect(withFilteredMiddle.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(itemEntries(withFilteredMiddle).map((entry) => entry.id)).toEqual([
      'file',
      'view',
    ]);
    expect(separatorEntries(withFilteredMiddle).map((entry) => entry.id)).toEqual([
      'sep:1_file->3_view',
    ]);

    const filteredFirst = resolveMenuEntries(
      [
        menuItem('hidden', '1_file', { when: () => false }),
        menuItem('edit', '2_edit'),
        menuItem('view', '3_view'),
      ],
      'menubar/file',
    );
    expect(filteredFirst.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(itemEntries(filteredFirst).map((entry) => entry.id)).toEqual([
      'edit',
      'view',
    ]);

    const filteredLast = resolveMenuEntries(
      [
        menuItem('file', '1_file'),
        menuItem('edit', '2_edit'),
        menuItem('hidden', '9_danger', { when: () => false }),
      ],
      'menubar/file',
    );
    expect(filteredLast.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(filteredLast.at(-1)?.kind).toBe('item');

    expect(
      resolveMenuEntries(
        [
          menuItem('a', '1_file', { when: () => false }),
          menuItem('b', '2_edit', { when: () => false }),
        ],
        'menubar/file',
      ),
    ).toEqual([]);
  });
});

describe('resolveMenuEntries recursive submenus', () => {
  it('resolves static and dynamic submenus without location filtering, sorting children and auto-separating them', () => {
    const context = { mode: 'dynamic' as const };
    const staticChildren = [
      menuItem('child-view', '3_view', {}, 'menubar/edit'),
      menuItem('child-file', '1_file', {}, 'editor/title'),
      menuItem('child-hidden', '2_edit', { when: () => false }, 'menubar/help'),
    ];
    const dynamicChildren = [
      menuItem('dyn-child-b', '2_edit', { order: 2 }, 'menubar/view'),
      menuItem('dyn-child-a', '1_file', { order: 1 }, 'menubar/transform'),
    ];

    const resolved = resolveMenuEntries(
      [
        menuItem('static-parent', '1_file', {
          order: 1,
          submenu: staticChildren,
        }),
        menuItem('dynamic-parent', '1_file', {
          order: 2,
          submenu: (ctx) =>
            (ctx as { readonly mode?: string } | undefined)?.mode === 'dynamic'
              ? dynamicChildren
              : [],
        }),
        menuItem('dynamic-empty', '1_file', {
          order: 3,
          submenu: () => [],
        }),
      ],
      'menubar/file',
      context,
    );

    const staticParent = itemById(resolved, 'static-parent');
    expect(staticParent.disabled).toBe(false);
    expect(staticParent.submenu).toBeDefined();
    const staticSubmenu = staticParent.submenu ?? [];
    expect(itemEntries(staticSubmenu).map((entry) => entry.id)).toEqual([
      'child-file',
      'child-view',
    ]);
    expect(separatorEntries(staticSubmenu).map((entry) => entry.id)).toEqual([
      'sep:1_file->3_view',
    ]);
    expect(staticSubmenu.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);

    const dynamicParent = itemById(resolved, 'dynamic-parent');
    const dynamicSubmenu = dynamicParent.submenu ?? [];
    expect(dynamicSubmenu.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(itemEntries(dynamicSubmenu).map((entry) => entry.id)).toEqual([
      'dyn-child-a',
      'dyn-child-b',
    ]);
    expect(separatorEntries(dynamicSubmenu).map((entry) => entry.id)).toEqual([
      'sep:1_file->2_edit',
    ]);

    const dynamicEmpty = itemById(resolved, 'dynamic-empty');
    expect('submenu' in dynamicEmpty).toBe(false);
    expect(dynamicEmpty.submenu).toBeUndefined();
    expect(dynamicEmpty.disabled).toBe(true);
  });

  it('omits empty submenus and disables parent items only when no run handler exists', () => {
    const run = vi.fn();
    const resolved = resolveMenuEntries(
      [
        menuItem('empty-no-run', '1_file', { order: 1, submenu: [] }),
        menuItem('empty-with-run', '1_file', {
          order: 2,
          submenu: [],
          run,
        }),
        menuItem('filtered-empty', '1_file', {
          order: 3,
          submenu: [menuItem('hidden-child', '1_file', { when: () => false })],
        }),
        menuItem('non-empty-no-run', '1_file', {
          order: 4,
          submenu: [menuItem('visible-child', '1_file')],
        }),
        menuItem('disabled-parent', '1_file', {
          order: 5,
          disabled: () => true,
          submenu: [menuItem('visible-child-2', '1_file')],
        }),
      ],
      'menubar/file',
    );

    const emptyNoRun = itemById(resolved, 'empty-no-run');
    expect('submenu' in emptyNoRun).toBe(false);
    expect(emptyNoRun.disabled).toBe(true);

    const emptyWithRun = itemById(resolved, 'empty-with-run');
    expect('submenu' in emptyWithRun).toBe(false);
    expect(emptyWithRun.disabled).toBe(false);
    expect(emptyWithRun.run).toBe(run);

    const filteredEmpty = itemById(resolved, 'filtered-empty');
    expect('submenu' in filteredEmpty).toBe(false);
    expect(filteredEmpty.disabled).toBe(true);

    const nonEmptyNoRun = itemById(resolved, 'non-empty-no-run');
    expect(nonEmptyNoRun.disabled).toBe(false);
    expect(itemEntries(nonEmptyNoRun.submenu ?? []).map((entry) => entry.id)).toEqual([
      'visible-child',
    ]);

    const disabledParent = itemById(resolved, 'disabled-parent');
    expect(disabledParent.disabled).toBe(true);
    expect(itemEntries(disabledParent.submenu ?? []).map((entry) => entry.id)).toEqual([
      'visible-child-2',
    ]);
  });

  it('enforces MAX_SUBMENU_DEPTH = 8 as a cycle guard for recursive submenu factories', () => {
    expect(MAX_SUBMENU_DEPTH).toBe(8);

    const cyclic: ExtensionMenuItemDescriptor = {
      id: 'cycle',
      location: 'menubar/file',
      group: '1_file',
      label: 'Cycle',
      submenu: () => [cyclic],
    };

    const resolved = resolveMenuEntries([cyclic], 'menubar/file');
    expect(itemEntries(resolved).map((entry) => entry.id)).toEqual(['cycle']);

    let current = itemById(resolved, 'cycle');
    let depth = 0;
    while (current.submenu !== undefined) {
      const children = itemEntries(current.submenu);
      expect(children).toHaveLength(1);
      const child = children[0];
      expect(child).toBeDefined();
      if (child === undefined) break;
      current = child;
      depth += 1;
      expect(current.id).toBe('cycle');
    }

    expect(depth).toBe(MAX_SUBMENU_DEPTH);
    expect(current.submenu).toBeUndefined();
    expect(current.disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. contextMenuItemsToResolvedEntries
// ---------------------------------------------------------------------------

describe('contextMenuItemsToResolvedEntries', () => {
  it('converts every legacy ContextMenuItem field including nested submenus', () => {
    const onSelect = vi.fn();
    const onSelectChild = vi.fn();
    const items: readonly ContextMenuItem[] = [
      { id: 'leading-sep', label: '', separator: true },
      {
        id: 'open',
        label: 'Open',
        detail: 'Open in editor',
        shortcut: 'Mod+O',
        icon: 'folder-open',
        checked: true,
        disabled: true,
        danger: true,
        onSelect,
        submenu: [
          {
            id: 'child',
            label: 'Child',
            detail: '',
            checked: false,
          },
          { id: 'child-sep', label: '', separator: true },
          {
            id: 'child-two',
            label: 'Child Two',
            onSelect: onSelectChild,
          },
        ],
      },
      { id: 'sep-one', label: '', separator: true },
      { id: 'sep-two', label: '', separator: true },
      { id: 'close', label: 'Close', detail: '', icon: 'x' },
      { id: 'trailing-sep', label: '', separator: true },
    ];

    const resolved = contextMenuItemsToResolvedEntries(items);
    expect(resolved.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(itemEntries(resolved).map((entry) => entry.id)).toEqual([
      'open',
      'close',
    ]);
    expect(separatorEntries(resolved).map((entry) => entry.id)).toEqual([
      'sep-one',
    ]);

    const open = itemById(resolved, 'open');
    expect(open).toMatchObject({
      kind: 'item',
      id: 'open',
      group: '',
      order: 0,
      label: 'Open',
      detail: 'Open in editor',
      shortcut: 'Mod+O',
      icon: 'folder-open',
      checked: true,
      disabled: true,
      danger: true,
    });
    expect(open.run).toBe(onSelect);
    expect(open.descriptor).toBeUndefined();
    expect(open.submenu).toBeDefined();
    const submenu = open.submenu ?? [];
    expect(submenu.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(itemEntries(submenu).map((entry) => entry.id)).toEqual([
      'child',
      'child-two',
    ]);
    expect(separatorEntries(submenu).map((entry) => entry.id)).toEqual([
      'child-sep',
    ]);

    const child = itemById(submenu, 'child');
    expect(child.checked).toBe(false);
    expect(child.disabled).toBe(false);
    expect(child.danger).toBe(false);
    expect('detail' in child).toBe(false);
    expect('run' in child).toBe(false);
    expect('submenu' in child).toBe(false);
    expect(child.group).toBe('');
    expect(child.order).toBe(0);

    const childTwo = itemById(submenu, 'child-two');
    expect(childTwo.run).toBe(onSelectChild);

    const close = itemById(resolved, 'close');
    expect('detail' in close).toBe(false);
    expect('checked' in close).toBe(false);
    expect(close.icon).toBe('x');
    expect(close.disabled).toBe(false);
    expect(close.danger).toBe(false);

    open.run?.();
    expect(onSelect).toHaveBeenCalledTimes(1);
    childTwo.run?.();
    expect(onSelectChild).toHaveBeenCalledTimes(1);
  });

  it('strips leading, trailing, and consecutive separators recursively and omits empty submenus', () => {
    const resolved = contextMenuItemsToResolvedEntries([
      { id: 's0', label: '', separator: true },
      { id: 's1', label: '', separator: true },
      { id: 'a', label: 'A' },
      { id: 's2', label: '', separator: true },
      { id: 's3', label: '', separator: true },
      { id: 's4', label: '', separator: true },
      {
        id: 'b',
        label: 'B',
        submenu: [{ id: 'nested-only-sep', label: '', separator: true }],
      },
      { id: 's5', label: '', separator: true },
    ]);

    expect(resolved.map((entry) => entry.kind)).toEqual([
      'item',
      'separator',
      'item',
    ]);
    expect(itemEntries(resolved).map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(separatorEntries(resolved).map((entry) => entry.id)).toEqual(['s2']);
    expect(itemById(resolved, 'b').submenu).toBeUndefined();
    expect('submenu' in itemById(resolved, 'b')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. createMenuRegistry
// ---------------------------------------------------------------------------

describe('createMenuRegistry', () => {
  it('reactively updates items on register/registerMany, disposes idempotently, and reflects live lookups', () => {
    const registry = createMenuRegistry();
    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(registry.items().map((item) => item.id));
    });

    try {
      expect(snapshots).toEqual([[]]);

      const first = menuItem('first', '1_file', { label: 'First' }, 'menubar/file');
      const second = menuItem('second', '1_file', { label: 'Second' }, 'editor/title');
      const third = menuItem('third', '2_edit', { label: 'Third' }, 'menubar/file');

      const disposeFirst = registry.register(first);
      expect(registry.items()).toEqual([first]);
      expect(snapshots.at(-1)).toEqual(['first']);
      expect(registry.getForLocation('menubar/file')).toEqual([first]);
      expect(registry.getForLocation('editor/title')).toEqual([]);
      expect(
        itemEntries(registry.resolve('menubar/file')).map((entry) => entry.id),
      ).toEqual(['first']);

      const disposeMany = registry.registerMany([second, third]);
      expect(registry.items().map((item) => item.id)).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(snapshots.at(-1)).toEqual(['first', 'second', 'third']);
      expect(registry.getForLocation('menubar/file')).toEqual([first, third]);
      expect(registry.getForLocation('editor/title')).toEqual([second]);
      expect(
        itemEntries(registry.resolve('menubar/file')).map((entry) => entry.id),
      ).toEqual(['first', 'third']);
      expect(
        separatorEntries(registry.resolve('menubar/file')).map(
          (entry) => entry.id,
        ),
      ).toEqual(['sep:1_file->2_edit']);

      const beforeEmptyMany = snapshots.length;
      const disposeEmptyMany = registry.registerMany([]);
      expect(() => disposeEmptyMany()).not.toThrow();
      expect(snapshots).toHaveLength(beforeEmptyMany);

      disposeFirst();
      expect(registry.items().map((item) => item.id)).toEqual([
        'second',
        'third',
      ]);
      expect(registry.getForLocation('menubar/file')).toEqual([third]);
      expect(
        itemEntries(registry.resolve('menubar/file')).map((entry) => entry.id),
      ).toEqual(['third']);
      expect(separatorEntries(registry.resolve('menubar/file'))).toEqual([]);

      const snapshotsAfterFirstDispose = snapshots.length;
      disposeFirst();
      expect(snapshots).toHaveLength(snapshotsAfterFirstDispose);
      expect(registry.items().map((item) => item.id)).toEqual([
        'second',
        'third',
      ]);

      disposeMany();
      expect(registry.items()).toEqual([]);
      expect(registry.getForLocation('editor/title')).toEqual([]);
      expect(snapshots.at(-1)).toEqual([]);

      const snapshotsAfterManyDispose = snapshots.length;
      disposeMany();
      expect(snapshots).toHaveLength(snapshotsAfterManyDispose);
      expect(registry.items()).toEqual([]);
    } finally {
      stop();
    }
  });

  it('reactively combines live addSource signals and removes them on disposal', () => {
    const registry = createMenuRegistry();
    const source = signal<readonly ExtensionMenuItemDescriptor[]>([]);
    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(registry.items().map((item) => item.id));
    });

    try {
      const local = menuItem('local', '1_file');
      registry.register(local);
      const detach = registry.addSource(source);

      expect(registry.items()).toEqual([local]);
      const sourceOne = menuItem('source-one', '1_file');
      const sourceTwo = menuItem('source-two', '2_edit');
      source.set([sourceOne, sourceTwo]);
      expect(registry.items().map((item) => item.id)).toEqual([
        'local',
        'source-one',
        'source-two',
      ]);
      expect(snapshots.at(-1)).toEqual(['local', 'source-one', 'source-two']);

      source.set([sourceTwo]);
      expect(registry.items().map((item) => item.id)).toEqual([
        'local',
        'source-two',
      ]);
      expect(snapshots.at(-1)).toEqual(['local', 'source-two']);

      detach();
      expect(registry.items()).toEqual([local]);
      expect(snapshots.at(-1)).toEqual(['local']);

      const snapshotsAfterDetach = snapshots.length;
      detach();
      expect(snapshots).toHaveLength(snapshotsAfterDetach);

      source.set([menuItem('after-detach', '1_file')]);
      expect(registry.items()).toEqual([local]);
    } finally {
      stop();
    }
  });

  it('reactively combines and detaches host MenuFacet items via attachHost', () => {
    const { facets, host } = createHostFixture();
    const registry = createMenuRegistry();
    const snapshots: string[][] = [];
    const stop = effect(() => {
      snapshots.push(
        registry
          .items()
          .map((item) => `${item.location}::${item.id}`),
      );
    });

    try {
      const hostOne = menuItem(
        'host-one',
        '1_file',
        { order: 10 },
        'menubar/file',
      );
      const disposeOne = facets.register(MenuFacet, hostOne);
      expect(registry.items()).toEqual([]);

      const detach = registry.attachHost(host);
      expect(registry.items()).toEqual([hostOne]);
      expect(snapshots.at(-1)).toEqual(['menubar/file::host-one']);

      const hostTwo = menuItem(
        'host-two',
        '1_file',
        { order: 5 },
        'menubar/file',
      );
      const disposeTwo = facets.register(MenuFacet, hostTwo);
      expect(registry.items().map((item) => item.id)).toEqual([
        'host-two',
        'host-one',
      ]);
      expect(snapshots.at(-1)).toEqual([
        'menubar/file::host-two',
        'menubar/file::host-one',
      ]);

      disposeTwo();
      expect(registry.items()).toEqual([hostOne]);
      expect(snapshots.at(-1)).toEqual(['menubar/file::host-one']);

      detach();
      expect(registry.items()).toEqual([]);
      expect(snapshots.at(-1)).toEqual([]);

      const snapshotsAfterDetach = snapshots.length;
      detach();
      expect(snapshots).toHaveLength(snapshotsAfterDetach);

      const disposeAfter = facets.register(
        MenuFacet,
        menuItem('after-detach', '1_file', {}, 'menubar/file'),
      );
      expect(registry.items()).toEqual([]);
      disposeOne();
      disposeAfter();
    } finally {
      stop();
      host.dispose();
    }
  });

  it('deduplicates identical location/id keys across local and host sources without ghost duplicates', () => {
    const { facets, host } = createHostFixture();
    const localDup = menuItem(
      'dup',
      '1_file',
      { label: 'Local Duplicate' },
      'menubar/file',
    );
    const localOtherLocation = menuItem(
      'dup',
      '1_file',
      { label: 'Different Location' },
      'editor/context',
    );
    const hostDup = menuItem(
      'dup',
      '1_file',
      { label: 'Host Duplicate' },
      'menubar/file',
    );
    const disposeHostDup = facets.register(MenuFacet, hostDup);

    const registry = createMenuRegistry({ host });
    try {
      expect(registry.getForLocation('menubar/file')).toEqual([hostDup]);

      const disposeLocalDup = registry.register(localDup);
      const disposeLocalOther = registry.register(localOtherLocation);

      expect(registry.items()).toHaveLength(2);
      expect(registry.items().map((item) => item.id)).toEqual(['dup', 'dup']);
      expect(registry.getForLocation('menubar/file')).toEqual([hostDup]);
      expect(registry.getForLocation('editor/context')).toEqual([
        localOtherLocation,
      ]);
      expect(
        itemEntries(registry.resolve('menubar/file')).map((entry) => entry.id),
      ).toEqual(['dup']);
      expect(itemEntries(registry.resolve('editor/context'))).toHaveLength(1);

      // Removing the host contribution reveals the local duplicate again instead
      // of leaving a missing or ghost entry behind.
      disposeHostDup();
      expect(registry.getForLocation('menubar/file')).toEqual([localDup]);
      expect(registry.getForLocation('editor/context')).toEqual([
        localOtherLocation,
      ]);
      expect(registry.items()).toHaveLength(2);

      disposeLocalDup();
      expect(registry.getForLocation('menubar/file')).toEqual([]);
      expect(registry.items()).toEqual([localOtherLocation]);

      disposeLocalDup();
      expect(registry.items()).toEqual([localOtherLocation]);

      disposeLocalOther();
      expect(registry.items()).toEqual([]);
      disposeLocalOther();
      expect(registry.items()).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('re-resolves locale-reactive dynamic labels on top-level and nested submenu items', () => {
    const registry = createMenuRegistry();
    let locale: 'en' | 'zh-CN' = 'en';
    const dispose = registry.register(
      menuItem(
        'localized-parent',
        '1_file',
        {
          order: 1,
          label: () => (locale === 'zh-CN' ? '文件' : 'File'),
          submenu: [
            menuItem('localized-child', '1_file', {
              order: 1,
              label: () => (locale === 'zh-CN' ? '保存' : 'Save'),
            }),
            menuItem('localized-nested', '2_edit', {
              order: 2,
              label: () => (locale === 'zh-CN' ? '另存为' : 'Save As'),
              submenu: [
                menuItem('localized-grandchild', '1_file', {
                  order: 1,
                  label: () => (locale === 'zh-CN' ? '副本' : 'Copy'),
                }),
              ],
            }),
          ],
        },
        'menubar/file',
      ),
    );

    try {
      const initial = registry.resolve('menubar/file');
      const initialParent = itemById(initial, 'localized-parent');
      expect(initialParent.label).toBe('File');
      const initialChildren = initialParent.submenu ?? [];
      expect(itemById(initialChildren, 'localized-child').label).toBe('Save');
      const initialNested = itemById(initialChildren, 'localized-nested');
      expect(initialNested.label).toBe('Save As');
      expect(
        itemById(initialNested.submenu ?? [], 'localized-grandchild').label,
      ).toBe('Copy');

      locale = 'zh-CN';
      const localized = registry.resolve('menubar/file');
      const localizedParent = itemById(localized, 'localized-parent');
      expect(localizedParent.label).toBe('文件');
      const localizedChildren = localizedParent.submenu ?? [];
      expect(itemById(localizedChildren, 'localized-child').label).toBe('保存');
      const localizedNested = itemById(localizedChildren, 'localized-nested');
      expect(localizedNested.label).toBe('另存为');
      expect(
        itemById(localizedNested.submenu ?? [], 'localized-grandchild').label,
      ).toBe('副本');

      locale = 'en';
      const restored = registry.resolve('menubar/file');
      const restoredParent = itemById(restored, 'localized-parent');
      expect(restoredParent.label).toBe('File');
      expect(
        itemById(restoredParent.submenu ?? [], 'localized-child').label,
      ).toBe('Save');
    } finally {
      dispose();
    }
  });
});
