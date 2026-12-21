export const WORKBENCH_LAYOUT_STORAGE_KEY =
  'typetree.workbench.layout.v1' as const;

export interface PersistedWorkbenchLayout {
  readonly activeActivityId: string;
  readonly sidebarOpen: boolean;
  readonly sidebarWidth: number;
  readonly inspectorOpen: boolean;
  readonly inspectorWidth: number;
  readonly bottomPanelOpen: boolean;
  readonly bottomPanelHeight: number;
  readonly activeBottomViewId: string;
  readonly collapsedPanes: Readonly<Record<string, boolean>>;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function setSafeRecordValue<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  if (DANGEROUS_KEYS.has(key)) return;
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function serializeCollapsedPanes(
  panes: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const key of Object.keys(panes)) {
    const value = panes[key];
    if (typeof value === 'boolean') {
      setSafeRecordValue(result, key, value);
    }
  }
  return result;
}

function parseCollapsedPanes(
  value: unknown,
): Readonly<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  if (!isPlainRecord(value)) return result;
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const entry = value[key];
    if (typeof entry === 'boolean') {
      setSafeRecordValue(result, key, entry);
    }
  }
  return result;
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function getDefaultWorkbenchLayout(): PersistedWorkbenchLayout {
  return {
    activeActivityId: 'explorer',
    sidebarOpen: true,
    sidebarWidth: 220,
    inspectorOpen: true,
    inspectorWidth: 264,
    bottomPanelOpen: false,
    bottomPanelHeight: 180,
    activeBottomViewId: 'bottom.problems',
    collapsedPanes: {},
  };
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function parseLayout(value: unknown): PersistedWorkbenchLayout {
  const defaults = getDefaultWorkbenchLayout();
  if (!isPlainRecord(value)) return defaults;
  const rawActivityId = value['activeActivityId'];
  const activeActivityId =
    typeof rawActivityId === 'string' && rawActivityId.trim().length > 0
      ? rawActivityId === 'history'
        ? 'explorer'
        : rawActivityId
      : defaults.activeActivityId;
  const rawBottomViewId = value['activeBottomViewId'];
  const activeBottomViewId =
    typeof rawBottomViewId === 'string' && rawBottomViewId.trim().length > 0
      ? rawBottomViewId === 'problems'
        ? 'bottom.problems'
        : rawBottomViewId === 'output'
          ? 'bottom.output'
          : rawBottomViewId
      : defaults.activeBottomViewId;
  return {
    activeActivityId,
    sidebarOpen:
      typeof value['sidebarOpen'] === 'boolean'
        ? value['sidebarOpen']
        : defaults.sidebarOpen,
    sidebarWidth: clampNumber(
      value['sidebarWidth'],
      160,
      420,
      defaults.sidebarWidth,
    ),
    inspectorOpen:
      typeof value['inspectorOpen'] === 'boolean'
        ? value['inspectorOpen']
        : defaults.inspectorOpen,
    inspectorWidth: clampNumber(
      value['inspectorWidth'],
      200,
      440,
      defaults.inspectorWidth,
    ),
    bottomPanelOpen:
      typeof value['bottomPanelOpen'] === 'boolean'
        ? value['bottomPanelOpen']
        : defaults.bottomPanelOpen,
    bottomPanelHeight: clampNumber(
      value['bottomPanelHeight'],
      100,
      600,
      defaults.bottomPanelHeight,
    ),
    activeBottomViewId,
    collapsedPanes: parseCollapsedPanes(value['collapsedPanes']),
  };
}

export function loadWorkbenchLayout(): PersistedWorkbenchLayout {
  const storage = getStorage();
  if (storage === null) return getDefaultWorkbenchLayout();
  try {
    const raw = storage.getItem(WORKBENCH_LAYOUT_STORAGE_KEY);
    if (raw === null) return getDefaultWorkbenchLayout();
    const parsed: unknown = JSON.parse(raw);
    return parseLayout(parsed);
  } catch {
    return getDefaultWorkbenchLayout();
  }
}

export function saveWorkbenchLayout(layout: PersistedWorkbenchLayout): void {
  const storage = getStorage();
  if (storage === null) return;
  const payload: PersistedWorkbenchLayout = {
    activeActivityId: layout.activeActivityId,
    sidebarOpen: layout.sidebarOpen,
    sidebarWidth: layout.sidebarWidth,
    inspectorOpen: layout.inspectorOpen,
    inspectorWidth: layout.inspectorWidth,
    bottomPanelOpen: layout.bottomPanelOpen,
    bottomPanelHeight: layout.bottomPanelHeight,
    activeBottomViewId: layout.activeBottomViewId,
    collapsedPanes: serializeCollapsedPanes(layout.collapsedPanes),
  };
  try {
    storage.setItem(WORKBENCH_LAYOUT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or security failures when persisting layout.
  }
}
