import { computed, signal, type ReadonlySignal } from '@typetree/core';
import type { Disposer } from '@typetree/kernel';
import type {
  ExtensionMenuItemDescriptor,
  MenuLocation,
  WorkbenchExtensionHost,
} from '@typetree/plugin-sdk';
import type { ContextMenuItem } from '../contracts.js';

export const MAX_SUBMENU_DEPTH = 8;

export interface ResolvedMenuSeparator {
  readonly kind: 'separator';
  readonly id: string;
}

export interface ResolvedMenuItem {
  readonly kind: 'item';
  readonly id: string;
  readonly group: string;
  readonly order: number;
  readonly label: string;
  readonly detail?: string;
  readonly shortcut?: string;
  readonly icon?: string;
  readonly checked?: boolean;
  readonly disabled: boolean;
  readonly danger: boolean;
  readonly submenu?: readonly ResolvedMenuEntry[];
  readonly run?: (ctx?: unknown) => void | Promise<void>;
  readonly descriptor?: ExtensionMenuItemDescriptor;
}

export type ResolvedMenuEntry = ResolvedMenuItem | ResolvedMenuSeparator;

export interface MenuRegistry {
  readonly items: ReadonlySignal<readonly ExtensionMenuItemDescriptor[]>;
  register(desc: ExtensionMenuItemDescriptor): Disposer;
  registerMany(descs: readonly ExtensionMenuItemDescriptor[]): Disposer;
  attachHost(host: WorkbenchExtensionHost): Disposer;
  addSource(
    source: ReadonlySignal<readonly ExtensionMenuItemDescriptor[]>,
  ): Disposer;
  getForLocation(location: MenuLocation): readonly ExtensionMenuItemDescriptor[];
  resolve(location: MenuLocation, ctx?: unknown): readonly ResolvedMenuEntry[];
}

interface ResolvedCandidate {
  readonly item: ResolvedMenuItem;
  readonly seq: number;
}

function resolveDescriptorList(
  descriptors: readonly ExtensionMenuItemDescriptor[],
  ctx: unknown,
  depth: number,
  locationFilter: MenuLocation | null,
): readonly ResolvedMenuEntry[] {
  const candidates: ResolvedCandidate[] = [];

  for (let index = 0; index < descriptors.length; index++) {
    const descriptor = descriptors[index];
    if (descriptor === undefined) continue;
    if (locationFilter !== null && descriptor.location !== locationFilter) {
      continue;
    }
    if (descriptor.when !== undefined && !descriptor.when(ctx)) {
      continue;
    }

    const rawLabel = descriptor.label;
    const label = typeof rawLabel === 'function' ? rawLabel(ctx) : rawLabel;

    const rawDetail = descriptor.detail;
    const detail =
      typeof rawDetail === 'function' ? rawDetail(ctx) : rawDetail;

    const checked =
      descriptor.checked !== undefined
        ? Boolean(descriptor.checked(ctx))
        : undefined;

    let disabled =
      descriptor.disabled !== undefined
        ? Boolean(descriptor.disabled(ctx))
        : false;

    let submenu: readonly ResolvedMenuEntry[] | undefined;
    if (descriptor.submenu !== undefined) {
      if (depth < MAX_SUBMENU_DEPTH) {
        const rawChildren =
          typeof descriptor.submenu === 'function'
            ? descriptor.submenu(ctx)
            : descriptor.submenu;
        const resolvedChildren = resolveDescriptorList(
          rawChildren,
          ctx,
          depth + 1,
          null,
        );
        if (resolvedChildren.length > 0) {
          submenu = resolvedChildren;
        } else if (descriptor.run === undefined) {
          disabled = true;
        }
      } else if (descriptor.run === undefined) {
        disabled = true;
      }
    }

    const item: ResolvedMenuItem = {
      kind: 'item',
      id: descriptor.id,
      group: descriptor.group,
      order: descriptor.order ?? 0,
      label,
      ...(detail !== undefined && detail.length > 0 ? { detail } : {}),
      ...(descriptor.shortcut !== undefined
        ? { shortcut: descriptor.shortcut }
        : {}),
      ...(descriptor.icon !== undefined ? { icon: descriptor.icon } : {}),
      ...(checked !== undefined ? { checked } : {}),
      disabled,
      danger: descriptor.danger === true,
      ...(submenu !== undefined ? { submenu } : {}),
      ...(descriptor.run !== undefined ? { run: descriptor.run } : {}),
      descriptor,
    };
    candidates.push({ item, seq: index });
  }

  candidates.sort((a, b) => {
    const groupA = a.item.group;
    const groupB = b.item.group;
    if (groupA < groupB) return -1;
    if (groupA > groupB) return 1;
    const orderDiff = a.item.order - b.item.order;
    if (orderDiff !== 0) return orderDiff;
    return a.seq - b.seq;
  });

  const result: ResolvedMenuEntry[] = [];
  let previousGroup: string | null = null;
  for (const candidate of candidates) {
    const item = candidate.item;
    if (previousGroup !== null && item.group !== previousGroup) {
      result.push({
        kind: 'separator',
        id: `sep:${previousGroup}->${item.group}`,
      });
    }
    result.push(item);
    previousGroup = item.group;
  }
  return result;
}

export function resolveMenuEntries(
  items: readonly ExtensionMenuItemDescriptor[],
  location: MenuLocation,
  ctx?: unknown,
): readonly ResolvedMenuEntry[] {
  return resolveDescriptorList(items, ctx, 0, location);
}

function stripSeparators(
  entries: readonly ResolvedMenuEntry[],
): readonly ResolvedMenuEntry[] {
  const result: ResolvedMenuEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'separator') {
      if (result.length === 0) continue;
      const previous = result[result.length - 1];
      if (previous === undefined || previous.kind === 'separator') continue;
      result.push(entry);
    } else {
      result.push(entry);
    }
  }
  while (result.length > 0) {
    const last = result[result.length - 1];
    if (last === undefined || last.kind !== 'separator') break;
    result.pop();
  }
  return result;
}

function contextMenuItemToResolved(
  item: ContextMenuItem,
): ResolvedMenuEntry {
  if (item.separator === true) {
    return { kind: 'separator', id: item.id };
  }

  let submenu: readonly ResolvedMenuEntry[] | undefined;
  if (item.submenu !== undefined) {
    const children = contextMenuItemsToResolvedEntries(item.submenu);
    if (children.length > 0) submenu = children;
  }

  const detail = item.detail;
  const entry: ResolvedMenuItem = {
    kind: 'item',
    id: item.id,
    group: '',
    order: 0,
    label: item.label,
    ...(detail !== undefined && detail.length > 0 ? { detail } : {}),
    ...(item.shortcut !== undefined ? { shortcut: item.shortcut } : {}),
    ...(item.icon !== undefined ? { icon: item.icon } : {}),
    ...(item.checked !== undefined ? { checked: item.checked } : {}),
    disabled: item.disabled === true,
    danger: item.danger === true,
    ...(submenu !== undefined ? { submenu } : {}),
    ...(item.onSelect !== undefined ? { run: item.onSelect } : {}),
  };
  return entry;
}

export function contextMenuItemsToResolvedEntries(
  items: readonly ContextMenuItem[],
): readonly ResolvedMenuEntry[] {
  const entries: ResolvedMenuEntry[] = [];
  for (const item of items) {
    if (item === undefined) continue;
    entries.push(contextMenuItemToResolved(item));
  }
  return stripSeparators(entries);
}

interface LocalMenuRegistration {
  readonly desc: ExtensionMenuItemDescriptor;
}

interface MenuSourceRegistration {
  readonly source: ReadonlySignal<readonly ExtensionMenuItemDescriptor[]>;
}

function mergeDescriptorLists(
  lists: readonly (readonly ExtensionMenuItemDescriptor[])[],
): readonly ExtensionMenuItemDescriptor[] {
  const order: string[] = [];
  const byKey = new Map<string, ExtensionMenuItemDescriptor>();
  for (const list of lists) {
    for (const item of list) {
      const key = `${item.location}::${item.id}`;
      if (!byKey.has(key)) order.push(key);
      byKey.set(key, item);
    }
  }
  const result: ExtensionMenuItemDescriptor[] = [];
  for (const key of order) {
    const item = byKey.get(key);
    if (item !== undefined) result.push(item);
  }
  return result;
}

export function createMenuRegistry(options?: {
  readonly host?: WorkbenchExtensionHost;
}): MenuRegistry {
  const localRegistrations = signal<readonly LocalMenuRegistration[]>([]);
  const sources = signal<readonly MenuSourceRegistration[]>([]);

  function register(desc: ExtensionMenuItemDescriptor): Disposer {
    const registration: LocalMenuRegistration = { desc };
    localRegistrations.set([...localRegistrations.peek(), registration]);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = localRegistrations.peek();
      const index = current.indexOf(registration);
      if (index < 0) return;
      const next = current.slice();
      next.splice(index, 1);
      localRegistrations.set(next);
    };
  }

  function registerMany(
    descs: readonly ExtensionMenuItemDescriptor[],
  ): Disposer {
    if (descs.length === 0) return () => {};
    const registrations = descs.map(
      (desc): LocalMenuRegistration => ({ desc }),
    );
    const registrationSet = new Set<LocalMenuRegistration>(registrations);
    localRegistrations.set([...localRegistrations.peek(), ...registrations]);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = localRegistrations.peek();
      const next = current.filter(
        (registration) => !registrationSet.has(registration),
      );
      if (next.length !== current.length) localRegistrations.set(next);
    };
  }

  function addSource(
    source: ReadonlySignal<readonly ExtensionMenuItemDescriptor[]>,
  ): Disposer {
    const registration: MenuSourceRegistration = { source };
    sources.set([...sources.peek(), registration]);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const current = sources.peek();
      const index = current.indexOf(registration);
      if (index < 0) return;
      const next = current.slice();
      next.splice(index, 1);
      sources.set(next);
    };
  }

  function attachHost(host: WorkbenchExtensionHost): Disposer {
    return addSource(host.menuItems);
  }

  const items = computed<readonly ExtensionMenuItemDescriptor[]>(() => {
    const lists: (readonly ExtensionMenuItemDescriptor[])[] = [
      localRegistrations().map((registration) => registration.desc),
    ];
    for (const registration of sources()) {
      lists.push(registration.source());
    }
    return mergeDescriptorLists(lists);
  });

  function getForLocation(
    location: MenuLocation,
  ): readonly ExtensionMenuItemDescriptor[] {
    return items().filter((item) => item.location === location);
  }

  function resolve(
    location: MenuLocation,
    ctx?: unknown,
  ): readonly ResolvedMenuEntry[] {
    return resolveMenuEntries(items(), location, ctx);
  }

  if (options?.host !== undefined) {
    attachHost(options.host);
  }

  return {
    items,
    register,
    registerMany,
    attachHost,
    addSource,
    getForLocation,
    resolve,
  };
}
