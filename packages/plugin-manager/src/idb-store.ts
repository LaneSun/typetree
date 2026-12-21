export interface AsyncPluginStateStore {
  load(): Promise<string | null>;
  save(serialized: string): Promise<void>;
}

export interface IdbPluginStateStoreOptions {
  readonly dbName?: string;
  readonly storeName?: string;
  readonly key?: string;
  readonly fallbackStorage?: Pick<Storage, 'getItem' | 'setItem'>;
  readonly fallbackStorageKey?: string;
}

export const DEFAULT_PLUGIN_IDB_NAME = 'typetree-plugins-v1' as const;
export const DEFAULT_PLUGIN_IDB_STORE = 'state' as const;
export const DEFAULT_PLUGIN_IDB_KEY = 'plugins.v1' as const;
export const DEFAULT_PLUGIN_LEGACY_STORAGE_KEY = 'typetree.plugins.v1' as const;

function getIndexedDb(): IDBFactory | undefined {
  try {
    const candidate = (globalThis as { indexedDB?: unknown }).indexedDB;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as IDBFactory).open === 'function'
    ) {
      return candidate as IDBFactory;
    }
  } catch {
    // Accessing indexedDB can throw in restricted or sandboxed contexts.
  }
  return undefined;
}

function openDatabase(
  factory: IDBFactory,
  dbName: string,
  storeName: string,
): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(dbName, 1);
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
    const succeed = (db: IDBDatabase): void => {
      if (settled) {
        try {
          db.close();
        } catch {
          // Ignore close failures.
        }
        return;
      }
      settled = true;
      resolve(db);
    };

    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      } catch {
        // The request error handler will fall back cleanly.
      }
    };
    request.onerror = () => {
      fail(request.error ?? new Error('Failed to open plugin IndexedDB'));
    };
    request.onblocked = () => {
      fail(new Error('Plugin IndexedDB open was blocked'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(storeName)) {
        try {
          db.close();
        } catch {
          // Ignore close failures.
        }
        fail(new Error(`Plugin IndexedDB store "${storeName}" is unavailable`));
        return;
      }
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Ignore close failures.
        }
      };
      succeed(db);
    };
  });
}

function closeDatabase(db: IDBDatabase | null): void {
  if (db === null) return;
  try {
    db.close();
  } catch {
    // Ignore close failures.
  }
}

async function readIdb(
  dbName: string,
  storeName: string,
  key: string,
): Promise<string | null> {
  const factory = getIndexedDb();
  if (factory === undefined) return null;

  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase(factory, dbName, storeName);
    const current = db;
    return await new Promise<string | null>((resolve, reject) => {
      let value: unknown = null;
      let transaction: IDBTransaction;
      try {
        transaction = current.transaction(storeName, 'readonly');
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const request = transaction.objectStore(storeName).get(key);
      request.onsuccess = () => {
        value = request.result;
      };
      request.onerror = () => {
        reject(request.error ?? new Error('Plugin IndexedDB read failed'));
      };
      transaction.oncomplete = () => {
        resolve(typeof value === 'string' ? value : null);
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error('Plugin IndexedDB read failed'));
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error('Plugin IndexedDB read aborted'));
      };
    });
  } catch {
    return null;
  } finally {
    closeDatabase(db);
  }
}

async function writeIdb(
  dbName: string,
  storeName: string,
  key: string,
  serialized: string,
): Promise<boolean> {
  const factory = getIndexedDb();
  if (factory === undefined) return false;

  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase(factory, dbName, storeName);
    const current = db;
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = current.transaction(storeName, 'readwrite');
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const request = transaction.objectStore(storeName).put(serialized, key);
      request.onerror = () => {
        reject(request.error ?? new Error('Plugin IndexedDB write failed'));
      };
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error('Plugin IndexedDB write failed'));
      };
      transaction.onabort = () => {
        reject(transaction.error ?? new Error('Plugin IndexedDB write aborted'));
      };
    });
    return true;
  } catch {
    return false;
  } finally {
    closeDatabase(db);
  }
}

export function createIdbPluginStateStore(
  options?: IdbPluginStateStoreOptions,
): AsyncPluginStateStore {
  const dbName = options?.dbName ?? DEFAULT_PLUGIN_IDB_NAME;
  const storeName = options?.storeName ?? DEFAULT_PLUGIN_IDB_STORE;
  const key = options?.key ?? DEFAULT_PLUGIN_IDB_KEY;
  const fallbackStorage = options?.fallbackStorage;
  const fallbackStorageKey =
    options?.fallbackStorageKey ?? DEFAULT_PLUGIN_LEGACY_STORAGE_KEY;

  const readFallback = (): string | null => {
    if (fallbackStorage === undefined) return null;
    try {
      const value = fallbackStorage.getItem(fallbackStorageKey);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  };

  const writeFallback = (serialized: string): void => {
    if (fallbackStorage === undefined) return;
    try {
      fallbackStorage.setItem(fallbackStorageKey, serialized);
    } catch {
      // Storage quota or security errors are non-fatal.
    }
  };

  return {
    async load(): Promise<string | null> {
      const stored = await readIdb(dbName, storeName, key);
      if (stored !== null) return stored;

      const legacy = readFallback();
      if (legacy !== null) {
        // One-time migration: seed IndexedDB without blocking the caller so
        // existing users keep their installed plugins with zero data loss.
        void writeIdb(dbName, storeName, key, legacy);
        return legacy;
      }
      return null;
    },

    async save(serialized: string): Promise<void> {
      const saved = await writeIdb(dbName, storeName, key, serialized);
      if (!saved) {
        writeFallback(serialized);
      }
    },
  };
}
