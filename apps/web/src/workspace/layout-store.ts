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
  readonly hiddenViews?: Readonly<Record<string, boolean>>;
  readonly paneWeights?: Readonly<Record<string, number>>;
  readonly activeSecondaryContainerId?: string;
  readonly splitPaneRatio?: number;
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

function serializeBooleanRecord(
  panes: Readonly<Record<string, boolean>> | undefined,
): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  if (!isPlainRecord(panes)) return result;
  for (const key of Object.keys(panes)) {
    const value = panes[key];
    if (typeof value === 'boolean') {
      setSafeRecordValue(result, key, value);
    }
  }
  return result;
}

function parseBooleanRecord(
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

function serializeWeightRecord(
  weights: Readonly<Record<string, number>> | undefined,
): Record<string, number> {
  const result: Record<string, number> = {};
  if (!isPlainRecord(weights)) return result;
  for (const key of Object.keys(weights)) {
    const value = weights[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      setSafeRecordValue(result, key, value);
    }
  }
  return result;
}

function parseWeightRecord(
  value: unknown,
): Readonly<Record<string, number>> {
  const result: Record<string, number> = {};
  if (!isPlainRecord(value)) return result;
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const entry = value[key];
    if (typeof entry === 'number' && Number.isFinite(entry) && entry > 0) {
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

export function getDefaultWorkbenchLayout(): Required<PersistedWorkbenchLayout> {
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
    hiddenViews: {},
    paneWeights: {},
    activeSecondaryContainerId: '',
    splitPaneRatio: 0.42,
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

function parseLayout(value: unknown): Required<PersistedWorkbenchLayout> {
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
  const rawSecondaryContainerId = value['activeSecondaryContainerId'];
  const activeSecondaryContainerId =
    typeof rawSecondaryContainerId === 'string' &&
    rawSecondaryContainerId.trim().length > 0
      ? rawSecondaryContainerId
      : defaults.activeSecondaryContainerId;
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
    collapsedPanes: parseBooleanRecord(value['collapsedPanes']),
    hiddenViews: parseBooleanRecord(value['hiddenViews']),
    paneWeights: parseWeightRecord(value['paneWeights']),
    activeSecondaryContainerId,
    splitPaneRatio: clampNumber(
      value['splitPaneRatio'],
      0.2,
      0.8,
      defaults.splitPaneRatio,
    ),
  };
}

export function loadWorkbenchLayout(): Required<PersistedWorkbenchLayout> {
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
  const defaults = getDefaultWorkbenchLayout();
  const hiddenViews = serializeBooleanRecord(layout.hiddenViews);
  const paneWeights = serializeWeightRecord(layout.paneWeights);
  const activeSecondaryContainerId =
    typeof layout.activeSecondaryContainerId === 'string' &&
    layout.activeSecondaryContainerId.trim().length > 0
      ? layout.activeSecondaryContainerId
      : defaults.activeSecondaryContainerId;
  const splitPaneRatio = clampNumber(
    layout.splitPaneRatio,
    0.2,
    0.8,
    0.42,
  );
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
    collapsedPanes: serializeBooleanRecord(layout.collapsedPanes),
    hiddenViews,
    paneWeights,
    activeSecondaryContainerId,
    splitPaneRatio,
  };
  try {
    storage.setItem(WORKBENCH_LAYOUT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or security failures when persisting layout.
  }
}
