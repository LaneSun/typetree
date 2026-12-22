import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createLocalPluginStore } from '@typetree/node-host';
import type {
  HostFsDirEntry,
  HostFsStatResult,
  HostNetFetchResponse,
  HostProcExecResult,
  LocalPluginStore,
} from '@typetree/node-host';
import type {
  ElectronBrowserWindow,
  ElectronIpcMain,
  ElectronIpcMainHandler,
  ElectronMainRuntime,
  ElectronProtocol,
  ElectronWebContents,
} from '../src/main.js';
import {
  IPC_CHANNELS,
  assetContentType,
  attachDesktopWindowLifecycle,
  createApplicationMenuTemplate,
  createMainWindow,
  extractCliFilePaths,
  extractProcessCliFilePaths,
  normalizeCliFileArg,
  registerHostIpcHandlers,
  registerPluginProtocol,
  resolveEffectiveCwd,
  sanitizeWindowState,
} from '../src/main.js';

type Listener = (...args: unknown[]) => void;

class FakeWebContents implements ElectronWebContents {
  readonly id = 1;
  readonly sent: Array<{ readonly channel: string; readonly args: unknown[] }> = [];
  destroyed = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  send(channel: string, ...args: unknown[]): void {
    this.sent.push({ channel, args });
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  once(event: string, listener: Listener): this {
    const wrapper: Listener = (...args) => {
      this.removeListener?.(event, wrapper);
      listener(...args);
    };
    return this.on(event, wrapper);
  }

  on(event: string, listener: Listener): this {
    let set = this.listeners.get(event);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (set === undefined) return;
    for (const listener of [...set]) listener(...args);
  }
}

class FakeWindow implements Pick<
  ElectronBrowserWindow,
  | 'webContents'
  | 'loadURL'
  | 'loadFile'
  | 'minimize'
  | 'maximize'
  | 'unmaximize'
  | 'isMaximized'
  | 'isFocused'
  | 'isFullScreen'
  | 'setFullScreen'
  | 'close'
  | 'setTitle'
  | 'on'
  | 'removeListener'
> {
  readonly webContents = new FakeWebContents();
  closeCalls = 0;
  private maximized = false;
  private focused = true;
  private fullScreen = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  async loadURL(): Promise<void> {}
  async loadFile(): Promise<void> {}
  minimize(): void {}
  maximize(): void {
    this.maximized = true;
    this.emit('maximize');
  }
  unmaximize(): void {
    this.maximized = false;
    this.emit('unmaximize');
  }
  isMaximized(): boolean {
    return this.maximized;
  }
  isFocused(): boolean {
    return this.focused;
  }
  setFocused(next: boolean): void {
    this.focused = next;
    this.emit(next ? 'focus' : 'blur');
  }
  isFullScreen(): boolean {
    return this.fullScreen;
  }
  setFullScreen(flag: boolean): void {
    this.fullScreen = flag;
    this.emit(flag ? 'enter-full-screen' : 'leave-full-screen');
  }
  close(): void {
    this.closeCalls++;
    this.emit('close', { preventDefault: () => {} }, false);
  }
  setTitle(): void {}

  on(event: string, listener: Listener): this {
    let set = this.listeners.get(event);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (set === undefined) return;
    for (const listener of [...set]) listener(...args);
  }

  emitClose(): { readonly prevented: boolean } {
    let prevented = false;
    const event = {
      preventDefault: () => {
        prevented = true;
      },
    };
    this.emit('close', event, false);
    return { prevented };
  }
}

class FakeIpcMain implements ElectronIpcMain {
  readonly handlers = new Map<string, ElectronIpcMainHandler>();

  handle(channel: string, listener: ElectronIpcMainHandler): void {
    if (this.handlers.has(channel)) {
      throw new Error(`Duplicate IPC handler for ${channel}`);
    }
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  invoke(
    channel: string,
    sender: ElectronWebContents,
    ...args: unknown[]
  ): unknown {
    const handler = this.handlers.get(channel);
    if (handler === undefined) {
      throw new Error(`Missing IPC handler for ${channel}`);
    }
    const event = { sender };
    return handler(event as never, ...args);
  }
}

function createFakeElectron() {
  const ipcMain = new FakeIpcMain();
  return {
    ipcMain,
    electron: { ipcMain } as unknown as ElectronMainRuntime,
  };
}

function createFakePluginStore(
  overrides: Partial<LocalPluginStore> = {},
): LocalPluginStore {
  return {
    rootDir: '/tmp/plugins',
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    getPluginDir: vi.fn((id: string) => `/tmp/plugins/${encodeURIComponent(id)}`),
    getPluginEntryPath: vi.fn(
      (_id: string, entry: string) => `/tmp/plugins/${entry}`,
    ),
    readPluginFile: vi.fn(async () => new Uint8Array()),
    installFiles: vi.fn(),
    installTarGz: vi.fn(),
    installLocalDir: vi.fn(),
    readState: vi.fn(async () => null),
    writeState: vi.fn(async () => {}),
    remove: vi.fn(async () => true),
    ...overrides,
  } as unknown as LocalPluginStore;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
}

const DISPLAYS = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];

describe('extractCliFilePaths', () => {
  it('ignores executable, flags, and app path while resolving files', () => {
    expect(
      extractCliFilePaths(
        [
          '/usr/bin/electron',
          '/opt/typetree-app',
          '--inspect=9229',
          '--no-sandbox',
          'doc.json',
          './nested/other.json',
        ],
        '/work',
      ),
    ).toEqual(['/work/doc.json', '/work/nested/other.json']);
  });

  it('supports absolute paths, deduplication, and -- separator', () => {
    expect(
      extractCliFilePaths(
        ['electron', '--', '-dash-file.json', '/tmp/a.json', '/tmp/a.json'],
        '/work',
      ),
    ).toEqual(['/work/-dash-file.json', '/tmp/a.json']);
  });

  it('ignores a development app entry before file paths', () => {
    expect(
      extractCliFilePaths(['electron', '/opt/app/main.js', 'doc.json'], '/work'),
    ).toEqual(['/work/doc.json']);
  });

  it('returns no files for executable-only argv', () => {
    expect(extractCliFilePaths(['/usr/bin/electron'], '/work')).toEqual([]);
    expect(extractCliFilePaths([], '/work')).toEqual([]);
  });

  it('decodes file:// URIs and ignores non-file URI schemes', () => {
    expect(normalizeCliFileArg('file:///tmp/my%20file.json', '/work')).toBe(
      '/tmp/my file.json',
    );
    expect(normalizeCliFileArg('https://example.com', '/work')).toBeNull();
    expect(
      normalizeCliFileArg('typetree-app://app/index.html', '/work'),
    ).toBeNull();
    expect(
      extractCliFilePaths(
        [
          'electron',
          'file:///tmp/my%20file.json',
          'https://example.com',
          'typetree-app://app/index.html',
        ],
        '/work',
      ),
    ).toEqual(['/tmp/my file.json']);
  });

  it('skips space-separated flag values without dropping later file args', () => {
    expect(
      extractCliFilePaths(
        [
          'electron',
          '--ozone-platform-hint',
          'auto',
          '--user-data-dir',
          '/tmp/profile',
          'sample.json',
        ],
        '/work',
      ),
    ).toEqual(['/work/sample.json']);
  });

  it('resolves relative paths against OWD when cwd is inside APPDIR', () => {
    const env = {
      APPDIR: '/tmp/.mount_TypeTree',
      OWD: '/home/user/project',
    };
    expect(
      resolveEffectiveCwd('/tmp/.mount_TypeTree/resources/app', env),
    ).toBe('/home/user/project');
    expect(resolveEffectiveCwd('/work', env)).toBe('/work');
    expect(resolveEffectiveCwd(undefined, env)).toBe('/home/user/project');
    expect(
      extractProcessCliFilePaths(
        ['electron', 'data.json'],
        '/tmp/.mount_TypeTree/resources/app',
        { env, isDefaultApp: false },
      ),
    ).toEqual(['/home/user/project/data.json']);
  });

  it('filters out Electron main entry paths even after flags', () => {
    expect(
      extractProcessCliFilePaths(
        ['/usr/bin/electron', '--no-sandbox', '/opt/app/main.mjs'],
        '/work',
        { entryPaths: ['/opt/app/main.mjs'] },
      ),
    ).toEqual([]);
    expect(
      extractProcessCliFilePaths(
        [
          '/usr/bin/electron',
          '--no-sandbox',
          '/opt/app/main.js',
          'doc.json',
        ],
        '/work',
        { entryPaths: ['/opt/app/main.js'] },
      ),
    ).toEqual(['/work/doc.json']);
  });
});

describe('sanitizeWindowState', () => {
  it('returns defaults for invalid saved state', () => {
    expect(sanitizeWindowState(null, DISPLAYS)).toEqual({
      width: 1360,
      height: 860,
      isMaximized: false,
    });
    expect(sanitizeWindowState({ width: -1, height: -1 }, DISPLAYS)).toEqual({
      width: 720,
      height: 480,
      isMaximized: false,
    });
    expect(sanitizeWindowState({ width: 'bad', height: null }, DISPLAYS)).toEqual({
      width: 1360,
      height: 860,
      isMaximized: false,
    });
  });

  it('keeps valid bounds on a connected display', () => {
    expect(
      sanitizeWindowState(
        { x: 120, y: 80, width: 1000, height: 700, isMaximized: true },
        DISPLAYS,
      ),
    ).toEqual({
      x: 120,
      y: 80,
      width: 1000,
      height: 700,
      isMaximized: true,
    });
  });

  it('drops coordinates that fall on disconnected monitors', () => {
    expect(
      sanitizeWindowState(
        { x: 5000, y: 100, width: 1000, height: 700, isMaximized: false },
        DISPLAYS,
      ),
    ).toEqual({ width: 1000, height: 700, isMaximized: false });
  });

  it('accepts coordinates on a secondary display', () => {
    const displays = [
      ...DISPLAYS,
      { bounds: { x: 1920, y: 0, width: 1280, height: 1024 } },
    ];
    expect(
      sanitizeWindowState(
        { x: 2050, y: 100, width: 1000, height: 700, isMaximized: false },
        displays,
      ),
    ).toEqual({
      x: 2050,
      y: 100,
      width: 1000,
      height: 700,
      isMaximized: false,
    });
  });
});

describe('desktop lifecycle handshakes', () => {
  it('queues open files until rendererReady, then flushes and streams new files', () => {
    const { electron, ipcMain } = createFakeElectron();
    const window = new FakeWindow();
    const controller = attachDesktopWindowLifecycle(
      electron,
      window as unknown as ElectronBrowserWindow,
    );

    controller.enqueueOpenFiles(['/a.json']);
    expect(window.webContents.sent).toEqual([]);

    ipcMain.invoke(
      'typetree:app:rendererReady',
      window.webContents,
    );
    expect(window.webContents.sent).toEqual([
      { channel: 'typetree:app:openFiles', args: [['/a.json']] },
    ]);

    controller.enqueueOpenFiles(['/b.json', '/c.json']);
    expect(window.webContents.sent[1]).toEqual({
      channel: 'typetree:app:openFiles',
      args: [['/b.json', '/c.json']],
    });

    window.webContents.emit('render-process-gone');
    controller.enqueueOpenFiles(['/d.json']);
    expect(window.webContents.sent).toHaveLength(2);

    ipcMain.invoke('typetree:app:rendererReady', window.webContents);
    expect(window.webContents.sent[2]).toEqual({
      channel: 'typetree:app:openFiles',
      args: [['/d.json']],
    });

    controller.dispose();
    expect(ipcMain.handlers.has('typetree:app:rendererReady')).toBe(false);
    expect(ipcMain.handlers.has('typetree:window:confirmClose')).toBe(false);
  });

  it('attaches lifecycle before loadURL so cold-start rendererReady flushes queued CLI paths', async () => {
    const { electron, ipcMain } = createFakeElectron();
    const createdWindow = new FakeWindow();
    class MockBrowserWindow {
      constructor() {
        return createdWindow as unknown as MockBrowserWindow;
      }
      static fromWebContents(sender: ElectronWebContents) {
        return sender === createdWindow.webContents ? createdWindow : null;
      }
      static getAllWindows() {
        return [createdWindow];
      }
    }
    const runtime = {
      ...electron,
      app: { getPath: () => '/tmp/user-data' },
      BrowserWindow: MockBrowserWindow,
      dialog: {},
      shell: {},
    } as unknown as ElectronMainRuntime;

    createdWindow.loadURL = async () => {
      ipcMain.invoke(
        IPC_CHANNELS.appRendererReady,
        createdWindow.webContents,
      );
    };

    let controller: ReturnType<typeof attachDesktopWindowLifecycle> | undefined;
    const win = await createMainWindow(
      runtime,
      'typetree-app://app/index.html',
      {
        onBeforeLoad: (window) => {
          controller = attachDesktopWindowLifecycle(runtime, window);
          controller.enqueueOpenFiles(['/work/cli.json']);
        },
      },
    );

    expect(win).toBe(createdWindow);
    expect(createdWindow.webContents.sent).toEqual([
      {
        channel: IPC_CHANNELS.appOpenFiles,
        args: [['/work/cli.json']],
      },
    ]);
    controller?.dispose();
  });

  it('defers close for a ready renderer until confirmClose(true)', () => {
    const { electron, ipcMain } = createFakeElectron();
    const window = new FakeWindow();
    const controller = attachDesktopWindowLifecycle(
      electron,
      window as unknown as ElectronBrowserWindow,
    );

    ipcMain.invoke('typetree:app:rendererReady', window.webContents);
    const firstClose = window.emitClose();
    expect(firstClose.prevented).toBe(true);
    expect(window.webContents.sent).toContainEqual({
      channel: 'typetree:window:requestClose',
      args: [],
    });
    expect(window.closeCalls).toBe(0);

    ipcMain.invoke('typetree:window:confirmClose', window.webContents, false);
    expect(window.closeCalls).toBe(0);

    ipcMain.invoke('typetree:window:confirmClose', window.webContents, true);
    expect(window.closeCalls).toBe(1);
    controller.dispose();
  });

  it('allows close immediately when renderer is not ready or crashed', () => {
    const { electron, ipcMain } = createFakeElectron();
    const window = new FakeWindow();
    const controller = attachDesktopWindowLifecycle(
      electron,
      window as unknown as ElectronBrowserWindow,
    );

    expect(window.emitClose().prevented).toBe(false);
    expect(window.webContents.sent).toEqual([]);

    ipcMain.invoke('typetree:app:rendererReady', window.webContents);
    window.webContents.emit('render-process-gone');
    expect(window.emitClose().prevented).toBe(false);
    controller.dispose();
  });

  it('creates a frameless BrowserWindow and streams maximize/focus/fullscreen chrome state', async () => {
    const capturedOptions: Array<Record<string, unknown>> = [];
    const createdWindow = new FakeWindow();
    class MockBrowserWindow {
      constructor(options: Record<string, unknown>) {
        capturedOptions.push(options);
        return createdWindow as unknown as MockBrowserWindow;
      }
      static fromWebContents(sender: ElectronWebContents) {
        return sender === createdWindow.webContents ? createdWindow : null;
      }
      static getAllWindows() {
        return [createdWindow];
      }
    }

    const { electron, ipcMain } = createFakeElectron();
    const runtime = {
      ...electron,
      app: { getPath: () => '/tmp/user-data' },
      BrowserWindow: MockBrowserWindow,
      dialog: {},
      shell: {},
    } as unknown as ElectronMainRuntime;

    const win = await createMainWindow(runtime, 'http://localhost:5173');
    expect(win).toBe(createdWindow);
    expect(capturedOptions[0]?.frame).toBe(false);

    const disposeIpc = registerHostIpcHandlers(runtime);
    const controller = attachDesktopWindowLifecycle(
      runtime,
      createdWindow as unknown as ElectronBrowserWindow,
    );

    expect(
      ipcMain.invoke('typetree:window:getState', createdWindow.webContents),
    ).toEqual({
      isMaximized: false,
      isFocused: true,
      isFullScreen: false,
    });

    ipcMain.invoke('typetree:window:toggleMaximize', createdWindow.webContents);
    expect(createdWindow.isMaximized()).toBe(true);
    expect(createdWindow.webContents.sent.at(-1)).toEqual({
      channel: 'typetree:window:stateChange',
      args: [{ isMaximized: true, isFocused: true, isFullScreen: false }],
    });

    createdWindow.setFocused(false);
    expect(createdWindow.webContents.sent.at(-1)).toEqual({
      channel: 'typetree:window:stateChange',
      args: [{ isMaximized: true, isFocused: false, isFullScreen: false }],
    });

    createdWindow.setFullScreen(true);
    expect(createdWindow.webContents.sent.at(-1)).toEqual({
      channel: 'typetree:window:stateChange',
      args: [{ isMaximized: true, isFocused: false, isFullScreen: true }],
    });

    ipcMain.invoke('typetree:window:toggleMaximize', createdWindow.webContents);
    expect(createdWindow.isFullScreen()).toBe(false);

    controller.dispose();
    disposeIpc();
  });
});

describe('main process menu and plugin IPC', () => {
  it('builds a native menu with edit, devtools, reload, and quit/close roles', () => {
    const template = createApplicationMenuTemplate({ platform: 'darwin' });
    const collectRoles = (items: readonly any[]): string[] =>
      items.flatMap((item) => {
        const nested =
          Array.isArray(item.submenu) && item.submenu.length > 0
            ? collectRoles(item.submenu)
            : [];
        return item.role === undefined ? nested : [String(item.role), ...nested];
      });
    const roles = collectRoles(template);
    expect(roles).toEqual(
      expect.arrayContaining([
        'quit',
        'close',
        'undo',
        'redo',
        'cut',
        'copy',
        'paste',
        'selectAll',
        'reload',
        'toggleDevTools',
      ]),
    );
  });

  it('forwards plugin install options to the plugin store', async () => {
    const { electron, ipcMain } = createFakeElectron();
    const installFiles = vi.fn(async () => ({ id: 'sample-plugin' }));
    const pluginStore = createFakePluginStore({
      installFiles: installFiles as unknown as LocalPluginStore['installFiles'],
    });
    const runtime = {
      ...electron,
      app: { getPath: () => '/tmp/user-data' },
      BrowserWindow: { fromWebContents: () => null },
      dialog: {},
      shell: {},
    } as unknown as ElectronMainRuntime;
    const dispose = registerHostIpcHandlers(runtime, { pluginStore });

    const sender = new FakeWebContents();
    const manifest = {
      id: 'sample-plugin',
      name: 'Sample',
      version: '1.0.0',
      entry: 'index.js',
    };
    const files = { 'index.js': 'export default {};' };
    const installSource = { kind: 'url', url: 'https://example.test/plugin' };
    await ipcMain.invoke(
      'typetree:plugins:install',
      sender,
      manifest,
      files,
      { installSource },
    );
    expect(installFiles).toHaveBeenCalledTimes(1);
    expect(installFiles.mock.calls[0]?.[0]).toEqual(manifest);
    expect(installFiles.mock.calls[0]?.[1]).toBeInstanceOf(Map);
    expect(installFiles.mock.calls[0]?.[2]).toEqual({ installSource });

    dispose();
  });
});

describe('plugin protocol and high-privilege host IPC', () => {
  it('serves canonical local plugin URLs with scoped ids, legacy URLs, and unified MIME types', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'typetree-protocol-'));
    try {
      const store = createLocalPluginStore(rootDir);
      await store.installFiles(
        {
          id: '@scope/demo',
          name: 'Demo',
          version: '1.0.0',
          entry: 'index.js',
        },
        {
          'index.js': 'export default {};',
          'plugin.wasm': new Uint8Array([0, 97, 115, 109]),
        },
      );
      const handlers = new Map<
        string,
        (request: { readonly url: string }) => Response | Promise<Response>
      >();
      const protocol = {
        handle(
          scheme: string,
          handler: (request: {
            readonly url: string;
          }) => Response | Promise<Response>,
        ): void {
          handlers.set(scheme, handler);
        },
        unhandle(scheme: string): void {
          handlers.delete(scheme);
        },
      };
      const dispose = registerPluginProtocol(
        protocol as unknown as ElectronProtocol,
        store,
      );
      const handler = handlers.get('typetree-plugin');
      expect(handler).toBeDefined();

      const canonical = await handler!({
        url: 'typetree-plugin://local/%40scope%2Fdemo/index.js',
      });
      expect(canonical.status).toBe(200);
      expect(canonical.headers.get('content-type')).toBe(
        'application/javascript; charset=utf-8',
      );
      expect(await canonical.text()).toBe('export default {};');

      const wasm = await handler!({
        url: 'typetree-plugin://local/%40scope%2Fdemo/plugin.wasm',
      });
      expect(wasm.status).toBe(200);
      expect(wasm.headers.get('content-type')).toBe('application/wasm');

      const legacy = await handler!({
        url: 'typetree-plugin://@scope/demo/index.js',
      });
      expect(legacy.status).toBe(200);
      expect(await legacy.text()).toBe('export default {};');

      expect(assetContentType('nested/file.WASM')).toBe('application/wasm');
      expect(assetContentType('unknown.bin')).toBe(
        'application/octet-stream',
      );

      dispose();
      expect(handlers.size).toBe(0);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('forwards new plugin install, state, and local directory IPC channels', async () => {
    const { electron, ipcMain } = createFakeElectron();
    const installTarGz = vi.fn(async () => ({ id: 'tar-plugin' }));
    const installLocalDir = vi.fn(async () => ({ id: 'local-plugin' }));
    const readState = vi.fn(async () => ({ enabled: ['a'] }));
    const writeState = vi.fn(async () => {});
    const pluginStore = createFakePluginStore({
      installTarGz: installTarGz as unknown as LocalPluginStore['installTarGz'],
      installLocalDir:
        installLocalDir as unknown as LocalPluginStore['installLocalDir'],
      readState: readState as unknown as LocalPluginStore['readState'],
      writeState: writeState as unknown as LocalPluginStore['writeState'],
    });
    const runtime = {
      ...electron,
      app: { getPath: () => '/tmp/user-data' },
      BrowserWindow: { fromWebContents: () => null },
      dialog: {},
      shell: {},
    } as unknown as ElectronMainRuntime;
    const dispose = registerHostIpcHandlers(runtime, { pluginStore });
    const sender = new FakeWebContents();
    const manifest = {
      id: 'tar-plugin',
      name: 'Tar',
      version: '1.0.0',
      entry: 'index.js',
    };
    const archive = new Uint8Array([1, 2, 3]);
    const options = {
      stripComponents: 1,
      installSource: { type: 'url', url: 'https://example.test/a.tgz' },
    };

    await ipcMain.invoke(
      'typetree:plugins:installTarGz',
      sender,
      manifest,
      archive,
      options,
    );
    expect(installTarGz).toHaveBeenCalledWith(manifest, archive, options);

    await ipcMain.invoke(
      'typetree:plugins:installLocalDir',
      sender,
      '/tmp/local-plugin',
    );
    expect(installLocalDir).toHaveBeenCalledWith('/tmp/local-plugin');

    const state = await ipcMain.invoke(
      'typetree:plugins:loadState',
      sender,
    );
    expect(state).toEqual({ enabled: ['a'] });

    await ipcMain.invoke('typetree:plugins:saveState', sender, {
      enabled: ['b'],
    });
    expect(writeState).toHaveBeenCalledWith({ enabled: ['b'] });

    dispose();
  });

  it('watches local plugin directories with debounced change events and cleanup', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'typetree-watch-'));
    try {
      const { electron, ipcMain } = createFakeElectron();
      const runtime = {
        ...electron,
        app: { getPath: () => '/tmp/user-data' },
        BrowserWindow: { fromWebContents: () => null },
        dialog: {},
        shell: {},
      } as unknown as ElectronMainRuntime;
      const dispose = registerHostIpcHandlers(runtime, {
        pluginStore: createFakePluginStore(),
      });
      const sender = new FakeWebContents();
      const watchId = ipcMain.invoke(
        'typetree:plugins:watchLocal',
        sender,
        'watch-plugin',
        rootDir,
      );
      expect(typeof watchId).toBe('string');

      await writeFile(join(rootDir, 'changed.ts'), 'export const x = 1;', 'utf8');
      await waitFor(() =>
        sender.sent.some(
          (entry) => entry.channel === 'typetree:plugins:localChange',
        ),
      );
      const change = sender.sent.find(
        (entry) => entry.channel === 'typetree:plugins:localChange',
      );
      expect(change?.args[0]).toEqual({
        pluginId: 'watch-plugin',
        path: 'changed.ts',
      });

      ipcMain.invoke('typetree:plugins:unwatchLocal', sender, watchId);
      dispose();
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('exposes unrestricted host fs, proc, and net IPC handlers', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'typetree-host-'));
    try {
      const { electron, ipcMain } = createFakeElectron();
      const runtime = {
        ...electron,
        app: { getPath: () => '/tmp/user-data' },
        BrowserWindow: { fromWebContents: () => null },
        dialog: {},
        shell: {},
      } as unknown as ElectronMainRuntime;
      const dispose = registerHostIpcHandlers(runtime, {
        pluginStore: createFakePluginStore(),
      });
      const sender = new FakeWebContents();

      const nestedDir = join(rootDir, 'a', 'b');
      await ipcMain.invoke('typetree:host:fs:mkdir', sender, nestedDir, {
        recursive: true,
      });
      const filePath = join(nestedDir, 'hello.txt');
      await ipcMain.invoke(
        'typetree:host:fs:write',
        sender,
        filePath,
        'hello world',
      );
      const readBytes = (await ipcMain.invoke(
        'typetree:host:fs:read',
        sender,
        filePath,
      )) as Uint8Array;
      expect(new TextDecoder().decode(readBytes)).toBe('hello world');

      const statResult = (await ipcMain.invoke(
        'typetree:host:fs:stat',
        sender,
        filePath,
      )) as HostFsStatResult;
      expect(statResult).toMatchObject({
        exists: true,
        isFile: true,
        isDirectory: false,
        size: 11,
      });
      const missing = (await ipcMain.invoke(
        'typetree:host:fs:stat',
        sender,
        join(rootDir, 'missing'),
      )) as HostFsStatResult;
      expect(missing.exists).toBe(false);

      const entries = (await ipcMain.invoke(
        'typetree:host:fs:readdir',
        sender,
        nestedDir,
      )) as HostFsDirEntry[];
      expect(entries).toEqual([
        { name: 'hello.txt', isFile: true, isDirectory: false },
      ]);

      await ipcMain.invoke('typetree:host:fs:rm', sender, nestedDir, {
        recursive: true,
        force: true,
      });
      expect(existsSync(nestedDir)).toBe(false);

      const procResult = (await ipcMain.invoke(
        'typetree:host:proc:exec',
        sender,
        process.execPath,
        {
          args: [
            '-e',
            'process.stdout.write("out"); process.stderr.write("err"); process.exit(3);',
          ],
        },
      )) as HostProcExecResult;
      expect(procResult).toEqual({
        exitCode: 3,
        signal: null,
        stdout: 'out',
        stderr: 'err',
      });

      const stdinResult = (await ipcMain.invoke(
        'typetree:host:proc:exec',
        sender,
        process.execPath,
        {
          args: ['-e', 'process.stdin.pipe(process.stdout);'],
          stdin: 'ping',
        },
      )) as HostProcExecResult;
      expect(stdinResult.exitCode).toBe(0);
      expect(stdinResult.stdout).toBe('ping');

      const fetchMock = vi.fn(
        async () =>
          new Response('hello', {
            status: 201,
            statusText: 'Created',
            headers: { 'x-test': 'yes' },
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      try {
        const netResult = (await ipcMain.invoke(
          'typetree:host:net:fetch',
          sender,
          {
            url: 'https://example.test/data',
            options: {
              method: 'POST',
              headers: { 'x-req': '1' },
              body: 'payload',
            },
          },
        )) as HostNetFetchResponse;
        expect(netResult.status).toBe(201);
        expect(netResult.statusText).toBe('Created');
        expect(netResult.headers['x-test']).toBe('yes');
        expect(
          new TextDecoder().decode(
            Buffer.from(netResult.bodyBase64, 'base64'),
          ),
        ).toBe('hello');
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }

      dispose();
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
