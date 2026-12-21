export const RECENT_FILES_STORAGE_KEY = 'typetree.recent-files.v1' as const;
export const MAX_RECENT_FILES = 20 as const;
export const MAX_RECENT_CACHED_TEXT_CHARS = 256 * 1024;

export interface RecentFileEntry {
  readonly id: string;
  readonly fileName: string;
  readonly formatLabel: string;
  readonly openedAt: number;
  readonly byteSize: number;
  readonly codecId?: string;
  readonly schemaUri?: string | null;
  readonly hasHandle: boolean;
  readonly filePath?: string;
}

export interface RecordRecentFileInput {
  readonly fileName: string;
  readonly formatLabel: string;
  readonly byteSize: number;
  readonly codecId?: string;
  readonly schemaUri?: string | null;
  readonly handle?: FileSystemFileHandle;
  readonly text?: string;
  readonly filePath?: string;
}

export interface RecentFilesStore {
  load(): readonly RecentFileEntry[];
  record(input: RecordRecentFileInput): readonly RecentFileEntry[];
  getHandle(id: string): Promise<FileSystemFileHandle | null>;
  getCachedText(id: string): string | null;
  remove(id: string): readonly RecentFileEntry[];
  clear(): readonly RecentFileEntry[];
}

const HANDLE_DB_VERSION = 1;
const HANDLE_STORE_NAME = 'handles';
const MAX_CACHED_TEXT_ENTRIES = 5;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalRecentFileKey(
  fileName: string,
  filePath: string | undefined,
): string {
  return filePath !== undefined && filePath.length > 0
    ? `path:${filePath}`
    : `name:${fileName}`;
}

function parseRecentFileEntry(value: unknown): RecentFileEntry | null {
  if (!isPlainRecord(value)) return null;
  const id = value['id'];
  const fileName = value['fileName'];
  const formatLabel = value['formatLabel'];
  const openedAt = value['openedAt'];
  const byteSize = value['byteSize'];
  const hasHandle = value['hasHandle'];
  const codecId = value['codecId'];
  const schemaUri = value['schemaUri'];
  const filePath = value['filePath'];

  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof fileName !== 'string' || fileName.length === 0) return null;
  if (typeof formatLabel !== 'string') return null;
  if (typeof openedAt !== 'number' || !Number.isFinite(openedAt)) return null;
  if (typeof byteSize !== 'number' || !Number.isFinite(byteSize)) return null;
  if (typeof hasHandle !== 'boolean') return null;
  if (codecId !== undefined && typeof codecId !== 'string') return null;
  if (
    schemaUri !== undefined &&
    schemaUri !== null &&
    typeof schemaUri !== 'string'
  ) {
    return null;
  }
  if (filePath !== undefined && typeof filePath !== 'string') return null;

  return {
    id,
    fileName,
    formatLabel,
    openedAt,
    byteSize,
    hasHandle,
    ...(typeof codecId === 'string' ? { codecId } : {}),
    ...(schemaUri === undefined ? {} : { schemaUri }),
    ...(filePath !== undefined ? { filePath } : {}),
  };
}

function parseRecentEntries(value: unknown): RecentFileEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: RecentFileEntry[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const item of value) {
    const entry = parseRecentFileEntry(item);
    if (entry === null) continue;
    const key = canonicalRecentFileKey(entry.fileName, entry.filePath);
    if (seenIds.has(entry.id) || seenKeys.has(key)) continue;
    seenIds.add(entry.id);
    seenKeys.add(key);
    entries.push(entry);
    if (entries.length >= MAX_RECENT_FILES) break;
  }
  return entries;
}

function isFileSystemFileHandle(
  value: unknown,
): value is FileSystemFileHandle {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    readonly kind?: unknown;
    readonly getFile?: unknown;
  };
  return candidate.kind === 'file' && typeof candidate.getFile === 'function';
}

function createRecentFileId(): string {
  try {
    if (
      typeof crypto !== 'undefined' &&
      typeof crypto.randomUUID === 'function'
    ) {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to a non-crypto identifier.
  }
  return `rf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function openHandleDatabase(dbName: string): Promise<IDBDatabase | null> {
  return new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null): void => {
      if (settled) {
        if (db !== null) {
          try {
            db.close();
          } catch {
            // Ignore close failures.
          }
        }
        return;
      }
      settled = true;
      resolve(db);
    };

    try {
      if (typeof indexedDB === 'undefined' || indexedDB === null) {
        finish(null);
        return;
      }
      const request = indexedDB.open(dbName, HANDLE_DB_VERSION);
      request.onupgradeneeded = () => {
        try {
          const db = request.result;
          if (!db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
            db.createObjectStore(HANDLE_STORE_NAME);
          }
        } catch {
          // Ignore schema setup failures; operations will fail safely.
        }
      };
      request.onerror = () => {
        finish(null);
      };
      request.onblocked = () => {
        finish(null);
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          try {
            db.close();
          } catch {
            // Ignore close failures.
          }
          return;
        }
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close failures.
          }
        };
        finish(db);
      };
    } catch {
      finish(null);
    }
  });
}

async function withHandleDatabase(
  dbName: string,
  run: (db: IDBDatabase) => Promise<void>,
): Promise<void> {
  const db = await openHandleDatabase(dbName);
  if (db === null) return;
  try {
    await run(db);
  } catch {
    // Best-effort handle persistence must never throw.
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close failures.
    }
  }
}

const handleDbWriteQueues = new Map<string, Promise<void>>();

function enqueueHandleDbWrite(
  dbName: string,
  task: () => Promise<void>,
): Promise<void> {
  const previous = handleDbWriteQueues.get(dbName) ?? Promise.resolve();
  const next = previous
    .then(task, task)
    .catch(() => undefined)
    .then(() => {
      if (handleDbWriteQueues.get(dbName) === next) {
        handleDbWriteQueues.delete(dbName);
      }
    });
  handleDbWriteQueues.set(dbName, next);
  return next;
}

async function waitForHandleWrites(dbName: string): Promise<void> {
  while (true) {
    const pending = handleDbWriteQueues.get(dbName);
    if (pending === undefined) return;
    await pending;
  }
}

async function idbPutHandle(
  dbName: string,
  id: string,
  handle: FileSystemFileHandle,
): Promise<void> {
  return enqueueHandleDbWrite(dbName, () =>
    withHandleDatabase(dbName, (db) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
          tx.oncomplete = () => {
            resolve();
          };
          tx.onerror = () => {
            resolve();
          };
          tx.onabort = () => {
            resolve();
          };
          tx.objectStore(HANDLE_STORE_NAME).put(handle, id);
        } catch {
          resolve();
        }
      });
    }),
  );
}

async function idbDeleteHandle(dbName: string, id: string): Promise<void> {
  return enqueueHandleDbWrite(dbName, () =>
    withHandleDatabase(dbName, (db) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
          tx.oncomplete = () => {
            resolve();
          };
          tx.onerror = () => {
            resolve();
          };
          tx.onabort = () => {
            resolve();
          };
          tx.objectStore(HANDLE_STORE_NAME).delete(id);
        } catch {
          resolve();
        }
      });
    }),
  );
}

async function idbClearHandles(dbName: string): Promise<void> {
  return enqueueHandleDbWrite(dbName, () =>
    withHandleDatabase(dbName, (db) => {
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
          tx.oncomplete = () => {
            resolve();
          };
          tx.onerror = () => {
            resolve();
          };
          tx.onabort = () => {
            resolve();
          };
          tx.objectStore(HANDLE_STORE_NAME).clear();
        } catch {
          resolve();
        }
      });
    }),
  );
}

async function idbGetHandle(
  dbName: string,
  id: string,
): Promise<FileSystemFileHandle | null> {
  await waitForHandleWrites(dbName);
  const db = await openHandleDatabase(dbName);
  if (db === null) return null;
  try {
    return await new Promise<FileSystemFileHandle | null>((resolve) => {
      try {
        const tx = db.transaction(HANDLE_STORE_NAME, 'readonly');
        const request = tx.objectStore(HANDLE_STORE_NAME).get(id);
        let result: unknown = null;
        request.onsuccess = () => {
          result = request.result;
        };
        tx.oncomplete = () => {
          resolve(isFileSystemFileHandle(result) ? result : null);
        };
        tx.onerror = () => {
          resolve(null);
        };
        tx.onabort = () => {
          resolve(null);
        };
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close failures.
    }
  }
}

export function createRecentFilesStore(
  storageKey: string = RECENT_FILES_STORAGE_KEY,
  handleDbName: string = 'typetree-recent-handles-v1',
): RecentFilesStore {
  const memoryHandles = new Map<string, FileSystemFileHandle>();
  const memoryTexts = new Map<string, string>();
  let entriesCache: RecentFileEntry[] = [];

  const textKey = (id: string): string => `${storageKey}:text:${id}`;

  const readEntries = (): RecentFileEntry[] => {
    if (typeof localStorage === 'undefined') return [...entriesCache];
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) return [...entriesCache];
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return [];
      }
      const entries = parseRecentEntries(parsed);
      if (entries === null) return [];
      entriesCache = entries;
      return [...entries];
    } catch {
      return [...entriesCache];
    }
  };

  const writeEntries = (entries: readonly RecentFileEntry[]): void => {
    entriesCache = [...entries];
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(storageKey, JSON.stringify(entries));
    } catch {
      // Ignore quota or security failures when persisting recent metadata.
    }
  };

  const removeCachedText = (id: string): void => {
    memoryTexts.delete(id);
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.removeItem(textKey(id));
    } catch {
      // Ignore storage failures.
    }
  };

  const removeTextStorageKey = (id: string): void => {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.removeItem(textKey(id));
    } catch {
      // Ignore storage failures.
    }
  };

  const scanTextStorageKeysNotIn = (keepIds: ReadonlySet<string>): void => {
    try {
      if (typeof localStorage === 'undefined') return;
      if (typeof localStorage.key !== 'function') return;
      const prefix = `${storageKey}:text:`;
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key === null || !key.startsWith(prefix)) continue;
        const id = key.slice(prefix.length);
        if (!keepIds.has(id)) keysToRemove.push(key);
      }
      for (const key of keysToRemove) {
        localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage failures.
    }
  };

  const hasCachedText = (id: string): boolean => {
    if (memoryTexts.has(id)) return true;
    try {
      if (typeof localStorage === 'undefined') return false;
      return localStorage.getItem(textKey(id)) !== null;
    } catch {
      return false;
    }
  };

  const pruneTextCache = (entries: readonly RecentFileEntry[]): void => {
    const keepIds = new Set<string>();
    let kept = 0;
    for (const entry of entries) {
      if (kept >= MAX_CACHED_TEXT_ENTRIES) break;
      if (hasCachedText(entry.id)) {
        keepIds.add(entry.id);
        kept += 1;
      }
    }

    const removalIds = new Set<string>();
    for (const id of memoryTexts.keys()) {
      if (!keepIds.has(id)) removalIds.add(id);
    }
    for (const entry of entries) {
      if (!keepIds.has(entry.id)) removalIds.add(entry.id);
    }
    for (const id of removalIds) {
      memoryTexts.delete(id);
      removeTextStorageKey(id);
    }
    scanTextStorageKeysNotIn(keepIds);
  };

  const clearAllCachedTexts = (
    entries: readonly RecentFileEntry[],
  ): void => {
    const ids = new Set<string>(memoryTexts.keys());
    for (const entry of entries) ids.add(entry.id);
    memoryTexts.clear();
    for (const id of ids) {
      removeTextStorageKey(id);
    }
    scanTextStorageKeysNotIn(new Set<string>());
  };

  const removeHandle = (id: string): void => {
    memoryHandles.delete(id);
    void idbDeleteHandle(handleDbName, id);
  };

  return {
    load(): readonly RecentFileEntry[] {
      return readEntries();
    },

    record(input: RecordRecentFileInput): readonly RecentFileEntry[] {
      const current = readEntries();
      const inputKey = canonicalRecentFileKey(input.fileName, input.filePath);
      const existing = current.find(
        (entry) =>
          canonicalRecentFileKey(entry.fileName, entry.filePath) === inputKey,
      );
      let id = existing !== undefined ? existing.id : createRecentFileId();
      if (existing === undefined) {
        while (current.some((entry) => entry.id === id)) {
          id = createRecentFileId();
        }
      }
      const rest = current.filter(
        (entry) =>
          canonicalRecentFileKey(entry.fileName, entry.filePath) !== inputKey,
      );

      if (existing !== undefined) {
        if (input.handle === undefined) {
          removeHandle(id);
        }
        if (
          input.text === undefined ||
          input.text.length > MAX_RECENT_CACHED_TEXT_CHARS
        ) {
          removeCachedText(id);
        }
      }

      if (input.handle !== undefined) {
        memoryHandles.set(id, input.handle);
        void idbPutHandle(handleDbName, id, input.handle);
      }

      const shouldCacheText =
        input.text !== undefined &&
        input.text.length <= MAX_RECENT_CACHED_TEXT_CHARS;
      if (shouldCacheText && input.text !== undefined) {
        memoryTexts.set(id, input.text);
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(textKey(id), input.text);
          }
        } catch {
          // Ignore quota or security failures for cached text.
        }
      }

      const entry: RecentFileEntry = {
        id,
        fileName: input.fileName,
        formatLabel: input.formatLabel,
        openedAt: Date.now(),
        byteSize: input.byteSize,
        hasHandle: input.handle !== undefined,
        ...(input.codecId !== undefined ? { codecId: input.codecId } : {}),
        ...(input.schemaUri !== undefined
          ? { schemaUri: input.schemaUri }
          : {}),
        ...(input.filePath !== undefined ? { filePath: input.filePath } : {}),
      };

      const combined = [entry, ...rest];
      const next = combined.slice(0, MAX_RECENT_FILES);
      const dropped = combined.slice(MAX_RECENT_FILES);
      for (const old of dropped) {
        removeHandle(old.id);
        removeCachedText(old.id);
      }

      writeEntries(next);
      pruneTextCache(next);
      return [...next];
    },

    async getHandle(id: string): Promise<FileSystemFileHandle | null> {
      const memory = memoryHandles.get(id);
      if (memory !== undefined) return memory;
      const stored = await idbGetHandle(handleDbName, id);
      if (stored !== null) {
        memoryHandles.set(id, stored);
      }
      return stored;
    },

    getCachedText(id: string): string | null {
      const memory = memoryTexts.get(id);
      if (memory !== undefined) return memory;
      try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage.getItem(textKey(id));
      } catch {
        return null;
      }
    },

    remove(id: string): readonly RecentFileEntry[] {
      const current = readEntries();
      const next = current.filter((entry) => entry.id !== id);
      removeHandle(id);
      removeCachedText(id);
      writeEntries(next);
      return [...next];
    },

    clear(): readonly RecentFileEntry[] {
      const current = readEntries();
      for (const entry of current) {
        memoryHandles.delete(entry.id);
      }
      memoryHandles.clear();
      void idbClearHandles(handleDbName);
      clearAllCachedTexts(current);
      writeEntries([]);
      return [];
    },
  };
}
