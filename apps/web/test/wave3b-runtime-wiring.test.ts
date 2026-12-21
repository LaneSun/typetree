import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocStore, NONE_ID, NodeKind, type NodeId } from '@typetree/core';
import {
  createJsonNodeDescriber,
  findCatalogSchemaByUri,
  mappingPairsOf,
  parseJsoncWithMeta,
} from '@typetree/plugin-json';
import { LayoutArena, TextMeasurer } from '@typetree/layout-renderer';
import { createThemeService } from '@typetree/ui-shell';
import {
  WorkerEngine,
  attachWorkerMessageHandler,
  type WorkerLike,
  type WorkerMessageEvent,
  type WorkerMessageListener,
  type WorkerScopeLike,
} from '@typetree/worker-engine';
import {
  createJsonWorkbenchState,
  type JsonWorkbenchState,
} from '../src/json-workbench-state.js';
import {
  createElectronPlatformHost,
  createWebPlatformHost,
  type PlatformHost,
  type PlatformHostWalBridge,
} from '../src/workspace/platform-host.js';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  WORKBENCH_SETTINGS_STORAGE_KEY,
} from '../src/workspace/settings.js';
import {
  buildViewportLayoutCacheKey,
  type ViewportLayoutCacheKeyInput,
} from '../src/viewport/viewport-helpers.js';
import {
  deriveRemoteSchemaName,
  isExternalSchemaUri,
  resolveSchemaUriWithBase,
} from '../src/workbench/remote-schema-hydrator.js';

vi.mock('@typetree/ui-shell', async () => {
  const controls = await import('@typetree/ui-shell/controls');
  const service = await import('../../../packages/ui-shell/src/service.js');
  return { ...controls, ...service };
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length(): number {
      return data.size;
    },
    clear(): void {
      data.clear();
    },
    getItem(key: string): string | null {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
  } as unknown as Storage;
}

let memoryStorage: Storage;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;
const liveWorkbenches: JsonWorkbenchState[] = [];

beforeEach(() => {
  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );
  memoryStorage = createMemoryStorage();
  memoryStorage.setItem(
    WORKBENCH_SETTINGS_STORAGE_KEY,
    JSON.stringify({ ...DEFAULT_WORKBENCH_SETTINGS, locale: 'en-US' }),
  );
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    configurable: true,
    writable: true,
    enumerable: true,
  });
});

afterEach(() => {
  for (const wb of liveWorkbenches.splice(0)) {
    try {
      wb.dispose();
    } catch {
      // Keep teardown moving.
    }
  }
  vi.restoreAllMocks();
  if (originalLocalStorageDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'localStorage');
  } else {
    Object.defineProperty(
      globalThis,
      'localStorage',
      originalLocalStorageDescriptor,
    );
  }
});

async function waitForCondition(
  condition: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function findNodeByPath(wb: JsonWorkbenchState, targetPath: string): NodeId {
  const reader = wb.store.peek().reader;
  const rootId = reader.rootId;
  if (targetPath === '$') return rootId;
  const tokens = targetPath.replace(/^\$\.?/, '').split('.');
  let current = rootId;
  for (const token of tokens) {
    if (current === NONE_ID || reader.kind(current) !== NodeKind.Mapping) {
      throw new Error(`Cannot descend ${token}`);
    }
    const pair = mappingPairsOf(reader, current).find(
      (entry) => entry.key === token,
    );
    if (pair === undefined) throw new Error(`Missing key ${token}`);
    current = pair.valueId;
  }
  return current;
}

function createRawBridge(options: {
  readonly files?: Readonly<Record<string, string>>;
  readonly wal?: unknown;
  readonly saveDialogPath?: string | null;
}) {
  const files = new Map<string, string>(Object.entries(options.files ?? {}));
  const raw = {
    fs: {
      readBytes: vi.fn(async (filePath: string) => {
        const text = files.get(filePath);
        if (text === undefined) throw new Error(`ENOENT: ${filePath}`);
        return encoder.encode(text);
      }),
      writeAtomic: vi.fn(async (filePath: string, bytes: Uint8Array) => {
        files.set(filePath, decoder.decode(bytes));
        return { bytesWritten: bytes.byteLength, reused: false };
      }),
      statFingerprint: vi.fn(async (filePath: string) => {
        const text = files.get(filePath);
        if (text === undefined) return null;
        return {
          size: encoder.encode(text).byteLength,
          mtimeMs: 1000,
          exists: true,
        };
      }),
      openDialog: vi.fn(async () => [] as readonly string[]),
      saveDialog: vi.fn(
        async () =>
          options.saveDialogPath === undefined
            ? '/work/saved.json'
            : options.saveDialogPath,
      ),
      getPathForFile: vi.fn(() => null as string | null),
    },
    shell: {
      openExternal: vi.fn(async () => undefined),
      showItemInFolder: vi.fn(async () => undefined),
    },
    watcher: {
      watch: vi.fn(
        async (
          _filePath: string,
          _onChange: (event: unknown) => void,
        ) => async () => undefined,
      ),
    },
    window: {
      minimize: vi.fn(async () => undefined),
      toggleMaximize: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      getState: vi.fn(async () => ({
        isMaximized: false,
        isFocused: true,
        isFullScreen: false,
      })),
      onStateChange: vi.fn((_callback: (state: unknown) => void) => () => undefined),
      setTitle: vi.fn(async () => undefined),
      setDocumentEdited: vi.fn(async () => undefined),
      onRequestClose: vi.fn((_callback: () => void) => () => undefined),
      confirmClose: vi.fn(async () => undefined),
    },
    app: {
      signalReady: vi.fn(async () => undefined),
      onOpenFiles: vi.fn(
        (_callback: (paths: readonly string[]) => void) => () => undefined,
      ),
      onMenuCommand: vi.fn(
        (_callback: (commandId: string) => void) => () => undefined,
      ),
    },
    plugins: {
      list: vi.fn(async () => []),
      install: vi.fn(async () => ({ id: 'plugin.one' })),
      remove: vi.fn(async () => true),
      readFile: vi.fn(async () => encoder.encode('plugin-code')),
    },
    platform: 'linux',
    ...(options.wal !== undefined ? { wal: options.wal } : {}),
  };
  return { raw, files };
}

function createRawWal() {
  const appended: Array<{ readonly docKey: string; readonly record: unknown }> =
    [];
  const readKeys: string[] = [];
  const truncated: string[] = [];
  const wal = {
    async append(docKey: string, record: unknown): Promise<void> {
      appended.push({ docKey, record });
    },
    async read(docKey: string): Promise<{
      readonly records: readonly unknown[];
      readonly skippedCorruptLines: number;
    }> {
      readKeys.push(docKey);
      return { records: [`record:${docKey}`], skippedCorruptLines: 1 };
    },
    async truncate(docKey: string): Promise<void> {
      truncated.push(docKey);
    },
  };
  return { wal, appended, readKeys, truncated };
}

function createAsyncWorkerEndpoint(): {
  readonly worker: WorkerLike;
  readonly terminated: () => boolean;
} {
  const mainListeners = new Set<WorkerMessageListener>();
  const scopeListeners = new Set<(event: WorkerMessageEvent) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let terminated = false;
  let disposeHandler: (() => void) | null = null;

  const schedule = (callback: () => void): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (terminated) return;
      callback();
    }, 0);
    timers.add(timer);
  };

  const scope: WorkerScopeLike = {
    addEventListener(type, listener) {
      if (type === 'message') scopeListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') scopeListeners.delete(listener);
    },
    postMessage(message, transfer) {
      const cloned = structuredClone(message, {
        transfer: transfer ?? [],
      });
      schedule(() => {
        for (const listener of Array.from(mainListeners)) {
          listener({ data: cloned });
        }
      });
    },
  };
  disposeHandler = attachWorkerMessageHandler(scope);

  const worker: WorkerLike = {
    postMessage(message, transfer) {
      if (terminated) throw new Error('worker terminated');
      const cloned = structuredClone(message, {
        transfer: transfer ?? [],
      });
      schedule(() => {
        for (const listener of Array.from(scopeListeners)) {
          listener({ data: cloned });
        }
      });
    },
    addEventListener(type, listener) {
      if (type === 'message') mainListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') mainListeners.delete(listener);
    },
    terminate() {
      if (terminated) return;
      terminated = true;
      disposeHandler?.();
      disposeHandler = null;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      mainListeners.clear();
    },
  };

  return { worker, terminated: () => terminated };
}

function parseStore(text: string): DocStore {
  const parsed = parseJsoncWithMeta(encoder.encode(text));
  return DocStore.fromTape(
    parsed.tape,
    parsed.rootId,
    parsed.sourceBytes,
    parsed.keys,
  );
}

function findStoreValue(store: DocStore, key: string): NodeId {
  const pair = mappingPairsOf(store.reader, store.reader.rootId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing key ${key}`);
  return pair.valueId;
}

describe('Wave 3B Desktop WAL platform host normalization', () => {
  it('exposes normalized wal append/read/truncate and omits it on web', async () => {
    const rawWal = createRawWal();
    const bridge = createRawBridge({ wal: rawWal.wal });
    const host = createElectronPlatformHost(bridge.raw);

    expect(host.wal).toBeDefined();
    const wal: PlatformHostWalBridge = host.wal!;
    await wal.append('/work/a.json', { seq: 1 });
    await expect(wal.read('/work/a.json')).resolves.toEqual({
      records: ['record:/work/a.json'],
      skippedCorruptLines: 1,
    });
    await wal.truncate('/work/a.json');
    expect(rawWal.appended).toEqual([
      { docKey: '/work/a.json', record: { seq: 1 } },
    ]);
    expect(rawWal.readKeys).toEqual(['/work/a.json']);
    expect(rawWal.truncated).toEqual(['/work/a.json']);

    const invalidBridge = createRawBridge({
      wal: {
        append: async () => undefined,
        read: async () => ({ records: [], skippedCorruptLines: 0 }),
      },
    });
    expect(createElectronPlatformHost(invalidBridge.raw).wal).toBeUndefined();
    expect(createWebPlatformHost().wal).toBeUndefined();
  });
});

describe('Wave 3B Desktop WAL workbench wiring', () => {
  it('appends edits, truncates on close, and detaches the sink', async () => {
    const rawWal = createRawWal();
    const bridge = createRawBridge({ wal: rawWal.wal });
    const host = createElectronPlatformHost(bridge.raw);
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: host,
    });
    liveWorkbenches.push(wb);
    await waitForCondition(
      () => bridge.raw.app.signalReady.mock.calls.length > 0,
    );

    wb.loadJsoncText('{"a":1,"b":2}', 'wal-test.json');
    const tabId = wb.activeTabId();
    const aId = findNodeByPath(wb, '$.a');
    const oldStore = wb.store.peek();
    expect(wb.editScalar(aId, '2')).toBeNull();

    expect(rawWal.appended).toHaveLength(1);
    const first = rawWal.appended[0]!;
    expect(first.docKey).toBe(tabId);
    expect(first.record).toMatchObject({
      type: 'dispatch',
      kind: 'dispatch',
      label: 'Edit Scalar',
    });
    expect(
      (first.record as { readonly forwardSteps?: readonly unknown[] })
        .forwardSteps?.length,
    ).toBeGreaterThan(0);

    wb.closeTab(tabId);
    expect(rawWal.truncated).toContain(tabId);

    oldStore.dispatch({
      steps: [{ type: 'SetScalar', nodeId: aId, value: '3' }],
      label: 'after-close',
    });
    expect(rawWal.appended).toHaveLength(1);
  });

  it('truncates using the open file path and rekeys WAL sinks after save-as', async () => {
    const rawWal = createRawWal();
    const bridge = createRawBridge({
      wal: rawWal.wal,
      files: { '/work/proj.json': '{"a":1}' },
    });
    const host = createElectronPlatformHost(bridge.raw);
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: host,
    });
    liveWorkbenches.push(wb);
    await waitForCondition(
      () => bridge.raw.app.signalReady.mock.calls.length > 0,
    );

    await wb.openFilesFromPaths(['/work/proj.json']);
    expect(wb.activeFilePath()).toBe('/work/proj.json');
    const fileA = findNodeByPath(wb, '$.a');
    expect(wb.editScalar(fileA, '2')).toBeNull();
    expect(rawWal.appended.at(-1)?.docKey).toBe('/work/proj.json');

    await expect(wb.saveFile()).resolves.toBe(true);
    expect(bridge.raw.fs.writeAtomic).toHaveBeenCalledWith(
      '/work/proj.json',
      expect.any(Uint8Array),
    );
    expect(bridge.raw.fs.statFingerprint).toHaveBeenCalledWith(
      '/work/proj.json',
    );
    expect(rawWal.truncated).toContain('/work/proj.json');

    // Save an untitled tab to a new path: truncate both old and new keys and
    // route subsequent edits to the new file path key.
    wb.newTab();
    wb.loadJsoncText('{"x":1}', 'untitled-save.json');
    const untitledId = wb.activeTabId();
    const xId = findNodeByPath(wb, '$.x');
    expect(wb.editScalar(xId, '2')).toBeNull();
    expect(rawWal.appended.at(-1)?.docKey).toBe(untitledId);
    await expect(wb.saveFile()).resolves.toBe(true);
    expect(rawWal.truncated).toContain(untitledId);
    expect(rawWal.truncated).toContain('/work/saved.json');
    expect(wb.editScalar(xId, '3')).toBeNull();
    expect(rawWal.appended.at(-1)?.docKey).toBe('/work/saved.json');
  });
});

describe('Wave 3B background compaction wiring', () => {
  it('compacts via injected async WorkerEngine and stops cleanly on dispose', async () => {
    const endpoint = createAsyncWorkerEndpoint();
    const engine = new WorkerEngine(endpoint.worker);
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: createWebPlatformHost(),
      workerEngine: engine,
      compactionPatchThreshold: 2,
      compactionDebounceMs: 5,
    });
    liveWorkbenches.push(wb);
    try {
      wb.loadJsoncText('{"alpha":1,"beta":2,"gamma":3}', 'compact.json');
      const alphaId = findNodeByPath(wb, '$.alpha');
      const betaId = findNodeByPath(wb, '$.beta');
      expect(wb.editScalar(alphaId, '10')).toBeNull();
      expect(wb.editScalar(betaId, '20')).toBeNull();

      await waitForCondition(
        () => wb.store.peek().reader.idToSlot !== null,
        3000,
      );
      expect(wb.store.peek().reader.idToSlot).not.toBeNull();
      expect(JSON.parse(wb.exportPatchedText())).toEqual({
        alpha: 10,
        beta: 20,
        gamma: 3,
      });
      expect(
        wb.outputLog().some(
          (entry) =>
            entry.level === 'warn' &&
            entry.message.includes('Background compaction'),
        ),
      ).toBe(false);

      wb.dispose();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        wb.outputLog().some(
          (entry) =>
            entry.level === 'warn' &&
            entry.message.includes('Background compaction'),
        ),
      ).toBe(false);
      // Injected engines are owned by the caller, not disposed by the workbench.
      expect(endpoint.terminated()).toBe(false);
    } finally {
      wb.dispose();
      engine.dispose();
    }
  });
});

describe('Wave 3B remote $schema hydration', () => {
  it('classifies external URIs and derives schema names', () => {
    expect(isExternalSchemaUri('https://json-schema.org/draft/2020-12/schema')).toBe(
      false,
    );
    expect(isExternalSchemaUri('https://example.test/schema.json')).toBe(true);
    expect(isExternalSchemaUri('  #/$defs/Local  ')).toBe(false);
    expect(isExternalSchemaUri('./common.json')).toBe(false);
    expect(isExternalSchemaUri('./common.json', true)).toBe(true);
    expect(isExternalSchemaUri('../common.json', true)).toBe(true);
    expect(isExternalSchemaUri('/work/common.json', false)).toBe(false);
    expect(isExternalSchemaUri('/work/common.json', true)).toBe(true);
    expect(resolveSchemaUriWithBase('./schema.json', '/projA/config.json')).toBe(
      '/projA/schema.json',
    );
    expect(
      resolveSchemaUriWithBase('../shared/schema.json', '/projA/sub/config.json'),
    ).toBe('/projA/shared/schema.json');
    expect(
      deriveRemoteSchemaName('https://example.test/schemas/a.json?x=1#frag', {
        title: '  Named Schema  ',
      }),
    ).toBe('Named Schema');
    expect(
      deriveRemoteSchemaName('https://example.test/schemas/a.json?x=1#frag', {}),
    ).toBe('a.json');
  });

  it('hydrates remote $schema with relative $ref and validates invalid values', async () => {
    const schemaUri = 'https://wave3b.test/schemas/service.json';
    const commonUri = 'https://wave3b.test/schemas/common.json';
    const remoteSchemaFetch = vi.fn(
      async (uri: string): Promise<Record<string, unknown>> => {
        if (uri === schemaUri) {
          return {
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            title: 'Service Schema',
            type: 'object',
            properties: {
              port: { $ref: './common.json#/$defs/Port' },
            },
            required: ['port'],
          };
        }
        if (uri === commonUri) {
          return {
            $defs: {
              Port: { type: 'integer', minimum: 1, maximum: 65535 },
            },
          };
        }
        throw new Error(`Unexpected schema URI: ${uri}`);
      },
    );
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: createWebPlatformHost(),
      remoteSchemaFetch,
    });
    liveWorkbenches.push(wb);

    wb.loadJsoncText(
      JSON.stringify({ $schema: schemaUri, port: 0 }),
      'service.json',
    );
    await waitForCondition(
      () =>
        wb.activeSchema() !== null &&
        wb.schemaCatalog().some((binding) => binding.uri === schemaUri),
    );
    expect(remoteSchemaFetch.mock.calls.map((call) => call[0])).toContain(
      schemaUri,
    );
    expect(remoteSchemaFetch.mock.calls.map((call) => call[0])).toContain(
      commonUri,
    );
    expect(wb.activeSchemaUri()).toBe(schemaUri);
    expect(wb.activeSchema()?.['title']).toBe('Service Schema');

    await waitForCondition(
      () => wb.schemaDiagnostics().some((diag) => diag.severity === 'error'),
      3000,
    );
    const portId = findNodeByPath(wb, '$.port');
    expect(wb.diagnosticMap().get(portId)).toBe('error');
    expect(
      wb
        .schemaDiagnostics()
        .some(
          (diag) =>
            diag.severity === 'error' &&
            diag.path === '$.port' &&
            diag.message.includes('>= 1'),
        ),
    ).toBe(true);

    wb.dispose();
    expect(findCatalogSchemaByUri(schemaUri)).toBeUndefined();
  });

  it('does not fetch JSON Schema meta-schema URIs', async () => {
    const remoteSchemaFetch = vi.fn(async () => ({
      type: 'object',
    }));
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: createWebPlatformHost(),
      remoteSchemaFetch,
    });
    liveWorkbenches.push(wb);

    wb.loadJsoncText(
      JSON.stringify({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        value: 1,
      }),
      'meta.json',
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(remoteSchemaFetch).not.toHaveBeenCalled();
    expect(wb.activeSchema()).toBeNull();
  });

  it('degrades gracefully when the remote schema fetch fails', async () => {
    const schemaUri = 'https://wave3b.test/schemas/missing.json';
    const remoteSchemaFetch = vi.fn(async () => {
      throw new Error('network offline');
    });
    const wb = createJsonWorkbenchState(createThemeService('dark'), {
      platformHost: createWebPlatformHost(),
      remoteSchemaFetch,
    });
    liveWorkbenches.push(wb);

    expect(() =>
      wb.loadJsoncText(
        JSON.stringify({ $schema: schemaUri, value: 1 }),
        'missing.json',
      ),
    ).not.toThrow();
    await waitForCondition(
      () =>
        wb.outputLog().some(
          (entry) =>
            entry.source === 'schema' &&
            entry.level === 'warn' &&
            entry.message.includes(schemaUri) &&
            entry.message.includes('network offline'),
        ),
      3000,
    );
    expect(wb.activeSchema()).toBeNull();
    expect(wb.activeSchemaUri()).toBe(schemaUri);
  });
});

describe('Wave 3B incremental layout cache key', () => {
  it('keeps the same key for a same-width scalar edit and hits the incremental fast path', () => {
    const store = parseStore('{"title":"aaaa","count":1}');
    const describer = createJsonNodeDescriber();
    const measurer = new TextMeasurer({ fontSize: 12, lineHeight: 18 });
    const arena = new LayoutArena(measurer);
    const titleId = findStoreValue(store, 'title');
    const base: ViewportLayoutCacheKeyInput = {
      tabId: 'tab-1',
      rootId: store.reader.rootId,
      viewMode: 'tree',
      viewStateVersion: 0,
      storeEpoch: 0,
      diagEpoch: 0,
      facetsVersion: 0,
      showComments: true,
      showTableSummaryRow: true,
      maxInlinePreviewRows: 50,
      activeSchemaUri: null,
      schemaEpoch: 0,
      hasWidgets: false,
      density: 'compact',
      fontSizePx: 12,
      themeMode: 'dark',
      columnPreviews: new Map<NodeId, number>(),
      colWidthPreviews: new Map<string, number>(),
    };
    const baseKey = buildViewportLayoutCacheKey(base);

    arena.compute(store.reader, describer, {
      store,
      measurer,
      layoutCacheKey: baseKey,
    });
    expect(arena.lastComputeWasIncremental).toBe(false);

    store.dispatch({
      steps: [{ type: 'SetScalar', nodeId: titleId, value: '"bbbb"' }],
      label: 'same-width-edit',
    });
    const sameKey = buildViewportLayoutCacheKey({
      ...base,
      rootId: store.reader.rootId,
    });
    expect(sameKey).toBe(baseKey);
    arena.compute(store.reader, describer, {
      store,
      measurer,
      layoutCacheKey: sameKey,
    });
    expect(arena.lastComputeWasIncremental).toBe(true);
    expect(arena.getExtras(titleId)?.text).toContain('bbbb');

    const variants: Array<Partial<ViewportLayoutCacheKeyInput>> = [
      { tabId: 'tab-2' },
      { viewMode: 'raw' },
      { viewStateVersion: 1 },
      { storeEpoch: 1 },
      { diagEpoch: 1 },
      { facetsVersion: 1 },
      { showComments: false },
      { showTableSummaryRow: false },
      { maxInlinePreviewRows: 10 },
      { activeSchemaUri: 'https://wave3b.test/schema.json' },
      { schemaEpoch: 1 },
      { hasWidgets: true },
      { density: 'comfortable' },
      { fontSizePx: 14 },
      { themeMode: 'light' },
      { columnPreviews: new Map<NodeId, number>([[titleId, 2]]) },
      { colWidthPreviews: new Map<string, number>([['1:title', 180]]) },
    ];
    const seenKeys = new Set<string>([baseKey]);
    for (const variant of variants) {
      const key = buildViewportLayoutCacheKey({ ...base, ...variant });
      expect(key).not.toBe(baseKey);
      expect(seenKeys.has(key)).toBe(false);
      seenKeys.add(key);
      arena.compute(store.reader, describer, {
        store,
        measurer,
        layoutCacheKey: key,
      });
      expect(arena.lastComputeWasIncremental).toBe(false);
    }

    const keyWithOtherRoot = buildViewportLayoutCacheKey({
      ...base,
      rootId: (base.rootId + 1) as NodeId,
    });
    expect(keyWithOtherRoot).not.toBe(baseKey);

    const orderA = buildViewportLayoutCacheKey({
      ...base,
      columnPreviews: new Map<NodeId, number>([
        [3, 4],
        [1, 2],
      ]),
      colWidthPreviews: new Map<string, number>([
        ['b:col', 40],
        ['a:col', 80],
      ]),
    });
    const orderB = buildViewportLayoutCacheKey({
      ...base,
      columnPreviews: new Map<NodeId, number>([
        [1, 2],
        [3, 4],
      ]),
      colWidthPreviews: new Map<string, number>([
        ['a:col', 80],
        ['b:col', 40],
      ]),
    });
    expect(orderA).toBe(orderB);
    expect(orderA).not.toBe(baseKey);
  });
});
