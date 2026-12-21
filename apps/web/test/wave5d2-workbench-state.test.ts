import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type NodeId,
} from '@typetree/core';
import {
  childIdsOf,
  mappingPairsOf,
} from '@typetree/plugin-json';
import {
  CommandFacet,
  FocusLayer,
  KeymapFacet,
  LensFacet,
  TransformFacet,
  WorkbenchServiceKey,
  type CommandDefinition,
  type KeymapBinding,
  type LensPlugin,
  type TransformPlugin,
} from '@typetree/plugin-sdk';
import { BUILTIN_OFFICIAL_INDEX_URL } from '@typetree/plugin-manager';
import { createThemeService } from '@typetree/ui-shell';
import {
  createJsonWorkbenchState,
  type JsonWorkbenchState,
} from '../src/json-workbench-state.js';
import {
  DEFAULT_WORKBENCH_SETTINGS,
  WORKBENCH_SETTINGS_STORAGE_KEY,
} from '../src/workspace/settings.js';
import {
  loadWorkbenchLayout,
  WORKBENCH_LAYOUT_STORAGE_KEY,
  type PersistedWorkbenchLayout,
} from '../src/workspace/layout-store.js';
import {
  extractBasename,
  type PlatformHost,
  type PlatformWatchEvent,
} from '../src/workspace/platform-host.js';

vi.mock('@typetree/ui-shell', async () => {
  const controls = await import('@typetree/ui-shell/controls');
  const service = await import('../../../packages/ui-shell/src/service.js');
  return { ...controls, ...service };
});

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
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
  vi.useRealTimers();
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

interface MockHostOptions {
  readonly desktop?: boolean;
  readonly files?: Readonly<Record<string, string>>;
  readonly fingerprints?: Readonly<
    Record<string, { readonly size: number; readonly mtimeMs: number }>
  >;
  readonly saveDialogPath?: string | null;
  readonly openDialogPaths?: readonly string[];
}

function createMockPlatformHost(options: MockHostOptions = {}) {
  const files = new Map<string, string>(
    Object.entries(options.files ?? {}),
  );
  const fingerprints = new Map<
    string,
    { readonly size: number; readonly mtimeMs: number }
  >(Object.entries(options.fingerprints ?? {}));
  const watchListeners = new Map<
    string,
    Set<(event: PlatformWatchEvent) => void>
  >();
  const eventOrder: string[] = [];
  const watchCalls: string[] = [];
  const unwatchSpies: Array<ReturnType<typeof vi.fn>> = [];
  let closeCallback: (() => void) | null = null;
  let openFilesCallback: ((paths: readonly string[]) => void) | null = null;
  let menuCommandCallback: ((commandId: string) => void) | null = null;

  const readFile = vi.fn(async (filePath: string) => {
    const text = files.get(filePath);
    if (text === undefined) throw new Error(`ENOENT: ${filePath}`);
    return encoder.encode(text);
  });
  const writeFile = vi.fn(async (filePath: string, bytes: Uint8Array) => {
    files.set(filePath, decoder.decode(bytes));
    const prev = fingerprints.get(filePath);
    fingerprints.set(filePath, {
      size: bytes.byteLength,
      mtimeMs: (prev?.mtimeMs ?? 100) + 10,
    });
  });
  const statFingerprint = vi.fn(async (filePath: string) => {
    const text = files.get(filePath);
    if (text === undefined) return null;
    const existing = fingerprints.get(filePath);
    if (existing !== undefined) return { ...existing, exists: true };
    return {
      size: encoder.encode(text).byteLength,
      mtimeMs: 100,
      exists: true,
    };
  });
  const openDialog = vi.fn(
    async () => options.openDialogPaths ?? ([] as readonly string[]),
  );
  const saveDialog = vi.fn(async () =>
    options.saveDialogPath === undefined
      ? '/tmp/saved.json'
      : options.saveDialogPath,
  );
  const getPathForFile = vi.fn(() => null as string | null);
  const revealInFolder = vi.fn(async () => undefined);
  const openExternal = vi.fn(async () => undefined);
  const setTitle = vi.fn(async (_title: string) => undefined);
  const setDocumentEdited = vi.fn(async (_edited: boolean) => undefined);
  const confirmClose = vi.fn(async (_allow: boolean) => undefined);
  const signalReady = vi.fn(async () => {
    eventOrder.push('signalReady');
  });
  const onRequestClose = vi.fn((callback: () => void) => {
    closeCallback = callback;
    eventOrder.push('onRequestClose');
    return () => {
      if (closeCallback === callback) closeCallback = null;
    };
  });
  const onOpenFiles = vi.fn((callback: (paths: readonly string[]) => void) => {
    openFilesCallback = callback;
    eventOrder.push('onOpenFiles');
    return () => {
      if (openFilesCallback === callback) openFilesCallback = null;
    };
  });
  const onMenuCommand = vi.fn((callback: (commandId: string) => void) => {
    menuCommandCallback = callback;
    eventOrder.push('onMenuCommand');
    return () => {
      if (menuCommandCallback === callback) menuCommandCallback = null;
    };
  });
  const plugins = {
    list: vi.fn(async () => {
      eventOrder.push('plugins.list');
      return [];
    }),
    install: vi.fn(async () => ({ id: 'plugin.one' })),
    remove: vi.fn(async () => true),
    readFile: vi.fn(async () => encoder.encode('plugin-code')),
  };

  const host: PlatformHost = {
    isDesktop: options.desktop ?? true,
    platform: 'linux',
    fs: {
      readFile,
      writeFile,
      statFingerprint,
      openDialog,
      saveDialog,
      getPathForFile,
    },
    watcher: {
      watch: vi.fn(
        async (
          filePath: string,
          onChange: (event: PlatformWatchEvent) => void,
        ) => {
          watchCalls.push(filePath);
          let listeners = watchListeners.get(filePath);
          if (listeners === undefined) {
            listeners = new Set();
            watchListeners.set(filePath, listeners);
          }
          listeners.add(onChange);
          const unsub = vi.fn(() => {
            listeners?.delete(onChange);
          });
          unwatchSpies.push(unsub);
          return () => {
            unsub();
          };
        },
      ),
    },
    shell: { revealInFolder, openExternal },
    window: {
      setTitle,
      setDocumentEdited,
      onRequestClose,
      confirmClose,
    },
    app: {
      signalReady,
      onOpenFiles,
      onMenuCommand,
    },
    ...(hostHasPlugins(options)
      ? { plugins }
      : {}),
  };

  return {
    host,
    files,
    fingerprints,
    readFile,
    writeFile,
    statFingerprint,
    openDialog,
    saveDialog,
    getPathForFile,
    revealInFolder,
    setTitle,
    setDocumentEdited,
    confirmClose,
    signalReady,
    onRequestClose,
    onOpenFiles,
    onMenuCommand,
    plugins,
    eventOrder,
    watchCalls,
    unwatchSpies,
    emitWatch(filePath: string, event: PlatformWatchEvent) {
      for (const listener of Array.from(watchListeners.get(filePath) ?? [])) {
        listener(event);
      }
    },
    emitClose() {
      closeCallback?.();
    },
    emitOpenFiles(paths: readonly string[]) {
      openFilesCallback?.(paths);
    },
    emitMenu(commandId: string) {
      menuCommandCallback?.(commandId);
    },
  };
}

function hostHasPlugins(options: MockHostOptions): boolean {
  return (options.desktop ?? true) === true;
}

async function waitForCondition(
  condition: () => boolean,
  timeoutMs = 800,
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function createWorkbench(
  options: MockHostOptions = {},
): Promise<{
  readonly wb: JsonWorkbenchState;
  readonly mock: ReturnType<typeof createMockPlatformHost>;
}> {
  const mock = createMockPlatformHost(options);
  const theme = createThemeService('dark');
  const wb = createJsonWorkbenchState(theme, { platformHost: mock.host });
  liveWorkbenches.push(wb);
  await waitForCondition(() => mock.signalReady.mock.calls.length > 0);
  return { wb, mock };
}

function findNodeByPath(
  wb: JsonWorkbenchState,
  targetPath: string,
): NodeId {
  const reader = wb.store.peek().reader;
  const rootId = reader.rootId;
  if (targetPath === '$') return rootId;
  const tokens = targetPath.replace(/^\$\.?/, '').split('.');
  let current = rootId;
  for (const token of tokens) {
    if (isJsonObjectNode(reader, current)) {
      const pair = mappingPairsOf(reader, current).find(
        (entry) => entry.key === token,
      );
      if (pair === undefined) throw new Error(`Missing key ${token}`);
      current = pair.valueId;
    } else {
      throw new Error(`Cannot descend ${token}`);
    }
  }
  return current;
}

function isJsonObjectNode(
  reader: ReturnType<JsonWorkbenchState['store']['peek']>['reader'],
  nodeId: NodeId,
): boolean {
  return (
    nodeId !== NONE_ID &&
    reader.exists(nodeId) &&
    reader.kind(nodeId) === NodeKind.Mapping
  );
}

function exportParsed(wb: JsonWorkbenchState): unknown {
  return JSON.parse(wb.exportPatchedText()) as unknown;
}

describe('Wave 5D-2: desktop PlatformHost lifecycle and IPC', () => {
  it('orders startup as boot -> restore -> signalReady and wires listeners before ready', async () => {
    const { wb, mock } = await createWorkbench();
    expect(wb.isDesktop).toBe(true);
    expect(wb.platformHost).toBe(mock.host);
    expect(mock.eventOrder).toContain('plugins.list');
    expect(mock.eventOrder).toContain('onOpenFiles');
    expect(mock.eventOrder).toContain('onMenuCommand');
    expect(mock.eventOrder).toContain('onRequestClose');
    expect(mock.eventOrder.indexOf('plugins.list')).toBeLessThan(
      mock.eventOrder.indexOf('signalReady'),
    );
    expect(mock.eventOrder.indexOf('onOpenFiles')).toBeLessThan(
      mock.eventOrder.indexOf('signalReady'),
    );
    expect(mock.eventOrder.indexOf('onMenuCommand')).toBeLessThan(
      mock.eventOrder.indexOf('signalReady'),
    );
    expect(mock.eventOrder.indexOf('onRequestClose')).toBeLessThan(
      mock.eventOrder.indexOf('signalReady'),
    );
    expect(mock.signalReady).toHaveBeenCalledTimes(1);
  });

  it('deduplicates files delivered by onOpenFiles and opens new ones', async () => {
    const { wb, mock } = await createWorkbench({
      files: {
        '/work/a.json': '{"a":1}',
        '/work/b.json': '{"b":2}',
      },
      fingerprints: {
        '/work/a.json': { size: 7, mtimeMs: 100 },
        '/work/b.json': { size: 7, mtimeMs: 200 },
      },
    });

    mock.emitOpenFiles(['/work/a.json']);
    await waitForCondition(() => wb.tabs().length === 1);
    const firstId = wb.activeTabId();
    expect(wb.fileName()).toBe('a.json');
    expect(wb.activeFilePath()).toBe('/work/a.json');
    expect(wb.tabs()[0]?.filePath).toBe('/work/a.json');
    expect(mock.watchCalls).toContain('/work/a.json');

    mock.emitOpenFiles(['/work/a.json']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wb.tabs()).toHaveLength(1);
    expect(wb.activeTabId()).toBe(firstId);

    mock.emitOpenFiles(['/work/a.json', '/work/b.json']);
    await waitForCondition(() => wb.tabs().length === 2);
    expect(wb.tabs().map((tab) => tab.title)).toEqual(['a.json', 'b.json']);
  });

  it('handles Electron dirty-close handshake including cancel, discard and save failure', async () => {
    const { wb, mock } = await createWorkbench({
      saveDialogPath: null,
    });
    mock.emitClose();
    await waitForCondition(() => mock.confirmClose.mock.calls.length === 1);
    expect(mock.confirmClose).toHaveBeenLastCalledWith(true);

    wb.newDocument();
    // Edit a real value to make the tab dirty.
    wb.loadJsoncText('{"a":1}', 'dirty.json');
    const aId = findNodeByPath(wb, '$.a');
    expect(wb.editScalar(aId, '2')).toBeNull();
    expect(wb.dirty()).toBe(true);

    mock.emitClose();
    const pending = wb.pendingCloseConfirm();
    expect(pending?.closeWindow).toBe(true);
    expect(pending?.titles).toContain('dirty.json');

    wb.cancelCloseConfirm();
    expect(wb.pendingCloseConfirm()).toBeNull();
    await waitForCondition(() => mock.confirmClose.mock.calls.length === 2);
    expect(mock.confirmClose).toHaveBeenLastCalledWith(false);

    mock.emitClose();
    expect(wb.pendingCloseConfirm()?.closeWindow).toBe(true);
    wb.confirmCloseDiscard();
    expect(wb.pendingCloseConfirm()).toBeNull();
    await waitForCondition(() => mock.confirmClose.mock.calls.length === 3);
    expect(mock.confirmClose).toHaveBeenLastCalledWith(true);
    expect(wb.tabs()).toHaveLength(1);

    // Save failure keeps the window open.
    mock.saveDialog.mockResolvedValueOnce(null);
    mock.emitClose();
    expect(wb.pendingCloseConfirm()?.closeWindow).toBe(true);
    await wb.confirmCloseSave();
    expect(wb.pendingCloseConfirm()).toBeNull();
    await waitForCondition(() => mock.confirmClose.mock.calls.length === 4);
    expect(mock.confirmClose).toHaveBeenLastCalledWith(false);
  });

  it('syncs window title and document-edited state', async () => {
    const { wb, mock } = await createWorkbench();
    expect(mock.setTitle).toHaveBeenCalledWith('TypeTree');
    expect(mock.setDocumentEdited).toHaveBeenCalledWith(false);

    wb.newDocument();
    expect(mock.setTitle).toHaveBeenLastCalledWith('untitled.json — TypeTree');
    expect(mock.setDocumentEdited).toHaveBeenLastCalledWith(false);

    wb.loadJsoncText('{"a":1}', 'doc.json');
    const aId = findNodeByPath(wb, '$.a');
    wb.editScalar(aId, '5');
    expect(mock.setTitle).toHaveBeenLastCalledWith('● doc.json — TypeTree');
    expect(mock.setDocumentEdited).toHaveBeenLastCalledWith(true);

    wb.closeAllTabs();
    expect(mock.setTitle).toHaveBeenLastCalledWith('TypeTree');
    expect(mock.setDocumentEdited).toHaveBeenLastCalledWith(false);
  });
});

describe('Wave 5D-2: watcher, external changes and save', () => {
  it('suppresses self-writes, auto-reloads clean tabs and flags dirty tabs', async () => {
    const { wb, mock } = await createWorkbench({
      files: { '/watch.json': '{"a":1}' },
      fingerprints: { '/watch.json': { size: 7, mtimeMs: 100 } },
    });
    // Simulate opening through a host path so filePath/fingerprint/watch attach.
    mock.emitOpenFiles(['/watch.json']);
    await waitForCondition(() => wb.activeFilePath() === '/watch.json');
    await waitForCondition(() => mock.watchCalls.includes('/watch.json'));

    // Self-write suppression: matching fingerprint is ignored.
    mock.emitWatch('/watch.json', {
      kind: 'changed',
      path: '/watch.json',
      fingerprint: { size: 7, mtimeMs: 100, exists: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(wb.activeTabExternalChange()).toBe('none');

    // Clean tab auto-reloads from disk.
    mock.files.set('/watch.json', '{"a":2}');
    mock.fingerprints.set('/watch.json', { size: 7, mtimeMs: 220 });
    mock.emitWatch('/watch.json', {
      kind: 'changed',
      path: '/watch.json',
      fingerprint: { size: 7, mtimeMs: 220, exists: true },
    });
    await waitForCondition(
      () => wb.exportPatchedText().includes('"a": 2') || wb.exportPatchedText().includes('"a":2'),
    );
    expect(wb.dirty()).toBe(false);
    expect(wb.activeTabExternalChange()).toBe('none');

    // Dirty tab flags external change instead of overwriting local edits.
    const aId = findNodeByPath(wb, '$.a');
    wb.editScalar(aId, '9');
    expect(wb.dirty()).toBe(true);
    mock.files.set('/watch.json', '{"a":3}');
    mock.fingerprints.set('/watch.json', { size: 7, mtimeMs: 300 });
    mock.emitWatch('/watch.json', {
      kind: 'changed',
      path: '/watch.json',
      fingerprint: { size: 7, mtimeMs: 300, exists: true },
    });
    expect(wb.activeTabExternalChange()).toBe('changed');
    expect(wb.exportPatchedText()).toContain('9');

    wb.dismissExternalChange();
    expect(wb.activeTabExternalChange()).toBe('none');

    // Removed event updates state.
    mock.emitWatch('/watch.json', { kind: 'removed', path: '/watch.json' });
    expect(wb.activeTabExternalChange()).toBe('removed');

    // Open external diff and reload through modal action.
    await wb.openExternalChangeDiff();
    const modal = wb.ui.internal.modal();
    expect(modal?.id).toBe('dirty-span-diff');
    expect(modal?.kind).toBe('diff');
    expect(modal?.diffBefore).toBe('{"a":3}');
    expect(modal?.diffAfter).toContain('9');
    modal?.onConfirm?.();
    await waitForCondition(() => wb.exportPatchedText().includes('3'));
    expect(wb.activeTabExternalChange()).toBe('none');

    await wb.reloadActiveTabFromDisk();
    expect(wb.dirty()).toBe(false);
  });

  it('propagates rawDraftDirty into dirty and saves raw drafts even when invalid', async () => {
    const { wb, mock } = await createWorkbench({
      saveDialogPath: '/tmp/draft.json',
    });
    wb.newDocument();
    expect(wb.rawDraftDirty()).toBe(false);

    wb.setRawDraft('{"x":2}');
    expect(wb.rawDraftText()).toBe('{"x":2}');
    expect(wb.rawDraftDirty()).toBe(true);
    expect(wb.dirty()).toBe(true);
    expect(wb.tabs()[0]?.dirty).toBe(true);

    wb.setRawDraft(null);
    expect(wb.rawDraftDirty()).toBe(false);
    expect(wb.dirty()).toBe(false);

    wb.setRawDraft('{"x":3}');
    expect(await wb.saveFile(false)).toBe(true);
    expect(mock.writeFile).toHaveBeenCalledWith(
      '/tmp/draft.json',
      encoder.encode('{"x":3}'),
    );
    expect(wb.rawDraftDirty()).toBe(false);
    expect(wb.dirty()).toBe(false);
    expect(wb.activeFilePath()).toBe('/tmp/draft.json');
    expect(wb.tabs()[0]?.filePath).toBe('/tmp/draft.json');

    // Invalid raw draft still saves verbatim so user edits are not lost.
    wb.newTab();
    wb.setRawDraft('{bad');
    expect(wb.rawDraftDirty()).toBe(true);
    mock.saveDialog.mockResolvedValueOnce('/tmp/bad.json');
    expect(await wb.saveFile(false)).toBe(true);
    expect(mock.writeFile).toHaveBeenLastCalledWith(
      '/tmp/bad.json',
      encoder.encode('{bad'),
    );
    expect(wb.dirty()).toBe(false);
    expect(wb.rawDraftDirty()).toBe(false);
  });

  it('does not reuse an empty tab that has a raw draft, path or handle', async () => {
    const { wb } = await createWorkbench();
    wb.newDocument();
    wb.setRawDraft('{"dirty":true}');
    wb.openDroppedFiles([
      {
        name: 'fresh.json',
        text: '{"fresh":1}',
        bytes: encoder.encode('{"fresh":1}'),
      },
    ]);
    expect(wb.tabs()).toHaveLength(2);
  });
});

describe('Wave 5D-2: JSONC trivia, live duplicate keys and quick fixes', () => {
  it('preserves JSONC comments across edits via initialTrivia', async () => {
    const { wb } = await createWorkbench();
    const source = `{
  // header comment
  "a": 1,
  /* inline */
  "b": 2
}`;
    wb.loadJsoncText(source, 'commented.jsonc');
    const aId = findNodeByPath(wb, '$.a');
    expect(wb.editScalar(aId, '42')).toBeNull();
    const text = wb.exportPatchedText();
    expect(text).toContain('// header comment');
    expect(text).toContain('/* inline */');
    expect(text).toContain('"a": 42');

    // Structural splice keeps comments too.
    const store = wb.store.peek();
    const newKeyId = store.allocId();
    const newValueId = store.allocId();
    store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: store.reader.rootId,
          index: store.reader.childCount(store.reader.rootId),
          deleteCount: 0,
          insert: [
            {
              id: newKeyId,
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.String,
              flags: FLAG_IS_KEY,
              typeExt: 0,
              raw: 'c',
              keyId: store.reader.keys.intern('c'),
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
            {
              id: newValueId,
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.Number,
              flags: 0,
              typeExt: 0,
              raw: '3',
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
          ],
        },
      ],
      selectionBefore: store.selection.peek(),
      selectionAfter: {
        type: 'nodes',
        anchorId: newValueId,
        focusId: newValueId,
        nodeIds: [newValueId],
      },
      label: 'Insert c',
      origin: 'test',
    });
    const after = wb.exportPatchedText();
    expect(after).toContain('// header comment');
    expect(after).toContain('"c": 3');
  });

  it('tracks live duplicate keys and removes duplicates through quick fix with undo', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{"a":1,"a":2}', 'dup.json');
    const reader = wb.store.peek().reader;
    const root = reader.rootId;
    const pairs = mappingPairsOf(reader, root);
    expect(pairs).toHaveLength(2);
    const secondKeyId = pairs[1]!.keyId;
    expect(wb.isDuplicateKey(secondKeyId)).toBe(true);
    expect(wb.isDuplicateKey(pairs[0]!.keyId)).toBe(false);

    const duplicates = wb.diagnostics().filter((diag) => diag.source === 'duplicate');
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.nodeId).toBe(secondKeyId);
    expect(wb.warningCount()).toBeGreaterThanOrEqual(1);

    const fixed = wb.applyDiagnosticQuickFix(duplicates[0]!);
    expect(fixed).toBe(true);
    expect(exportParsed(wb)).toEqual({ a: 1 });
    expect(wb.diagnostics().some((diag) => diag.source === 'duplicate')).toBe(false);
    expect(wb.isDuplicateKey(secondKeyId)).toBe(false);

    // Undo restores the duplicate key.
    wb.store.peek().history.undo();
    expect(wb.diagnostics().some((diag) => diag.source === 'duplicate')).toBe(true);
  });

  it('inserts schema object/array skeletons for missing keys', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{}', 'schema.json');
    const schema = {
      type: 'object',
      properties: {
        cfg: {
          type: 'object',
          required: ['x'],
          properties: { x: { type: 'number' } },
        },
        arr: { type: 'array', items: { type: 'string' } },
        flag: { type: 'boolean' },
      },
    };
    expect(wb.loadSchemaFromText('skeleton', JSON.stringify(schema))).toBe(true);
    const root = wb.store.peek().reader.rootId;
    wb.insertMissingRequiredKey(root, 'cfg');
    wb.insertMissingRequiredKey(root, 'arr');
    wb.insertMissingRequiredKey(root, 'flag');
    const value = exportParsed(wb) as Record<string, unknown>;
    expect(value.cfg).toEqual({ x: 0 });
    expect(Array.isArray(value.arr)).toBe(true);
    expect(value.flag).toBe(false);
  });
});

describe('Wave 5D-2: multi-tab ops, codecs, keymaps and layout', () => {
  it('supports reorderTab, close-to-right, close-saved, saveAll and onTabClosed', async () => {
    const { wb, mock } = await createWorkbench({
      saveDialogPath: '/tmp/one.json',
    });
    const closed: string[] = [];
    const disposeClosed = wb.onTabClosed((id) => closed.push(id));
    wb.newDocument();
    wb.loadJsoncText('{"a":1}', 'one.json');
    wb.newTab();
    wb.loadJsoncText('{"b":2}', 'two.json');
    wb.newTab();
    wb.loadJsoncText('{"c":3}', 'three.json');
    expect(wb.tabs().map((tab) => tab.title)).toEqual([
      'one.json',
      'two.json',
      'three.json',
    ]);

    const one = wb.tabs()[0]!.id;
    const three = wb.tabs()[2]!.id;
    wb.reorderTab(three, one, 'before');
    expect(wb.tabs().map((tab) => tab.title)).toEqual([
      'three.json',
      'one.json',
      'two.json',
    ]);

    // Dirty two tabs and save all.
    wb.selectTab(one);
    wb.editScalar(findNodeByPath(wb, '$.a'), '10');
    const two = wb.tabs()[2]!.id;
    wb.selectTab(two);
    wb.editScalar(findNodeByPath(wb, '$.b'), '20');
    mock.saveDialog.mockResolvedValue('/tmp/one.json');
    expect(await wb.saveAll()).toBe(true);
    expect(wb.dirty()).toBe(false);
    expect(wb.tabs().every((tab) => !tab.dirty)).toBe(true);

    // Close tabs to right of the first tab.
    wb.selectTab(three);
    wb.requestCloseTabsToRight(three);
    expect(wb.tabs().map((tab) => tab.title)).toEqual(['three.json']);
    expect(closed).toEqual(expect.arrayContaining([one, two]));

    // Close saved tabs closes the remaining clean tab.
    wb.requestCloseSavedTabs();
    expect(wb.tabs()).toHaveLength(0);
    expect(closed).toContain(three);
    disposeClosed();
  });

  it('aborts saving a non-JSON tab when its codec plugin is unloaded instead of overwriting with JSON', async () => {
    const { wb, mock } = await createWorkbench({
      saveDialogPath: '/tmp/people.csv',
    });
    await wb.pluginManager.install({
      kind: 'index',
      indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
      pluginId: '@typetree/plugin-csv',
    });
    const csv = 'name,age\nAda,36\n';
    wb.openDroppedFiles([
      { name: 'people.csv', text: csv, bytes: encoder.encode(csv) },
    ]);
    expect(wb.exportPatchedText()).toContain('Ada,36');

    await wb.pluginManager.uninstall('@typetree/plugin-csv');
    expect(() => wb.exportPatchedText()).toThrow(
      /Codec ".*" is unavailable; cannot save "people\.csv" safely/,
    );
    expect(await wb.saveFile(false)).toBe(false);
    expect(mock.saveDialog).not.toHaveBeenCalled();
    expect(mock.writeFile).not.toHaveBeenCalled();
  });

  it('formats, minifies and reverts CSV codec documents without JSON corruption', async () => {
    const { wb } = await createWorkbench();
    await wb.pluginManager.install({
      kind: 'index',
      indexUrl: BUILTIN_OFFICIAL_INDEX_URL,
      pluginId: '@typetree/plugin-csv',
    });
    const csv = 'name,age\nAda,36\nLinus,54\n';
    wb.openDroppedFiles([
      { name: 'people.csv', text: csv, bytes: encoder.encode(csv) },
    ]);
    expect(wb.formatLabel()).toBe('CSV');
    expect(wb.tabs()[0]?.formatBadge).toBe('CSV');
    expect(wb.exportPatchedText()).toContain('Ada,36');

    expect(() => wb.formatDocument()).not.toThrow();
    expect(wb.exportPatchedText()).toContain('Ada,36');
    expect(wb.exportPatchedText()).not.toContain('"name"');

    expect(() => wb.minifyDocument()).not.toThrow();
    expect(wb.exportPatchedText()).toContain('Ada,36');
    expect(wb.exportPatchedText()).not.toContain('"name"');

    wb.revertToBaseline();
    expect(wb.exportPatchedText()).toBe(csv);
    expect(wb.dirty()).toBe(false);
  });

  it('registers workbench keymap commands, dynamic shortcuts and WorkbenchService v2', async () => {
    const persisted: PersistedWorkbenchLayout = {
      ...loadWorkbenchLayout(),
      hiddenViews: { 'explorer.outline': true },
      paneWeights: { 'explorer.editors': 1.75 },
      activeSecondaryContainerId: 'inspector',
      splitPaneRatio: 0.55,
      collapsedPanes: { 'explorer.history': true },
    };
    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      JSON.stringify(persisted),
    );
    const { wb, mock } = await createWorkbench({
      files: { '/work/from-service.json': '{"ok":true}' },
      openDialogPaths: ['/work/from-service.json'],
      saveDialogPath: '/tmp/service.json',
    });

    expect(wb.ui.hiddenViews()).toEqual({ 'explorer.outline': true });
    expect(wb.ui.paneWeights()).toEqual({ 'explorer.editors': 1.75 });
    expect(wb.ui.activeSecondaryContainerId()).toBe('inspector');
    expect(wb.ui.collapsedPanes()).toEqual({ 'explorer.history': true });
    expect(wb.splitPaneRatio()).toBe(0.55);
    wb.setSplitPaneRatio(0.1);
    expect(wb.splitPaneRatio()).toBe(0.2);
    wb.setSplitPaneRatio(0.99);
    expect(wb.splitPaneRatio()).toBe(0.8);
    expect(loadWorkbenchLayout().splitPaneRatio).toBe(0.8);

    // Keymap dispatch: new tab, tab selection, sidebar toggle and overlay guard.
    const beforeTabs = wb.tabs().length;
    const newEvent = { key: 'n', ctrlKey: true, altKey: true };
    expect(wb.keymapDispatcher.dispatch(newEvent).matched).toBe(true);
    expect(wb.tabs().length).toBe(beforeTabs + 1);

    wb.loadJsoncText('{"a":1}', 'keymap.json');
    wb.newTab();
    wb.loadJsoncText('{"b":2}', 'second.json');
    const secondTabId = wb.activeTabId();
    expect(
      wb.keymapDispatcher.dispatch({ key: '1', ctrlKey: true }).matched,
    ).toBe(true);
    expect(wb.activeTabId()).not.toBe(secondTabId);

    const sidebarBefore = wb.ui.sidebarOpen.peek();
    expect(
      wb.keymapDispatcher.dispatch({ key: 'b', ctrlKey: true }).matched,
    ).toBe(true);
    expect(wb.ui.sidebarOpen.peek()).toBe(!sidebarBefore);

    const overlayDispose = wb.focusStack.push({
      id: 'overlay-test',
      layer: FocusLayer.Overlay,
    });
    expect(
      wb.keymapDispatcher.dispatch({ key: 'b', ctrlKey: true }).matched,
    ).toBe(false);
    expect(wb.ui.sidebarOpen.peek()).toBe(!sidebarBefore);
    overlayDispose();

    // Save through keymap with open document.
    wb.selectTab(secondTabId);
    expect(
      wb.keymapDispatcher.dispatch({ key: 's', ctrlKey: true }).matched,
    ).toBe(true);
    await waitForCondition(() => mock.writeFile.mock.calls.length > 0);

    // Dynamic shortcuts catalog tracks facet registrations.
    const cmd: CommandDefinition = {
      id: 'test.dynamic.command',
      titleKey: 'test.dynamic.command',
      category: 'Test',
      execute: () => undefined,
    };
    const binding: KeymapBinding = {
      key: 'Mod+Alt+Q',
      commandId: 'test.dynamic.command',
    };
    const disposeCmd = wb.facets.register(CommandFacet, cmd, {
      prec: 0,
    });
    const disposeKey = wb.facets.register(KeymapFacet, binding, {
      prec: 0,
    });
    expect(
      wb.shortcuts().some((entry) => entry.description === 'test.dynamic.command'),
    ).toBe(true);
    disposeKey();
    disposeCmd();

    // WorkbenchService v2 fields and IO.
    const service = wb.kernelCtx.getService(WorkbenchServiceKey);
    expect(service).toBeDefined();
    expect(service?.hasOpenDocument?.()).toBe(true);
    expect(service?.filePath?.()).toBe('/tmp/service.json');
    expect(service?.viewMode?.()).toBe('tree');
    expect(service?.dirty?.()).toBeDefined();
    expect(service?.locale?.()).toBe('en-US');
    expect(service?.isViewVisible?.('explorer.outline')).toBe(false);
    expect(service?.isViewVisible?.('inspector.node')).toBe(true);
    wb.ui.setBottomPanelOpen(true);
    wb.ui.setActiveBottomViewId('bottom.problems');
    expect(service?.isViewVisible?.('bottom.problems')).toBe(true);
    wb.ui.setViewHidden('bottom.problems', true);
    expect(service?.isViewVisible?.('bottom.problems')).toBe(false);
    wb.ui.setViewHidden('bottom.problems', false);

    const opened = await service?.io?.openFiles?.();
    expect(opened?.[0]).toMatchObject({
      fileName: 'from-service.json',
      filePath: '/work/from-service.json',
    });
    const saved = await service?.io?.saveFile?.({
      defaultFileName: 'out.json',
      bytes: encoder.encode('{"saved":true}'),
      filePath: '/tmp/service.json',
    });
    expect(saved).toMatchObject({
      saved: true,
      fileName: 'service.json',
      filePath: '/tmp/service.json',
    });
  });

  it('exposes dynamic transform and lens facets in commander and lens options', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{"text":"hello"}', 'facets.json');
    const textId = findNodeByPath(wb, '$.text');
    wb.selectNode(textId);

    const transform: TransformPlugin = {
      id: 'test.uppercase',
      labelKey: 'Test Uppercase',
      canApply: () => true,
      buildTransaction: () => null,
    };
    const lens: LensPlugin = {
      id: 'test.custom-lens',
      labelKey: 'Custom Lens',
      icon: 'sparkles',
      canRender: () => true,
    };
    const disposeTransform = wb.facets.register(TransformFacet, transform, {
      prec: 0,
    });
    const disposeLens = wb.facets.register(LensFacet, lens, { prec: 0 });

    const commander = wb.getCommanderItems();
    expect(
      commander.some((item) => item.id === 'transform:test.uppercase'),
    ).toBe(true);

    const lensOptions = wb.availableContainerLenses();
    expect(
      lensOptions.some((option) => option.lensId === 'test.custom-lens'),
    ).toBe(true);

    disposeTransform();
    disposeLens();
  });
});

describe('Wave 5D-2: search, outline, breadcrumbs, timeline and tabular ops', () => {
  it('replaces all matches beyond the 500 search cap and reports truncation', async () => {
    const { wb } = await createWorkbench();
    const items = Array.from({ length: 620 }, () => 'target');
    wb.loadJsoncText(JSON.stringify({ items }), 'many.json');
    wb.openSearch('text');
    wb.setSearchQuery('target');
    expect(wb.searchMatches()).toHaveLength(500);
    expect(wb.searchTruncated()).toBe(true);

    wb.setReplaceText('done');
    const count = wb.replaceAllMatches();
    expect(count).toBe(620);
    expect(wb.exportPatchedText()).toContain('"done"');
    expect(wb.exportPatchedText()).not.toContain('"target"');
    expect(wb.searchTruncated()).toBe(false);
  });

  it('supports raw-mode search selection and replacement', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{"a":1,"b":2}', 'raw.json');
    wb.setViewMode('raw');
    wb.openSearch('text');
    wb.setSearchQuery('a');
    expect(wb.rawSearchMatches()).toHaveLength(1);
    const hit = wb.rawSearchMatches()[0]!;
    expect(hit.start).toBe(2);
    expect(hit.end).toBe(3);
    expect(hit.line).toBe(1);
    expect(hit.col).toBe(3);
    expect(hit.preview).toContain('"a"');

    const selectRawRange = vi.fn();
    const disposeViewport = wb.registerViewportActions({
      zoomIn: () => undefined,
      zoomOut: () => undefined,
      zoomReset: () => undefined,
      zoomFit: () => undefined,
      scrollToNode: () => undefined,
      resetMeasurer: () => undefined,
      selectRawRange,
    });
    wb.stepSearchMatch(1);
    expect(selectRawRange).toHaveBeenCalledWith(2, 3);
    disposeViewport();

    wb.setReplaceText('z');
    expect(wb.replaceAllMatches()).toBe(1);
    expect(exportParsed(wb)).toEqual({ z: 1, b: 2 });

    wb.setSearchQuery('1');
    wb.setReplaceText('9');
    expect(wb.replaceCurrentMatch()).toBe(1);
    expect(exportParsed(wb)).toEqual({ z: 9, b: 2 });
  });

  it('builds expandable outline entries with parentId and hasChildren beyond depth 2', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{"a":{"b":{"c":{"d":1}}}}', 'nested.json');
    const outline = wb.documentOutline();
    const a = outline.find((item) => item.label === 'a');
    const b = outline.find((item) => item.label === 'b');
    const c = outline.find((item) => item.label === 'c');
    const d = outline.find((item) => item.label === 'd');
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(c).toBeDefined();
    expect(d).toBeDefined();
    expect(a?.parentId).toBeNull();
    expect(b?.parentId).toBe(a?.nodeId);
    expect(c?.parentId).toBe(b?.nodeId);
    expect(d?.parentId).toBe(c?.nodeId);
    expect(a?.hasChildren).toBe(true);
    expect(c?.hasChildren).toBe(true);
    expect(d?.hasChildren).toBe(false);
    expect(d?.depth).toBeGreaterThan(2);
  });

  it('exposes breadcrumb siblings, timeline baseline/diff and previous-problem navigation', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{"a":{"x":1,"y":2},"b":[10,20]}', 'crumb.json');
    const reader = wb.store.peek().reader;
    const root = reader.rootId;
    const pairs = mappingPairsOf(reader, root);
    const aId = pairs.find((pair) => pair.key === 'a')!.valueId;
    const bId = pairs.find((pair) => pair.key === 'b')!.valueId;

    const rootSiblings = wb.getBreadcrumbSiblings(String(root));
    expect(rootSiblings).toEqual([
      { id: String(root), label: '$', active: true },
    ]);
    const aSiblings = wb.getBreadcrumbSiblings(String(aId));
    expect(aSiblings.map((entry) => entry.label)).toEqual(['a', 'b']);
    expect(aSiblings.find((entry) => entry.active)?.label).toBe('a');

    const xId = mappingPairsOf(reader, aId).find((pair) => pair.key === 'x')!.valueId;
    const xSiblings = wb.getBreadcrumbSiblings(String(xId));
    expect(xSiblings.map((entry) => entry.label)).toEqual(['x', 'y']);
    expect(xSiblings.find((entry) => entry.active)?.label).toBe('x');

    wb.selectBreadcrumbSibling(String(aId), String(bId));
    const selection = wb.store.peek().selection.peek();
    expect(selection?.type).toBe('nodes');
    if (selection?.type === 'nodes') {
      expect(selection.focusId).toBe(bId);
    }

    // Timeline baseline and diff.
    const xNode = findNodeByPath(wb, '$.a.x');
    wb.editScalar(xNode, '11');
    wb.editScalar(xNode, '12');
    const timeline = wb.timeline();
    expect(timeline.length).toBeGreaterThanOrEqual(2);
    expect(timeline[timeline.length - 1]?.isCurrent).toBe(true);
    expect(timeline[0]?.detail).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    wb.diffTimelineEntry(timeline[0]!.rev);
    expect(wb.diffModalOpen()).toBe(true);
    wb.closeDiffModal();
    wb.jumpTimelineBaseline();
    const baselineValue = exportParsed(wb) as {
      a: { x: number };
    };
    expect(baselineValue.a.x).toBe(1);
    expect(wb.store.peek().history.canUndo.peek()).toBe(false);

    // Duplicate warnings drive previous-problem navigation.
    wb.loadJsoncText('{"a":1,"a":2,"b":1,"b":2}', 'problems.json');
    expect(wb.warningCount()).toBeGreaterThanOrEqual(2);
    expect(() => wb.jumpToNextProblem()).not.toThrow();
    expect(() => wb.jumpToPreviousProblem()).not.toThrow();
    expect(wb.errorCount()).toBe(0);
  });

  it('performs atomic tabular sort, column and row operations', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText(
      JSON.stringify([
        { id: 2, name: 'b' },
        { id: 1, name: 'a' },
      ]),
      'table.json',
    );
    wb.setViewMode('table');
    const reader = wb.store.peek().reader;
    const tableId = reader.rootId;

    wb.setTableSort(tableId, 'id', 'asc');
    wb.commitTableSort(tableId);
    const sorted = exportParsed(wb) as Array<Record<string, unknown>>;
    expect(sorted.map((row) => row.id)).toEqual([1, 2]);
    expect(wb.viewState.getTableConfig(tableId)?.sort).toBeUndefined();

    expect(wb.addTableColumn(tableId, 'extra', 'x')).toBe(true);
    const withColumn = exportParsed(wb) as Array<Record<string, unknown>>;
    expect(withColumn.every((row) => row.extra === 'x')).toBe(true);
    expect(wb.deleteTableColumn(tableId, 'extra')).toBe(true);
    const withoutColumn = exportParsed(wb) as Array<Record<string, unknown>>;
    expect(withoutColumn.every((row) => !('extra' in row))).toBe(true);

    // Duplicate then delete selected rows.
    const row0 = childIdsOf(wb.store.peek().reader, tableId)[0]!;
    wb.setSelection({
      type: 'cells',
      containerId: tableId,
      anchor: { rowId: row0, colKey: 'id' },
      focus: { rowId: row0, colKey: 'id' },
    });
    wb.duplicateSelectedTableRows(tableId);
    const duplicated = exportParsed(wb) as Array<Record<string, unknown>>;
    expect(duplicated).toHaveLength(3);
    expect(duplicated[0]?.id).toBe(duplicated[1]?.id);

    const firstRow = childIdsOf(wb.store.peek().reader, tableId)[0]!;
    wb.setSelection({
      type: 'cells',
      containerId: tableId,
      anchor: { rowId: firstRow, colKey: 'id' },
      focus: { rowId: firstRow, colKey: 'id' },
    });
    wb.deleteSelectedTableRows(tableId);
    expect(exportParsed(wb)).toHaveLength(2);

    // Column filter metadata.
    wb.setTableColumnFilter(tableId, 'name', 'a');
    expect(wb.getActiveTableInfo()?.filterColKey).toBe('name');
    expect(wb.getActiveTableInfo()?.filterQuery).toBe('a');
    wb.setTableColumnFilter(tableId, undefined, '');
    expect(wb.getActiveTableInfo()?.filterQuery).toBe('');
    expect(wb.getActiveTableInfo()?.filterColKey).toBeUndefined();

    // Insert row above the first row and below a known row.
    const currentRows = childIdsOf(wb.store.peek().reader, tableId);
    wb.insertTableRowAbove(tableId, currentRows[0]!);
    const afterAbove = exportParsed(wb) as Array<Record<string, unknown>>;
    expect(afterAbove).toHaveLength(3);
    const rowsNow = childIdsOf(wb.store.peek().reader, tableId);
    wb.insertTableRowBelow(tableId, rowsNow[0]!);
    expect(exportParsed(wb)).toHaveLength(4);
  });

  it('reveals tabs in folder and dispatches desktop menu commands', async () => {
    const { wb, mock } = await createWorkbench({
      files: { '/menu/doc.json': '{"a":1}' },
      fingerprints: { '/menu/doc.json': { size: 7, mtimeMs: 100 } },
      saveDialogPath: '/menu/saved.json',
    });
    mock.emitOpenFiles(['/menu/doc.json']);
    await waitForCondition(() => wb.tabs().length === 1);
    await wb.revealTabInFolder(wb.activeTabId());
    expect(mock.revealInFolder).toHaveBeenCalledWith('/menu/doc.json');
    expect(extractBasename('/menu/doc.json')).toBe('doc.json');

    mock.emitMenu('file.save');
    await waitForCondition(() => mock.writeFile.mock.calls.length > 0);
    expect(mock.writeFile).toHaveBeenCalledWith(
      '/menu/doc.json',
      encoder.encode('{"a":1}'),
    );

    const beforeTabs = wb.tabs().length;
    mock.emitMenu('file.new');
    expect(wb.tabs().length).toBe(beforeTabs + 1);
  });
});

describe('Wave 5D-2: review regressions', () => {
  it('updates raw search results reactively and reports literal $ and regex errors', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText('{"a":1}', 'raw-reactive.json');
    wb.setViewMode('raw');
    wb.openSearch('text');
    wb.setSearchQuery('needle');
    expect(wb.rawSearchMatches()).toHaveLength(0);

    wb.setRawDraft('{"needle":1,"a":1}');
    expect(wb.rawSearchMatches()).toHaveLength(1);
    expect(wb.rawSearchMatches()[0]?.preview).toContain('needle');

    // Literal `$schema` is searchable in raw text mode.
    wb.setRawDraft('{"$schema":"x","a":1}');
    wb.setSearchQuery('$schema');
    expect(wb.rawSearchMatches()).toHaveLength(1);
    expect(wb.rawSearchMatches()[0]?.preview).toContain('$schema');

    // Invalid regex reports through searchError in raw mode.
    wb.setSearchMode('regex');
    wb.setSearchQuery('[');
    expect(wb.rawSearchMatches()).toHaveLength(0);
    expect(wb.searchError()).not.toBeNull();

    wb.setSearchQuery('\\$schema');
    expect(wb.searchError()).toBeNull();
    expect(wb.rawSearchMatches()).toHaveLength(1);

    // Replacing matches refreshes raw search results.
    wb.setSearchMode('text');
    wb.setSearchQuery('needle');
    wb.setRawDraft('{"needle":1,"other":2}');
    expect(wb.rawSearchMatches()).toHaveLength(1);
    wb.setReplaceText('done');
    expect(wb.replaceAllMatches()).toBe(1);
    expect(wb.rawSearchMatches()).toHaveLength(0);
  });

  it('deletes the projected selected range on sorted tables and maps $key selections to row values', async () => {
    const { wb } = await createWorkbench();
    wb.loadJsoncText(
      JSON.stringify([
        { id: 1, name: 'a' },
        { id: 3, name: 'c' },
        { id: 2, name: 'b' },
      ]),
      'sorted-delete.json',
    );
    wb.setViewMode('table');
    const reader = wb.store.peek().reader;
    const tableId = reader.rootId;
    const rowIds = childIdsOf(reader, tableId);
    const rowByValue = new Map<string, NodeId>();
    for (const rowId of rowIds) {
      const idPair = mappingPairsOf(reader, rowId).find(
        (pair) => pair.key === 'id',
      );
      if (idPair !== undefined) {
        rowByValue.set(reader.rawText(idPair.valueId), rowId);
      }
    }
    const rowId1 = rowByValue.get('1')!;
    const rowId2 = rowByValue.get('2')!;
    wb.setTableSort(tableId, 'id', 'asc');
    wb.setSelection({
      type: 'cells',
      containerId: tableId,
      anchor: { rowId: rowId1, colKey: 'id' },
      focus: { rowId: rowId2, colKey: 'id' },
    });
    wb.deleteSelectedTableRows(tableId);
    const remaining = exportParsed(wb) as Array<Record<string, unknown>>;
    // Projected ascending order is [1, 2, 3]; deleting 1..2 leaves 3.
    expect(remaining.map((row) => row.id)).toEqual([3]);

    // Map-of-Objects: selecting a $key node resolves to its paired row value.
    wb.loadJsoncText(
      '{"rowA":{"name":"A"},"rowB":{"name":"B"}}',
      'map-rows.json',
    );
    wb.setViewMode('table');
    const mapReader = wb.store.peek().reader;
    const mapTableId = mapReader.rootId;
    const keyB = mappingPairsOf(mapReader, mapTableId).find(
      (pair) => pair.key === 'rowB',
    )!.keyId;
    wb.selectNode(keyB);
    wb.insertTableRowAbove(mapTableId);
    const mapResult = exportParsed(wb) as Record<string, unknown>;
    const keys = Object.keys(mapResult);
    expect(keys[0]).toBe('rowA');
    expect(keys[keys.length - 1]).toBe('rowB');
  });

  it('keeps raw drafts untouched on canceled Save As and shows them in the diff modal', async () => {
    const { wb, mock } = await createWorkbench({ saveDialogPath: null });
    wb.loadJsoncText('{"a":1}', 'draft.json');
    const aId = findNodeByPath(wb, '$.a');
    expect(aId).toBeGreaterThanOrEqual(0);
    wb.setRawDraft('{"a":2}');
    expect(wb.rawDraftDirty()).toBe(true);
    expect(wb.rawDraftText()).toBe('{"a":2}');

    expect(await wb.saveFile(true)).toBe(false);
    expect(mock.saveDialog).toHaveBeenCalled();
    expect(wb.rawDraftDirty()).toBe(true);
    expect(wb.rawDraftText()).toBe('{"a":2}');
    expect(exportParsed(wb)).toEqual({ a: 1 });
    expect(wb.dirty()).toBe(true);

    wb.openDiffModal();
    const modal = wb.ui.internal.modal();
    expect(modal?.diffBefore).toBe('{"a":1}');
    expect(modal?.diffAfter).toBe('{"a":2}');
  });
});
