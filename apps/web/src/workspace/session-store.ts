import type { JsonNodeViewState } from '@typetree/plugin-json';

export type PersistedViewMode = 'tree' | 'table' | 'split' | 'raw';

export interface PersistedTabSnapshot {
  readonly id: string;
  readonly title: string;
  readonly formatLabel: string;
  readonly sourceText?: string;
  readonly presetId?: string;
  readonly schemaUri: string | null;
  readonly viewMode: PersistedViewMode;
  readonly viewStateByPointer: Readonly<Record<string, JsonNodeViewState>>;
  readonly active: boolean;
  readonly updatedAt: number;
  readonly codecId?: string;
  readonly dirty?: boolean;
  readonly filePath?: string;
  readonly baselineText?: string;
  readonly diskFingerprint?: {
    readonly size: number;
    readonly mtimeMs: number;
  };
}

export interface PersistedWorkspaceSnapshot {
  readonly version: 1;
  readonly activeTabId: string;
  readonly tabs: readonly PersistedTabSnapshot[];
  readonly savedAt: number;
}

export interface WorkspaceSessionStore {
  load(): Promise<PersistedWorkspaceSnapshot | null>;
  save(snapshot: PersistedWorkspaceSnapshot): Promise<void>;
  clear(): Promise<void>;
}

const DB_VERSION = 1;
const STORE_NAME = 'workspace';
const SESSION_KEY = 'session';
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PERSISTED_VIEW_MODES: readonly PersistedViewMode[] = [
  'tree',
  'table',
  'split',
  'raw',
];
const TABLE_AGG_MODES = new Set([
  'none',
  'count',
  'non-empty',
  'sum',
  'avg',
  'min',
  'max',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isPersistedViewMode(value: unknown): value is PersistedViewMode {
  return (
    typeof value === 'string' &&
    PERSISTED_VIEW_MODES.some((mode) => mode === value)
  );
}

function parseStringArray(value: unknown): readonly string[] | null {
  if (!isUnknownArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    out.push(item);
  }
  return out;
}

function safeAssignRecord<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  if (DANGEROUS_KEYS.has(key)) return;
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function parseNumberRecord(value: unknown): Readonly<Record<string, number>> | null {
  if (!isPlainRecord(value)) return null;
  const out: Record<string, number> = {};
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (typeof item !== 'number' || !Number.isFinite(item)) return null;
    safeAssignRecord(out, key, item);
  }
  return out;
}

type JsonTableConfig = NonNullable<JsonNodeViewState['tableConfig']>;

function parseTableSort(value: unknown): JsonTableConfig['sort'] | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.colKey !== 'string') return null;
  if (value.dir !== 'asc' && value.dir !== 'desc') return null;
  return { colKey: value.colKey, dir: value.dir };
}

function parseTableFilter(value: unknown): JsonTableConfig['filter'] | null {
  if (!isPlainRecord(value)) return null;
  if (typeof value.query !== 'string') return null;
  if (value.colKey !== undefined && typeof value.colKey !== 'string') return null;
  if (value.isJsonPath !== undefined && typeof value.isJsonPath !== 'boolean') {
    return null;
  }
  return {
    ...(value.colKey !== undefined ? { colKey: value.colKey } : {}),
    query: value.query,
    ...(value.isJsonPath !== undefined ? { isJsonPath: value.isJsonPath } : {}),
  };
}

function parseTableConfig(value: unknown): JsonTableConfig | null {
  if (!isPlainRecord(value)) return null;

  let promotedColumns: readonly string[] | undefined;
  if (value.promotedColumns !== undefined) {
    const parsed = parseStringArray(value.promotedColumns);
    if (parsed === null) return null;
    promotedColumns = parsed;
  }

  let hiddenColumns: readonly string[] | undefined;
  if (value.hiddenColumns !== undefined) {
    const parsed = parseStringArray(value.hiddenColumns);
    if (parsed === null) return null;
    hiddenColumns = parsed;
  }

  let columnOrder: readonly string[] | undefined;
  if (value.columnOrder !== undefined) {
    const parsed = parseStringArray(value.columnOrder);
    if (parsed === null) return null;
    columnOrder = parsed;
  }

  let columnWidths: Readonly<Record<string, number>> | undefined;
  if (value.columnWidths !== undefined) {
    const parsed = parseNumberRecord(value.columnWidths);
    if (parsed === null) return null;
    columnWidths = parsed;
  }

  let columnAggregations: JsonTableConfig['columnAggregations'];
  if (value.columnAggregations !== undefined) {
    if (!isPlainRecord(value.columnAggregations)) return null;
    const parsed: Record<string, string> = {};
    for (const key of Object.keys(value.columnAggregations)) {
      const item = value.columnAggregations[key];
      if (typeof item !== 'string' || !TABLE_AGG_MODES.has(item)) return null;
      safeAssignRecord(parsed, key, item);
    }
    columnAggregations =
      parsed as unknown as JsonTableConfig['columnAggregations'];
  }

  let showSummaryRow: boolean | undefined;
  if (value.showSummaryRow !== undefined) {
    if (typeof value.showSummaryRow !== 'boolean') return null;
    showSummaryRow = value.showSummaryRow;
  }

  let sort: JsonTableConfig['sort'];
  if (value.sort !== undefined) {
    const parsed = parseTableSort(value.sort);
    if (parsed === null) return null;
    sort = parsed;
  }

  let filter: JsonTableConfig['filter'];
  if (value.filter !== undefined) {
    const parsed = parseTableFilter(value.filter);
    if (parsed === null) return null;
    filter = parsed;
  }

  let maxPreviewRows: number | undefined;
  if (value.maxPreviewRows !== undefined) {
    if (
      typeof value.maxPreviewRows !== 'number' ||
      (!Number.isFinite(value.maxPreviewRows) &&
        value.maxPreviewRows !== Number.POSITIVE_INFINITY) ||
      value.maxPreviewRows <= 0
    ) {
      return null;
    }
    maxPreviewRows = value.maxPreviewRows;
  }

  return {
    ...(promotedColumns !== undefined ? { promotedColumns } : {}),
    ...(hiddenColumns !== undefined ? { hiddenColumns } : {}),
    ...(columnOrder !== undefined ? { columnOrder } : {}),
    ...(columnWidths !== undefined ? { columnWidths } : {}),
    ...(columnAggregations !== undefined ? { columnAggregations } : {}),
    ...(showSummaryRow !== undefined ? { showSummaryRow } : {}),
    ...(sort !== undefined ? { sort } : {}),
    ...(filter !== undefined ? { filter } : {}),
    ...(maxPreviewRows !== undefined ? { maxPreviewRows } : {}),
  };
}

function parseViewState(value: unknown): JsonNodeViewState | null {
  if (!isPlainRecord(value)) return null;

  let lensMode: JsonNodeViewState['lensMode'];
  if (value.lensMode !== undefined) {
    if (typeof value.lensMode !== 'string') return null;
    const trimmed = value.lensMode.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > 64 ||
      /[\u0000-\u001f\u007f]/.test(value.lensMode)
    ) {
      return null;
    }
    lensMode = value.lensMode as JsonNodeViewState['lensMode'];
  }

  let matrixColumns: number | undefined;
  if (value.matrixColumns !== undefined) {
    if (
      typeof value.matrixColumns !== 'number' ||
      !Number.isFinite(value.matrixColumns)
    ) {
      return null;
    }
    matrixColumns = value.matrixColumns;
  }

  let collapsed: boolean | undefined;
  if (value.collapsed !== undefined) {
    if (typeof value.collapsed !== 'boolean') return null;
    collapsed = value.collapsed;
  }

  let tableConfig: JsonTableConfig | undefined;
  if (value.tableConfig !== undefined) {
    const parsed = parseTableConfig(value.tableConfig);
    if (parsed === null) return null;
    tableConfig = parsed;
  }

  return {
    ...(lensMode !== undefined ? { lensMode } : {}),
    ...(matrixColumns !== undefined ? { matrixColumns } : {}),
    ...(collapsed !== undefined ? { collapsed } : {}),
    ...(tableConfig !== undefined ? { tableConfig } : {}),
  };
}

function parseViewStateMap(
  value: unknown,
): Readonly<Record<string, JsonNodeViewState>> | null {
  if (!isPlainRecord(value)) return null;
  const out: Record<string, JsonNodeViewState> = {};
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const parsed = parseViewState(value[key]);
    if (parsed === null) return null;
    safeAssignRecord(out, key, parsed);
  }
  return out;
}

function parseDiskFingerprint(
  value: unknown,
): PersistedTabSnapshot['diskFingerprint'] | null {
  if (!isPlainRecord(value)) return null;
  const size = value['size'];
  const mtimeMs = value['mtimeMs'];
  if (
    typeof size !== 'number' ||
    !Number.isFinite(size) ||
    typeof mtimeMs !== 'number' ||
    !Number.isFinite(mtimeMs)
  ) {
    return null;
  }
  return { size, mtimeMs };
}

function parsePersistedTab(value: unknown): PersistedTabSnapshot | null {
  if (!isPlainRecord(value)) return null;

  const {
    id,
    title,
    formatLabel,
    sourceText,
    presetId,
    schemaUri,
    viewMode,
    viewStateByPointer,
    active,
    updatedAt,
    codecId,
    dirty,
    filePath,
    baselineText,
    diskFingerprint,
  } = value;

  if (typeof id !== 'string') return null;
  if (typeof title !== 'string') return null;
  if (typeof formatLabel !== 'string') return null;
  if (schemaUri !== null && typeof schemaUri !== 'string') return null;
  if (!isPersistedViewMode(viewMode)) return null;
  if (typeof active !== 'boolean') return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  if (sourceText !== undefined && typeof sourceText !== 'string') return null;
  if (presetId !== undefined && typeof presetId !== 'string') return null;
  if (codecId !== undefined && typeof codecId !== 'string') return null;
  if (dirty !== undefined && typeof dirty !== 'boolean') return null;
  if (filePath !== undefined && typeof filePath !== 'string') return null;
  if (baselineText !== undefined && typeof baselineText !== 'string') return null;

  let parsedDiskFingerprint: PersistedTabSnapshot['diskFingerprint'];
  if (diskFingerprint !== undefined) {
    const parsed = parseDiskFingerprint(diskFingerprint);
    if (parsed === null) return null;
    parsedDiskFingerprint = parsed;
  }

  const parsedViewState = parseViewStateMap(viewStateByPointer);
  if (parsedViewState === null) return null;

  return {
    id,
    title,
    formatLabel,
    ...(sourceText !== undefined ? { sourceText } : {}),
    ...(presetId !== undefined ? { presetId } : {}),
    schemaUri,
    viewMode,
    viewStateByPointer: parsedViewState,
    active,
    updatedAt,
    ...(codecId !== undefined ? { codecId } : {}),
    ...(dirty !== undefined ? { dirty } : {}),
    ...(filePath !== undefined ? { filePath } : {}),
    ...(baselineText !== undefined ? { baselineText } : {}),
    ...(parsedDiskFingerprint !== undefined
      ? { diskFingerprint: parsedDiskFingerprint }
      : {}),
  };
}

function parseSnapshot(raw: unknown): PersistedWorkspaceSnapshot | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.activeTabId !== 'string') return null;
  if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt)) {
    return null;
  }
  if (!isUnknownArray(raw.tabs)) return null;

  const tabs: PersistedTabSnapshot[] = [];
  for (const rawTab of raw.tabs) {
    const tab = parsePersistedTab(rawTab);
    if (tab === null) return null;
    tabs.push(tab);
  }

  return {
    version: 1,
    activeTabId: raw.activeTabId,
    tabs,
    savedAt: raw.savedAt,
  };
}

export const MAX_SESSION_SOURCE_CHARS = 2 * 1024 * 1024;

function sanitizeTab(tab: PersistedTabSnapshot): PersistedTabSnapshot {
  if (
    tab.sourceText !== undefined &&
    tab.dirty !== true &&
    tab.sourceText.length > MAX_SESSION_SOURCE_CHARS
  ) {
    return {
      id: tab.id,
      title: tab.title,
      formatLabel: tab.formatLabel,
      ...(tab.presetId !== undefined ? { presetId: tab.presetId } : {}),
      schemaUri: tab.schemaUri,
      viewMode: tab.viewMode,
      viewStateByPointer: tab.viewStateByPointer,
      active: tab.active,
      updatedAt: tab.updatedAt,
      ...(tab.codecId !== undefined ? { codecId: tab.codecId } : {}),
      ...(tab.dirty !== undefined ? { dirty: tab.dirty } : {}),
      ...(tab.filePath !== undefined ? { filePath: tab.filePath } : {}),
      ...(tab.diskFingerprint !== undefined
        ? { diskFingerprint: tab.diskFingerprint }
        : {}),
    };
  }
  return tab;
}

function sanitizeSnapshot(
  snapshot: PersistedWorkspaceSnapshot,
): PersistedWorkspaceSnapshot {
  let changed = false;
  const tabs = snapshot.tabs.map((tab) => {
    const next = sanitizeTab(tab);
    if (next !== tab) changed = true;
    return next;
  });
  if (!changed) return snapshot;
  return {
    version: 1,
    activeTabId: snapshot.activeTabId,
    tabs,
    savedAt: snapshot.savedAt,
  };
}

function openDatabase(dbName: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || indexedDB === null) {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(dbName, DB_VERSION);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    let settled = false;

    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onerror = () => {
      fail(request.error ?? new Error('Failed to open IndexedDB'));
    };

    request.onblocked = () => {
      fail(new Error('IndexedDB open blocked'));
    };

    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
  });
}

function idbLoad(db: IDBDatabase): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    let result: unknown = null;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, 'readonly');
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(SESSION_KEY);
    request.onsuccess = () => {
      result = request.result;
    };
    tx.oncomplete = () => {
      resolve(result);
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('IndexedDB read failed'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('IndexedDB read aborted'));
    };
  });
}

function idbSave(db: IDBDatabase, snapshot: PersistedWorkspaceSnapshot): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, 'readwrite');
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const store = tx.objectStore(STORE_NAME);
    store.put(snapshot, SESSION_KEY);
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('IndexedDB write failed'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('IndexedDB write aborted'));
    };
  });
}

function idbClear(db: IDBDatabase): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(STORE_NAME, 'readwrite');
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const store = tx.objectStore(STORE_NAME);
    store.delete(SESSION_KEY);
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('IndexedDB clear failed'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('IndexedDB clear aborted'));
    };
  });
}

export function createWorkspaceSessionStore(
  dbName = 'typetree-workbench-v1',
): WorkspaceSessionStore {
  const fallbackKey = `${dbName}:session`;

  const loadFallback = (): PersistedWorkspaceSnapshot | null => {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(fallbackKey);
      if (raw === null) return null;
      const parsed: unknown = JSON.parse(raw);
      return parseSnapshot(parsed);
    } catch {
      return null;
    }
  };

  const saveFallback = (snapshot: PersistedWorkspaceSnapshot): void => {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(fallbackKey, JSON.stringify(snapshot));
    } catch {
      // Quota or security failures are non-fatal for settings persistence.
    }
  };

  const clearFallback = (): void => {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.removeItem(fallbackKey);
    } catch {
      // Ignore localStorage security/quota failures.
    }
  };

  return {
    async load(): Promise<PersistedWorkspaceSnapshot | null> {
      try {
        const db = await openDatabase(dbName);
        try {
          const raw = await idbLoad(db);
          const parsed = parseSnapshot(raw);
          return parsed ?? loadFallback();
        } finally {
          db.close();
        }
      } catch {
        return loadFallback();
      }
    },

    async save(snapshot: PersistedWorkspaceSnapshot): Promise<void> {
      const sanitized = sanitizeSnapshot(snapshot);
      try {
        const db = await openDatabase(dbName);
        try {
          await idbSave(db, sanitized);
          clearFallback();
        } finally {
          db.close();
        }
      } catch {
        saveFallback(sanitized);
      }
    },

    async clear(): Promise<void> {
      try {
        const db = await openDatabase(dbName);
        try {
          await idbClear(db);
        } finally {
          db.close();
        }
      } catch {
        // LocalStorage fallback is cleared below regardless.
      }
      clearFallback();
    },
  };
}
