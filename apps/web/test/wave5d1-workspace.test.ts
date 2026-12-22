import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachWindowFileDrop,
  buildFileFiltersFromCodecs,
  buildShortcutsCatalog,
  createElectronPlatformHost,
  createRecentFilesStore,
  createWebPlatformHost,
  createWorkspaceSessionStore,
  decodeTextBytesWithBom,
  detectTextBom,
  extractBasename,
  formatShortcutForPlatform,
  getDefaultWorkbenchLayout,
  getWindowTypeTreeHost,
  getWorkbenchShortcuts,
  isBinaryFile,
  loadWorkbenchLayout,
  MAX_SESSION_SOURCE_CHARS,
  openFilesFromHostPaths,
  openFilesWithPicker,
  resolvePlatformHost,
  saveFileWithPicker,
  saveWorkbenchLayout,
  WORKBENCH_LAYOUT_STORAGE_KEY,
  type CodecFilterDescriptor,
  type PersistedTabSnapshot,
  type PersistedWorkbenchLayout,
  type PlatformHost,
  type PlatformFileFingerprint,
  type RecentFileEntry,
} from '../src/workspace/index.js';
import type {
  CommandDefinition,
  KeymapBinding,
} from '@typetree/plugin-sdk';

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

beforeEach(() => {
  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );
  memoryStorage = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    configurable: true,
    writable: true,
    enumerable: true,
  });
});

afterEach(() => {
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

const encoder = new TextEncoder();

function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

function createRawBridge() {
  let watchListener: ((event: unknown) => void) | null = null;
  let closeListener: (() => void) | null = null;
  let windowStateListener: ((state: unknown) => void) | null = null;
  let openFilesListener: ((paths: readonly string[]) => void) | null = null;
  let menuListener: ((commandId: string) => void) | null = null;
  const unwatch = vi.fn(async () => undefined);

  const raw = {
    fs: {
      readBytes: vi.fn(async (filePath: string) =>
        bytesOf(`content:${filePath}`),
      ),
      writeAtomic: vi.fn(async () => ({ bytesWritten: 0, reused: false })),
      statFingerprint: vi.fn(async (filePath: string) => ({
        size: filePath.length,
        mtimeMs: 1234,
        exists: true,
        ino: 7,
      })),
      openDialog: vi.fn(async () => ['/project/a.json', '/project/b.json']),
      saveDialog: vi.fn(async () => '/project/saved.json'),
      getPathForFile: vi.fn(() => '/drop/file.json'),
    },
    shell: {
      openExternal: vi.fn(async () => undefined),
      showItemInFolder: vi.fn(async () => undefined),
    },
    watcher: {
      watch: vi.fn(
        async (
          _filePath: string,
          onChange: (event: unknown) => void,
        ): Promise<() => Promise<void>> => {
          watchListener = onChange;
          return unwatch;
        },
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
      onStateChange: vi.fn((callback: (state: unknown) => void) => {
        windowStateListener = callback;
        return () => undefined;
      }),
      setTitle: vi.fn(async () => undefined),
      setDocumentEdited: vi.fn(async () => undefined),
      onRequestClose: vi.fn((callback: () => void) => {
        closeListener = callback;
        return () => undefined;
      }),
      confirmClose: vi.fn(async () => undefined),
    },
    app: {
      signalReady: vi.fn(async () => undefined),
      onOpenFiles: vi.fn((callback: (paths: readonly string[]) => void) => {
        openFilesListener = callback;
        return () => undefined;
      }),
      onMenuCommand: vi.fn((callback: (commandId: string) => void) => {
        menuListener = callback;
        return () => undefined;
      }),
    },
    plugins: {
      list: vi.fn(async () => []),
      install: vi.fn(async () => ({ id: 'plugin.one' })),
      remove: vi.fn(async () => true),
      readFile: vi.fn(async () => bytesOf('plugin-code')),
    },
    platform: 'linux',
  };

  return {
    raw,
    unwatch,
    emitWatch: (event: unknown) => {
      watchListener?.(event);
    },
    emitClose: () => closeListener?.(),
    emitWindowState: (state: unknown) => windowStateListener?.(state),
    emitOpenFiles: (paths: readonly string[]) => openFilesListener?.(paths),
    emitMenu: (id: string) => menuListener?.(id),
  };
}

function createMockHost(
  overrides: Partial<PlatformHost> & {
    readonly desktop?: boolean;
  } = {},
): {
  readonly host: PlatformHost;
  readonly readFile: ReturnType<typeof vi.fn>;
  readonly writeFile: ReturnType<typeof vi.fn>;
  readonly statFingerprint: ReturnType<typeof vi.fn>;
  readonly openDialog: ReturnType<typeof vi.fn>;
  readonly saveDialog: ReturnType<typeof vi.fn>;
  readonly getPathForFile: ReturnType<typeof vi.fn>;
} {
  const readFile = vi.fn(async (path: string) => bytesOf(`read:${path}`));
  const writeFile = vi.fn(async () => undefined);
  const statFingerprint = vi.fn(
    async (path: string): Promise<PlatformFileFingerprint> => ({
      size: path.length,
      mtimeMs: 999,
      exists: true,
    }),
  );
  const openDialog = vi.fn(async () => ['/dir/one.json']);
  const saveDialog = vi.fn(async () => '/dir/saved.json');
  const getPathForFile = vi.fn(() => null as string | null);
  const host: PlatformHost = {
    isDesktop: overrides.desktop ?? true,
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
      watch: async () => () => undefined,
    },
    shell: {
      revealInFolder: async () => undefined,
      openExternal: async () => undefined,
    },
    window: {
      setTitle: async () => undefined,
      setDocumentEdited: async () => undefined,
      onRequestClose: () => () => undefined,
      confirmClose: async () => undefined,
    },
    app: {
      signalReady: async () => undefined,
      onOpenFiles: () => () => undefined,
      onMenuCommand: () => () => undefined,
    },
    ...overrides,
  };
  return {
    host,
    readFile,
    writeFile,
    statFingerprint,
    openDialog,
    saveDialog,
    getPathForFile,
  };
}

describe('PlatformHost abstraction', () => {
  it('forwards the Electron preload bridge through createElectronPlatformHost', async () => {
    const bridge = createRawBridge();
    const host = createElectronPlatformHost(bridge.raw);
    expect(host.isDesktop).toBe(true);
    expect(host.platform).toBe('linux');

    expect(
      Array.from(await host.fs.readFile('/tmp/item.json')),
    ).toEqual(Array.from(bytesOf('content:/tmp/item.json')));
    const payload = bytesOf('updated');
    await host.fs.writeFile('/tmp/item.json', payload);
    expect(bridge.raw.fs.writeAtomic).toHaveBeenCalledWith(
      '/tmp/item.json',
      payload,
    );

    expect(await host.fs.statFingerprint('/tmp/item.json')).toEqual({
      size: '/tmp/item.json'.length,
      mtimeMs: 1234,
      exists: true,
    });
    expect(
      await host.fs.openDialog({ multiple: true, filters: [] }),
    ).toEqual(['/project/a.json', '/project/b.json']);
    expect(
      await host.fs.saveDialog({ defaultPath: '/project/a.json' }),
    ).toBe('/project/saved.json');
    expect(host.fs.getPathForFile({} as File)).toBe('/drop/file.json');

    const events: unknown[] = [];
    const dispose = await host.watcher.watch('/project/a.json', (event) => {
      events.push(event);
    });
    bridge.emitWatch({
      path: '/project/a.json',
      previous: { size: 1, mtimeMs: 1, exists: true, ino: 1 },
      current: { size: 12, mtimeMs: 34, exists: true, ino: 1 },
    });
    expect(events).toEqual([
      {
        kind: 'changed',
        path: '/project/a.json',
        fingerprint: { size: 12, mtimeMs: 34, exists: true },
      },
    ]);
    dispose();
    expect(bridge.unwatch).toHaveBeenCalledTimes(1);

    await host.shell.revealInFolder('/project/a.json');
    expect(bridge.raw.shell.showItemInFolder).toHaveBeenCalledWith(
      '/project/a.json',
    );
    await host.shell.openExternal('https://typetree.dev');
    expect(bridge.raw.shell.openExternal).toHaveBeenCalledWith(
      'https://typetree.dev',
    );

    await host.window.setTitle('Item');
    expect(bridge.raw.window.setTitle).toHaveBeenCalledWith('Item');
    await host.window.setDocumentEdited(true);
    expect(bridge.raw.window.setDocumentEdited).toHaveBeenCalledWith(true);
    const closeCallback = vi.fn();
    host.window.onRequestClose(closeCallback);
    bridge.emitClose();
    expect(closeCallback).toHaveBeenCalledTimes(1);
    await host.window.confirmClose(false);
    expect(bridge.raw.window.confirmClose).toHaveBeenCalledWith(false);
    await host.window.minimize?.();
    expect(bridge.raw.window.minimize).toHaveBeenCalledTimes(1);
    await host.window.toggleMaximize?.();
    expect(bridge.raw.window.toggleMaximize).toHaveBeenCalledTimes(1);
    await host.window.close?.();
    expect(bridge.raw.window.close).toHaveBeenCalledTimes(1);
    expect(await host.window.getState?.()).toEqual({
      isMaximized: false,
      isFocused: true,
      isFullScreen: false,
    });
    const stateCallback = vi.fn();
    host.window.onStateChange?.(stateCallback);
    bridge.emitWindowState({
      isMaximized: true,
      isFocused: false,
      isFullScreen: false,
    });
    expect(stateCallback).toHaveBeenCalledWith({
      isMaximized: true,
      isFocused: false,
      isFullScreen: false,
    });

    await host.app.signalReady();
    expect(bridge.raw.app.signalReady).toHaveBeenCalledTimes(1);
    const openFilesCallback = vi.fn();
    host.app.onOpenFiles(openFilesCallback);
    bridge.emitOpenFiles(['/one.json', '/two.json']);
    expect(openFilesCallback).toHaveBeenCalledWith(['/one.json', '/two.json']);
    const menuCallback = vi.fn();
    host.app.onMenuCommand(menuCallback);
    bridge.emitMenu('file.save');
    expect(menuCallback).toHaveBeenCalledWith('file.save');

    expect(host.plugins).toBeDefined();
    await host.plugins?.list();
    expect(bridge.raw.plugins.list).toHaveBeenCalledTimes(1);
    await host.plugins?.install({ id: 'plugin.one' }, { 'index.js': 'code' });
    expect(bridge.raw.plugins.install).toHaveBeenCalledWith(
      { id: 'plugin.one' },
      { 'index.js': 'code' },
      undefined,
    );
    expect(await host.plugins?.remove('plugin.one')).toBe(true);
    expect(
      Array.from(
        (await host.plugins?.readFile('plugin.one', 'index.js')) ?? [],
      ),
    ).toEqual(Array.from(bytesOf('plugin-code')));
  });

  it('degrades gracefully in web browsers and resolves window hosts', async () => {
    const web = createWebPlatformHost();
    expect(web.isDesktop).toBe(false);
    expect(typeof web.platform).toBe('string');
    expect(web.fs.getPathForFile({} as File)).toBeNull();
    expect(await web.fs.statFingerprint('/x')).toBeNull();
    expect(await web.fs.openDialog()).toEqual([]);
    expect(await web.fs.saveDialog()).toBeNull();
    await expect(web.fs.readFile('/x')).rejects.toThrow(/desktop/i);
    await expect(web.fs.writeFile('/x', new Uint8Array())).rejects.toThrow(
      /desktop/i,
    );
    const dispose = await web.watcher.watch('/x', () => undefined);
    expect(typeof dispose).toBe('function');
    dispose();
    await web.app.signalReady();
    expect(web.app.onOpenFiles(() => undefined)).toBeTypeOf('function');
    expect(web.app.onMenuCommand(() => undefined)).toBeTypeOf('function');
    expect(web.window.onRequestClose(() => undefined)).toBeTypeOf('function');
    await web.shell.openExternal('javascript:alert(1)');
    await web.window.setTitle('Untitled');

    const bridge = createRawBridge();
    const fakeWindow = { typetreeHost: bridge.raw };
    expect(getWindowTypeTreeHost(fakeWindow)).toBe(bridge.raw);
    expect(getWindowTypeTreeHost({ typetreeHost: { fs: {} } })).toBeUndefined();
    expect(resolvePlatformHost(fakeWindow).isDesktop).toBe(true);
    expect(resolvePlatformHost({}).isDesktop).toBe(false);
  });

  it('extracts basenames for both path separators', () => {
    expect(extractBasename('/home/user/project/config.json')).toBe(
      'config.json',
    );
    expect(extractBasename('C:\\Users\\dev\\config.json')).toBe('config.json');
    expect(extractBasename('config.json')).toBe('config.json');
  });

  it('opens files from desktop picker paths and populates fingerprints', async () => {
    const mock = createMockHost();
    mock.host.fs.openDialog = vi.fn(async () => [
      '/work/a.json',
      '/work/missing.json',
      '/work/b.txt',
    ]);
    mock.host.fs.readFile = vi.fn(async (path: string) => {
      if (path.includes('missing')) throw new Error('ENOENT');
      return bytesOf(path.endsWith('a.json') ? '{"a":1}' : 'plain');
    });
    mock.host.fs.statFingerprint = vi.fn(async (path: string) => ({
      size: path.length,
      mtimeMs: 42,
      exists: true,
    }));

    const picked = await openFilesWithPicker(mock.host);
    expect(picked).toHaveLength(2);
    expect(picked[0]).toMatchObject({
      name: 'a.json',
      text: '{"a":1}',
      filePath: '/work/a.json',
      diskFingerprint: {
        size: '/work/a.json'.length,
        mtimeMs: 42,
        exists: true,
      },
    });
    expect(picked[1]).toMatchObject({
      name: 'b.txt',
      text: 'plain',
      filePath: '/work/b.txt',
    });
    expect(mock.host.fs.openDialog).toHaveBeenCalledWith(
      expect.objectContaining({ multiple: true }),
    );
  });

  it('saves directly to existingPath and respects forcePicker/cancel flows', async () => {
    const direct = createMockHost();
    const directBytes = bytesOf('{"updated":true}');
    const directResult = await saveFileWithPicker('{"updated":true}', {
      suggestedName: 'suggested.json',
      existingPath: '/work/existing.json',
      bytes: directBytes,
      host: direct.host,
    });
    expect(direct.openDialog).not.toHaveBeenCalled();
    expect(direct.saveDialog).not.toHaveBeenCalled();
    expect(direct.writeFile).toHaveBeenCalledWith(
      '/work/existing.json',
      directBytes,
    );
    expect(directResult).toMatchObject({
      saved: true,
      name: 'existing.json',
      filePath: '/work/existing.json',
      diskFingerprint: {
        size: '/work/existing.json'.length,
        mtimeMs: 999,
        exists: true,
      },
    });

    const forced = createMockHost();
    forced.host.fs.saveDialog = vi.fn(async () => '/chosen/location.json');
    const forcedResult = await saveFileWithPicker('text content', {
      suggestedName: 'suggested.json',
      existingPath: '/work/existing.json',
      forcePicker: true,
      host: forced.host,
    });
    expect(forced.host.fs.saveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: '/work/existing.json' }),
    );
    expect(forced.writeFile).toHaveBeenCalledWith(
      '/chosen/location.json',
      bytesOf('text content'),
    );
    expect(forcedResult).toMatchObject({
      saved: true,
      name: 'location.json',
      filePath: '/chosen/location.json',
    });

    const canceled = createMockHost();
    canceled.host.fs.saveDialog = vi.fn(async () => null);
    const canceledResult = await saveFileWithPicker('text', {
      suggestedName: 'untitled.json',
      host: canceled.host,
    });
    expect(canceledResult).toEqual({
      saved: false,
      name: 'untitled.json',
    });
    expect(canceled.writeFile).not.toHaveBeenCalled();
  });

  it('reads host paths directly and attaches dropped file paths', async () => {
    const host = createMockHost();
    host.host.fs.readFile = vi.fn(async (path: string) =>
      bytesOf(`body:${path}`),
    );
    host.host.fs.statFingerprint = vi.fn(async () => ({
      size: 5,
      mtimeMs: 10,
      exists: true,
    }));
    const files = await openFilesFromHostPaths(host.host, [
      '/a/one.json',
      '/a/two.json',
    ]);
    expect(files.map((file) => [file.name, file.filePath, file.text])).toEqual(
      [
        ['one.json', '/a/one.json', 'body:/a/one.json'],
        ['two.json', '/a/two.json', 'body:/a/two.json'],
      ],
    );

    const listeners = new Map<string, (event: unknown) => void>();
    const target = {
      addEventListener: (name: string, handler: (event: unknown) => void) => {
        listeners.set(name, handler);
      },
      removeEventListener: (name: string) => {
        listeners.delete(name);
      },
    } as unknown as HTMLElement;
    const dropPromise = new Promise<readonly { filePath?: string }[]>((resolve) => {
      attachWindowFileDrop(
        target,
        (dropped) => resolve(dropped),
        undefined,
        host.host,
      );
    });
    host.host.fs.getPathForFile = vi.fn(() => '/dropped/config.json');
    const fakeFile = {
      name: 'config.json',
      arrayBuffer: async () => bytesOf('{"x":2}').buffer,
    } as unknown as File;
    listeners.get('drop')?.({
      preventDefault: () => undefined,
      dataTransfer: {
        types: ['Files'],
        items: [],
        files: [fakeFile],
      },
    });
    const dropped = await dropPromise;
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({
      filePath: '/dropped/config.json',
      diskFingerprint: { size: 5, mtimeMs: 10, exists: true },
    });
  });

  it('reports unreadable host paths via onError while still opening valid paths', async () => {
    const host = createMockHost();
    host.host.fs.readFile = vi.fn(async (path: string) => {
      if (path.includes('missing')) {
        throw new Error('ENOENT: no such file or directory');
      }
      return bytesOf(`ok:${path}`);
    });
    const errors: Array<{ readonly filePath: string; readonly error: unknown }> =
      [];
    const files = await openFilesFromHostPaths(
      host.host,
      ['/work/good.json', '/work/missing.json', '/work/also-missing.json'],
      undefined,
      (filePath, error) => {
        errors.push({ filePath, error });
      },
    );
    expect(files.map((file) => file.filePath)).toEqual(['/work/good.json']);
    expect(errors.map((entry) => entry.filePath)).toEqual([
      '/work/missing.json',
      '/work/also-missing.json',
    ]);
    expect((errors[0]?.error as Error).message).toContain('ENOENT');
  });

  it('captures file drops across nested editors, ignores non-file drags, skips directories, and resets overlay state', async () => {
    const webHost = createWebPlatformHost();
    const listeners = new Map<
      string,
      { readonly handler: (event: unknown) => void; readonly capture: boolean }
    >();
    const target = {
      addEventListener: (
        name: string,
        handler: (event: unknown) => void,
        capture?: boolean,
      ) => {
        listeners.set(name, { handler, capture: capture === true });
      },
      removeEventListener: (name: string) => {
        listeners.delete(name);
      },
    } as unknown as HTMLElement;

    const dragStates: boolean[] = [];
    const droppedBatches: (readonly { readonly name: string; readonly text: string }[])[] = [];
    let resolveDrop!: () => void;
    const dropDone = new Promise<void>((resolve) => {
      resolveDrop = resolve;
    });

    const detach = attachWindowFileDrop(
      target,
      (files) => {
        droppedBatches.push(files);
        resolveDrop();
      },
      (dragging) => dragStates.push(dragging),
      webHost,
    );

    expect(listeners.get('dragenter')?.capture).toBe(true);
    expect(listeners.get('dragover')?.capture).toBe(true);
    expect(listeners.get('dragleave')?.capture).toBe(true);
    expect(listeners.get('drop')?.capture).toBe(true);

    // Non-file drag (e.g. tab/text reorder) must pass through untouched.
    const nonFilePrevent = vi.fn();
    const nonFileStop = vi.fn();
    listeners.get('dragover')?.handler({
      preventDefault: nonFilePrevent,
      stopPropagation: nonFileStop,
      dataTransfer: { types: ['text/plain'], files: [] },
    });
    expect(nonFilePrevent).not.toHaveBeenCalled();
    expect(nonFileStop).not.toHaveBeenCalled();
    expect(dragStates).toEqual([]);

    // File drag activates overlay and resets when pointer leaves viewport (relatedTarget === null).
    const filePrevent = vi.fn();
    const fileStop = vi.fn();
    listeners.get('dragenter')?.handler({
      preventDefault: filePrevent,
      stopPropagation: fileStop,
      dataTransfer: { types: ['Files'] },
    });
    expect(filePrevent).toHaveBeenCalledTimes(1);
    expect(fileStop).toHaveBeenCalledTimes(1);
    expect(dragStates).toEqual([true]);

    listeners.get('dragleave')?.handler({ relatedTarget: null });
    expect(dragStates).toEqual([true, false]);

    // Escape key also clears an active drag overlay.
    listeners.get('dragover')?.handler({
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      dataTransfer: { types: ['Files'], dropEffect: 'none' },
    });
    expect(dragStates).toEqual([true, false, true]);
    listeners.get('keydown')?.handler({ key: 'Escape' });
    expect(dragStates).toEqual([true, false, true, false]);

    // Dropping a directory alongside a valid JSON file skips the directory cleanly.
    const validFile = {
      name: 'sample.jsonc',
      arrayBuffer: async () => bytesOf('// hi\n{"ok":true}').buffer,
    } as unknown as File;
    const dirFile = {
      name: 'folder',
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as File;
    const dropPrevent = vi.fn();
    const dropStop = vi.fn();
    listeners.get('drop')?.handler({
      preventDefault: dropPrevent,
      stopPropagation: dropStop,
      dataTransfer: {
        types: ['Files'],
        items: [
          {
            kind: 'file',
            webkitGetAsEntry: () => ({ isDirectory: true }),
            getAsFile: () => dirFile,
          },
          {
            kind: 'file',
            webkitGetAsEntry: () => ({ isDirectory: false }),
            getAsFile: () => validFile,
          },
        ],
        files: [dirFile, validFile],
      },
    });
    expect(dropPrevent).toHaveBeenCalledTimes(1);
    expect(dropStop).toHaveBeenCalledTimes(1);

    await dropDone;
    expect(droppedBatches).toHaveLength(1);
    expect(droppedBatches[0]).toHaveLength(1);
    expect(droppedBatches[0]?.[0]).toMatchObject({
      name: 'sample.jsonc',
      text: '// hi\n{"ok":true}',
    });

    detach();
    expect(listeners.size).toBe(0);
  });
});

describe('Workspace persistence extensions', () => {
  it('round-trips filePath, baselineText and diskFingerprint and preserves filePath when sanitizing', async () => {
    const store = createWorkspaceSessionStore(
      'typetree-wave5d1-session-test',
    );
    const tab: PersistedTabSnapshot = {
      id: 'tab-1',
      title: 'config.json',
      formatLabel: 'JSON',
      sourceText: '{"a":1}',
      schemaUri: null,
      viewMode: 'tree',
      viewStateByPointer: {},
      active: true,
      updatedAt: 123,
      dirty: true,
      filePath: '/project/config.json',
      baselineText: '{\n  "a": 1\n}\n',
      diskFingerprint: { size: 7, mtimeMs: 456 },
    };
    await store.save({
      version: 1,
      activeTabId: 'tab-1',
      tabs: [tab],
      savedAt: 999,
    });
    const loaded = await store.load();
    expect(loaded?.tabs[0]).toEqual(tab);

    const oversized = 'x'.repeat(MAX_SESSION_SOURCE_CHARS + 10);
    await store.save({
      version: 1,
      activeTabId: 'tab-2',
      tabs: [
        {
          id: 'tab-2',
          title: 'large.json',
          formatLabel: 'JSON',
          sourceText: oversized,
          schemaUri: null,
          viewMode: 'tree',
          viewStateByPointer: {},
          active: true,
          updatedAt: 124,
          dirty: false,
          filePath: '/project/large.json',
          diskFingerprint: { size: oversized.length, mtimeMs: 789 },
        },
      ],
      savedAt: 1000,
    });
    const sanitized = await store.load();
    const sanitizedTab = sanitized?.tabs[0];
    expect(sanitizedTab?.sourceText).toBeUndefined();
    expect(sanitizedTab?.filePath).toBe('/project/large.json');
    expect(sanitizedTab?.diskFingerprint).toEqual({
      size: oversized.length,
      mtimeMs: 789,
    });
  });

  it('round-trips custom third-party lensMode values without dropping the session snapshot', async () => {
    const store = createWorkspaceSessionStore(
      'typetree-wave0-custom-lens-session-test',
    );
    const tab = {
      id: 'tab-custom-lens',
      title: 'graph.json',
      formatLabel: 'JSON',
      sourceText: '{"nodes":[],"edges":[]}',
      schemaUri: null,
      viewMode: 'tree',
      viewStateByPointer: {
        '/nodes': { lensMode: 'custom.graph' },
      },
      active: true,
      updatedAt: 321,
    } as unknown as PersistedTabSnapshot;
    await store.save({
      version: 1,
      activeTabId: 'tab-custom-lens',
      tabs: [tab],
      savedAt: 654,
    });
    const loaded = await store.load();
    expect(loaded).not.toBeNull();
    expect(loaded?.tabs).toHaveLength(1);
    expect(
      loaded?.tabs[0]?.viewStateByPointer['/nodes']?.lensMode,
    ).toBe('custom.graph');
  });

  it('deduplicates recent files by filePath while preserving same-name paths separately', () => {
    const store = createRecentFilesStore(
      'typetree-wave5d1-recent-files',
      'typetree-wave5d1-recent-handles',
    );
    const first: RecentFileEntry[] = store.record({
      fileName: 'config.json',
      formatLabel: 'JSON',
      byteSize: 10,
      filePath: '/dir-a/config.json',
    });
    const second = store.record({
      fileName: 'config.json',
      formatLabel: 'JSON',
      byteSize: 20,
      filePath: '/dir-b/config.json',
    });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
    expect(second.map((entry) => entry.filePath)).toEqual([
      '/dir-b/config.json',
      '/dir-a/config.json',
    ]);

    const idBefore = second.find(
      (entry) => entry.filePath === '/dir-a/config.json',
    )?.id;
    const updated = store.record({
      fileName: 'config.json',
      formatLabel: 'JSON',
      byteSize: 99,
      filePath: '/dir-a/config.json',
    });
    expect(updated).toHaveLength(2);
    const updatedEntry = updated.find(
      (entry) => entry.filePath === '/dir-a/config.json',
    );
    expect(updatedEntry?.id).toBe(idBefore);
    expect(updatedEntry?.byteSize).toBe(99);
    expect(store.load()).toHaveLength(2);
  });

  it('round-trips extended layout fields, sanitizes them and loads legacy payloads', () => {
    const defaults = getDefaultWorkbenchLayout();
    expect(defaults.hiddenViews).toEqual({});
    expect(defaults.paneWeights).toEqual({});
    expect(defaults.activeSecondaryContainerId).toBe('');
    expect(defaults.splitPaneRatio).toBe(0.42);

    const layout: PersistedWorkbenchLayout = {
      activeActivityId: 'explorer',
      sidebarOpen: true,
      sidebarWidth: 250,
      inspectorOpen: true,
      inspectorWidth: 300,
      bottomPanelOpen: true,
      bottomPanelHeight: 200,
      activeBottomViewId: 'bottom.output',
      collapsedPanes: { 'explorer.outline': true },
      hiddenViews: { 'explorer.outline': false, 'bottom.problems': true },
      paneWeights: { 'explorer.editors': 2.5, 'inspector.details': 1 },
      activeSecondaryContainerId: 'secondary.right',
      splitPaneRatio: 0.65,
    };
    saveWorkbenchLayout(layout);
    expect(loadWorkbenchLayout()).toEqual(layout);

    const rawWeights = {
      safe: 2,
      zero: 0,
      negative: -1,
      infinite: Number.POSITIVE_INFINITY,
      nan: Number.NaN,
      text: '3',
    };
    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        ...defaults,
        hiddenViews: {
          safe: true,
          ignored: 'yes',
          __proto__: true,
          constructor: true,
          prototype: true,
        },
        paneWeights: rawWeights,
        splitPaneRatio: 0.99,
      }),
    );
    const sanitized = loadWorkbenchLayout();
    expect(sanitized.hiddenViews).toEqual({ safe: true });
    expect(
      Object.prototype.hasOwnProperty.call(sanitized.hiddenViews, '__proto__'),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(
        sanitized.hiddenViews,
        'constructor',
      ),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(sanitized.hiddenViews, 'prototype'),
    ).toBe(false);
    expect(sanitized.paneWeights).toEqual({ safe: 2 });
    expect(sanitized.splitPaneRatio).toBe(0.8);

    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        ...defaults,
        splitPaneRatio: 0.01,
      }),
    );
    expect(loadWorkbenchLayout().splitPaneRatio).toBe(0.2);

    const legacyPayload = {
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
    memoryStorage.setItem(
      WORKBENCH_LAYOUT_STORAGE_KEY,
      JSON.stringify(legacyPayload),
    );
    const legacyLoaded = loadWorkbenchLayout();
    expect(legacyLoaded.hiddenViews).toEqual({});
    expect(legacyLoaded.paneWeights).toEqual({});
    expect(legacyLoaded.activeSecondaryContainerId).toBe('');
    expect(legacyLoaded.splitPaneRatio).toBe(0.42);
  });

  it('formats shortcuts per platform and merges live keymap bindings once', () => {
    expect(formatShortcutForPlatform('Ctrl/⌘ Z', true)).toBe('⌘Z');
    expect(formatShortcutForPlatform('Ctrl/⌘ Z', false)).toBe('Ctrl+Z');
    expect(formatShortcutForPlatform('Ctrl+Shift+C', true)).toBe('⇧⌘C');
    expect(formatShortcutForPlatform('Ctrl+Shift+C', false)).toBe(
      'Ctrl+Shift+C',
    );
    expect(formatShortcutForPlatform('Alt+Up', false)).toBe('Alt+↑');
    expect(
      formatShortcutForPlatform('Ctrl/⌘ K / Ctrl/⌘ Shift+P', true),
    ).toBe('⌘K / ⇧⌘P');
    expect(
      formatShortcutForPlatform('Ctrl/⌘ K / Ctrl/⌘ Shift+P', false),
    ).toBe('Ctrl+K / Ctrl+Shift+P');
    expect(getWorkbenchShortcuts('en-US').some((e) => e.keys === 'Ctrl/⌘ Z')).toBe(
      true,
    );
    expect(getWorkbenchShortcuts('zh-CN').some((e) => e.keys === 'Ctrl/⌘ Z')).toBe(
      true,
    );

    const commands: CommandDefinition[] = [
      {
        id: 'plugin.foo',
        titleKey: 'plugin.foo.title',
        category: 'Plugin',
        execute: () => undefined,
      },
      {
        id: 'plugin.extract',
        titleKey: 'plugin.extract.title',
        category: 'Editing',
        execute: () => undefined,
      },
    ];
    const bindings: KeymapBinding[] = [
      { key: 'Ctrl+Shift+C', commandId: 'plugin.foo' },
      { key: 'Ctrl+Shift+C', commandId: 'plugin.foo' },
      { key: 'Ctrl+Alt+C', commandId: 'plugin.foo' },
      { key: 'e', commandId: 'plugin.extract' },
      { key: ')', commandId: 'plugin.extract' },
      { key: 'Ctrl+Z', commandId: 'missing.command' },
    ];
    const macCatalog = buildShortcutsCatalog('en-US', {
      bindings,
      commands,
      resolveLabel: (command) => command.titleKey,
      isMac: true,
    });
    const foo = macCatalog.filter(
      (entry) => entry.description === 'plugin.foo.title',
    );
    expect(foo).toHaveLength(1);
    expect(foo[0]?.keys).toBe('⇧⌘C / ⌥⌘C');
    expect(foo[0]?.group).toBe('Plugin');
    const extract = macCatalog.filter(
      (entry) => entry.description === 'plugin.extract.title',
    );
    expect(extract).toHaveLength(1);
    expect(extract[0]?.keys).toBe('e / )');
    expect(
      macCatalog.some((entry) => entry.keys.includes('Ctrl/⌘')),
    ).toBe(false);
    expect(macCatalog.some((entry) => entry.keys.includes('⌘'))).toBe(true);

    const winCatalog = buildShortcutsCatalog('en-US', {
      bindings,
      commands,
      isMac: false,
    });
    const winFoo = winCatalog.find(
      (entry) =>
        entry.keys === 'Ctrl+Shift+C / Ctrl+Alt+C' &&
        entry.group === 'Plugin',
    );
    expect(winFoo).toBeDefined();
    expect(winCatalog.some((entry) => entry.keys.includes('⌘'))).toBe(false);
    const winExtract = winCatalog.find(
      (entry) => entry.keys === 'e / )' && entry.group === 'Editing',
    );
    expect(winExtract).toBeDefined();
  });
});

function utf16BytesWithBom(text: string, littleEndian: boolean): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = littleEndian ? 0xff : 0xfe;
  out[1] = littleEndian ? 0xfe : 0xff;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const offset = 2 + i * 2;
    out[offset] = littleEndian ? code & 0xff : (code >>> 8) & 0xff;
    out[offset + 1] = littleEndian ? (code >>> 8) & 0xff : code & 0xff;
  }
  return out;
}

function utf32BytesWithBom(text: string, littleEndian: boolean): Uint8Array {
  const codePoints = [...text].map((char) => char.codePointAt(0)!);
  const out = new Uint8Array(4 + codePoints.length * 4);
  if (littleEndian) {
    out.set([0xff, 0xfe, 0x00, 0x00]);
  } else {
    out.set([0x00, 0x00, 0xfe, 0xff]);
  }
  for (let i = 0; i < codePoints.length; i++) {
    const codePoint = codePoints[i]!;
    const offset = 4 + i * 4;
    if (littleEndian) {
      out[offset] = codePoint & 0xff;
      out[offset + 1] = (codePoint >>> 8) & 0xff;
      out[offset + 2] = (codePoint >>> 16) & 0xff;
      out[offset + 3] = (codePoint >>> 24) & 0xff;
    } else {
      out[offset] = (codePoint >>> 24) & 0xff;
      out[offset + 1] = (codePoint >>> 16) & 0xff;
      out[offset + 2] = (codePoint >>> 8) & 0xff;
      out[offset + 3] = codePoint & 0xff;
    }
  }
  return out;
}

describe('Wave 1A file-io SSOT contracts', () => {
  const jsonDescriptor: CodecFilterDescriptor = {
    id: 'json',
    name: 'JSON',
    extensions: ['.json', '.jsonc'],
    mimeTypes: ['application/json'],
  };
  const csvDescriptor: CodecFilterDescriptor = {
    id: 'csv',
    name: 'CSV / TSV',
    extensions: ['.csv', '.tsv'],
    mimeTypes: ['text/csv'],
  };

  it('builds file filters dynamically from codec descriptors', () => {
    const jsonOnly = buildFileFiltersFromCodecs([jsonDescriptor], 'en-US');
    expect(jsonOnly.supportedExtensions).toEqual(['.json', '.jsonc']);
    expect(jsonOnly.inputAccept).toBe('.json,.jsonc');
    expect(jsonOnly.desktopOpenFilters).toEqual([
      { name: 'Supported Files', extensions: ['json', 'jsonc'] },
      { name: 'JSON', extensions: ['json', 'jsonc'] },
      { name: 'All Files', extensions: ['*'] },
    ]);
    expect(JSON.stringify(jsonOnly)).not.toMatch(/csv|tsv/i);

    const withCsv = buildFileFiltersFromCodecs(
      [jsonDescriptor, csvDescriptor],
      'en-US',
    );
    expect(withCsv.supportedExtensions).toEqual([
      '.json',
      '.jsonc',
      '.csv',
      '.tsv',
    ]);
    expect(withCsv.inputAccept).toContain('.csv');
    expect(withCsv.inputAccept).toContain('.tsv');
    expect(
      withCsv.desktopOpenFilters.some((filter) =>
        filter.extensions.includes('csv'),
      ),
    ).toBe(true);
    expect(
      withCsv.desktopSaveFilters.some((filter) =>
        filter.extensions.includes('tsv'),
      ),
    ).toBe(true);
    expect(withCsv.resolveMimeType('sales.CSV')).toBe('text/csv');

    const empty = buildFileFiltersFromCodecs([], 'en-US');
    expect(empty.supportedExtensions).toEqual([]);
    expect(empty.inputAccept).toBe('');
    expect(empty.pickerTypes).toEqual([]);
    expect(empty.desktopOpenFilters).toEqual([
      { name: 'All Files', extensions: ['*'] },
    ]);
    expect(empty.desktopSaveFilters).toEqual([
      { name: 'All Files', extensions: ['*'] },
    ]);
    expect(JSON.stringify(empty)).not.toMatch(/json|csv|tsv/i);
    expect(empty.resolveMimeType('sample.json')).toBe(
      'text/plain;charset=utf-8',
    );
    expect(empty.resolveMimeType('sales.csv')).toBe(
      'text/plain;charset=utf-8',
    );
  });

  it('detects and decodes UTF-8, UTF-16 and UTF-32 BOM byte orderings', () => {
    const text = '{"city":"東京"}';
    const expectedUtf8 = Array.from(bytesOf(text));

    const utf8Bom = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...bytesOf(text),
    ]);
    expect(detectTextBom(utf8Bom)).toBe('utf-8');
    const decodedUtf8 = decodeTextBytesWithBom(utf8Bom);
    expect(decodedUtf8.encoding).toBe('utf-8');
    expect(decodedUtf8.text).toBe(text);
    expect(decodedUtf8.utf8Bytes).toBe(utf8Bom);

    const cases: readonly (readonly [
      'utf-16le' | 'utf-16be' | 'utf-32le' | 'utf-32be',
      Uint8Array,
    ])[] = [
      ['utf-16le', utf16BytesWithBom(text, true)],
      ['utf-16be', utf16BytesWithBom(text, false)],
      ['utf-32le', utf32BytesWithBom(text, true)],
      ['utf-32be', utf32BytesWithBom(text, false)],
    ];
    for (const [encoding, bytes] of cases) {
      expect(detectTextBom(bytes)).toBe(encoding);
      const decoded = decodeTextBytesWithBom(bytes);
      expect(decoded.encoding, encoding).toBe(encoding);
      expect(decoded.text, encoding).toBe(text);
      expect(Array.from(decoded.utf8Bytes), encoding).toEqual(expectedUtf8);
    }

    expect(detectTextBom(bytesOf('plain'))).toBeNull();
    const plain = decodeTextBytesWithBom(bytesOf('plain'));
    expect(plain.encoding).toBe('utf-8');
    expect(plain.text).toBe('plain');
  });

  it('respects BOMs and binary codec extension opt-ins in isBinaryFile', () => {
    const utf16Json = utf16BytesWithBom('{"a":1}', true);
    expect(Array.from(utf16Json.subarray(2))).toContain(0);
    expect(isBinaryFile('data.json', utf16Json)).toBe(false);

    const parquetBytes = bytesOf('PAR1-not-text');
    expect(isBinaryFile('data.parquet', parquetBytes)).toBe(true);
    expect(
      isBinaryFile('data.parquet', parquetBytes, new Set(['.parquet'])),
    ).toBe(false);
  });
});
